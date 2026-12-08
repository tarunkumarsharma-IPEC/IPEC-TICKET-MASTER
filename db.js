// MySQL storage for the Helpdesk.
// Tables: tickets (one row per ticket) and ticket_history (every status change). See schema.sql.
// All times are stored in UTC and returned to the screen as ISO strings, as before.

const fs = require('fs');
const mysql = require('mysql2/promise');

let pool;

// MySQL 8 logs users in with caching_sha2_password, which needs the server's RSA public key.
// It is read from the MySQL data folder (or the path set in config.json "publicKeyFile"),
// so the password is never sent in a way that could be read.
const DEFAULT_KEY = 'C:\\ProgramData\\MySQL\\MySQL Server 8.4\\Data\\public_key.pem';
function serverKey(cfg) {
  const file = cfg.publicKeyFile || DEFAULT_KEY;
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}

function init(cfg) {
  pool = mysql.createPool({
    serverPublicKey: serverKey(cfg),
    host: cfg.host || '127.0.0.1',
    port: cfg.port || 3306,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database || 'helpdesk',
    timezone: 'Z',            // store and read DATETIME values as UTC
    connectionLimit: 10,
    waitForConnections: true,
  });
  return pool.query('SELECT 1'); // fails early with a clear message if MySQL is not reachable
}

const ticketNo = (seq) => `TKT-${String(seq).padStart(4, '0')}`;
const seqOf = (id) => Number(String(id).replace(/^TKT-/, ''));
const iso = (d) => (d instanceof Date ? d.toISOString() : d);

// Turn a database row (+ its history rows) into the ticket shape the screen and emails use
function toTicket(r, history) {
  return {
    id: r.ticket_no || ticketNo(r.seq),
    name: r.name, empId: r.emp_id, email: r.email, phone: r.phone, empDept: r.emp_dept,
    location: r.location, block: r.block || '', roomNo: r.room_no || '', category: r.category, priority: r.priority, description: r.description,
    status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    history: history.map((h) => ({ at: iso(h.changed_at), status: h.status, by: h.changed_by, remark: h.remark })),
  };
}

async function withHistory(rows, conn = pool) {
  if (!rows.length) return [];
  const [hist] = await conn.query(
    'SELECT ticket_seq, changed_at, status, changed_by, remark FROM ticket_history WHERE ticket_seq IN (?) ORDER BY id',
    [rows.map((r) => r.seq)]);
  const by = new Map();
  for (const h of hist) (by.get(h.ticket_seq) || by.set(h.ticket_seq, []).get(h.ticket_seq)).push(h);
  return rows.map((r) => toTicket(r, by.get(r.seq) || []));
}

// Tickets this user may see, newest first:
//  - an admin sees all;
//  - staff see the tickets of the departments mapped to them (user_departments) and the ones they raised;
//  - anyone else sees only the tickets they raised (tickets.created_by -> users.id)
const canSeeAll = (user) => user && user.role === 'admin';

// Departments (ticket problem types) a staff member handles
async function staffCategories(user, conn = pool) {
  if (!user || user.role !== 'staff') return [];
  const [rows] = await conn.query('SELECT category FROM user_departments WHERE user_ref = ? ORDER BY category', [user.id]);
  return rows.map((r) => r.category);
}

async function listTickets(user) {
  if (canSeeAll(user)) return withHistory((await pool.query('SELECT * FROM tickets ORDER BY seq DESC'))[0]);
  const cats = await staffCategories(user);
  const [rows] = cats.length
    ? await pool.query('SELECT * FROM tickets WHERE created_by = ? OR category IN (?) ORDER BY seq DESC', [user.id, cats])
    : await pool.query('SELECT * FROM tickets WHERE created_by = ? ORDER BY seq DESC', [user.id]);
  const list = await withHistory(rows);
  rows.forEach((r, i) => { list[i].mine = r.created_by === user.id; }); // staff: tell their own tickets apart
  return list;
}

async function getTicket(id, conn = pool) {
  const [rows] = await conn.query('SELECT * FROM tickets WHERE seq = ?', [seqOf(id)]);
  return (await withHistory(rows, conn))[0] || null;
}

// Insert a ticket and its first history row in one transaction; returns the saved ticket
async function createTicket(t) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const now = new Date();
    const [res] = await conn.query(
      `INSERT INTO tickets (created_by, name, emp_id, email, phone, emp_dept, location, block, room_no, category, priority, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)`,
      [t.createdBy, t.name, t.empId, t.email, t.phone, t.empDept, t.location, t.block, t.roomNo, t.category, t.priority, t.description, now, now]);
    const seq = res.insertId;
    await conn.query('UPDATE tickets SET ticket_no = ? WHERE seq = ?', [ticketNo(seq), seq]);
    await conn.query(
      'INSERT INTO ticket_history (ticket_seq, changed_at, status, changed_by, remark) VALUES (?, ?, ?, ?, ?)',
      [seq, now, 'Open', t.name, 'Ticket raised']);
    await conn.commit();
    return await getTicket(ticketNo(seq), conn);
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

// Change a ticket's status and add a history row; returns { ticket, old },
// or null if the ticket does not exist or this user may not see it (see listTickets)
async function updateStatus(id, status, by, remark, user) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT seq, status, created_by, category FROM tickets WHERE seq = ? FOR UPDATE', [seqOf(id)]);
    const allowed = rows.length && (canSeeAll(user) || rows[0].created_by === user.id
      || (await staffCategories(user, conn)).includes(rows[0].category));
    if (!allowed) { await conn.rollback(); return null; }
    const { seq, status: old } = rows[0];
    const now = new Date();
    await conn.query('UPDATE tickets SET status = ?, updated_at = ? WHERE seq = ?', [status, now, seq]);
    await conn.query(
      'INSERT INTO ticket_history (ticket_seq, changed_at, status, changed_by, remark) VALUES (?, ?, ?, ?, ?)',
      [seq, now, status, by, remark]);
    await conn.commit();
    return { ticket: await getTicket(id, conn), old };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { init, staffCategories, listTickets, getTicket, createTicket, updateStatus, pool: () => pool };
