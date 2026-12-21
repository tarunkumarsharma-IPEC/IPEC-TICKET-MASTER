// Manage Users screen (admin only): add, import, edit, reset password, disable / enable, unlock, delete.
// Every change is written to the user_audit table (see user-admin.sql).
//
// Safety rules:
//  - an admin cannot disable, delete, reset or demote their own account here (use Change password instead);
//  - there must always be at least one active admin;
//  - an account that has raised tickets cannot be deleted, only disabled, so its tickets keep their owner.
//
// Roles: user (raises tickets), staff (also handles the tickets of the departments mapped to them in
// user_departments, see staff.sql) and admin (everything).

const db = require('./db');
const auth = require('./auth');

const pool = () => db.pool();
const esc = auth.escapeHtml;
const MAX_IMPORT = 1000;

class UserError extends Error {
  constructor(message, code = 400) { super(message); this.code = code; }
}

// ---------- Reading ----------
function toUser(r, handles = []) {
  const now = new Date();
  return {
    id: r.id, userId: r.user_id, name: r.full_name, email: r.email, department: r.department, role: r.role,
    active: !!r.is_active, mustChange: !!r.must_change,
    tempExpiresAt: r.must_change && r.temp_expires_at ? r.temp_expires_at.toISOString() : null,
    tempExpired: !!(r.must_change && r.temp_expires_at && r.temp_expires_at < now),
    locked: !!(r.locked_until && r.locked_until > now),
    lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    tickets: Number(r.tickets || 0),
    departments: handles, // staff only: the departments (ticket problem types) this person handles
  };
}

async function listUsers() {
  const [rows] = await pool().query(
    `SELECT u.*, (SELECT COUNT(*) FROM tickets t WHERE t.created_by = u.id) AS tickets
     FROM users u ORDER BY u.is_active DESC, u.user_id`);
  const [maps] = await pool().query('SELECT user_ref, category FROM user_departments ORDER BY category');
  const by = new Map();
  for (const m of maps) (by.get(m.user_ref) || by.set(m.user_ref, []).get(m.user_ref)).push(m.category);
  return rows.map((r) => toUser(r, r.role === 'staff' ? by.get(r.id) || [] : []));
}

async function handlesOf(id) {
  const [rows] = await pool().query('SELECT category FROM user_departments WHERE user_ref = ? ORDER BY category', [id]);
  return rows.map((r) => r.category);
}
const fullUser = async (id) => { const u = await getUser(id); return toUser(u, u.role === 'staff' ? await handlesOf(u.id) : []); };

