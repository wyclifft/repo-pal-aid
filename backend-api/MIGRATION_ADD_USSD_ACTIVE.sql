-- MIGRATION: Add ussd_active column to psettings table
-- Controls whether USSD statement service is active per company (cno/ccode)
-- 1 = USSD active for this company, 0 = USSD disabled (default)

ALTER TABLE psettings ADD COLUMN IF NOT EXISTS ussd_active TINYINT(1) DEFAULT 0;

-- Example: Enable USSD service for a specific company (e.g. 'D001')
-- UPDATE psettings SET ussd_active = 1 WHERE cno = 'D001';
