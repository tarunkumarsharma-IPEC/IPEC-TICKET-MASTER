-- Manage Users screen (Dec 2026): temporary-password expiry and a change log of account changes.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 user-admin.sql
-- Safe to run again: it only adds what is missing.

USE helpdesk;

-- When a temporary password stops working (NULL = the user has set their own password)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = 'helpdesk' AND TABLE_NAME = 'users' AND COLUMN_NAME = 'temp_expires_at');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE users ADD COLUMN temp_expires_at DATETIME(3) NULL AFTER must_change',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Every add / edit / password reset / disable / enable / unlock / delete done on the Manage Users screen.
-- User IDs are stored as text (not foreign keys) so the record stays after an account is deleted.
CREATE TABLE IF NOT EXISTS user_audit (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  at              DATETIME(3)  NOT NULL,
  actor_user_id   VARCHAR(50)  NOT NULL,              -- the admin who made the change
  action          VARCHAR(30)  NOT NULL,              -- add, import, edit, reset-password, disable, enable, unlock, delete
  target_user_id  VARCHAR(50)  NOT NULL,              -- the account it was done to
  details         VARCHAR(1000) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  KEY idx_at (at),
  KEY idx_target (target_user_id)
) ENGINE=InnoDB;

SELECT COLUMN_NAME FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'helpdesk' AND TABLE_NAME = 'users' AND COLUMN_NAME = 'temp_expires_at';
SHOW TABLES;
