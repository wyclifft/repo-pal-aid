-- Migration: Add c_route column to transactions table
-- This column stores the member's registered route (from cm_members.route) separately from the collection route.

ALTER TABLE transactions
ADD COLUMN IF NOT EXISTS c_route VARCHAR(50) DEFAULT NULL;
