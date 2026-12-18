// Login for the Helpdesk: password hashing, sessions, lockout, forgot / reset / change password.
// Tables: users, sessions, password_resets (see auth.sql). Uses only Node's built-in crypto.

const crypto = require('crypto');
const db = require('./db');

const SESSION_HOURS = 8;          // a login lasts 8 hours
const RESET_MINUTES = 30;         // a reset link works for 30 minutes
const MAX_FAILED = 5;             // wrong passwords in a row before the account is locked
const LOCK_MINUTES = 15;          // how long it stays locked
const COOKIE = 'hd_session';

const pool = () => db.pool();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const now = () => new Date();
const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);

// ---------- Passwords: salted scrypt hash, "scrypt$N$r$p$salt$hash" ----------
const N = 16384, R = 8, P = 1, KEYLEN = 64;
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, n, r, p, salt, key] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p });
  return crypto.timingSafeEqual(want, got);
}
// Used when the user ID does not exist, so a wrong ID takes as long as a wrong password
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

// User IDs and passwords: at most 20 characters, no spaces; letters, numbers and special characters only
const MAX_CRED = 20;
const CRED_RE = /^[\x21-\x7E]+$/;
const credOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_CRED && CRED_RE.test(v);

function passwordProblem(pw, userId) {
  if (typeof pw !== 'string' || pw.length < 8) return 'The new password must be at least 8 characters.';
  if (pw.length > MAX_CRED) return `The new password can be at most ${MAX_CRED} characters.`;
  if (!CRED_RE.test(pw)) return 'The new password must not contain spaces. Use only letters, numbers and special characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'The new password must contain at least one letter and one number.';
  if (userId && pw.toLowerCase().includes(String(userId).toLowerCase())) return 'The new password must not contain your User ID.';
  return null;
}

// A random temporary password such as "Ipec-7kQ4-29xm": easy to read out or type (no 0/O, 1/l/I),
// always has letters and a number, so it passes the password rules
const TEMP_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateTempPassword(userId) {
  for (;;) {
    const part = () => Array.from(crypto.randomBytes(4), (b) => TEMP_CHARS[b % TEMP_CHARS.length]).join('');
    const pw = `Ipec-${part()}-${part()}`;
    if (/\d/.test(pw) && !passwordProblem(pw, userId)) return pw;
  }
}

// A temporary password that is past its expiry date no longer works
const TEMP_EXPIRED = 'Your temporary password has expired. Please ask the HelpDesk admin to reset it.';
const tempExpired = (u) => !!(u.must_change && u.temp_expires_at && u.temp_expires_at < now());

// ---------- Cookies ----------
function readCookie(req) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,})`));
  return m ? m[1] : null;
}
const sessionCookie = (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`;
const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

// ---------- Users ----------
const publicUser = (u) => u && ({ userId: u.user_id, name: u.full_name, email: u.email, department: u.department, role: u.role, mustChange: !!u.must_change });

async function findUser(userId) {
  const [rows] = await pool().query('SELECT * FROM users WHERE user_id = ?', [String(userId || '').trim()]);
  return rows[0] || null;
}

async function createSession(userRef) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  await pool().query('INSERT INTO sessions (token_hash, user_ref, created_at, expires_at) VALUES (?, ?, ?, ?)',
    [sha256(token), userRef, t, addMinutes(t, SESSION_HOURS * 60)]);
  return token;
}

