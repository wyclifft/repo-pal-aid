#!/bin/bash
# ==============================================================================
# Master Bootstrap Script for Independent ReyanTech SMS Gateway
# Run this on your VPS root terminal to create all files and deploy instantly.
# ==============================================================================

set -e

TARGET_DIR="/var/www/sync-service/backend-api/sms-gateway"

echo "=================================================="
echo "Creating SMS Gateway Directory at $TARGET_DIR..."
echo "=================================================="
mkdir -p "$TARGET_DIR/logs"
cd "$TARGET_DIR"

echo "Writing package.json..."
cat << 'EOF' > package.json
{
  "name": "reyantech-sms-gateway",
  "version": "1.0.0",
  "description": "Independent ReyanTech SMS Gateway for DeliCoop101",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "worker": "node worker.js"
  },
  "keywords": [
    "sms",
    "reyantech",
    "delicoop101",
    "gateway"
  ],
  "author": "Madda Systems",
  "license": "ISC",
  "dependencies": {
    "axios": "^1.6.8",
    "dotenv": "^16.4.5",
    "express": "^4.19.2",
    "mysql2": "^3.9.2",
    "winston": "^3.12.0"
  },
  "engines": {
    "node": ">=18.0.0"
  }
}
EOF

echo "Writing db.js..."
cat << 'EOF' > db.js
const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: parseInt(process.env.MYSQL_PORT || '3306', 10),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || 'mirage',
  database: process.env.MYSQL_DATABASE || 'rt_scale',
  waitForConnections: true,
  connectionLimit: parseInt(process.env.MYSQL_CONNECTION_LIMIT || '15', 10),
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
});

async function testConnection() {
  try {
    const connection = await pool.getConnection();
    console.log('[SMS Gateway DB] MySQL connection pool established successfully.');
    connection.release();
  } catch (error) {
    console.error('[SMS Gateway DB] Failed to establish MySQL connection pool:', error.message);
  }
}

testConnection();

module.exports = pool;
EOF

echo "Writing reyanTechClient.js..."
cat << 'EOF' > reyanTechClient.js
const axios = require('axios');
require('dotenv').config();

class ReyanTechClient {
  constructor() {
    this.apiUrl = process.env.REYANTECH_API_URL || 'https://reyantech.co.ke/api/send-sms.php';
    this.balanceUrl = process.env.REYANTECH_BALANCE_URL || 'https://reyantech.co.ke/api/get-balance.php';
    this.defaultToken = process.env.REYANTECH_API_TOKEN || '';
    this.defaultApiKey = process.env.REYANTECH_API_KEY || '';
    this.defaultClientId = process.env.REYANTECH_CLIENT_ID || '';
    this.defaultSenderId = process.env.REYANTECH_DEFAULT_SENDER_ID || 'CHURE DAIRY';
  }

  generateReference(ccode, rowId) {
    const sanitizedCcode = (ccode || 'GEN').trim().toUpperCase();
    const paddedId = String(rowId || Date.now()).padStart(5, '0');
    return `${sanitizedCcode}${paddedId}`.substring(0, 120);
  }

  extractNumericBalance(responseData) {
    if (responseData === null || responseData === undefined) return 0;
    if (typeof responseData === 'number') return Math.floor(responseData);
    if (typeof responseData === 'string') {
      try {
        const parsed = JSON.parse(responseData);
        return this.extractNumericBalance(parsed);
      } catch (e) {
        const directParsed = parseFloat(responseData);
        if (!isNaN(directParsed)) return Math.floor(directParsed);
        const match = responseData.match(/(?:balance|credit|credits|units|available|sms|count)\s*[:=]?\s*([0-9]+\.[0-9]+|[0-9]+)/i);
        if (match && match[1]) {
          const matchedNum = parseFloat(match[1]);
          if (!isNaN(matchedNum)) return Math.floor(matchedNum);
        }
        const numMatch = responseData.match(/([0-9]+\.[0-9]+|[0-9]+)/);
        if (numMatch && numMatch[1]) {
          const fallbackNum = parseFloat(numMatch[1]);
          if (!isNaN(fallbackNum)) return Math.floor(fallbackNum);
        }
      }
    }
    if (typeof responseData === 'object') {
      const val = responseData.balance ?? responseData.credit ?? responseData.credits ?? responseData.sms_balance ?? responseData.available ?? responseData.units ?? responseData.sms ?? responseData.count ?? responseData.balance_units ?? (responseData.data ? (responseData.data.balance ?? responseData.data.credit ?? responseData.data.credits ?? responseData.data.sms_balance ?? responseData.data.available ?? responseData.data.units ?? responseData.data.sms) : (responseData.result ? (responseData.result.balance ?? responseData.result.credit ?? responseData.result.credits) : null));
      if (val !== null && val !== undefined) {
        const parsed = parseFloat(val);
        return isNaN(parsed) ? 0 : Math.floor(parsed);
      }
      for (const v of Object.values(responseData)) {
        if (typeof v === 'number') return Math.floor(v);
        if (typeof v === 'string') {
          const p = parseFloat(v);
          if (!isNaN(p)) return Math.floor(p);
        }
      }
    }
    return 0;
  }

