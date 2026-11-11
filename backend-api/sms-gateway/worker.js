/**
 * Background SMS Worker & Queue Processor for DeliCoop101
 * Consolidates multi-item cart checkouts (grouped by ccode, memberno, Uploadrefno/transrefno)
 * into a single SMS invoice message to eliminate duplicate messaging costs.
 * Includes a 7-second batch stabilization buffer for in-flight multi-record uploads.
 */
const pool = require('./db');
const reyanTechClient = require('./reyanTechClient');
require('dotenv').config();

const INTERVAL_MS = parseInt(process.env.WORKER_INTERVAL_MS || '15000', 10);
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '10', 10);

function formatEATDateTime(transdate, transtime) {
  try {
    const d = transdate ? new Date(transdate) : new Date();
    const utcTime = d.getTime() + (d.getTimezoneOffset() * 60000);
    const eatTime = new Date(utcTime + (3 * 3600000));

    const year = eatTime.getFullYear();
    const month = String(eatTime.getMonth() + 1).padStart(2, '0');
    const day = String(eatTime.getDate()).padStart(2, '0');

    let hours = '00';
    let minutes = '00';

    if (transtime && typeof transtime === 'string' && transtime.includes(':')) {
      const parts = transtime.split(':');
      hours = String(parts[0]).padStart(2, '0');
      minutes = String(parts[1]).padStart(2, '0');
    } else {
      hours = String(eatTime.getHours()).padStart(2, '0');
      minutes = String(eatTime.getMinutes()).padStart(2, '0');
    }

    return `${year}-${month}-${day} ${hours}:${minutes}`;
  } catch (e) {
    return new Date().toISOString().slice(0, 16).replace('T', ' ');
  }
}

function formatDateDMY(transdate) {
  try {
    const d = transdate ? new Date(transdate) : new Date();
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  } catch (e) {
    return '28/02/2026';
  }
}

