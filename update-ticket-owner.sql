-- Helpdesk update (Dec 2026): link every ticket to the user account that raised it.
-- Run once as root:  powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 update-ticket-owner.sql
-- tickets.created_by -> users.id (many tickets to one user). A normal user sees only their own tickets;
-- an admin sees all. If an account is deleted, its tickets stay and become unlinked (visible to admins).

USE helpdesk;

ALTER TABLE tickets
  ADD COLUMN created_by INT UNSIGNED NULL AFTER seq,
  ADD KEY idx_created_by (created_by),
  ADD CONSTRAINT fk_ticket_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL;

-- Older tickets: link them where their Employee ID matches a User ID
UPDATE tickets t JOIN users u ON u.user_id = t.emp_id
  SET t.created_by = u.id
  WHERE t.created_by IS NULL;

SELECT t.ticket_no, t.emp_id, t.name, u.user_id AS owner
  FROM tickets t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.seq;