// Replace the departments a person handles (none unless their role is staff)
async function setHandles(id, cats) {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM user_departments WHERE user_ref = ?', [id]);
    if (cats.length) await conn.query('INSERT INTO user_departments (user_ref, category) VALUES ?', [cats.map((c) => [id, c])]);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function getUser(id, conn = pool()) {
  const [rows] = await conn.query(
    `SELECT u.*, (SELECT COUNT(*) FROM tickets t WHERE t.created_by = u.id) AS tickets FROM users u WHERE u.id = ?`, [Number(id)]);
  if (!rows.length) throw new UserError('No such user.', 404);
  return rows[0];
}

async function listAudit(limit = 300) {
  const [rows] = await pool().query('SELECT * FROM user_audit ORDER BY id DESC LIMIT ?', [limit]);
  return rows.map((r) => ({ at: r.at.toISOString(), by: r.actor_user_id, action: r.action, userId: r.target_user_id, details: r.details }));
}

async function audit(actor, action, targetUserId, details = '', conn = pool()) {
  await conn.query('INSERT INTO user_audit (at, actor_user_id, action, target_user_id, details) VALUES (?, ?, ?, ?, ?)',
    [new Date(), actor.user_id, action, targetUserId, String(details).slice(0, 1000)]);
}

// ---------- Checks ----------
// Departments as sent by the screen (a list of keys) or a CSV file ("Electrical; Plumbing", keys or labels)
function parseHandles(v, departments) {
  const items = (Array.isArray(v) ? v : String(v ?? '').split(/[;,|]/)).map((x) => String(x).trim()).filter(Boolean);
  const out = [];
  for (const it of items) {
    const key = Object.keys(departments).find((k) => k.toLowerCase() === it.toLowerCase()
      || String(departments[k].label || '').toLowerCase() === it.toLowerCase());
    if (!key) throw new UserError(`Unknown department "${it.slice(0, 60)}". Use: ${Object.values(departments).map((d) => d.label).join(', ')}.`);
    if (!out.includes(key)) out.push(key);
  }
  return out.sort();
}
const handlesLabel = (cats, departments) => cats.map((c) => departments[c]?.label || c).join(', ');

// Add / edit user fields: letters, numbers and special characters only.
// User ID and Email: no spaces. Full name and Department: single spaces between words are allowed.
const NO_SPACE = /^[\x21-\x7E]+$/;
const WORDS = /^[\x21-\x7E]+( [\x21-\x7E]+)*$/;
const LIMIT = { userId: 20, name: 20, email: 50, department: 20 };

function clean(b, departments = {}) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const words = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 210); // extra spaces become one
  const f = {
    userId: s(b.userId, 60), name: words(b.name), email: s(b.email, 210).toLowerCase(),
    department: words(b.department), role: s(b.role, 10).toLowerCase() || 'user',
  };
  if (!f.userId) throw new UserError('User ID is required.');
  if (f.userId.length > LIMIT.userId) throw new UserError(`User ID can be at most ${LIMIT.userId} characters.`);
  if (!NO_SPACE.test(f.userId)) throw new UserError('User ID must not contain spaces. Use only letters, numbers and special characters.');
  if (!f.name) throw new UserError('Name is required.');
  if (f.name.length > LIMIT.name) throw new UserError(`Full name can be at most ${LIMIT.name} characters.`);
  if (!WORDS.test(f.name)) throw new UserError('Full name may use only letters, numbers, special characters and single spaces between words.');
  if (f.email && f.email.length > LIMIT.email) throw new UserError(`Email can be at most ${LIMIT.email} characters.`);
  if (f.email && (!NO_SPACE.test(f.email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email))) throw new UserError('Email address is not valid (no spaces allowed).');
  if (f.department.length > LIMIT.department) throw new UserError(`Department can be at most ${LIMIT.department} characters.`);
  if (f.department && !WORDS.test(f.department)) throw new UserError('Department may use only letters, numbers, special characters and single spaces between words.');
  if (!['user', 'staff', 'admin'].includes(f.role)) throw new UserError('Role must be user, staff or admin.');
  f.departments = f.role === 'staff' ? parseHandles(b.departments, departments) : [];
  if (f.role === 'staff' && !f.departments.length) throw new UserError('Choose at least one department that this staff member handles.');
  return f;
}

async function userIdTaken(userId, exceptId = 0) {
  const [rows] = await pool().query('SELECT id FROM users WHERE user_id = ? AND id <> ?', [userId, exceptId]);
  return rows.length > 0;
}

// Refuse a change that would leave no active admin
async function keepOneAdmin(target, conn = pool()) {
  if (target.role !== 'admin' || !target.is_active) return;
  const [[{ n }]] = await conn.query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [target.id]);
  if (n === 0) throw new UserError(`${target.user_id} is the only active admin. Make another account admin first.`);
}

function notSelf(actor, target, what) {
  if (actor.id === target.id) throw new UserError(`You cannot ${what} your own account here.`);
}