function format24Time(transtime, transdate) {
  try {
    if (transtime && typeof transtime === 'string' && transtime.includes(':')) {
      const parts = transtime.split(':');
      const h = String(parts[0]).padStart(2, '0');
      const m = String(parts[1]).padStart(2, '0');
      return `${h}:${m}`;
    }
    const d = transdate ? new Date(transdate) : new Date();
    const utcTime = d.getTime() + (d.getTimezoneOffset() * 60000);
    const eatTime = new Date(utcTime + (3 * 3600000));
    const h = String(eatTime.getHours()).padStart(2, '0');
    const m = String(eatTime.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  } catch (e) {
    return '00:00';
  }
}

async function processTransactionsQueue() {
  const connection = await pool.getConnection();

  try {
    let pendingTransactions = [];
    try {
      const [rows] = await connection.execute(
        `SELECT * FROM transactions
         WHERE sms_status = 0
           AND (created_at IS NULL OR created_at <= NOW() - INTERVAL 7 SECOND)
         LIMIT ?`,
        [BATCH_SIZE]
      );
      pendingTransactions = rows;
    } catch (e) {
      // Fallback if created_at column is missing
      const [rows] = await connection.execute(
        `SELECT * FROM transactions WHERE sms_status = 0 LIMIT ?`,
        [BATCH_SIZE]
      );
      pendingTransactions = rows;
    }

    if (pendingTransactions.length === 0) {
      connection.release();
      return;
    }

    console.log(`[SMS Worker] Found ${pendingTransactions.length} pending transaction record(s) to process.`);

    const processedIds = new Set();

    for (const tx of pendingTransactions) {
      if (processedIds.has(tx.ID)) {
        continue;
      }

      const { ID, ccode, memberno } = tx;
      const transtype = parseInt(tx.transtype !== undefined ? tx.transtype : (tx.Transtype !== undefined ? tx.Transtype : 1));

      // Resolve upload reference (Uploadrefno) or transaction reference for batch grouping
      const uploadRef = (tx.Uploadrefno && String(tx.Uploadrefno).trim() !== '')
        ? String(tx.Uploadrefno).trim()
        : ((tx.uploadrefno && String(tx.uploadrefno).trim() !== '') ? String(tx.uploadrefno).trim() : null);
      const transRef = tx.transrefno ? String(tx.transrefno).trim() : null;

      let groupTxs = [];
      let lockResult = null;
      let msgOutId = null;

      try {
        // Step 1: Initial Atomic Lock for matching batch records
        if (uploadRef) {
          [lockResult] = await connection.execute(
            `UPDATE transactions SET sms_status = 5
             WHERE ccode = ? AND memberno = ? AND Uploadrefno = ? AND sms_status = 0`,
            [ccode, memberno, uploadRef]
          );
        } else if (transRef) {
          [lockResult] = await connection.execute(
            `UPDATE transactions SET sms_status = 5
             WHERE ccode = ? AND memberno = ? AND transrefno = ? AND sms_status = 0`,
            [ccode, memberno, transRef]
          );
        } else {
          [lockResult] = await connection.execute(
            `UPDATE transactions SET sms_status = 5 WHERE ID = ? AND sms_status = 0`,
            [ID]
          );
        }

        if (lockResult.affectedRows === 0) {
          continue;
        }

        // Step 2: Extended batch stabilization pause (7 seconds) to allow in-flight sister items from a multi-item sync upload to finish inserting into MySQL
        if (uploadRef || transRef) {
          await new Promise(resolve => setTimeout(resolve, 7000));

          // Re-claim any additional sister records that arrived during the pause
          if (uploadRef) {
            await connection.execute(
              `UPDATE transactions SET sms_status = 5
               WHERE ccode = ? AND memberno = ? AND Uploadrefno = ? AND sms_status = 0`,
              [ccode, memberno, uploadRef]
            );
          } else if (transRef) {
            await connection.execute(
              `UPDATE transactions SET sms_status = 5
               WHERE ccode = ? AND memberno = ? AND transrefno = ? AND sms_status = 0`,
              [ccode, memberno, transRef]
            );
          }
        }

        // Fetch all transaction rows in this locked group
        if (uploadRef) {
          const [rows] = await connection.execute(
            `SELECT * FROM transactions WHERE ccode = ? AND memberno = ? AND Uploadrefno = ? AND sms_status = 5`,
            [ccode, memberno, uploadRef]
          );
          groupTxs = rows;
        } else if (transRef) {
          const [rows] = await connection.execute(
            `SELECT * FROM transactions WHERE ccode = ? AND memberno = ? AND transrefno = ? AND sms_status = 5`,
            [ccode, memberno, transRef]
          );
          groupTxs = rows;
        } else {
          const [rows] = await connection.execute(
            `SELECT * FROM transactions WHERE ID = ? AND sms_status = 5`,
            [ID]
          );
          groupTxs = rows;
        }

        if (groupTxs.length === 0) {
          continue;
        }

        groupTxs.forEach(t => processedIds.add(t.ID));
        const groupIDs = groupTxs.map(t => t.ID);

        const primaryTx = groupTxs[0];
        const { transdate, transtime, route, clerk } = primaryTx;
        const groupRefNumber = uploadRef || transRef || `TRN-${primaryTx.ID}`;

        // 1. Validate ccode registration and active credentials in MsgConfig (Strict per-society credentials)
        const [configs] = await connection.execute(
          `SELECT * FROM MsgConfig WHERE ccode = ? AND Active = 1 LIMIT 1`,
          [ccode]
        );

        if (configs.length === 0) {
          console.warn(`[SMS Worker] Society code '${ccode}' is not registered or inactive in MsgConfig. Skipping ${groupIDs.length} transaction(s).`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 4 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        const societyConfig = configs[0];
        const senderId = societyConfig.sender_id;
        const apiKey = societyConfig.ApiKey;
        const clientId = societyConfig.ClientID;
        const apiToken = societyConfig.token;
        const sendPsms = societyConfig.sendPsms !== undefined ? parseInt(societyConfig.sendPsms, 10) : 1;
        const sendDsms = societyConfig.sendDsms !== undefined ? parseInt(societyConfig.sendDsms, 10) : 1;

        if (!senderId || !apiKey || !clientId) {
          console.warn(`[SMS Worker] Society code '${ccode}' lacks required ReyanTech credentials in MsgConfig.`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 4 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        // Check sendPsms (transtype 1) and sendDsms (transtypes 2, 5, 6) filters
        if (transtype === 1 && sendPsms === 0) {
          console.log(`[SMS Worker] Producer SMS (transtype 1) disabled via sendPsms=0 for ccode '${ccode}'. Skipping.`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }
        if (transtype !== 1 && sendDsms === 0) {
          console.log(`[SMS Worker] Non-Producer SMS (transtype ${transtype}) disabled via sendDsms=0 for ccode '${ccode}'. Skipping.`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        // 2. Fetch society info & orgtype from psettings using 'cno'
        let societyName = 'Cooperative';
        let orgtype = 'D';
        try {
          const [psettingsRows] = await connection.execute(
            `SELECT IFNULL(cname, 'Cooperative') as cname, IFNULL(orgtype, 'D') as orgtype FROM psettings WHERE TRIM(cno) = TRIM(?) LIMIT 1`,
            [ccode]
          );
          if (psettingsRows.length > 0) {
            societyName = psettingsRows[0].cname || 'Cooperative';
            orgtype = String(psettingsRows[0].orgtype || 'D').toUpperCase();
          }
        } catch (e) {
          console.warn(`[SMS Worker] psettings lookup warning for ccode ${ccode}:`, e.message);
        }

        // 3. Fetch farmer details and phone from cm_members
        const [members] = await connection.execute(
          `SELECT tel, nextphone, status, descript FROM cm_members WHERE ccode = ? AND mcode = ? LIMIT 1`,
          [ccode, memberno]
        );

        if (members.length === 0) {
          console.warn(`[SMS Worker] Member not found for ccode=${ccode}, mcode=${memberno}`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 2 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        const member = members[0];
        if (member.status && member.status.toString() === '0') {
          await connection.execute(
            `UPDATE transactions SET sms_status = 2 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        const recipientMobile = member.tel && member.tel.trim() !== '' ? member.tel : member.nextphone;
        if (!recipientMobile || recipientMobile.trim() === '') {
          console.warn(`[SMS Worker] No valid phone number for ccode=${ccode}, mcode=${memberno}`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 2 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        const farmerName = member.descript || 'Farmer';

        // 4. Resolve friendly route/center description via fm_tanks lookup (guarded)
        let routeOrCenter = route || 'Main Center';
        if (route && route.trim() !== '') {
          try {
            const [routeRows] = await connection.execute(
              `SELECT descript FROM fm_tanks WHERE ccode = ? AND (TRIM(tcode) = TRIM(?) OR TRIM(descript) = TRIM(?)) LIMIT 1`,
              [ccode, route, route]
            );
            if (routeRows.length > 0 && routeRows[0].descript && routeRows[0].descript.trim() !== '') {
              routeOrCenter = routeRows[0].descript.trim();
            } else {
              routeOrCenter = route.trim();
            }
          } catch (e) {
            routeOrCenter = route.trim();
          }
        }

        const clerkName = clerk || 'Clerk';

        // 5. Resolve item descriptions and totals for all items in this group
        const itemSpecs = [];
        let grandTotalAmount = 0;
        let totalGroupWeight = 0;

        for (const itemTx of groupTxs) {
          const itemIcode = itemTx.icode ? String(itemTx.icode).trim() : '';
          let itemDescript = orgtype === 'C' ? 'Cherry' : 'Milk';

          if (itemIcode && itemIcode.trim() !== '') {
            try {
              const [itemRows] = await connection.execute(
                `SELECT descript FROM fm_items WHERE ccode = ? AND TRIM(icode) = TRIM(?) LIMIT 1`,
                [ccode, itemIcode]
              );
              if (itemRows.length > 0 && itemRows[0].descript && itemRows[0].descript.trim() !== '') {
                itemDescript = itemRows[0].descript.trim();
              } else {
                itemDescript = itemIcode;
              }
            } catch (e) {
              itemDescript = itemIcode;
            }
          }

          const itemQty = Math.round(parseFloat(itemTx.weight || 0) * 10) / 10;
          const itemPrice = parseFloat(itemTx.iprice || 0);
          const lineAmount = parseFloat(itemTx.amount || (itemQty * itemPrice));

          grandTotalAmount += lineAmount;
          totalGroupWeight += parseFloat(itemTx.weight || 0);

          const codePrefix = itemIcode ? `${itemIcode}-` : '';
          itemSpecs.push(`${codePrefix}${itemDescript} ${itemQty}@${itemPrice}`);
        }

        const itemsSummaryText = itemSpecs.join('; ');
        const formattedDate = formatDateDMY(transdate);
        const formattedTime24 = format24Time(transtime, transdate);
        const eatTimestamp = formatEATDateTime(transdate, transtime);
        const refNumber = groupRefNumber;

        // 6. Compute Cumulative Totals for Produce Collections (Transtype = 1)
        let cumulativeTotal = 0;
        let periodDescription = '';
        const txDateStr = transdate ? new Date(transdate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);

        if (transtype === 1) {
          try {
            if (orgtype === 'C') {
              const [seasons] = await connection.execute(
                `SELECT Descript as descript, datefrom, dateto FROM Seasons WHERE ccode = ? AND ? BETWEEN datefrom AND dateto LIMIT 1`,
                [ccode, txDateStr]
              );

              if (seasons.length > 0) {
                const season = seasons[0];
                periodDescription = season.descript || 'Current Season';
                const [sumRows] = await connection.execute(
                  `SELECT IFNULL(SUM(weight), 0) as total FROM transactions WHERE ccode = ? AND memberno = ? AND Transtype = 1 AND transdate BETWEEN ? AND ?`,
                  [ccode, memberno, season.datefrom, season.dateto]
                );
                cumulativeTotal = sumRows[0].total;
              } else {
                periodDescription = 'Current Season';
                const [sumRows] = await connection.execute(
                  `SELECT IFNULL(SUM(weight), 0) as total FROM transactions WHERE ccode = ? AND memberno = ? AND Transtype = 1 AND YEAR(transdate) = YEAR(?)`,
                  [ccode, memberno, txDateStr]
                );
                cumulativeTotal = sumRows[0].total;
              }
            } else {
              const dObj = transdate ? new Date(transdate) : new Date();
              const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
              periodDescription = `${monthNames[dObj.getMonth()]} ${dObj.getFullYear()}`;

              const [sumRows] = await connection.execute(
                `SELECT IFNULL(SUM(weight), 0) as total FROM transactions WHERE ccode = ? AND memberno = ? AND Transtype = 1 AND MONTH(transdate) = MONTH(?) AND YEAR(transdate) = YEAR(?)`,
                [ccode, memberno, txDateStr, txDateStr]
              );
              cumulativeTotal = sumRows[0].total;
            }
          } catch (cumErr) {
            console.warn(`[SMS Worker] Cumulative total calculation warning for Group Ref ${refNumber}:`, cumErr.message);
            cumulativeTotal = totalGroupWeight;
            periodDescription = 'Current Month';
          }
        }

        // 7. Compose Consolidated SMS Receipt
        let messageText = '';
        if (transtype === 1) {
          const produceName = orgtype === 'C' ? 'Cherry' : 'Milk';
          const sessionVal = primaryTx.session ? String(primaryTx.session).trim() : '';
          const sessionText = sessionVal !== '' ? ` (${sessionVal})` : '';

          const weightList = groupTxs.map(it => {
            const w = Math.round(parseFloat(it.weight || 0) * 10) / 10;
            return `${w.toFixed(1)}kgs`;
          });

          const roundedTotalWeight = Math.round(totalGroupWeight * 10) / 10;

          let weightText = '';
          if (groupTxs.length > 1) {
            weightText = `${weightList.join(';')} Total ${roundedTotalWeight.toFixed(1)}kgs`;
          } else {
            weightText = `${roundedTotalWeight.toFixed(1)}kgs`;
          }

          const formattedCumulative = Math.round(parseFloat(cumulativeTotal) * 10) / 10;
          messageText = `Dear ${farmerName} #${memberno}, delivered ${weightText}${sessionText} of ${produceName} to ${societyName} - ${routeOrCenter} on ${eatTimestamp}. Ref: ${refNumber}. Served by ${clerkName}. Total ${produceName} delivered in ${periodDescription} is ${formattedCumulative}Kgs. STOP *456*9*5#`;
        } else if (transtype === 3 || transtype === 6) {
          messageText = `Dear ${farmerName} #${memberno}, ${routeOrCenter} A.I Invoice# ${refNumber}:${itemsSummaryText} Total: ${grandTotalAmount} Date:${formattedDate} ${formattedTime24} Thank you`;
        } else {
          messageText = `Dear ${farmerName} #${memberno}, ${routeOrCenter} Invoice# ${refNumber}:${itemsSummaryText} Total: ${grandTotalAmount} Date:${formattedDate} ${formattedTime24} Thank you`;
        }

        // 8. Insert into MsgOut audit history (MsgCost initialized to NULL until API returns cost)
        const msgLength = messageText.length;
        const calcMsgCount = reyanTechClient.calculateSmsCount(messageText);

        const uniqueTempRef = `TEMP-${primaryTx.ID}-${Date.now()}`;
        const [msgOutInsert] = await connection.execute(
          `INSERT INTO MsgOut (Msgno, mcode, ccode, MobileNo, MsgInfo, Tdate, MsgLength, MsgCount, MsgCost, MsgSent, refno)
           VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, NULL, 0, ?)`,
          [refNumber, memberno, ccode, recipientMobile, messageText, msgLength, calcMsgCount, uniqueTempRef]
        );

        msgOutId = msgOutInsert.insertId;
        const uniqueRef = reyanTechClient.generateReference(ccode, msgOutId);

        await connection.execute(
          `UPDATE MsgOut SET refno = ? WHERE RowID = ?`,
          [uniqueRef, msgOutId]
        );

        // 9. Send via ReyanTech API
        const result = await reyanTechClient.sendSms({
          sender_id: senderId,
          reference: uniqueRef,
          mobile: recipientMobile,
          message: messageText,
          ApiKey: apiKey,
          ClientID: clientId,
          token: apiToken
        });

        if (result.success) {
          const httpStatus = result.httpStatus;
          const respData = result.data;
          const smsId = respData && (respData.sms_id || respData.id || respData.clientsmsid || respData.provider_message_id) ? String(respData.sms_id || respData.id || respData.clientsmsid || respData.provider_message_id) : 'SUCCESS';

          const finalMsgCount = reyanTechClient.extractSmsCount(respData, calcMsgCount);
          const finalMsgCost = reyanTechClient.extractSmsCost(respData); // Returns null if API does not provide cost

          if (httpStatus === 201 || httpStatus === 200) {
            console.log(`[SMS Worker] Group Ref ${refNumber} (${groupIDs.length} items) SMS sent successfully (Ref: ${uniqueRef}, Count: ${finalMsgCount}, Cost: ${finalMsgCost})`);

            await connection.execute(
              `UPDATE MsgOut SET MsgSent = 1, ApiResposne = ?, SmsId = ?, MsgCount = ?, MsgCost = ? WHERE RowID = ?`,
              [JSON.stringify(respData), smsId, finalMsgCount, finalMsgCost, msgOutId]
            );

            await connection.execute(
              `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              groupIDs
            );
          } else {
            const isTransient = httpStatus >= 500 || httpStatus === 429;
            const targetStatus = isTransient ? 0 : 3;

            console.warn(`[SMS Worker] ReyanTech returned HTTP ${httpStatus} for Group Ref ${refNumber}. ${isTransient ? 'Transient error - re-queuing for retry (sms_status = 0)' : 'Permanent error - marking sms_status = 3'}`);

            await connection.execute(
              `UPDATE MsgOut SET MsgSent = 3, ApiResposne = ?, SmsId = ? WHERE RowID = ?`,
              [`HTTP ${httpStatus}: ${JSON.stringify(respData)}`, smsId, msgOutId]
            );

            await connection.execute(
              `UPDATE transactions SET sms_status = ? WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              [targetStatus, ...groupIDs]
            );
          }
        } else {
          const httpStatus = result.httpStatus || 500;
          const isTransient = httpStatus >= 500 || httpStatus === 429;
          const targetStatus = isTransient ? 0 : 3;

          console.error(`[SMS Worker] Failed Group Ref ${refNumber} HTTP ${httpStatus}:`, result.error);
          await connection.execute(
            `UPDATE MsgOut SET MsgSent = 3, ApiResposne = ?, SmsId = ? WHERE RowID = ?`,
            [`HTTP ${httpStatus}: ${JSON.stringify(result.error)}`, null, msgOutId]
          );

          await connection.execute(
            `UPDATE transactions SET sms_status = ? WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            [targetStatus, ...groupIDs]
          );
        }
      } catch (txError) {
        console.error(`[SMS Worker] Error processing transaction group for ID ${ID}:`, txError.message);
        if (msgOutId) {
          try {
            await connection.execute(
              `UPDATE MsgOut SET MsgSent = 3, ApiResposne = ? WHERE RowID = ?`,
              [`Exception: ${txError.message}`, msgOutId]
            );
          } catch (e) {}
        }
        if (groupTxs && groupTxs.length > 0) {
          const groupIDs = groupTxs.map(t => t.ID);
          await connection.execute(
            `UPDATE transactions SET sms_status = 3 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
        } else {
          await connection.execute(
            `UPDATE transactions SET sms_status = 3 WHERE ID = ?`,
            [ID]
          );
        }
      }
    }
  } catch (error) {
    console.error('[SMS Worker] Error in transaction queue loop:', error.message);
  } finally {
    if (connection) {
      try { connection.release(); } catch (e) {}
    }
  }
}

console.log(`[SMS Worker] Background Transactions Worker started (Interval: ${INTERVAL_MS}ms, Batch Size: ${BATCH_SIZE})`);
setInterval(processTransactionsQueue, INTERVAL_MS);
processTransactionsQueue();
