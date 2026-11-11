-- ============================================================================
-- Complete Database Performance & Locking Fix Migration
-- Target Database: rt_scale (MySQL / MariaDB)
--
-- FIXES:
-- 1. Converts 'transactions' and core tables from MyISAM (Table Locks) to InnoDB (Row Locks)
--    so INSERTs and SELECTs never block each other again.
-- 2. Adds indexes for transrefno and Uploadrefno (Fixes 46-second UNION queries).
-- 3. Adds composite indexes for fast sync, queue processing, and cumulative calculations.
-- ============================================================================

-- STEP 1: Convert tables from MyISAM (Table-Level Lock) to InnoDB (Row-Level Lock)
ALTER TABLE transactions ENGINE=InnoDB;
ALTER TABLE cm_members ENGINE=InnoDB;
ALTER TABLE psettings ENGINE=InnoDB;
ALTER TABLE fm_items ENGINE=InnoDB;
ALTER TABLE fm_tanks ENGINE=InnoDB;

-- STEP 2: Critical Transaction Reference Indexes (Fixes 46s lookup delays)
ALTER TABLE transactions ADD INDEX idx_transrefno (transrefno);
ALTER TABLE transactions ADD INDEX idx_uploadrefno (Uploadrefno);

-- STEP 3: SMS Gateway Queue & Batch Locking Indexes
ALTER TABLE transactions ADD INDEX idx_sms_queue (sms_status, ID);
ALTER TABLE transactions ADD INDEX idx_uploadref_batch (ccode, memberno, Uploadrefno, sms_status);
ALTER TABLE transactions ADD INDEX idx_transref_batch (ccode, memberno, transrefno, sms_status);

-- STEP 4: High-Speed Cumulative & Date Range Indexes
ALTER TABLE transactions ADD INDEX idx_cum_total (ccode, memberno, Transtype, transdate, weight);
ALTER TABLE transactions ADD INDEX idx_ccode_date (ccode, transdate);

-- STEP 5: Reference Table Indexes
ALTER TABLE cm_members ADD INDEX idx_member_lookup (ccode, mcode);
ALTER TABLE psettings ADD INDEX idx_cno_lookup (cno);
ALTER TABLE fm_tanks ADD INDEX idx_tanks_lookup (ccode, tcode);
ALTER TABLE fm_items ADD INDEX idx_items_lookup (ccode, icode);
