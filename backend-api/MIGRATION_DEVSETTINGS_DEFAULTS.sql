-- MIGRATION: Set DEFAULT '000' on devSettings table columns to prevent ER_NO_DEFAULT_FOR_FIELD (1364) errors
-- Run this query on your MySQL database (cPanel / Contabo):

ALTER TABLE devSettings ALTER COLUMN ccode SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN devcode SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN uniquedevcode SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN device SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN remotebaseurl SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN localbaseurl SET DEFAULT '000';
ALTER TABLE devSettings ALTER COLUMN userid SET DEFAULT '000';
