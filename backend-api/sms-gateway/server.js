/**
 * Independent ReyanTech SMS Gateway Express Server
 */
const express = require('express');
require('dotenv').config();
const pool = require('./db');
const reyanTechClient = require('./reyanTechClient');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;

// Health Check Endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'sms-gateway',
    timestamp: new Date().toISOString()
  });
});

// Balance Check & Sync Endpoint (Supports both GET and POST with ccode or custom credentials)
app.all('/api/sms/balance', async (req, res) => {
  try {
    const params = req.method === 'POST' ? req.body : req.query;
    const ccode = params.ccode ? String(params.ccode).trim() : null;

    if (ccode) {
      let senderId = params.sender_id || process.env.REYANTECH_DEFAULT_SENDER_ID || 'CHURE DAIRY';
      let apiKey = params.ApiKey || process.env.REYANTECH_API_KEY || '';
      let clientId = params.ClientID || process.env.REYANTECH_CLIENT_ID || '';
      let token = params.token || process.env.REYANTECH_API_TOKEN || '';

      const [configs] = await pool.execute(
        `SELECT * FROM MsgConfig WHERE ccode = ? LIMIT 1`,
        [ccode]
      );
      if (configs.length > 0) {
        const cfg = configs[0];
        if (cfg.sender_id) senderId = cfg.sender_id;
        if (cfg.ApiKey) apiKey = cfg.ApiKey;
        if (cfg.ClientID) clientId = cfg.ClientID;
        if (cfg.token) token = cfg.token;
      }

      const result = await reyanTechClient.getBalance({
        sender_id: senderId,
        ApiKey: apiKey,
        ClientID: clientId,
        token: token
      });

      if (result.success) {
        const liveBalance = reyanTechClient.extractNumericBalance(result.data);
        await pool.execute(
          `UPDATE MsgConfig SET MsgBalance = ? WHERE ccode = ?`,
          [liveBalance, ccode]
        );
        return res.json({
          success: true,
          ccode: ccode,
          balance: liveBalance,
          balance_data: result.data
        });
      } else {
        return res.status(result.httpStatus || 500).json({
          success: false,
          error: typeof result.error === 'string' ? result.error : JSON.stringify(result.error)
        });
      }
    } else {
      // Sync balance for all societies in MsgConfig
      const [allConfigs] = await pool.execute(`SELECT * FROM MsgConfig`);
      const results = [];

      for (const cfg of allConfigs) {
        try {
          const resBal = await reyanTechClient.getBalance({
            sender_id: cfg.sender_id || process.env.REYANTECH_DEFAULT_SENDER_ID,
            ApiKey: cfg.ApiKey || process.env.REYANTECH_API_KEY,
            ClientID: cfg.ClientID || process.env.REYANTECH_CLIENT_ID,
            token: cfg.token || process.env.REYANTECH_API_TOKEN
          });

          if (resBal.success) {
            const liveBalance = reyanTechClient.extractNumericBalance(resBal.data);
            await pool.execute(
              `UPDATE MsgConfig SET MsgBalance = ? WHERE ccode = ?`,
              [liveBalance, cfg.ccode]
            );
            results.push({ ccode: cfg.ccode, success: true, balance: liveBalance });
          } else {
            results.push({ ccode: cfg.ccode, success: false, error: resBal.error });
          }
        } catch (err) {
          results.push({ ccode: cfg.ccode, success: false, error: err.message });
        }
      }

      return res.json({
        success: true,
        message: 'Synced balance for all societies in MsgConfig',
        results
      });
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// GET MsgConfig Endpoint
app.get('/api/sms/config', async (req, res) => {
  try {
    const ccode = req.query.ccode;
    let query = `SELECT RowID, ccode, sender_id, ApiKey, ClientID, sendPsms, sendDsms, MsgBalance, Active, created_at, updated_at FROM MsgConfig`;
    const queryParams = [];

    if (ccode) {
      query += ` WHERE ccode = ?`;
      queryParams.push(ccode);
    }

    const [rows] = await pool.execute(query, queryParams);
    res.json({ success: true, count: rows.length, configs: rows });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST/Update MsgConfig Endpoint (Supports sendPsms, sendDsms, credentials & dynamic MsgBalance fetching)
app.post('/api/sms/config', async (req, res) => {
  try {
    const { ccode, sender_id, ApiKey, ClientID, token, sendPsms, sendDsms, Active } = req.body;

    if (!ccode) {
      return res.status(400).json({ success: false, error: 'ccode is required' });
    }

    const psmsVal = sendPsms !== undefined && sendPsms !== null ? (parseInt(sendPsms, 10) === 0 ? 0 : 1) : 1;
    const dsmsVal = sendDsms !== undefined && sendDsms !== null ? (parseInt(sendDsms, 10) === 0 ? 0 : 1) : 1;
    const activeVal = Active !== undefined && Active !== null ? (parseInt(Active, 10) === 0 ? 0 : 1) : 1;

    // Fetch live balance dynamically from ReyanTech API (not hardcoded)
    let liveBalance = 0;
    try {
      const balRes = await reyanTechClient.getBalance({
        sender_id: sender_id || process.env.REYANTECH_DEFAULT_SENDER_ID,
        ApiKey: ApiKey || process.env.REYANTECH_API_KEY,
        ClientID: ClientID || process.env.REYANTECH_CLIENT_ID,
        token: token || process.env.REYANTECH_API_TOKEN
      });
      if (balRes.success) {
        liveBalance = reyanTechClient.extractNumericBalance(balRes.data);
      }
    } catch (e) {
      console.warn(`[SMS Gateway Server] Balance sync warning for '${ccode}':`, e.message);
    }

    await pool.execute(
      `INSERT INTO MsgConfig (ccode, sender_id, ApiKey, ClientID, token, sendPsms, sendDsms, MsgBalance, Active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         sender_id = COALESCE(VALUES(sender_id), sender_id),
         ApiKey = COALESCE(VALUES(ApiKey), ApiKey),
         ClientID = COALESCE(VALUES(ClientID), ClientID),
         token = COALESCE(VALUES(token), token),
         sendPsms = VALUES(sendPsms),
         sendDsms = VALUES(sendDsms),
         MsgBalance = VALUES(MsgBalance),
         Active = VALUES(Active)`,
      [ccode, sender_id || null, ApiKey || null, ClientID || null, token || null, psmsVal, dsmsVal, liveBalance, activeVal]
    );

    res.json({
      success: true,
      message: `MsgConfig updated successfully for '${ccode}'`,
      ccode,
      sendPsms: psmsVal,
      sendDsms: dsmsVal,
      MsgBalance: liveBalance,
      Active: activeVal
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Send Single SMS Direct Endpoint
app.post('/api/sms/send', async (req, res) => {
  try {
    const { ccode, mcode, mobile, message } = req.body;

    if (!ccode || !mcode || !message) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: ccode, mcode, message'
      });
    }

    const connection = await pool.getConnection();
    try {
      const msgLength = message.length;
      const calcMsgCount = reyanTechClient.calculateSmsCount(message);

      // Insert into MsgOut queue with temporary refno (MsgCost set to NULL)
      const [insertResult] = await connection.execute(
        `INSERT INTO MsgOut (Msgno, mcode, ccode, MobileNo, MsgInfo, Tdate, MsgLength, MsgCount, MsgCost, MsgSent, refno)
         VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, NULL, 0, ?)`,
        ['MANUAL', mcode, ccode, mobile || '', message, msgLength, calcMsgCount, 'TEMP']
      );

      const rowId = insertResult.insertId;
      const refno = reyanTechClient.generateReference(ccode, rowId);

      await connection.execute(
        `UPDATE MsgOut SET refno = ? WHERE RowID = ?`,
        [refno, rowId]
      );

      res.json({
        success: true,
        message: 'SMS queued successfully',
        row_id: rowId,
        refno
      });
    } finally {
      connection.release();
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

const server = app.listen(PORT, () => {
  console.log(`[SMS Gateway Server] Running independently on port ${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[SMS Gateway Server] Port ${PORT} is already in use by another process!`);
  } else {
    console.error('[SMS Gateway Server] Fatal server error:', err);
  }
});
