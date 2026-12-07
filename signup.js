// Self sign-up from the login page (table signup_requests, see signup.sql).
//
//  1. The person fills in User ID, name, college email, department and a password.
//  2. A 6-digit code is emailed to them (valid 15 minutes); typing it in proves the email is theirs.
//  3. With "requireApproval" (the default) the request then waits for an admin on the Manage Users page;
//     otherwise the account is created at once.
//
// Settings: config.json "signup" (all optional):
//   enabled            true   - show "Create an account" on the login page
//   requireApproval    true   - an admin must approve each new account
//   verifyEmail        true   - email a 6-digit code. Skipped when email sending is off; approval is then always required.
//   allowedEmailDomains []    - e.g. ["ipec.org.in"]; empty = any email address
//   departments         []    - drop-down choices; empty = suggest the departments already in use
//
// Safety: sign-up always makes a normal "user" (never admin); one User ID and one email address per account;
// at most 10 sign-ups an hour from one network address; at most 5 codes per request, one a minute;
// 5 wrong codes and that code stops working.

const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');
const { UserError, audit } = require('./users-admin');

const pool = () => db.pool();
const esc = auth.escapeHtml;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);

const CODE_MINUTES = 15;
const MAX_CODE_TRIES = 5;
const MAX_CODES = 5;
const RESEND_SECONDS = 60;
const MAX_PER_IP_HOUR = 10;

function settings(config, emailReady) {
  const s = config.signup || {};
  const verifyEmail = s.verifyEmail !== false && !!emailReady;
  return {
    enabled: s.enabled !== false,
    verifyEmail,
    requireApproval: s.requireApproval !== false || !verifyEmail, // never let an unchecked email straight in
    domains: (Array.isArray(s.allowedEmailDomains) ? s.allowedEmailDomains : [])
      .map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
    departments: (Array.isArray(s.departments) ? s.departments : []).map((d) => String(d).trim()).filter(Boolean),
  };
}

// What the sign-up page needs to know
async function meta(set) {
  let departments = set.departments;
  if (!departments.length) {
    const [rows] = await pool().query("SELECT DISTINCT department FROM users WHERE department <> '' ORDER BY department");
    departments = rows.map((r) => r.department);
  }
  return { enabled: set.enabled, verifyEmail: set.verifyEmail, requireApproval: set.requireApproval,
    domains: set.domains, departments, fixedDepartments: set.departments.length > 0, codeMinutes: CODE_MINUTES };
}

function clean(b, set) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const f = { userId: s(b.userId, 60), name: s(b.name, 210), email: s(b.email, 210).toLowerCase(), department: s(b.department, 210) };
  if (!f.userId) throw new UserError('User ID is required.');
  if (f.userId.length > 50) throw new UserError('User ID can be at most 50 characters.');
  if (!/^[A-Za-z0-9._-]+$/.test(f.userId)) throw new UserError('User ID may use only letters, numbers, dot, dash and underscore (no spaces).');
  if (!f.name) throw new UserError('Full name is required.');
  if (f.name.length > 200) throw new UserError('Full name can be at most 200 characters.');
  if (!f.email) throw new UserError('Email address is required.');
  if (f.email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new UserError('Email address is not valid.');
  if (set.domains.length && !set.domains.some((d) => f.email.endsWith('@' + d))) {
    throw new UserError(`Please use your college email address (${set.domains.map((d) => '@' + d).join(' or ')}).`);
  }
  if (!f.department) throw new UserError('Department is required.');
  if (f.department.length > 200) throw new UserError('Department can be at most 200 characters.');
  if (set.departments.length && !set.departments.includes(f.department)) throw new UserError('Please choose your department from the list.');
  const pw = String(b.password ?? '');
  if (pw !== String(b.confirmPassword ?? '')) throw new UserError('The password and its confirmation do not match.');
  const problem = auth.passwordProblem(pw, f.userId);
  if (problem) throw new UserError(problem.replace('The new password', 'The password'));
  f.password = pw;
  return f;
}

// ---------- Emails ----------
const box = (inner) => `<div style="font-family:Arial,sans-serif;font-size:14px">${inner}</div>`;

