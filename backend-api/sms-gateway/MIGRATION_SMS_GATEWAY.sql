-- ============================================================================
-- Independent ReyanTech SMS Gateway - Database Migration
-- Target Database: rt_scale (MySQL)
-- ============================================================================

-- 1. Create MsgConfig table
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

-- Add sendPsms, sendDsms, MsgBalance columns if MsgConfig table already exists without them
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

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgConfig' AND COLUMN_NAME = 'MsgBalance'
  ) THEN
    ALTER TABLE MsgConfig ADD COLUMN MsgBalance INT DEFAULT 0 COMMENT 'Fetched dynamically from ReyanTech API';
  END IF;
END //
DELIMITER ;
CALL AddMsgConfigColumns();
DROP PROCEDURE IF EXISTS AddMsgConfigColumns;

-- 2. Create MsgOut table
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
  MsgCost DECIMAL(10,2) DEFAULT NULL,
  ApiResposne TEXT DEFAULT NULL,
  SmsId VARCHAR(100) DEFAULT NULL,
  MsgSent TINYINT DEFAULT 0 COMMENT '0=Pending, 1=Success, 2=Invalid Member/Phone, 3=API Error, 4=Society Unregistered/Inactive/Disabled',
  refno VARCHAR(120) DEFAULT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_msgsent (MsgSent),
  KEY idx_ccode_mcode (ccode, mcode),
  KEY idx_refno (refno)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Add MsgCost, MsgCount, MsgLength, ApiResposne, SmsId, refno columns if MsgOut exists without them
DROP PROCEDURE IF EXISTS AddMsgOutColumns;
DELIMITER //
CREATE PROCEDURE AddMsgOutColumns()
BEGIN
  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'MsgLength'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN MsgLength INT DEFAULT 0 AFTER Tdate;
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'MsgCount'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN MsgCount INT DEFAULT 1 AFTER MsgLength;
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'MsgCost'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN MsgCost DECIMAL(10,2) DEFAULT NULL AFTER MsgCount;
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'ApiResposne'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN ApiResposne TEXT DEFAULT NULL AFTER MsgCost;
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'SmsId'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN SmsId VARCHAR(100) DEFAULT NULL AFTER ApiResposne;
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND COLUMN_NAME = 'refno'
  ) THEN
    ALTER TABLE MsgOut ADD COLUMN refno VARCHAR(120) DEFAULT NULL, ADD UNIQUE INDEX idx_refno (refno);
  END IF;

  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'MsgOut' AND INDEX_NAME = 'idx_ccode_msgno'
  ) THEN
    ALTER TABLE MsgOut ADD UNIQUE INDEX idx_ccode_msgno (ccode, Msgno);
  END IF;
END //
DELIMITER ;
CALL AddMsgOutColumns();
DROP PROCEDURE IF EXISTS AddMsgOutColumns;

-- 3. Add sms_status column to transactions table if missing
DROP PROCEDURE IF EXISTS AddTransactionsSmsStatus;
DELIMITER //
CREATE PROCEDURE AddTransactionsSmsStatus()
BEGIN
  IF NOT EXISTS (
    SELECT * FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'sms_status'
  ) THEN
    ALTER TABLE transactions ADD COLUMN sms_status TINYINT DEFAULT 0 AFTER payment_status;
  END IF;
END //
DELIMITER ;
CALL AddTransactionsSmsStatus();
DROP PROCEDURE IF EXISTS AddTransactionsSmsStatus;
