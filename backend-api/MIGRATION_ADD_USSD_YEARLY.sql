-- MIGRATION: Add show_yearly_ussd column to psettings table
-- Controls whether the "Current Year" option appears on the USSD menu
-- 1 = Show "Current Year" on menu, 0 = Hide (default)

ALTER TABLE psettings ADD COLUMN IF NOT EXISTS show_yearly_ussd TINYINT(1) DEFAULT 0;

-- Example: Enable the Current Year option for a specific company (e.g. 'D001')
-- UPDATE psettings SET show_yearly_ussd = 1 WHERE cno = 'D001';