// ---------- Emails ----------
function accountEmail(opts, u, tempPassword, intro) {
  const days = opts.tempDays;
  return opts.send({
    to: [u.email],
    subject: 'Your IPEC HelpDesk account',
    html: `<div style="font-family:Arial,sans-serif;font-size:14px">
      <p>Dear ${esc(u.name)},</p>
      <p>${intro}</p>
      <table cellpadding="6" style="border-collapse:collapse;font-size:14px">
        <tr><td style="border:1px solid #ccc;background:#f4f4f4;font-weight:bold">User ID</td><td style="border:1px solid #ccc">${esc(u.userId)}</td></tr>
        <tr><td style="border:1px solid #ccc;background:#f4f4f4;font-weight:bold">Temporary password</td><td style="border:1px solid #ccc;font-family:Consolas,monospace;font-size:15px">${esc(tempPassword)}</td></tr>
      </table>
      <p>Sign in at <a href="${esc(opts.appUrl)}/login">${esc(opts.appUrl)}/login</a>. You will be asked to choose your own password straight away.</p>
      <p style="color:#666">This temporary password works for ${days} day${days === 1 ? '' : 's'}. If it expires, ask the HelpDesk admin to reset it.</p>
    </div>`,
  });
}

// ---------- Changes ----------
// Create one account with a generated temporary password. It is emailed when the user has an email address;
// otherwise (or if sending fails) it is returned so the admin can hand it over. It is never stored in clear.
async function createUser(actor, b, opts, action = 'add') {
  const f = clean(b, opts.departments);
  if (await userIdTaken(f.userId)) throw new UserError(`User ID ${f.userId} already has an account.`);
  const tempPassword = auth.generateTempPassword(f.userId);
  let id;
  try {
    id = await auth.addUser({ ...f, password: tempPassword, tempDays: opts.tempDays });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new UserError(`User ID ${f.userId} already has an account.`);
    throw err;
  }
  if (f.departments.length) await setHandles(id, f.departments);
  await audit(actor, action, f.userId, `${f.name}; role ${f.role}${f.departments.length ? ' (' + handlesLabel(f.departments, opts.departments) + ')' : ''}${f.department ? '; ' + f.department : ''}${f.email ? '; ' + f.email : ''}`);
  const emailed = f.email ? await accountEmail(opts, f, tempPassword, 'An account has been created for you on the IPEC HelpDesk Ticketing System.') : false;
  return { user: await fullUser(id), emailed, tempPassword: emailed ? undefined : tempPassword };
}

// Many accounts at once (rows from a CSV file). Each row succeeds or fails on its own.
async function importUsers(actor, rows, opts) {
  if (!Array.isArray(rows) || !rows.length) throw new UserError('The file has no user rows.');
  if (rows.length > MAX_IMPORT) throw new UserError(`At most ${MAX_IMPORT} users can be imported at a time.`);
  const results = [];
  for (const [i, row] of rows.entries()) {
    const line = Number(row.line) || i + 2;
    try {
      const r = await createUser(actor, row, opts, 'import');
      results.push({ line, ok: true, userId: r.user.userId, name: r.user.name, emailed: r.emailed, tempPassword: r.tempPassword });
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      results.push({ line, ok: false, userId: String(row.userId ?? '').trim(), name: String(row.name ?? '').trim(), error: err.message });
    }
  }
  return results;
}

