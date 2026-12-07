-- Self sign-up (Dec 2026): first-time users ask for an account from the login page.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 signup.sql
--
-- A request is NOT an account. It becomes a row in users only when it is approved
-- (or straight after the email check, when config.json "signup.requireApproval" is false).
--   status: unverified  -> waiting for the 6-digit code that was emailed
--           pending     -> email checked, waiting for an admin to approve
--           approved    -> account created (users row with the same user_id)
--           rejected    -> turned down by an admin
-- The password is stored only as a salted scrypt hash; the emailed code only as a SHA-256 hash.

USE helpdesk;

CREATE TABLE IF NOT EXISTS signup_requests (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         VARCHAR(50)  NOT NULL,
  full_name       VARCHAR(200) NOT NULL,
  email           VARCHAR(200) NOT NULL,
  department      VARCHAR(200) NOT NULL DEFAULT '',
  password_hash   VARCHAR(255) NOT NULL,
  status          ENUM('unverified','pending','approved','rejected') NOT NULL DEFAULT 'unverified',
  email_verified  TINYINT(1)   NOT NULL DEFAULT 0,
  code_hash       CHAR(64)     NULL,                -- SHA-256 of the emailed 6-digit code
  code_expires_at DATETIME(3)  NULL,                -- 15 minutes after it was sent
  code_attempts   INT UNSIGNED NOT NULL DEFAULT 0,  -- wrong codes typed for the current code
  codes_sent      INT UNSIGNED NOT NULL DEFAULT 0,
  last_code_at    DATETIME(3)  NULL,
  request_ip      VARCHAR(45)  NOT NULL DEFAULT '',
  created_at      DATETIME(3)  NOT NULL,
  updated_at      DATETIME(3)  NOT NULL,
  decided_at      DATETIME(3)  NULL,
  decided_by      VARCHAR(50)  NULL,                -- admin User ID who approved / rejected
  reject_reason   VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_email (email),
  KEY idx_status (status, created_at),
  KEY idx_ip (request_ip, created_at)
) ENGINE=InnoDB;

SHOW TABLES;