async function sendCode(r, opts) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const t = new Date();
  await pool().query(
    `UPDATE signup_requests SET code_hash = ?, code_expires_at = ?, code_attempts = 0, codes_sent = codes_sent + 1, last_code_at = ?, updated_at = ?
     WHERE id = ?`, [sha256(`${r.id}:${code}`), addMinutes(t, CODE_MINUTES), t, t, r.id]);
  const sent = await opts.send({
    to: [r.email],
    // The code is only in the body: a code in the subject looks like spam to mail filters (and would land in the email log)
    subject: 'Confirm your email address for the IPEC HelpDesk',
    html: box(`<p>Dear ${esc(r.full_name)},</p>
      <p>You asked for an account on the IPEC HelpDesk Ticketing System with User ID ${esc(r.user_id)}.
      To confirm your email address, type this code on the sign-up page:</p>
      <p style="font-size:26px;font-weight:bold;letter-spacing:6px;font-family:Consolas,monospace">${code}</p>
      <p style="color:#666">The code works for ${CODE_MINUTES} minutes. If you did not ask for an account, you can ignore this email: no account is created.</p>`),
  });
  if (!sent) throw new UserError('The code could not be emailed right now. Please try again in a few minutes, or ask the HelpDesk admin to add your account.', 503);
}

async function notifyAdmins(r, opts) {
  const [admins] = await pool().query("SELECT email FROM users WHERE role = 'admin' AND is_active = 1 AND email <> ''");
  if (!admins.length) return;
  opts.send({
    to: admins.map((a) => a.email),
    subject: `New HelpDesk sign-up request: ${r.full_name} (${r.user_id})`,
    html: box(`<p>A new user has asked for a HelpDesk account and is waiting for approval:</p>
      <table cellpadding="6" style="border-collapse:collapse;font-size:14px">${[
        ['User ID', r.user_id], ['Name', r.full_name], ['Department', r.department], ['Email', `${r.email}${r.email_verified ? ' (checked)' : ' (not checked)'}`],
      ].map(([k, v]) => `<tr><td style="border:1px solid #ccc;background:#f4f4f4;font-weight:bold">${k}</td><td style="border:1px solid #ccc">${esc(v)}</td></tr>`).join('')}</table>
      <p>Approve or reject it on the Manage Users page: <a href="${esc(opts.appUrl)}/admin/users">${esc(opts.appUrl)}/admin/users</a></p>`),
  });
}

function decisionEmail(r, opts, approved, reason) {
  return opts.send({
    to: [r.email],
    subject: approved ? 'Your IPEC HelpDesk account is ready' : 'Your IPEC HelpDesk sign-up request',
    html: box(approved
      ? `<p>Dear ${esc(r.full_name)},</p><p>Your HelpDesk account has been approved. Sign in with User ID <b>${esc(r.user_id)}</b> and the password you chose:</p>
         <p><a href="${esc(opts.appUrl)}/login">${esc(opts.appUrl)}/login</a></p>`
      : `<p>Dear ${esc(r.full_name)},</p><p>Your request for a HelpDesk account (User ID ${esc(r.user_id)}) was not approved.</p>
         ${reason ? `<p>Reason: ${esc(reason)}</p>` : ''}<p>Please contact the HelpDesk admin if you think this is a mistake.</p>`),
  });
}