async function updateUser(actor, id, b, opts) {
  const u = await getUser(id);
  const f = clean(b, opts.departments);
  if (f.userId !== u.user_id && await userIdTaken(f.userId, u.id)) throw new UserError(`User ID ${f.userId} already has an account.`);
  if (u.role === 'admin' && f.role !== 'admin') {
    notSelf(actor, u, 'remove admin rights from');
    await keepOneAdmin(u);
  }
  const changes = [];
  const note = (label, a, c) => { if (a !== c) changes.push(`${label}: ${a || '(blank)'} → ${c || '(blank)'}`); };
  note('User ID', u.user_id, f.userId); note('Name', u.full_name, f.name); note('Email', u.email, f.email);
  note('Department', u.department, f.department); note('Role', u.role, f.role);
  const oldHandles = await handlesOf(u.id);
  const handlesChanged = oldHandles.join() !== f.departments.join();
  note('Handles', handlesLabel(oldHandles, opts.departments), handlesLabel(f.departments, opts.departments));
  if (!changes.length) return { user: await fullUser(u.id), changed: false };

  try {
    await pool().query('UPDATE users SET user_id = ?, full_name = ?, email = ?, department = ?, role = ?, updated_at = ? WHERE id = ?',
      [f.userId, f.name, f.email, f.department, f.role, new Date(), u.id]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new UserError(`User ID ${f.userId} already has an account.`);
    throw err;
  }
  if (handlesChanged) await setHandles(u.id, f.departments);
  // A new User ID or role takes effect at the next sign-in
  const signOut = f.userId !== u.user_id || f.role !== u.role;
  if (signOut) await pool().query('DELETE FROM sessions WHERE user_ref = ?', [u.id]);
  await audit(actor, 'edit', u.user_id, changes.join('; '));

  // Tell the person when their sign-in ID or email address changes (old and new address)
  if (f.userId !== u.user_id || f.email !== u.email) {
    const to = [...new Set([u.email, f.email].filter(Boolean))];
    if (to.length) opts.send({
      to, subject: 'Your IPEC HelpDesk account was updated',
      html: `<div style="font-family:Arial,sans-serif;font-size:14px"><p>Dear ${esc(f.name)},</p>
        <p>The HelpDesk admin updated your account:</p><ul>${changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
        <p>${f.userId !== u.user_id ? `From now on, sign in with User ID <b>${esc(f.userId)}</b> and your usual password.` : 'Your password has not changed.'}</p>
        <p><a href="${esc(opts.appUrl)}/login">${esc(opts.appUrl)}/login</a></p></div>`,
    });
  }
  return { user: await fullUser(u.id), changed: true, signedOut: signOut };
}

async function resetPassword(actor, id, opts) {
  const u = await getUser(id);
  notSelf(actor, u, 'reset the password of');
  const tempPassword = auth.generateTempPassword(u.user_id);
  await auth.setTempPassword(u.id, tempPassword, opts.tempDays);
  await audit(actor, 'reset-password', u.user_id, `new temporary password, valid ${opts.tempDays} days`);
  const pub = { userId: u.user_id, name: u.full_name, email: u.email };
  const emailed = u.email ? await accountEmail(opts, pub, tempPassword, 'The HelpDesk admin has reset your password.') : false;
  return { user: await fullUser(u.id), emailed, tempPassword: emailed ? undefined : tempPassword };
}

async function setActive(actor, id, active) {
  const u = await getUser(id);
  if (!!u.is_active === active) return { user: await fullUser(u.id) };
  if (!active) {
    notSelf(actor, u, 'disable');
    await keepOneAdmin(u);
  }
  await pool().query('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', [active ? 1 : 0, new Date(), u.id]);
  if (!active) await pool().query('DELETE FROM sessions WHERE user_ref = ?', [u.id]); // signed out at once
  await audit(actor, active ? 'enable' : 'disable', u.user_id, u.full_name);
  return { user: await fullUser(u.id) };
}

async function unlock(actor, id) {
  const u = await getUser(id);
  await pool().query('UPDATE users SET failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?', [new Date(), u.id]);
  await audit(actor, 'unlock', u.user_id, u.full_name);
  return { user: await fullUser(u.id) };
}

// Permanent delete: only for an account that has never raised a ticket
async function deleteUser(actor, id) {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [Number(id)]);
    if (!rows.length) throw new UserError('No such user.', 404);
    const u = rows[0];
    notSelf(actor, u, 'delete');
    await keepOneAdmin(u, conn);
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM tickets WHERE created_by = ?', [u.id]);
    if (n > 0) throw new UserError(`${u.user_id} has raised ${n} ticket${n === 1 ? '' : 's'}, so the account cannot be deleted. Disable it instead.`, 409);
    await conn.query('DELETE FROM users WHERE id = ?', [u.id]); // sessions and reset links go with it
    await audit(actor, 'delete', u.user_id, `${u.full_name}; role ${u.role}`, conn);
    await conn.commit();
    return { ok: true, userId: u.user_id };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { UserError, audit, listUsers, listAudit, createUser, importUsers, updateUser, resetPassword, setActive, unlock, deleteUser, MAX_IMPORT };
