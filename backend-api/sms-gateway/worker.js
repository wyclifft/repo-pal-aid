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

// In-memory cooldown tracker to prevent API flooding when balance is 0 or low credit (402) or WAF block occurs
const lowCreditCooldowns = {};
const lastCooldownLog = {};
const lastCooldownCheck = {};
const COOLDOWN_PROBE_INTERVAL_MS = 60000; // Probe API status at most once every 60s per society in cooldown

function setSocietyCooldown(ccode, durationMs, reason, type = 'LOW_CREDIT') {
  if (!ccode) return;
  lowCreditCooldowns[ccode] = {
    until: Date.now() + durationMs,
    reason: reason || 'HTTP 402 - Low Credit / Zero Balance',
    type: type,
    startedAt: Date.now()
  };
}

function clearSocietyCooldown(ccode) {
  if (!ccode) return;
  delete lowCreditCooldowns[ccode];
  delete lastCooldownLog[ccode];
  delete lastCooldownCheck[ccode];
}

function isSocietyInCooldown(ccode) {
  if (!ccode) return false;
  const entry = lowCreditCooldowns[ccode];
  if (!entry) return false;
  const until = typeof entry === 'number' ? entry : entry.until;
  if (until && Date.now() < until) {
    return true;
  }
  clearSocietyCooldown(ccode);
  return false;
}

function checkAndLogCooldown(ccode) {
  if (!ccode) return false;
  const now = Date.now();
  const entry = lowCreditCooldowns[ccode];
  if (!entry) return false;

  const until = typeof entry === 'number' ? entry : entry.until;
  const reason = typeof entry === 'object' && entry.reason ? entry.reason : 'Low Credit / Zero Balance';

  if (until && now < until) {
    const remainingMins = Math.max(1, Math.ceil((until - now) / 60000));
    if (!lastCooldownLog[ccode] || (now - lastCooldownLog[ccode] > 60000)) {
      lastCooldownLog[ccode] = now;
      console.log(`[SMS Worker] Pausing queue processing for society '${ccode}' (${remainingMins}m cooldown remaining due to ${reason}).`);
    }
    return true;
  }
  return false;
}

async function probeAndUpdateCooldown(connection, ccode) {
  if (!ccode) return;
  const entry = lowCreditCooldowns[ccode];
  if (!entry) return;

  const now = Date.now();
  const until = typeof entry === 'number' ? entry : entry.until;

  if (until && now >= until) {
    console.log(`[SMS Worker] Cooldown for society '${ccode}' has expired naturally.`);
    clearSocietyCooldown(ccode);
    return;
  }

  // Throttle probe checks to at most once per minute
  if (lastCooldownCheck[ccode] && (now - lastCooldownCheck[ccode] < COOLDOWN_PROBE_INTERVAL_MS)) {
    return;
  }

  // Allow at least 15 seconds after initial cooldown trigger before first probe
  if (entry.startedAt && (now - entry.startedAt < 15000)) {
    return;
  }

  lastCooldownCheck[ccode] = now;

  try {
    const [configs] = await connection.execute(
      `SELECT * FROM MsgConfig WHERE ccode = ? AND Active = 1 LIMIT 1`,
      [ccode]
    );

    if (configs.length === 0) return;

    const societyConfig = configs[0];
    const senderId = societyConfig.sender_id;
    const apiKey = societyConfig.ApiKey;
    const clientId = societyConfig.ClientID;
    const apiToken = societyConfig.token;

    if (!senderId || !apiKey || !clientId) return;

    console.log(`[SMS Worker] Probing status during cooldown for society '${ccode}' (Reason: ${entry.reason})...`);
    const balRes = await reyanTechClient.getBalance({
      sender_id: senderId,
      ApiKey: apiKey,
      ClientID: clientId,
      token: apiToken
    });

    if (balRes.success) {
      const liveBalance = reyanTechClient.extractNumericBalance(balRes.data);
      const isWafType = entry.type === 'WAF' || (entry.reason && entry.reason.toLowerCase().includes('waf'));

      if (isWafType) {
        console.log(`[SMS Worker] WAF Firewall Block for society '${ccode}' has been lifted! Ending cooldown early (Live Balance: ${liveBalance} units).`);
        await connection.execute(
          `UPDATE MsgConfig SET MsgBalance = ? WHERE ccode = ?`,
          [liveBalance, ccode]
        );
        clearSocietyCooldown(ccode);
      } else if (liveBalance > 0) {
        console.log(`[SMS Worker] Account for society '${ccode}' has been recharged (${liveBalance} units)! Ending cooldown early.`);
        await connection.execute(
          `UPDATE MsgConfig SET MsgBalance = ? WHERE ccode = ?`,
          [liveBalance, ccode]
        );
        clearSocietyCooldown(ccode);
      } else {
        const exactReason = `HTTP 200 - Zero Balance (${liveBalance} units available)`;
        entry.reason = exactReason;
        console.log(`[SMS Worker] Probed society '${ccode}': Account balance is still ${liveBalance} units. Cooldown remains active.`);
      }
    } else {
      const errDetail = reyanTechClient.formatApiError(balRes.httpStatus, balRes.error);
      entry.reason = errDetail;
      const isStillWaf = balRes.httpStatus === 403 || reyanTechClient.isWafBlockHtml(balRes.error || '');
      if (isStillWaf) {
        console.log(`[SMS Worker] Probed society '${ccode}': WAF Firewall block is still active (${errDetail}). Cooldown remains active.`);
      } else {
        console.warn(`[SMS Worker] Probe check for society '${ccode}' returned error (${errDetail}). Cooldown remains active.`);
      }
    }
  } catch (err) {
    console.warn(`[SMS Worker] Probe check error for society '${ccode}':`, err.message);
  }
}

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

    return `${day}/${month}/${year} ${hours}:${minutes}`;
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