// The logged-in user for this request, or null
async function currentUser(req) {
  const token = readCookie(req);
  if (!token) return null;
  const [rows] = await pool().query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_ref
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1`, [sha256(token), now()]);
  return rows[0] || null;
}

// ---------- Login / logout ----------
async function login(userId, password) {
  const fail = { error: 'Incorrect User ID or password.' };
  if (!userId || !password) return { error: 'Please enter your User ID and password.' };
  if (!credOk(userId) || !credOk(password)) {
    return { error: 'User ID and password can be at most 20 characters, with no spaces. Use only letters, numbers and special characters.' };
  }
  const u = await findUser(userId);
  if (!u || !u.is_active) { verifyPassword(password, DUMMY_HASH); return fail; }
  if (u.locked_until && u.locked_until > now()) {
    const mins = Math.ceil((u.locked_until - now()) / 60000);
    return { error: `Too many wrong passwords. Your account is locked for ${mins} more minute${mins === 1 ? '' : 's'}, or reset your password with "Forgot password".` };
  }
  if (!verifyPassword(password, u.password_hash)) {
    const failed = u.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? addMinutes(now(), LOCK_MINUTES) : null;
    await pool().query('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', [lock ? 0 : failed, lock, u.id]);
    if (lock) return { error: `Too many wrong passwords. Your account is locked for ${LOCK_MINUTES} minutes, or reset your password with "Forgot password".` };
    return fail;
  }
  if (tempExpired(u)) return { error: TEMP_EXPIRED };
  await pool().query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', [now(), u.id]);
  await pool().query('DELETE FROM sessions WHERE expires_at < ?', [now()]); // tidy old sessions
  return { token: await createSession(u.id), user: publicUser(u) };
}

async function logout(req) {
  const token = readCookie(req);
  if (token) await pool().query('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
}

// ---------- Change password (signed-in users only; server.js rejects requests without a session) ----------
async function changePassword(sessionUser, b) {
  const u = sessionUser || await findUser(b.userId);
  const current = String(b.currentPassword || '');
  if (!u || !u.is_active || !verifyPassword(current, u.password_hash)) {
    if (!u) verifyPassword(current, DUMMY_HASH);
    return { error: sessionUser ? 'Your current password is not correct.' : 'Incorrect User ID or current password.' };
  }
  if (u.locked_until && u.locked_until > now()) return { error: 'Your account is locked for a few minutes. Please try again later.' };
  if (tempExpired(u)) return { error: TEMP_EXPIRED };
  const pw = String(b.newPassword || '');
  if (pw !== String(b.confirmPassword || '')) return { error: 'The new password and its confirmation do not match.' };
  const problem = passwordProblem(pw, u.user_id);
  if (problem) return { error: problem };
  if (verifyPassword(pw, u.password_hash)) return { error: 'The new password must be different from the current one.' };
  await pool().query('UPDATE users SET password_hash = ?, must_change = 0, temp_expires_at = NULL, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
    [hashPassword(pw), now(), u.id]);
  await pool().query('DELETE FROM sessions WHERE user_ref = ?', [u.id]); // log out everywhere
  return { token: await createSession(u.id), user: publicUser({ ...u, must_change: 0 }) };
}

// ---------- Forgot password: email a one-time link ----------
async function requestReset(userId, appUrl, sendEmail) {
  const u = await findUser(userId);
  if (!u || !u.is_active || !u.email) return; // same answer either way, so nobody can probe for IDs
  const [[{ n }]] = await pool().query('SELECT COUNT(*) AS n FROM password_resets WHERE user_ref = ? AND created_at > ?',
    [u.id, addMinutes(now(), -60)]);
  if (n >= 3) return; // at most 3 links an hour
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  await pool().query('INSERT INTO password_resets (token_hash, user_ref, created_at, expires_at) VALUES (?, ?, ?, ?)',
    [sha256(token), u.id, t, addMinutes(t, RESET_MINUTES)]);
  const link = `${appUrl}/reset-password?token=${token}`;
  await sendEmail({
    to: [u.email],
    subject: 'Reset your Helpdesk password',
    html: `<p style="font-family:Arial,sans-serif">Dear ${escapeHtml(u.full_name)},</p>
      <p style="font-family:Arial,sans-serif">A password reset was requested for your Helpdesk account (User ID ${escapeHtml(u.user_id)}).
      Open this link within ${RESET_MINUTES} minutes to set a new password:</p>
      <p style="font-family:Arial,sans-serif"><a href="${link}">${link}</a></p>
      <p style="font-family:Arial,sans-serif;color:#666">If you did not ask for this, ignore this email: your password stays the same.</p>`,
  });
}

async function resetPassword(b) {
  const token = String(b.token || '');
  const [rows] = await pool().query(
    `SELECT r.token_hash, u.* FROM password_resets r JOIN users u ON u.id = r.user_ref
     WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ? AND u.is_active = 1`, [sha256(token), now()]);
  const u = rows[0];
  if (!u) return { error: 'This reset link is invalid or has expired. Please ask for a new one.' };
  const pw = String(b.newPassword || '');
  if (pw !== String(b.confirmPassword || '')) return { error: 'The new password and its confirmation do not match.' };
  const problem = passwordProblem(pw, u.user_id);
  if (problem) return { error: problem };
  await pool().query('UPDATE users SET password_hash = ?, must_change = 0, temp_expires_at = NULL, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
    [hashPassword(pw), now(), u.id]);
  await pool().query('UPDATE password_resets SET used_at = ? WHERE user_ref = ? AND used_at IS NULL', [now(), u.id]);
  await pool().query('DELETE FROM sessions WHERE user_ref = ?', [u.id]);
  return { ok: true };
}

// ---------- Accounts (used by the Manage Users screen and manage-users.js) ----------
// The temporary password works for tempDays days (config.json "tempPasswordDays", default 7)
async function addUser({ userId, name, email = '', department = '', role = 'user', password, tempDays = 7 }) {
  const problem = passwordProblem(password, userId);
  if (problem) throw new Error(problem.replace('The new password', 'The password'));
  const t = now();
  const [res] = await pool().query(
    `INSERT INTO users (user_id, full_name, email, department, role, password_hash, must_change, temp_expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    [userId, name, email, department, ['admin', 'staff'].includes(role) ? role : 'user', hashPassword(password), addMinutes(t, tempDays * 1440), t, t]);
  return res.insertId;
}

// Give an account a new temporary password: it must be changed at next sign-in, and all its sessions end
async function setTempPassword(userRef, password, tempDays = 7) {
  const t = now();
  await pool().query(
    `UPDATE users SET password_hash = ?, must_change = 1, temp_expires_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ?
     WHERE id = ?`, [hashPassword(password), addMinutes(t, tempDays * 1440), t, userRef]);
  await pool().query('DELETE FROM sessions WHERE user_ref = ?', [userRef]);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = {
  COOKIE, sessionCookie, clearCookie, currentUser, publicUser, login, logout,
  changePassword, requestReset, resetPassword, addUser, setTempPassword, generateTempPassword,
  hashPassword, verifyPassword, passwordProblem, escapeHtml, MAX_CRED, credOk,
};
