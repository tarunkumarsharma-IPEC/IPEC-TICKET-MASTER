-- Department staff (Dec 2026): people who handle the tickets of one or more departments.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 staff.sql
--
-- role 'staff'      -> signs in like anyone else, sees and updates the tickets of the departments mapped to them
-- user_departments  -> which departments (ticket problem types, the keys in config.json "departments") each person handles.
--                      New tickets of a department are emailed to its active staff; with nobody mapped,
--                      the addresses in config.json are used instead.

USE helpdesk;

ALTER TABLE users MODIFY role ENUM('user','staff','admin') NOT NULL DEFAULT 'user';

CREATE TABLE IF NOT EXISTS user_departments (
  user_ref  INT UNSIGNED NOT NULL,
  category  VARCHAR(40)  NOT NULL,
  PRIMARY KEY (user_ref, category),
  KEY idx_category (category),
  CONSTRAINT fk_userdept_user FOREIGN KEY (user_ref) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;
