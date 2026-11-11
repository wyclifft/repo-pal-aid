-- MIGRATION: Convert core tables to utf8mb4_unicode_ci for 4-byte UTF-8 character (emoji) support
-- Resolves ER_TRUNCATED_WRONG_VALUE_FOR_FIELD (errno 1366: "Incorrect string value: '\xF0\x9F\x92\x95'")

ALTER TABLE transactions CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE cm_members CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE devSettings CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE approved_devices CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE fm_items CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE psettings CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