function isValidPhoneNumber(phone) {
  if (!phone) return false;
  const str = String(phone).trim();
  const digitsOnly = str.replace(/[^0-9]/g, '');
  if (digitsOnly.length < 9 || /^0+$/.test(digitsOnly)) {
    return false;
  }
  return true;
}

async function processTransactionsQueue() {
  const connection = await pool.getConnection();
  let hasMorePending = false;

  try {
    // Auto-release stale status 5 atomic locks (e.g. from worker restarts)
    try {
      await connection.execute(
        `UPDATE transactions SET sms_status = 0
         WHERE sms_status = 5
           AND (created_at IS NULL OR created_at <= NOW() - INTERVAL 2 MINUTE)`
      );
    } catch (e) {
      await connection.execute(`UPDATE transactions SET sms_status = 0 WHERE sms_status = 5`);
    }



    // Probe any societies currently in cooldown to check if WAF block was lifted or account recharged
    const cooldownCcodes = Object.keys(lowCreditCooldowns);
    for (const ccode of cooldownCcodes) {
      if (isSocietyInCooldown(ccode)) {
        await probeAndUpdateCooldown(connection, ccode);
      }
    }

    // Get list of active society codes in cooldown to exclude them from the SQL query (prevents head-of-line blocking)
    const activeCooldownCcodes = Object.keys(lowCreditCooldowns).filter(c => isSocietyInCooldown(c));

    let pendingTransactions = [];
    try {
      // Non-blocking stabilization: group pending transactions by upload reference / transaction reference.
      // A batch is ready when no new sister items have arrived in the last 2 minutes (or max 3 mins ceiling).
      let query = `
        SELECT
          ccode,
          memberno,
          COALESCE(NULLIF(TRIM(Uploadrefno),''), NULLIF(TRIM(uploadrefno),''), transrefno) AS batchRef,
          COUNT(*) AS itemCount,
          MIN(created_at) AS first_item_time,
          MAX(created_at) AS last_item_time,
          MIN(ID) AS min_id
        FROM transactions
        WHERE sms_status = 0
      `;
      const params = [];
      if (activeCooldownCcodes.length > 0) {
        query += ` AND ccode NOT IN (${activeCooldownCcodes.map(() => '?').join(',')})`;
        params.push(...activeCooldownCcodes);
      }
      query += `
        GROUP BY ccode, memberno, batchRef
        HAVING
          COALESCE(MAX(created_at), NOW()) <= NOW() - INTERVAL 2 MINUTE
        ORDER BY MIN(ID) ASC LIMIT ?
      `;
      params.push(BATCH_SIZE);

      const [groupRows] = await connection.execute(query, params);

      if (groupRows.length > 0) {
        for (const group of groupRows) {
          const { ccode, memberno, batchRef } = group;
          if (batchRef) {
            const [txRows] = await connection.execute(
              `SELECT * FROM transactions WHERE ccode = ? AND memberno = ? AND (Uploadrefno = ? OR uploadrefno = ? OR transrefno = ?) AND sms_status = 0`,
              [ccode, memberno, batchRef, batchRef, batchRef]
            );
            pendingTransactions.push(...txRows);
          }
        }
      }
    } catch (e) {
      let query = `SELECT * FROM transactions WHERE sms_status = 0`;
      const params = [];
      if (activeCooldownCcodes.length > 0) {
        query += ` AND ccode NOT IN (${activeCooldownCcodes.map(() => '?').join(',')})`;
        params.push(...activeCooldownCcodes);
      }
      query += ` ORDER BY ID ASC LIMIT ?`;
      params.push(BATCH_SIZE);

      const [rows] = await connection.execute(query, params);
      pendingTransactions = rows;
    }

    hasMorePending = pendingTransactions.length >= BATCH_SIZE;

    if (pendingTransactions.length === 0) {
      connection.release();
      return;
    }

    // Filter transactions whose society code is not currently in cooldown
    const activeTransactions = pendingTransactions.filter(tx => !isSocietyInCooldown(tx.ccode));

    if (activeTransactions.length === 0) {
      for (const tx of pendingTransactions) {
        if (tx.ccode) checkAndLogCooldown(tx.ccode);
      }
      connection.release();
      return;
    }

    console.log(`[SMS Worker] Found ${activeTransactions.length} pending transaction record(s) to process.`);

    const processedIds = new Set();

    for (const tx of activeTransactions) {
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
        // Step 1: Initial Atomic Lock for matching batch records (Zero blocking delay)
        if (uploadRef) {
          [lockResult] = await connection.execute(
            `UPDATE transactions SET sms_status = 5
             WHERE ccode = ? AND memberno = ? AND (Uploadrefno = ? OR uploadrefno = ?) AND sms_status = 0`,
            [ccode, memberno, uploadRef, uploadRef]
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

        // Fetch all transaction rows in this locked group
        if (uploadRef) {
          const [rows] = await connection.execute(
            `SELECT * FROM transactions WHERE ccode = ? AND memberno = ? AND (Uploadrefno = ? OR uploadrefno = ?) AND sms_status = 5`,
            [ccode, memberno, uploadRef, uploadRef]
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
        // Use clean uploadRef as Msgno so all items sharing the same uploadrefno consolidate into one SMS
        const msgOutRefNumber = uploadRef
          ? uploadRef
          : (transRef || `TRN-${primaryTx.ID}`);

        // Early exit: If SMS was already sent for this Msgno, instantly absorb any late-arriving sister items as sent
        const [earlyExistingMsgRows] = await connection.execute(
          `SELECT RowID, MsgSent FROM MsgOut WHERE ccode = ? AND Msgno = ? LIMIT 1`,
          [ccode, msgOutRefNumber]
        );

        if (earlyExistingMsgRows.length > 0 && earlyExistingMsgRows[0].MsgSent === 1) {
          await connection.execute(
            `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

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
        let msgBalance = societyConfig.MsgBalance !== undefined && societyConfig.MsgBalance !== null ? parseFloat(societyConfig.MsgBalance) : null;
        const now = Date.now();

        if (!senderId || !apiKey || !clientId) {
          console.warn(`[SMS Worker] Society code '${ccode}' lacks required ReyanTech credentials in MsgConfig.`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 4 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        // Check low credit cooldown tracker
        if (isSocietyInCooldown(ccode)) {
          await connection.execute(
            `UPDATE transactions SET sms_status = 0 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        // If recorded balance is <= 0, dynamically check live balance from ReyanTech API first
        if (msgBalance !== null && msgBalance <= 0) {
          let balRes = null;
          try {
            console.log(`[SMS Worker] Society '${ccode}' has 0 recorded balance. Dynamically querying ReyanTech API for live balance...`);
            balRes = await reyanTechClient.getBalance({
              sender_id: senderId,
              ApiKey: apiKey,
              ClientID: clientId,
              token: apiToken
            });

            if (balRes.success) {
              msgBalance = reyanTechClient.extractNumericBalance(balRes.data);
              await connection.execute(
                `UPDATE MsgConfig SET MsgBalance = ? WHERE ccode = ?`,
                [msgBalance, ccode]
              );
            }
          } catch (balErr) {
            console.warn(`[SMS Worker] Dynamic balance check failed for '${ccode}':`, balErr.message);
          }

          if (msgBalance <= 0) {
            let exactReason = `HTTP 200 - Zero Balance (0.00 units available)`;
            let cooldownType = 'LOW_CREDIT';

            if (balRes && !balRes.success) {
              exactReason = reyanTechClient.formatApiError(balRes.httpStatus, balRes.error);
              const isWaf = balRes.httpStatus === 403 || reyanTechClient.isWafBlockHtml(balRes.error || '');
              if (isWaf) cooldownType = 'WAF';
            }

            setSocietyCooldown(ccode, 15 * 60 * 1000, exactReason, cooldownType);
            console.warn(`[SMS Worker] Society code '${ccode}' balance check issue (${exactReason}). Pausing queue for 15 minutes.`);
            await connection.execute(
              `UPDATE transactions SET sms_status = 0 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              groupIDs
            );
            continue;
          }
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

        const rawMobile = member.tel && member.tel.trim() !== '' ? member.tel : member.nextphone;
        if (!isValidPhoneNumber(rawMobile)) {
          console.warn(`[SMS Worker] No valid phone number for ccode=${ccode}, mcode=${memberno} (Phone: '${rawMobile}')`);
          await connection.execute(
            `UPDATE transactions SET sms_status = 2 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
            groupIDs
          );
          continue;
        }

        const recipientMobile = rawMobile.trim();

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

        // 7. Compose Consolidated SMS Receipt (Consistent 1-Unit Structure for ALL Transtypes)
        const commonHeader = `Dear ${farmerName} #${memberno}:`;
        const commonFooter = `${societyName} - ${routeOrCenter}. By: ${clerkName}.`;

        let dynamicBody = '';

        if (transtype === 1) {
          const produceName = orgtype === 'C' ? 'Cherry' : 'Milk';
          const sessionVal = primaryTx.session ? String(primaryTx.session).trim() : '';
          const sessionText = sessionVal !== '' ? ` (${sessionVal})` : '';

          const weightList = groupTxs.map(it => {
            const w = Math.round(parseFloat(it.weight || 0) * 10) / 10;
            return w.toFixed(1);
          });

          const roundedTotalWeight = Math.round(totalGroupWeight * 10) / 10;

          let weightText = '';
          if (groupTxs.length > 1) {
            weightText = `${weightList.join(',')}=${roundedTotalWeight.toFixed(1)}kg`;
          } else {
            weightText = `${roundedTotalWeight.toFixed(1)}kg`;
          }

          const formattedCumulative = Math.round(parseFloat(cumulativeTotal) * 10) / 10;
          dynamicBody = `${weightText} ${produceName}${sessionText} ${eatTimestamp}. Ref: ${refNumber}. Cumm: ${formattedCumulative}kg.`;
        } else if (transtype === 2) {
          dynamicBody = `Sell Inv: ${itemsSummaryText}. Tot: KES ${grandTotalAmount}. ${eatTimestamp}. Ref: ${refNumber}.`;
        } else if (transtype === 5) {
          dynamicBody = `Store Inv: ${itemsSummaryText}. Tot: KES ${grandTotalAmount}. ${eatTimestamp}. Ref: ${refNumber}.`;
        } else if (transtype === 6) {
          dynamicBody = `AI Inv: ${itemsSummaryText}. Tot: KES ${grandTotalAmount}. ${eatTimestamp}. Ref: ${refNumber}.`;
        } else {
          dynamicBody = `Invoice: ${itemsSummaryText}. Tot: KES ${grandTotalAmount}. ${eatTimestamp}. Ref: ${refNumber}.`;
        }

        messageText = `${commonHeader} ${dynamicBody} ${commonFooter}`;

        // 8. Insert or Reuse MsgOut Audit Record (with Msgno Deduplication & Retry Check)
        const msgLength = messageText.length;
        const calcMsgCount = reyanTechClient.calculateSmsCount(messageText);

        const [existingMsgRows] = await connection.execute(
          `SELECT RowID, MsgSent FROM MsgOut WHERE ccode = ? AND Msgno = ? LIMIT 1`,
          [ccode, msgOutRefNumber]
        );

        if (existingMsgRows.length > 0) {
          if (existingMsgRows[0].MsgSent === 1) {
            // Already sent successfully! Block duplicate send completely.
            console.warn(`[SMS Worker] 🛡️ Duplicate blocked: SMS for Msgno ${msgOutRefNumber} was already sent successfully.`);
            await connection.execute(
              `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              groupIDs
            );
            continue;
          } else {
            // Previously attempted (e.g. 0 balance or transient error). Reuse & update existing MsgOut row on top-up retry!
            msgOutId = existingMsgRows[0].RowID;
            await connection.execute(
              `UPDATE MsgOut SET MsgInfo = ?, Tdate = NOW(), MsgLength = ?, MsgCount = ?, MsgSent = 0 WHERE RowID = ?`,
              [messageText, msgLength, calcMsgCount, msgOutId]
            );
          }
        } else {
          const uniqueTempRef = `TEMP-${primaryTx.ID}-${Date.now()}`;
          const [msgOutInsert] = await connection.execute(
            `INSERT INTO MsgOut (Msgno, mcode, ccode, MobileNo, MsgInfo, Tdate, MsgLength, MsgCount, MsgCost, MsgSent, refno)
             VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, NULL, 0, ?)`,
            [msgOutRefNumber, memberno, ccode, recipientMobile, messageText, msgLength, calcMsgCount, uniqueTempRef]
          );

          msgOutId = msgOutInsert.insertId;
        }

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

        function extractErrorText(dataOrError) {
          if (!dataOrError) return '';
          if (typeof dataOrError === 'string') return dataOrError;
          if (typeof dataOrError === 'object') {
            return dataOrError.error || dataOrError.message || dataOrError.msg || dataOrError.reason || dataOrError.description || '';
          }
          return String(dataOrError);
        }

        function isLowCreditError(httpStatus, dataOrError) {
          if (httpStatus === 402) return true;

          // If HTTP status is 200 or 201 and we have a valid SMS ID or success response, it's NOT a low credit error
          if ((httpStatus === 200 || httpStatus === 201) && dataOrError && typeof dataOrError === 'object') {
            const hasSmsId = Boolean(dataOrError.sms_id || dataOrError.id || dataOrError.clientsmsid || dataOrError.provider_message_id);
            if (hasSmsId && !dataOrError.error && !dataOrError.message) {
              return false;
            }
          }

          const errText = extractErrorText(dataOrError);
          if (!errText) return false;
          return /\b402\b|low\s*credit|insufficient\s*(?:balance|credit|unit)|zero\s*balance|no\s*credit|credit\s*units/i.test(errText);
        }

        function isTransientError(httpStatus, dataOrError) {
          if (httpStatus >= 500 || httpStatus === 429 || httpStatus === 402 || httpStatus === 403 || httpStatus === 409) {
            return true;
          }
          const errText = extractErrorText(dataOrError);
          const wafBlock = /Security Check|cPGuard|Verify you are human|Firewall Block|WAF_FIREWALL_BLOCK/i.test(errText);
          const lowCredit = isLowCreditError(httpStatus, dataOrError);
          return wafBlock || lowCredit;
        }

        if (result.success) {
          const httpStatus = result.httpStatus;
          const respData = result.data;
          const smsId = respData && (respData.sms_id || respData.id || respData.clientsmsid || respData.provider_message_id) ? String(respData.sms_id || respData.id || respData.clientsmsid || respData.provider_message_id) : 'SUCCESS';

          const finalMsgCount = reyanTechClient.extractSmsCount(respData, calcMsgCount);
          const finalMsgCost = reyanTechClient.extractSmsCost(respData); // Returns null if API does not provide cost

          const lowCredit = isLowCreditError(httpStatus, respData);
          const isTransient = isTransientError(httpStatus, respData);
          const targetStatus = isTransient ? 0 : 3;
          const msgSentStatus = isTransient ? 0 : 3;

          if (lowCredit || httpStatus === 402) {
            const exactReason = reyanTechClient.formatApiError(httpStatus, respData || 'Insufficient balance / Low credit');
            setSocietyCooldown(ccode, 15 * 60 * 1000, exactReason, 'LOW_CREDIT');
            await connection.execute(
              `UPDATE MsgConfig SET MsgBalance = 0 WHERE ccode = ?`,
              [ccode]
            );
          }

          if (httpStatus === 201 || (httpStatus === 200 && !lowCredit)) {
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
            console.warn(`[SMS Worker] ReyanTech returned HTTP ${httpStatus} for Group Ref ${refNumber}. ${isTransient ? 'Transient error/Low credit - re-queuing for retry (sms_status = 0)' : 'Permanent error - marking sms_status = 3'}`);

            await connection.execute(
              `UPDATE MsgOut SET MsgSent = ?, ApiResposne = ?, SmsId = ? WHERE RowID = ?`,
              [msgSentStatus, JSON.stringify(respData), smsId, msgOutId]
            );

            await connection.execute(
              `UPDATE transactions SET sms_status = ? WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              [targetStatus, ...groupIDs]
            );
          }
        } else {
          const httpStatus = result.httpStatus || 500;
          const errData = result.error;
          const errStr = typeof errData === 'string' ? errData : JSON.stringify(errData || '');
          const lowCredit = isLowCreditError(httpStatus, errData);
          const isWaf = httpStatus === 403 || reyanTechClient.isWafBlockHtml(errStr);
          const isAlreadyDelivered409 = httpStatus === 409 && /already\s*(?:have\s*been\s*)?(?:delivered|sent|processed|used)|reference\s*has\s*already\s*been\s*used|still\s*being\s*processed/i.test(errStr);
          const isTransient = isTransientError(httpStatus, errData);
          const targetStatus = isTransient ? 0 : 3;
          const msgSentStatus = isTransient ? 0 : 3;
          const exactReason = reyanTechClient.formatApiError(httpStatus, result.error || 'Send SMS Failed');

          if (isAlreadyDelivered409) {
            console.log(`[SMS Worker] Group Ref ${refNumber} (${groupIDs.length} items) SMS reference was already processed by ReyanTech gateway (Ref: ${uniqueRef}). Marking as successfully sent (sms_status = 1).`);

            await connection.execute(
              `UPDATE MsgOut SET MsgSent = 1, ApiResposne = ? WHERE RowID = ?`,
              [`HTTP 409 (Already Processed): ${errStr}`, msgOutId]
            );

            await connection.execute(
              `UPDATE transactions SET sms_status = 1 WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              groupIDs
            );
          } else {
            if (lowCredit || httpStatus === 402) {
              setSocietyCooldown(ccode, 15 * 60 * 1000, exactReason, 'LOW_CREDIT');
              await connection.execute(
                `UPDATE MsgConfig SET MsgBalance = 0 WHERE ccode = ?`,
                [ccode]
              );
            } else if (isWaf) {
              setSocietyCooldown(ccode, 10 * 60 * 1000, exactReason, 'WAF');
              console.warn(`[SMS Worker] cPGuard WAF Firewall block detected for ccode '${ccode}' (${exactReason}). Pausing queue for 10 minutes to allow firewall block to expire.`);
            } else if (httpStatus !== 409 && httpStatus !== 422) {
              setSocietyCooldown(ccode, 5 * 60 * 1000, exactReason, 'API_ERROR');
              console.warn(`[SMS Worker] API Error detected for ccode '${ccode}' (${exactReason}). Pausing queue for 5 minutes.`);
            }

            console.error(`[SMS Worker] Failed Group Ref ${refNumber} (${exactReason}):`, result.error);
            await connection.execute(
              `UPDATE MsgOut SET MsgSent = ?, ApiResposne = ?, SmsId = ? WHERE RowID = ?`,
              [msgSentStatus, `HTTP ${httpStatus}: ${errStr}`, null, msgOutId]
            );

            await connection.execute(
              `UPDATE transactions SET sms_status = ? WHERE ID IN (${groupIDs.map(() => '?').join(',')})`,
              [targetStatus, ...groupIDs]
            );
          }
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

  // If we processed a full batch, drain immediately with a safe 2-second throttle to respect WAF rate limits
  if (hasMorePending) {
    setTimeout(processTransactionsQueue, 2000);
  }
}

console.log(`[SMS Worker] Background Transactions Worker started (Interval: ${INTERVAL_MS}ms, Batch Size: ${BATCH_SIZE})`);
setInterval(processTransactionsQueue, INTERVAL_MS);
processTransactionsQueue();