// ---------- Sign-up steps ----------
async function submit(b, ip, set, opts) {
  if (!set.enabled) throw new UserError('Sign-up is switched off. Please ask the HelpDesk admin for an account.', 403);
  const f = clean(b, set);
  const t = new Date();
  // Tidy: unfinished sign-ups older than a day are dropped
  await pool().query("DELETE FROM signup_requests WHERE status = 'unverified' AND created_at < ?", [addMinutes(t, -1440)]);

  const [[{ n }]] = await pool().query('SELECT COUNT(*) AS n FROM signup_requests WHERE request_ip = ? AND created_at > ?', [ip, addMinutes(t, -60)]);
  if (n >= MAX_PER_IP_HOUR) throw new UserError('Too many sign-ups from this network. Please try again in an hour.', 429);

  const [users] = await pool().query('SELECT user_id, email FROM users WHERE user_id = ? OR LOWER(email) = ?', [f.userId, f.email]);
  if (users.some((u) => u.user_id.toLowerCase() === f.userId.toLowerCase())) {
    throw new UserError('An account with this User ID already exists. Please sign in, or use "Forgot password".', 409);
  }
  if (users.length) throw new UserError('This email address already belongs to an account. Please sign in, or use "Forgot password".', 409);

  const [open] = await pool().query(
    "SELECT * FROM signup_requests WHERE status IN ('unverified','pending') AND (user_id = ? OR email = ?) ORDER BY id DESC", [f.userId, f.email]);
  let reuse = null;
  for (const r of open) {
    if (r.status === 'pending') {
      throw new UserError(`A sign-up request for this ${r.user_id.toLowerCase() === f.userId.toLowerCase() ? 'User ID' : 'email address'} is already waiting for admin approval.`, 409);
    }
    // An unverified request: the same person starting again replaces it; a stranger can take it over only after its code expired
    const same = r.user_id.toLowerCase() === f.userId.toLowerCase() && r.email === f.email;
    if (same && !reuse) { reuse = r; continue; }
    if (r.code_expires_at && r.code_expires_at > t) {
      throw new UserError('A sign-up for this User ID or email address was just started. Please check that email for the code, or try again in 15 minutes.', 409);
    }
    await pool().query('DELETE FROM signup_requests WHERE id = ?', [r.id]);
  }

  const status = set.verifyEmail ? 'unverified' : 'pending';
  const hash = auth.hashPassword(f.password);
  let id;
  if (reuse) {
    if (reuse.codes_sent >= MAX_CODES) throw new UserError('Too many codes were sent for this sign-up. Please try again tomorrow.', 429);
    await pool().query('UPDATE signup_requests SET user_id = ?, full_name = ?, department = ?, password_hash = ?, request_ip = ?, updated_at = ? WHERE id = ?',
      [f.userId, f.name, f.department, hash, ip, t, reuse.id]);
    id = reuse.id;
  } else {
    const [res] = await pool().query(
      `INSERT INTO signup_requests (user_id, full_name, email, department, password_hash, status, request_ip, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [f.userId, f.name, f.email, f.department, hash, status, ip, t, t]);
    id = res.insertId;
  }
  const r = await getRequest(id);
  if (set.verifyEmail) {
    await sendCode(r, opts);
    return { step: 'verify', email: r.email, codeMinutes: CODE_MINUTES };
  }
  await audit({ user_id: r.user_id }, 'signup', r.user_id, `${r.full_name}; ${r.department}; ${r.email} (email not checked: email sending is off)`);
  await notifyAdmins(r, opts);
  return { step: 'pending' };
}

async function getRequest(id, conn = pool()) {
  const [rows] = await conn.query('SELECT * FROM signup_requests WHERE id = ?', [Number(id)]);
  if (!rows.length) throw new UserError('No such sign-up request.', 404);
  return rows[0];
}

async function findUnverified(email) {
  const [rows] = await pool().query("SELECT * FROM signup_requests WHERE status = 'unverified' AND email = ? ORDER BY id DESC LIMIT 1",
    [String(email || '').trim().toLowerCase()]);
  if (!rows.length) throw new UserError('There is no sign-up waiting for a code for this email address. Please fill in the sign-up form again.', 404);
  return rows[0];
}

async function resend(b, set, opts) {
  if (!set.enabled || !set.verifyEmail) throw new UserError('Sign-up codes are not in use.', 403);
  const r = await findUnverified(b.email);
  if (r.codes_sent >= MAX_CODES) throw new UserError('Too many codes were sent for this sign-up. Please try again tomorrow.', 429);
  const wait = r.last_code_at ? Math.ceil((r.last_code_at.getTime() + RESEND_SECONDS * 1000 - Date.now()) / 1000) : 0;
  if (wait > 0) throw new UserError(`Please wait ${wait} seconds before asking for another code.`, 429);
  await sendCode(r, opts);
  return { ok: true, codeMinutes: CODE_MINUTES };
}

async function verify(b, set, opts) {
  if (!set.enabled || !set.verifyEmail) throw new UserError('Sign-up codes are not in use.', 403);
  const r = await findUnverified(b.email);
  const code = String(b.code || '').replace(/\s+/g, '');
  if (!r.code_hash || !r.code_expires_at || r.code_expires_at < new Date()) throw new UserError('This code has expired. Click "Send a new code".', 400);
  if (r.code_attempts >= MAX_CODE_TRIES) throw new UserError('Too many wrong codes. Click "Send a new code".', 429);
  const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(sha256(`${r.id}:${code}`)), Buffer.from(r.code_hash));
  if (!ok) {
    await pool().query('UPDATE signup_requests SET code_attempts = code_attempts + 1 WHERE id = ?', [r.id]);
    const left = MAX_CODE_TRIES - r.code_attempts - 1;
    throw new UserError(left > 0 ? `That code is not correct. ${left} tr${left === 1 ? 'y' : 'ies'} left.` : 'Too many wrong codes. Click "Send a new code".', 400);
  }
  const t = new Date();
  await pool().query("UPDATE signup_requests SET email_verified = 1, status = 'pending', code_hash = NULL, updated_at = ? WHERE id = ? AND status = 'unverified'", [t, r.id]);
  const done = { ...r, email_verified: 1, status: 'pending' };
  if (set.requireApproval) {
    await audit({ user_id: r.user_id }, 'signup', r.user_id, `${r.full_name}; ${r.department}; ${r.email} (email checked)`);
    await notifyAdmins(done, opts);
    return { step: 'pending' };
  }
  await createAccount(null, r.id, opts);
  return { step: 'approved', userId: r.user_id };
}

// ---------- Admin: approve / reject (Manage Users page) ----------
const toRequest = (r) => ({
  id: r.id, userId: r.user_id, name: r.full_name, email: r.email, department: r.department, status: r.status,
  emailVerified: !!r.email_verified, codesSent: r.codes_sent, createdAt: r.created_at.toISOString(),
});

// Waiting for approval, plus sign-ups whose email code was not (yet) confirmed: if the code never
// arrives (spam filter, wrong mailbox), the admin can still check the person and approve them.
async function listPending() {
  const [rows] = await pool().query("SELECT * FROM signup_requests WHERE status IN ('pending','unverified') ORDER BY status = 'unverified', created_at");
  return rows.map(toRequest);
}

async function countPending() {
  // Waiting for approval, or stuck: the email code has expired without being confirmed
  const [[{ n }]] = await pool().query(
    "SELECT COUNT(*) AS n FROM signup_requests WHERE status = 'pending' OR (status = 'unverified' AND code_expires_at < ?)", [new Date()]);
  return Number(n);
}

// actor = the admin, or null when no approval is needed
async function createAccount(actor, id, opts) {
  const conn = await pool().getConnection();
  let r;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM signup_requests WHERE id = ? FOR UPDATE', [Number(id)]);
    r = rows[0];
    if (!r) throw new UserError('No such sign-up request.', 404);
    // An admin may also approve a sign-up whose email code never arrived; without an admin, the code is required
    if (!(r.status === 'pending' || (actor && r.status === 'unverified'))) throw new UserError(`This request was already ${r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : 'changed'}.`, 409);
    const [taken] = await conn.query('SELECT id FROM users WHERE user_id = ?', [r.user_id]);
    if (taken.length) throw new UserError(`User ID ${r.user_id} already has an account. Reject this request instead.`, 409);
    const t = new Date();
    await conn.query(
      `INSERT INTO users (user_id, full_name, email, department, role, password_hash, must_change, temp_expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'user', ?, 0, NULL, ?, ?)`, [r.user_id, r.full_name, r.email, r.department, r.password_hash, t, t]);
    await conn.query("UPDATE signup_requests SET status = 'approved', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?",
      [t, actor ? actor.user_id : null, t, r.id]);
    await audit(actor || { user_id: r.user_id }, actor ? 'approve-signup' : 'signup',
      r.user_id, `${r.full_name}; ${r.department}; ${r.email}${actor ? (r.email_verified ? '' : ' (email code not confirmed)') : ' (email checked, no approval needed)'}`, conn);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err.code === 'ER_DUP_ENTRY') throw new UserError(`User ID ${r && r.user_id} already has an account. Reject this request instead.`, 409);
    throw err;
  } finally {
    conn.release();
  }
  if (actor) decisionEmail(r, opts, true);
  return { ok: true, userId: r.user_id };
}

async function reject(actor, id, reason, opts) {
  const r = await getRequest(id);
  if (!['pending', 'unverified'].includes(r.status)) throw new UserError('This request was already handled.', 409);
  reason = String(reason || '').trim().slice(0, 500);
  const t = new Date();
  const [res] = await pool().query(
    "UPDATE signup_requests SET status = 'rejected', decided_at = ?, decided_by = ?, reject_reason = ?, updated_at = ? WHERE id = ? AND status IN ('pending','unverified')",
    [t, actor.user_id, reason, t, r.id]);
  if (!res.affectedRows) throw new UserError('This request was already handled.', 409);
  await audit(actor, 'reject-signup', r.user_id, `${r.full_name}; ${r.email}${reason ? '; reason: ' + reason : ''}`);
  decisionEmail(r, opts, false, reason);
  return { ok: true, userId: r.user_id };
}

// ---------- Login help ----------
// When sign-in fails because there is no account yet, but the User ID and password match a sign-up request,
// say where that request stands. (A wrong password gets the usual "Incorrect User ID or password".)
async function loginHint(userId, password) {
  const [[acct]] = await pool().query('SELECT COUNT(*) AS n FROM users WHERE user_id = ?', [userId]);
  if (acct.n) return null;
  const [rows] = await pool().query(
    "SELECT * FROM signup_requests WHERE user_id = ? AND status IN ('unverified','pending','rejected') ORDER BY id DESC LIMIT 1", [userId]);
  const r = rows[0];
  if (!r || !auth.verifyPassword(password, r.password_hash)) return null;
  if (r.status === 'pending') return 'Your sign-up request is waiting for the HelpDesk admin to approve it. You will get an email when your account is ready.';
  if (r.status === 'unverified') return 'Your sign-up is not finished: please confirm your email address with the code we sent (use "Create an account" to get a new code).';
  return 'Your sign-up request was not approved. Please contact the HelpDesk admin.';
}

module.exports = { settings, meta, submit, resend, verify, listPending, countPending, createAccount, reject, loginHint, CODE_MINUTES };
