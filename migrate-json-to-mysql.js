// One-time move of tickets from the old data/tickets.json into MySQL.
// Usage:  node migrate-json-to-mysql.js
// Uses the "database" section of config.json. It refuses to run if MySQL already has tickets,
// so it can never create duplicates. Ticket numbers (TKT-0001 ...) and full history are kept.

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

(async () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  const d = config.database || {};
  const file = path.join(__dirname, 'data', 'tickets.json');
  if (!fs.existsSync(file)) { console.log('No data/tickets.json found: nothing to migrate.'); return; }
  const src = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tickets = src.tickets || [];

  const conn = await mysql.createConnection({
    host: d.host || '127.0.0.1', port: d.port || 3306, database: d.database || 'helpdesk',
    user: process.env.HELPDESK_DB_USER || d.user,
    password: process.env.HELPDESK_DB_USER ? (process.env.HELPDESK_DB_PASSWORD || '') : d.password,
    timezone: 'Z',
  });
  try {
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM tickets');
    if (n > 0) { console.log(`MySQL already has ${n} ticket(s): migration skipped.`); return; }

    await conn.beginTransaction();
    for (const t of tickets) {
      const seq = Number(String(t.id).replace(/^TKT-/, ''));
      await conn.query(
        `INSERT INTO tickets (seq, ticket_no, name, emp_id, email, phone, emp_dept, location, category, priority, description, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [seq, t.id, t.name, t.empId, t.email || '', t.phone || '', t.empDept || '', t.location, t.category,
         t.priority, t.description, t.status, new Date(t.createdAt), new Date(t.updatedAt)]);
      for (const h of t.history || []) {
        await conn.query(
          'INSERT INTO ticket_history (ticket_seq, changed_at, status, changed_by, remark) VALUES (?, ?, ?, ?, ?)',
          [seq, new Date(h.at), h.status, h.by, h.remark || '']);
      }
    }
    // Next new ticket continues after the old numbering
    const next = Math.max(src.seq || 0, ...tickets.map((t) => Number(String(t.id).replace(/^TKT-/, '')))) + 1;
    await conn.query(`ALTER TABLE tickets AUTO_INCREMENT = ${Number(next)}`);
    await conn.commit();

    const archived = path.join(__dirname, 'data', 'tickets.json.migrated');
    fs.renameSync(file, archived);
    console.log(`Migrated ${tickets.length} ticket(s). Next ticket will be TKT-${String(next).padStart(4, '0')}.`);
    console.log(`Old file kept as ${archived}`);
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('Migration failed, nothing was changed:', err.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
})();
