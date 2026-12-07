-- Helpdesk update (Dec 2026): Block and Room Number fields replace the free-text Location box.
-- Run once as root:  mysql -u root -p helpdesk -e "source C:/Users/Admin/Documents/Helpdesk/update-block-room.sql"
-- The old location column stays: new tickets fill it as "Block C, Room 204", old tickets keep their text.

USE helpdesk;

ALTER TABLE tickets
  ADD COLUMN block   VARCHAR(10) NOT NULL DEFAULT '' AFTER location,
  ADD COLUMN room_no VARCHAR(20) NOT NULL DEFAULT '' AFTER block,
  ADD KEY idx_block (block);

-- Old tickets: take the block letter from location text such as "C Block", "C block" or "Block C"
UPDATE tickets SET block = UPPER(REGEXP_SUBSTR(location, '^[A-Da-d](?= ?[Bb]lock)'))
  WHERE block = '' AND location REGEXP '^[A-Da-d] ?[Bb]lock';
UPDATE tickets SET block = UPPER(REGEXP_SUBSTR(location, '(?<=[Bb]lock )[A-Da-d]\\b'))
  WHERE block = '' AND location REGEXP '[Bb]lock [A-Da-d]\\b';

SELECT ticket_no, location, block, room_no FROM tickets ORDER BY seq;