  formatApiError(httpStatus, errorData) {
    const codeStr = httpStatus ? `HTTP ${httpStatus}` : 'API Error';
    if (!errorData) return `${codeStr} - Unknown Error`;

    let messageStr = '';
    if (typeof errorData === 'object') {
      messageStr = errorData.error || errorData.message || errorData.msg || errorData.reason || errorData.description || JSON.stringify(errorData);
    } else if (typeof errorData === 'string') {
      messageStr = errorData;
    } else {
      messageStr = String(errorData);
    }

    if (typeof messageStr === 'string' && messageStr.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(messageStr);
        messageStr = parsed.error || parsed.message || parsed.msg || parsed.reason || parsed.description || messageStr;
      } catch (e) {}
    }

    if (typeof messageStr === 'string' && (messageStr.includes('<html') || messageStr.includes('<head') || messageStr.includes('<body') || messageStr.includes('<!DOCTYPE'))) {
      if (this.isWafBlockHtml(messageStr)) {
        messageStr = 'WAF Firewall Block (cPGuard Captcha Security Check)';
      } else {
        const titleMatch = messageStr.match(/<title[^>]*>(.*?)<\/title>/i) || messageStr.match(/<h1[^>]*>(.*?)<\/h1>/i);
        if (titleMatch && titleMatch[1]) {
          messageStr = titleMatch[1].replace(/<[^>]+>/g, '').trim();
        } else {
          messageStr = messageStr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }

    if (typeof messageStr === 'string' && messageStr.length > 120) {
      messageStr = messageStr.substring(0, 117) + '...';
    }

    return `${codeStr} - ${messageStr}`;
  }

  calculateSmsCount(text) {
    if (!text) return 0;
    const len = text.length;
    const isUnicode = /[^\u0000-\u007F\u20AC]/.test(text);
    if (isUnicode) {
      return len <= 70 ? 1 : Math.ceil(len / 67);
    }
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }

  extractSmsCost(responseData) {
    if (responseData && typeof responseData === 'object') {
      const costVal = responseData.cost ?? responseData.sms_cost ?? responseData.charge ?? responseData.credits_deducted ?? responseData.total_cost ?? responseData.amount ?? responseData.price ?? (responseData.data ? (responseData.data.cost ?? responseData.data.sms_cost ?? responseData.data.charge ?? responseData.data.total_cost ?? responseData.data.amount ?? responseData.data.price) : null);
      if (costVal !== null && costVal !== undefined) {
        const parsed = parseFloat(costVal);
        if (!isNaN(parsed) && parsed >= 0) {
          return parseFloat(parsed.toFixed(2));
        }
      }
    }
    return null;
  }

  extractSmsCount(responseData, fallbackMsgCount = 1) {
    if (responseData && typeof responseData === 'object') {
      const countVal = responseData.sms_count ?? responseData.pages ?? responseData.count ?? responseData.parts ?? responseData.segments ?? (responseData.data ? (responseData.data.sms_count ?? responseData.data.pages ?? responseData.data.count ?? responseData.data.parts ?? responseData.data.segments) : null);
      if (countVal !== null && countVal !== undefined) {
        const parsed = parseInt(countVal, 10);
        if (!isNaN(parsed) && parsed > 0) {
          return parsed;
        }
      }
    }
    return fallbackMsgCount;
  }

  getStandardHeaders(token) {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Content-Type': 'application/json'
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  isWafBlockHtml(data) {
    if (typeof data === 'string') {
      return /Security Check|cPGuard|Verify you are human|Firewall Block|altcha/i.test(data);
    }
    return false;
  }

  async sendSms({ sender_id, reference, mobile, message, ApiKey, ClientID, token }) {
    const payload = {
      sender_id: sender_id || this.defaultSenderId,
      reference: reference,
      mobile: mobile,
      message: message,
      ApiKey: ApiKey || this.defaultApiKey,
      ClientID: ClientID || this.defaultClientId
    };

    const headers = this.getStandardHeaders(token || this.defaultToken);

    try {
      const response = await axios.post(this.apiUrl, payload, {
        headers,
        timeout: 15000
      });

      if (this.isWafBlockHtml(response.data)) {
        return {
          success: false,
          httpStatus: 403,
          error: 'WAF_FIREWALL_BLOCK: cPGuard Security Check Required.'
        };
      }

      return { success: true, httpStatus: response.status, data: response.data };
    } catch (error) {
      const httpStatus = error.response ? error.response.status : 500;
      let errorData = error.response ? error.response.data : error.message;
      if (typeof errorData !== 'string') errorData = JSON.stringify(errorData);
      return { success: false, httpStatus, error: errorData };
    }
  }

  async getBalance({ sender_id, ApiKey, ClientID, token }) {
    const payload = {
      sender_id: sender_id || this.defaultSenderId,
      ApiKey: ApiKey || this.defaultApiKey,
      ClientID: ClientID || this.defaultClientId
    };

    const headers = this.getStandardHeaders(token || this.defaultToken);

    try {
      const response = await axios.post(this.balanceUrl, payload, {
        headers,
        timeout: 10000
      });

      if (this.isWafBlockHtml(response.data)) {
        return {
          success: false,
          httpStatus: 403,
          error: 'WAF_FIREWALL_BLOCK: cPGuard Security Check Required.'
        };
      }

      return { success: true, httpStatus: response.status, data: response.data };
    } catch (error) {
      const httpStatus = error.response ? error.response.status : 500;
      let errorData = error.response ? error.response.data : error.message;
      if (typeof errorData !== 'string') errorData = JSON.stringify(errorData);
      return { success: false, httpStatus, error: errorData };
    }
  }
}

module.exports = new ReyanTechClient();
EOF

echo "Writing MIGRATION_SMS_GATEWAY.sql..."
cat << 'EOF' > MIGRATION_SMS_GATEWAY.sql
CREATE TABLE IF NOT EXISTS MsgConfig (
  RowID INT AUTO_INCREMENT PRIMARY KEY,
  ccode VARCHAR(50) NOT NULL UNIQUE,
  sender_id VARCHAR(100),
  ApiKey VARCHAR(255) DEFAULT NULL,
  ClientID VARCHAR(100) DEFAULT NULL,
  token TEXT DEFAULT NULL,
  sendPsms TINYINT DEFAULT 1 COMMENT '1=Enabled, 0=Disabled for Producer SMS (transtype 1)',
  sendDsms TINYINT DEFAULT 1 COMMENT '1=Enabled, 0=Disabled for Non-Producer/Deduction SMS (transtypes 2, 5, 6)',
  MsgBalance INT DEFAULT 0 COMMENT 'Fetched dynamically from ReyanTech API',
  Active TINYINT DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DROP PROCEDURE IF EXISTS AddMsgConfigColumns;
DELIMITER //
CREATE PROCEDURE AddMsgConfigColumns()
BEGIN
  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgConfig' AND COLUMN_NAME = 'sendPsms'
  ) THEN
    ALTER TABLE MsgConfig ADD COLUMN sendPsms TINYINT DEFAULT 1 COMMENT '1=Enabled, 0=Disabled for Producer SMS (transtype 1)';
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgConfig' AND COLUMN_NAME = 'sendDsms'
  ) THEN
    ALTER TABLE MsgConfig ADD COLUMN sendDsms TINYINT DEFAULT 1 COMMENT '1=Enabled, 0=Disabled for Non-Producer/Deduction SMS (transtypes 2, 5, 6)';
  END IF;
END //
DELIMITER ;
CALL AddMsgConfigColumns();
DROP PROCEDURE IF EXISTS AddMsgConfigColumns;

CREATE TABLE IF NOT EXISTS MsgOut (
  RowID INT AUTO_INCREMENT PRIMARY KEY,
  Msgno VARCHAR(50),
  mcode VARCHAR(50) NOT NULL,
  ccode VARCHAR(50) NOT NULL,
  MobileNo VARCHAR(20) NOT NULL,
  MsgInfo TEXT NOT NULL,
  Tdate DATETIME DEFAULT CURRENT_TIMESTAMP,
  MsgLength INT DEFAULT 0,
  MsgCount INT DEFAULT 1,
  MsgCost DECIMAL(10,2),
  ApiResposne TEXT DEFAULT NULL,
  SmsId VARCHAR(100) DEFAULT NULL,
  MsgSent TINYINT DEFAULT 0,
  refno VARCHAR(120) DEFAULT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_msgsent (MsgSent),
  KEY idx_ccode_mcode (ccode, mcode),
  KEY idx_refno (refno)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE transactions
ADD COLUMN sms_status TINYINT DEFAULT 0 AFTER payment_status;
EOF

echo "Installing npm packages..."
npm install --production

echo "Running MySQL migration..."
mysql -u root -p rt_scale < MIGRATION_SMS_GATEWAY.sql || echo "Migration run skipped or failed - please run manually if needed."

echo "Starting PM2 processes..."
pm2 delete sms-gateway sms-worker 2>/dev/null || true
pm2 start ecosystem.config.js
pm2 save

echo "=================================================="
echo "🎉 SMS Gateway bootstrap & deployment completed!"
echo "=================================================="
