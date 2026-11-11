-- Migration: Add company_analysis permission column to Users table
-- Default is 1 (true) so all existing users continue to see Company Analysis uninterrupted.
ALTER TABLE Users ADD COLUMN IF NOT EXISTS company_analysis TINYINT(1) DEFAULT 1;
