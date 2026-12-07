-- Helpdesk Ticket System - MySQL schema
-- Run once as an admin user:  mysql -u root -p < schema.sql
-- Safe to run again: it only creates what is missing.

CREATE DATABASE IF NOT EXISTS helpdesk
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE helpdesk;

-- One row per ticket. seq gives the ticket number: seq 7 = TKT-0007.
CREATE TABLE IF NOT EXISTS tickets (
  seq          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  created_by   INT UNSIGNED NULL,              -- users.id of the account that raised it (see auth.sql)
  ticket_no    VARCHAR(20)  NULL,
  name         VARCHAR(200) NOT NULL,
  emp_id       VARCHAR(50)  NOT NULL,
  email        VARCHAR(200) NOT NULL DEFAULT '',
  phone        VARCHAR(50)  NOT NULL DEFAULT '',
  emp_dept     VARCHAR(200) NOT NULL DEFAULT '',
  location     VARCHAR(200) NOT NULL,          -- "Block C, Room 204" (older tickets: free text)
  block        VARCHAR(10)  NOT NULL DEFAULT '', -- A, B, C, D (list in config.json "blocks")
  room_no      VARCHAR(20)  NOT NULL DEFAULT '',
  category     VARCHAR(50)  NOT NULL,
  priority     ENUM('Low','Medium','High','Urgent') NOT NULL DEFAULT 'Medium',
  description  TEXT         NOT NULL,
  status       ENUM('Open','In Progress','Resolved','Closed') NOT NULL DEFAULT 'Open',
  created_at   DATETIME(3)  NOT NULL,
  updated_at   DATETIME(3)  NOT NULL,
  PRIMARY KEY (seq),
  UNIQUE KEY uq_ticket_no (ticket_no),
  KEY idx_status (status),
  KEY idx_category (category),
  KEY idx_block (block),
  KEY idx_created_by (created_by),
  KEY idx_created (created_at)
) ENGINE=InnoDB;

-- Every status change of a ticket, oldest first.
CREATE TABLE IF NOT EXISTS ticket_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_seq  INT UNSIGNED NOT NULL,
  changed_at  DATETIME(3)  NOT NULL,
  status      ENUM('Open','In Progress','Resolved','Closed') NOT NULL,
  changed_by  VARCHAR(200) NOT NULL,
  remark      VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  KEY idx_ticket (ticket_seq, id),
  CONSTRAINT fk_history_ticket FOREIGN KEY (ticket_seq)
    REFERENCES tickets (seq) ON DELETE CASCADE
) ENGINE=InnoDB;
