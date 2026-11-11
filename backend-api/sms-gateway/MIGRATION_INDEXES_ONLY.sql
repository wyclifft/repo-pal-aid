-- ============================================================================
-- Safe / Minimal Index-Only Migration (No Engine Conversion)
-- Target Database: rt_scale (MySQL / MariaDB)
--
-- This script ONLY adds missing search indexes on transactions and reference tables.
-- It keeps your existing MyISAM table engine completely unchanged.
-- ============================================================================

-- 1. Fix the 46-second UNION query (transrefno & Uploadrefno)
ALTER TABLE transactions ADD INDEX idx_transrefno (transrefno);
ALTER TABLE transactions ADD INDEX idx_uploadrefno (Uploadrefno);

-- 2. SMS Gateway Queue & Lock Index
ALTER TABLE transactions ADD INDEX idx_sms_queue (sms_status, ID);

-- 3. Fast Cumulative Calculation Index
ALTER TABLE transactions ADD INDEX idx_cum_total (ccode, memberno, Transtype, transdate, weight);
