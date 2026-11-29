-- Migration: Add UploadBatchTotal column to transactions table
-- Purpose: Track batch completion total for offline/online sync batches
-- Date: 2025-02-27

-- 1. Add UploadBatchTotal column safely
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS UploadBatchTotal INT UNSIGNED NULL;

-- 2. Add composite index for batch and tenant lookups
-- (Safe to run; if index already exists in some environments, can be run individually)
ALTER TABLE transactions ADD INDEX idx_trans_composite_batch (ccode, memberno, Uploadrefno);
