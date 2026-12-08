-- Helpdesk login (Dec 2026): users, login sessions and password-reset links.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 auth.sql
-- Passwords are never stored: only a salted scrypt hash. Session and reset tokens are stored as SHA-256 hashes.

USE helpdesk;

CREATE TABLE IF NOT EXISTS users (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id        VARCHAR(50)  NOT NULL,              -- what people type to log in (Employee ID)
  full_name      VARCHAR(200) NOT NULL,
  email          VARCHAR(200) NOT NULL DEFAULT '',   -- needed for "Forgot password"
  department     VARCHAR(200) NOT NULL DEFAULT '',
  role           ENUM('user','staff','admin') NOT NULL DEFAULT 'user',  -- staff: handles the tickets of the departments in user_departments
  password_hash  VARCHAR(255) NOT NULL,
  must_change    TINYINT(1)   NOT NULL DEFAULT 1,    -- 1 = must set a new password at next login
  temp_expires_at DATETIME(3) NULL,                  -- when the temporary password stops working (see user-admin.sql)
  is_active      TINYINT(1)   NOT NULL DEFAULT 1,
  failed_logins  INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until   DATETIME(3)  NULL,                  -- set after 5 wrong passwords in a row
  last_login_at  DATETIME(3)  NULL,
  created_at     DATETIME(3)  NOT NULL,
  updated_at     DATETIME(3)  NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_id (user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  CHAR(64)     NOT NULL,                 -- SHA-256 of the cookie value
  user_ref    INT UNSIGNED NOT NULL,
  created_at  DATETIME(3)  NOT NULL,
  expires_at  DATETIME(3)  NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_user (user_ref),
  KEY idx_expires (expires_at),
  CONSTRAINT fk_session_user FOREIGN KEY (user_ref) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  CHAR(64)     NOT NULL,                 -- SHA-256 of the emailed link's token
  user_ref    INT UNSIGNED NOT NULL,
  created_at  DATETIME(3)  NOT NULL,
  expires_at  DATETIME(3)  NOT NULL,                 -- 30 minutes after it was sent
  used_at     DATETIME(3)  NULL,
  PRIMARY KEY (token_hash),
  KEY idx_user (user_ref, created_at),
  CONSTRAINT fk_reset_user FOREIGN KEY (user_ref) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Change log of the Manage Users screen (same as in user-admin.sql)
CREATE TABLE IF NOT EXISTS user_audit (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  at              DATETIME(3)  NOT NULL,
  actor_user_id   VARCHAR(50)  NOT NULL,
  action          VARCHAR(30)  NOT NULL,
  target_user_id  VARCHAR(50)  NOT NULL,
  details         VARCHAR(1000) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  KEY idx_at (at),
  KEY idx_target (target_user_id)
) ENGINE=InnoDB;

-- Sign-up requests from the login page (same as in signup.sql)
CREATE TABLE IF NOT EXISTS signup_requests (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         VARCHAR(50)  NOT NULL,
  full_name       VARCHAR(200) NOT NULL,
  email           VARCHAR(200) NOT NULL,
  department      VARCHAR(200) NOT NULL DEFAULT '',
  password_hash   VARCHAR(255) NOT NULL,
  status          ENUM('unverified','pending','approved','rejected') NOT NULL DEFAULT 'unverified',
  email_verified  TINYINT(1)   NOT NULL DEFAULT 0,
  code_hash       CHAR(64)     NULL,
  code_expires_at DATETIME(3)  NULL,
  code_attempts   INT UNSIGNED NOT NULL DEFAULT 0,
  codes_sent      INT UNSIGNED NOT NULL DEFAULT 0,
  last_code_at    DATETIME(3)  NULL,
  request_ip      VARCHAR(45)  NOT NULL DEFAULT '',
  created_at      DATETIME(3)  NOT NULL,
  updated_at      DATETIME(3)  NOT NULL,
  decided_at      DATETIME(3)  NULL,
  decided_by      VARCHAR(50)  NULL,
  reject_reason   VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_email (email),
  KEY idx_status (status, created_at),
  KEY idx_ip (request_ip, created_at)
) ENGINE=InnoDB;

-- Each ticket belongs to the account that raised it (added only if missing; see update-ticket-owner.sql)
SET @has_fk = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = 'helpdesk' AND CONSTRAINT_NAME = 'fk_ticket_user');
SET @sql = IF(@has_fk = 0,
  'ALTER TABLE tickets ADD CONSTRAINT fk_ticket_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Which departments each staff member handles (see staff.sql)
CREATE TABLE IF NOT EXISTS user_departments (
  user_ref  INT UNSIGNED NOT NULL,
  category  VARCHAR(40)  NOT NULL,
  PRIMARY KEY (user_ref, category),
  KEY idx_category (category),
  CONSTRAINT fk_userdept_user FOREIGN KEY (user_ref) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

SHOW TABLES;
