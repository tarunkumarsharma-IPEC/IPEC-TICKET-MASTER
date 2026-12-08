-- Facility Booking (Dec 2026): seminar halls, conference halls and other rooms that staff book for meetings.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 facilities.sql
--
-- Times are stored as the college's local time (IST), exactly as people type them.
-- status: pending   -> waiting for an admin to approve (the slot is held, nobody else can take it)
--         approved  -> confirmed
--         rejected  -> turned down by an admin (slot is free again)
--         cancelled -> cancelled by the person who booked it, or by an admin (slot is free again)

USE helpdesk;

CREATE TABLE IF NOT EXISTS facilities (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name            VARCHAR(100) NOT NULL,
  block           VARCHAR(20)  NOT NULL DEFAULT '',
  room            VARCHAR(30)  NOT NULL DEFAULT '',
  capacity        INT UNSIGNED NOT NULL DEFAULT 0,      -- seats; 0 = not set
  equipment       VARCHAR(500) NOT NULL DEFAULT '',     -- what the hall already has, e.g. "Projector, Sound system, AC"
  notes           VARCHAR(500) NOT NULL DEFAULT '',
  needs_approval  TINYINT(1)   NOT NULL DEFAULT 1,      -- 0 = bookings are confirmed at once
  is_active       TINYINT(1)   NOT NULL DEFAULT 1,      -- 0 = hidden, cannot be booked
  created_at      DATETIME(3)  NOT NULL,
  updated_at      DATETIME(3)  NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_facility_name (name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bookings (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  facility_id     INT UNSIGNED NOT NULL,
  booked_by       INT UNSIGNED NULL,                    -- users.id
  title           VARCHAR(200) NOT NULL,                -- purpose / meeting title
  attendees       INT UNSIGNED NOT NULL DEFAULT 0,
  requirements    VARCHAR(300) NOT NULL DEFAULT '',     -- e.g. "Projector, Microphone / sound"
  contact_phone   VARCHAR(30)  NOT NULL DEFAULT '',
  start_at        DATETIME     NOT NULL,                -- local time (IST)
  end_at          DATETIME     NOT NULL,
  status          ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  decided_by      VARCHAR(50)  NULL,                    -- admin User ID who approved / rejected / cancelled
  decided_at      DATETIME(3)  NULL,
  reason          VARCHAR(500) NOT NULL DEFAULT '',     -- why it was rejected or cancelled
  created_at      DATETIME(3)  NOT NULL,
  updated_at      DATETIME(3)  NOT NULL,
  PRIMARY KEY (id),
  KEY idx_slot (facility_id, start_at, end_at),
  KEY idx_status (status, start_at),
  KEY idx_user (booked_by, start_at),
  CONSTRAINT fk_booking_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_booking_user FOREIGN KEY (booked_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Sample halls to start with (only if there are none yet). Edit them on the Facility Booking page: Manage facilities.
INSERT INTO facilities (name, capacity, equipment, created_at, updated_at)
SELECT * FROM (
  SELECT 'Seminar Hall' AS name, 120 AS capacity, 'Projector, Sound system, AC' AS equipment, NOW(3) AS c, NOW(3) AS u UNION ALL
  SELECT 'Conference Hall', 40, 'Projector, Video conferencing, AC', NOW(3), NOW(3) UNION ALL
  SELECT 'Auditorium', 500, 'Stage, Sound system, Projector', NOW(3), NOW(3)
) AS s
WHERE NOT EXISTS (SELECT 1 FROM facilities);

SHOW TABLES;
SELECT id, name, capacity FROM facilities;
