// Helpdesk ticket system - single-screen web app
// Runs on Node.js 18+ with MySQL for storage (npm package mysql2; tables in schema.sql).
// Start:  node server.js   then open http://localhost:3000
// Real email: fill in the smtp section of config.json and set "enabled": true (no extra install needed).

const http = require('http');
const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
// If appUrl still says localhost, use this PC's network address so links in emails work from other PCs
if (/localhost|127\.0\.0\.1/.test(config.appUrl)) {
  const found = Object.values(require('os').networkInterfaces()).flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'));
  // Prefer the college network address over this PC's Mobile Hotspot (192.168.137.x), which only nearby phones can reach
  const lan = found.find((n) => !n.address.startsWith('192.168.137.')) || found[0];
  if (lan) config.appUrl = `http://${lan.address}:${config.port}`;
}
const DATA_DIR = path.join(__dirname, 'data');
const OUTBOX = path.join(DATA_DIR, 'outbox.log');
const INDEX = path.join(__dirname, 'public', 'index.html');
const LOGIN = path.join(__dirname, 'public', 'login.html');
const BANNER = path.join(__dirname, 'public', 'ipec-banner.png');
const ADMIN_USERS = path.join(__dirname, 'public', 'admin-users.html');
const auth = require('./auth');
const usersAdmin = require('./users-admin');
const signup = require('./signup');
const bookings = require('./bookings');
const FACILITIES = path.join(__dirname, 'public', 'facilities.html');
const TEMP_DAYS = Number(config.tempPasswordDays) > 0 ? Number(config.tempPasswordDays) : 7; // how long a temporary password works
const STATUSES = ['Open', 'In Progress', 'Resolved', 'Closed'];
const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const BLOCKS = Array.isArray(config.blocks) && config.blocks.length ? config.blocks.map(String) : ['A', 'B', 'C', 'D'];

// ---------- Storage: MySQL database (tables: tickets, ticket_history) ----------
fs.mkdirSync(DATA_DIR, { recursive: true }); // still holds the email log
const db = require('./db');

// ---------- Email ----------
// Sending uses the built-in SMTP client in smtp.js, so nothing extra needs installing.
const { sendMail } = require('./smtp');
let emailReady = false;
let emailNote = 'smtp.enabled is false in config.json';
if (config.smtp.enabled) {
  config.smtp.pass = String(config.smtp.pass || '').replace(/\s+/g, ''); // Gmail shows App Passwords with spaces
  if (!config.smtp.host || !config.smtp.user) emailNote = 'smtp host or user is missing in config.json';
  else if (!config.smtp.pass || /PASTE|change-me/i.test(config.smtp.pass)) emailNote = 'the App Password has not been entered in config.json yet';
  else emailReady = true;
}

// Automatic emails (new ticket, confirmation, status change, sign-up) go from the "noReply" mailbox in config.json,
// e.g. NoReply@ipec.org.in. Until its App Password is filled in (or if its login fails), they go from the main smtp account.
let noReply = null;
let noReplyNote = '';
if (config.noReply && config.noReply.user) {
  const pass = String(config.noReply.pass || '').replace(/\s+/g, '');
  if (!pass || /PASTE|change-me/i.test(pass)) noReplyNote = `password for ${config.noReply.user} not entered yet, using the main account`;
  else {
    noReply = { ...config.smtp, ...config.noReply, pass, from: config.noReply.from || config.noReply.user, replyTo: config.noReply.replyTo ?? '' };
    noReplyNote = `automatic emails go from ${noReply.from}`;
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const deptLabel = (c) => config.departments[c]?.label || c;
const deptEmails = (c) => config.departments[c]?.emails || [];
// Who gets a department's ticket emails: the support mailbox(es) under that department in config.json
// (e.g. IT.Support@ipec.org.in for Network/IT), plus any active staff mapped to it (Manage Users -> Staff -> Handles)
async function deptRecipients(c) {
  const [rows] = await db.pool().query(
    `SELECT u.email FROM user_departments d JOIN users u ON u.id = d.user_ref
     WHERE d.category = ? AND u.role = 'staff' AND u.is_active = 1 AND u.email <> ''`, [c]);
  return [...deptEmails(c), ...rows.map((r) => r.email)];
}
const ticketLink = (t) => `${config.appUrl}/?t=${encodeURIComponent(t.id)}`;
const fmt = (iso) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function ticketTable(t) {
  const rows = [
    ['Ticket No.', t.id], ['Problem type', deptLabel(t.category)], ['Priority', t.priority],
    ['Status', t.status], ['Raised by', `${t.name} (${t.empId})`], ['Department', t.empDept || '-'],
    ...(t.roomNo ? [['Block', t.block], ['Room number', t.roomNo]] : [['Location', t.location]]), ['Contact', [t.phone, t.email].filter(Boolean).join(' / ') || '-'],
    ['Raised on', fmt(t.createdAt)], ['Problem', t.description],
  ];
  return `<table cellpadding="6" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">${
    rows.map(([k, v]) => `<tr><td style="border:1px solid #ccc;background:#f4f4f4;font-weight:bold">${esc(k)}</td><td style="border:1px solid #ccc">${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')
  }</table><p style="font-family:Arial,sans-serif;font-size:14px;margin:16px 0"><a href="${esc(ticketLink(t))}" style="background:#1a5fb4;color:#fff;padding:9px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open ticket ${esc(t.id)}</a></p>
  <p style="font-family:Arial,sans-serif;font-size:12px;color:#666">Or copy this link: ${esc(ticketLink(t))}</p>`;
}

// Returns true only when the email really went out (false in test mode or on failure)
async function send({ to, cc = [], subject, html }) {
  to = [...new Set(to.filter(Boolean))];
  cc = [...new Set(cc.filter((a) => a && !to.includes(a)))];
  if (!to.length) return false;
  const stamp = new Date().toISOString();
  if (!emailReady) {
    // Test mode: write the full email to data/outbox.log instead of sending it
    fs.appendFileSync(OUTBOX, `[${stamp}] TEST MODE (not sent)\nTo: ${to.join(', ')}\nCc: ${cc.join(', ') || '-'}\nSubject: ${subject}\n\n${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n${'-'.repeat(70)}\n`);
    console.log(`[email test mode] To: ${to.join(', ')} | Cc: ${cc.join(', ') || '-'} | ${subject}`);
    return false;
  }
  const own = noReply;
  if (own) {
    try {
      await sendMail(own, { to, cc, subject, html });
      fs.appendFileSync(OUTBOX, `[${stamp}] SENT as ${own.user} | To: ${to.join(', ')} | Cc: ${cc.join(', ') || '-'} | ${subject}\n`);
      return true;
    } catch (err) {
      // The no-reply mailbox failed (e.g. wrong App Password): send from the main account instead
      console.error(`Email from ${own.user} failed, sending from the main account instead:`, err.message);
      fs.appendFileSync(OUTBOX, `[${stamp}] FAILED as ${own.user}, retrying from main account | ${subject} | ${err.message}\n`);
    }
  }
  try {
    await sendMail(config.smtp, { to, cc, subject, html });
    fs.appendFileSync(OUTBOX, `[${stamp}] SENT | To: ${to.join(', ')} | Cc: ${cc.join(', ') || '-'} | ${subject}\n`);
    return true;
  } catch (err) {
    // The ticket is already saved; a mail failure is logged, never lost silently
    console.error('Email failed:', err.message);
    fs.appendFileSync(OUTBOX, `[${stamp}] FAILED | ${subject} | ${err.message}\n`);
    return false;
  }
}

// ---------- Request handling ----------
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
// For slow work (a large import): sends a blank every 15 seconds so the browser does not give up waiting.
// Blanks before JSON are ignored. After the first blank the status is already 200, so a failure is sent as { error }.
async function jsonWhenDone(res, work, everyMs = 15000) {
  const beat = setInterval(() => {
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.write(' ');
  }, everyMs);
  try {
    const body = await work;
    if (res.headersSent) res.end(JSON.stringify(body)); else json(res, 200, body);
  } catch (err) {
    if (!res.headersSent) throw err; // the usual error handling answers
    console.error('Long request failed:', err.message);
    res.end(JSON.stringify({ error: 'The import stopped part way because of a problem on the server. Check the list to see who was added.' }));
  } finally { clearInterval(beat); }
}
function readBody(req, max = 50000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > max) { reject(new Error('Request too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid request.')); } });
    req.on('error', reject);
  });
}

async function createTicket(b, user) {
  const required = { name: 'Name', empId: 'Employee ID', category: 'Problem type', block: 'Block', roomNo: 'Room number', description: 'Problem description' };
  for (const [k, label] of Object.entries(required)) {
    if (!String(b[k] || '').trim()) return { error: `${label} is required.` };
  }
  if (!config.departments[b.category]) return { error: 'Unknown problem type.' };
  if (!BLOCKS.includes(b.block)) return { error: 'Please choose a valid block.' };
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) return { error: 'Email address is not valid.' };

  const clean = (v, n = 200) => String(v || '').trim().slice(0, n);
  const roomNo = clean(b.roomNo, 20);
  const t = await db.createTicket({
    createdBy: user.id, // the ticket belongs to the signed-in account
    name: clean(b.name), empId: clean(b.empId, 50), email: clean(b.email), phone: clean(b.phone, 50),
    empDept: clean(b.empDept), block: b.block, roomNo,
    location: `Block ${b.block}, Room ${roomNo}`, // kept for emails and the list, and for older tickets
    category: b.category, priority: PRIORITIES.includes(b.priority) ? b.priority : 'Medium',
    description: clean(b.description, 2000),
  });

  // Concerned department's staff in To, higher management in Cc
  send({
    to: await deptRecipients(t.category),
    cc: config.notifyManagementOn.includes('created') ? config.management : [],
    subject: `[${t.priority}] New ${deptLabel(t.category)} ticket ${t.id} - ${t.location}`,
    html: `<p style="font-family:Arial,sans-serif">A new ticket has been raised for the <b>${esc(deptLabel(t.category))}</b> department.</p>${ticketTable(t)}`,
  });
  // Confirmation to the employee who raised it
  if (t.email) send({
    to: [t.email],
    subject: `Your ticket ${t.id} has been registered`,
    html: `<p style="font-family:Arial,sans-serif">Dear ${esc(t.name)},<br>Your complaint has been registered and sent to the ${esc(deptLabel(t.category))} department.</p>${ticketTable(t)}`,
  });
  return { ticket: t };
}

async function updateTicket(id, b, user) {
  if (!STATUSES.includes(b.status)) return { code: 400, error: 'Invalid status.' };
  const by = String(b.by || '').trim().slice(0, 100);
  if (!by) return { code: 400, error: 'Please enter your name in "Updated by".' };
  const remark = String(b.remark || '').trim().slice(0, 500);
  const r = await db.updateStatus(id, b.status, by, remark, user);
  if (!r) return { code: 404, error: 'Ticket not found.' };
  const { ticket: t, old } = r;

  if (old !== b.status) {
    const change = `<p style="font-family:Arial,sans-serif">Ticket <b>${esc(t.id)}</b> changed from <b>${esc(old)}</b> to <b>${esc(b.status)}</b> by ${esc(by)}.${remark ? `<br>Remark: ${esc(remark)}` : ''}</p>`;
    // Department (and management) copy
    send({
      to: await deptRecipients(t.category), cc: config.notifyManagementOn.includes('status') ? config.management : [],
      subject: `Ticket ${t.id} is now ${b.status} - ${deptLabel(t.category)}`,
      html: change + ticketTable(t),
    });
    // Separate update to the employee who raised the ticket
    if (config.emailEmployeeOnStatusChange !== false && t.email) send({
      to: [t.email],
      subject: `Your ticket ${t.id} is now ${b.status}`,
      html: `<p style="font-family:Arial,sans-serif">Dear ${esc(t.name)},</p>${change}${ticketTable(t)}`,
    });
  }
  return { ticket: t };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const page = (file, type = 'text/html; charset=utf-8', cache = 'no-store') => {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    fs.createReadStream(file).pipe(res);
  };
  const redirect = (to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  try {
    // Changes must come from this app's own pages as JSON (blocks forms posted from other sites)
    if (!['GET', 'HEAD'].includes(req.method) && !/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      return json(res, 415, { error: 'Requests must be sent as JSON.' });
    }

    // ---------- Pages and API calls that work without signing in ----------
    if (req.method === 'GET' && p === '/ipec-banner.png') return page(BANNER, 'image/png', 'public, max-age=86400');
    // Home-screen icon and install details, so phones can add the HelpDesk like an app
    if (req.method === 'GET' && ['/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'].includes(p)) return page(path.join(__dirname, 'public', p.slice(1)), 'image/png', 'public, max-age=86400');
    if (req.method === 'GET' && p === '/favicon.ico') return page(path.join(__dirname, 'public', 'icon-192.png'), 'image/png', 'public, max-age=86400');
    if (req.method === 'GET' && p === '/manifest.webmanifest') return page(path.join(__dirname, 'public', 'manifest.webmanifest'), 'application/manifest+json', 'public, max-age=3600');
    // The address phones and other computers use (shown on the sign-in page of the PC)
    if (req.method === 'GET' && p === '/api/app-url') return json(res, 200, { appUrl: config.appUrl });
    if (req.method === 'GET' && ['/login', '/forgot-password', '/reset-password', '/signup'].includes(p)) {
      if ((p === '/login' || p === '/signup') && await auth.currentUser(req)) return redirect('/');
      return page(LOGIN);
    }
    // ---------- Sign-up (first-time users) ----------
    if (p.startsWith('/api/signup')) {
      const set = signup.settings(config, emailReady);
      const opts = { send, appUrl: config.appUrl };
      if (req.method === 'GET' && p === '/api/signup/meta') return json(res, 200, await signup.meta(set));
      if (req.method === 'POST' && p === '/api/signup') {
        const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
        return json(res, 200, await signup.submit(await readBody(req), ip, set, opts));
      }
      if (req.method === 'POST' && p === '/api/signup/verify') return json(res, 200, await signup.verify(await readBody(req), set, opts));
      if (req.method === 'POST' && p === '/api/signup/resend') return json(res, 200, await signup.resend(await readBody(req), set, opts));
    }
    // Change password is only for signed-in users (Change Password button on the home screen, or a forced change after a temporary password)
    if (req.method === 'GET' && p === '/change-password') {
      if (!(await auth.currentUser(req))) return redirect('/login?next=%2Fchange-password');
      return page(LOGIN);
    }
    if (req.method === 'POST' && p === '/api/login') {
      const b = await readBody(req);
      const uid = String(b.userId || '').trim(), pw = String(b.password || '');
      const r = await auth.login(uid, pw);
      if (r.error) {
        // No account yet, but a sign-up request with this User ID and password: say where it stands
        const hint = /^Incorrect/.test(r.error) && uid && pw ? await signup.loginHint(uid, pw) : null;
        return json(res, 401, { error: hint || r.error });
      }
      res.setHeader('Set-Cookie', auth.sessionCookie(r.token));
      return json(res, 200, { user: r.user });
    }
    if (req.method === 'POST' && p === '/api/logout') {
      await auth.logout(req);
      res.setHeader('Set-Cookie', auth.clearCookie());
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/forgot-password') {
      const b = await readBody(req);
      await auth.requestReset(String(b.userId || '').trim(), config.appUrl, send);
      return json(res, 200, { ok: true }); // same answer whether or not the ID exists
    }
    if (req.method === 'POST' && p === '/api/reset-password') {
      const r = await auth.resetPassword(await readBody(req));
      return r.error ? json(res, 400, { error: r.error }) : json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/change-password') {
      const signedIn = await auth.currentUser(req);
      if (!signedIn) return json(res, 401, { error: 'Please sign in first, then use Change Password on the home screen.' });
      const r = await auth.changePassword(signedIn, await readBody(req));
      if (r.error) return json(res, 400, { error: r.error });
      res.setHeader('Set-Cookie', auth.sessionCookie(r.token));
      return json(res, 200, { user: r.user });
    }

    // ---------- Everything below needs a signed-in user ----------
    const user = await auth.currentUser(req);
    if (p === '/api/me') {
      if (!user) return json(res, 401, { error: 'Please sign in.' });
      return json(res, 200, { ...auth.publicUser(user), departments: await db.staffCategories(user) }); // staff: departments they handle
    }
    if (!user) {
      if (p.startsWith('/api/')) return json(res, 401, { error: 'Your session has ended. Please sign in again.' });
      const back = p + url.search; // e.g. /?t=TKT-0042 from an email link
      return redirect('/login' + (back === '/' ? '' : `?next=${encodeURIComponent(back)}`));
    }
    if (user.must_change) {
      if (p.startsWith('/api/')) return json(res, 403, { error: 'Please change your password first.' });
      return redirect('/change-password');
    }
    req.user = user;

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return page(INDEX);
    if (req.method === 'GET' && url.pathname === '/api/meta') {
      return json(res, 200, {
        companyName: config.companyName,
        categories: Object.entries(config.departments).map(([key, d]) => ({ key, label: d.label })),
        statuses: STATUSES, priorities: PRIORITIES, blocks: BLOCKS,
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/tickets') {
      return json(res, 200, await db.listTickets(req.user)); // own tickets (admin: all), newest first
    }
    if (req.method === 'POST' && url.pathname === '/api/tickets') {
      const r = await createTicket(await readBody(req), req.user);
      return r.error ? json(res, 400, { error: r.error }) : json(res, 201, r.ticket);
    }
    const m = url.pathname.match(/^\/api\/tickets\/(TKT-\d+)$/);
    if (req.method === 'PATCH' && m) {
      const b = await readBody(req);
      b.by = req.user.full_name; // "Updated by" is always the signed-in person
      const r = await updateTicket(m[1], b, req.user); // someone else's ticket answers "not found"
      return r.error ? json(res, r.code, { error: r.error }) : json(res, 200, r.ticket);
    }

    // ---------- Facility Booking (everyone signed in; approvals and halls: admin) ----------
    if (p === '/facilities' || p.startsWith('/api/bookings') || p === '/api/facilities') {
      const set = bookings.settings(config);
      const opts = { send, appUrl: config.appUrl };
      if (req.method === 'GET' && p === '/facilities') return page(FACILITIES);
      if (req.method === 'GET' && p === '/api/facilities') {
        return json(res, 200, { facilities: await bookings.listFacilities(user.role === 'admin'), settings: set });
      }
      if (req.method === 'GET' && p === '/api/bookings') return json(res, 200, await bookings.listRange(user, url.searchParams.get('from'), url.searchParams.get('to')));
      if (req.method === 'GET' && p === '/api/bookings/mine') return json(res, 200, await bookings.listMine(user));
      if (req.method === 'POST' && p === '/api/bookings/check') return json(res, 200, await bookings.check(await readBody(req), set));
      if (req.method === 'POST' && p === '/api/bookings') return json(res, 201, await bookings.create(user, await readBody(req), set, opts));
      const cm = p.match(/^\/api\/bookings\/(\d+)\/cancel$/);
      if (req.method === 'POST' && cm) return json(res, 200, await bookings.cancel(user, cm[1], (await readBody(req)).reason, opts));
    }

    // ---------- Manage Users (admin only) ----------
    if (p === '/admin/users' || p.startsWith('/api/admin/')) {
      if (user.role !== 'admin') {
        return p.startsWith('/api/') ? json(res, 403, { error: 'Only an admin can manage users.' }) : redirect('/');
      }
      if (req.method === 'GET' && p === '/admin/users') return page(ADMIN_USERS);
      const opts = { send, appUrl: config.appUrl, tempDays: TEMP_DAYS, departments: config.departments };
      if (req.method === 'GET' && p === '/api/admin/users') {
        return json(res, 200, { users: await usersAdmin.listUsers(), tempDays: TEMP_DAYS, emailReady,
          departments: Object.entries(config.departments).map(([key, d]) => ({ key, label: d.label })) });
      }
      if (req.method === 'GET' && p === '/api/admin/signups') return json(res, 200, { requests: await signup.listPending(), settings: signup.settings(config, emailReady) });
      if (req.method === 'GET' && p === '/api/admin/signups/count') return json(res, 200, { pending: await signup.countPending() });
      // Facility Booking: approvals and the list of halls
      if (req.method === 'GET' && p === '/api/admin/bookings/pending') return json(res, 200, await bookings.listPending(user));
      if (req.method === 'GET' && p === '/api/admin/bookings/count') return json(res, 200, { pending: await bookings.countPending() });
      const bm = p.match(/^\/api\/admin\/bookings\/(\d+)\/(approve|reject)$/);
      if (req.method === 'POST' && bm) return json(res, 200, await bookings.decide(user, bm[1], bm[2] === 'approve', (await readBody(req)).reason, { send, appUrl: config.appUrl }));
      if (req.method === 'POST' && p === '/api/admin/facilities') return json(res, 201, await bookings.saveFacility(0, await readBody(req)));
      const fm = p.match(/^\/api\/admin\/facilities\/(\d+)$/);
      if (req.method === 'PATCH' && fm) return json(res, 200, await bookings.saveFacility(fm[1], await readBody(req)));
      const sm = p.match(/^\/api\/admin\/signups\/(\d+)\/(approve|reject)$/);
      if (req.method === 'POST' && sm) {
        if (sm[2] === 'approve') return json(res, 200, await signup.createAccount(user, sm[1], opts));
        return json(res, 200, await signup.reject(user, sm[1], (await readBody(req)).reason, opts));
      }
      if (req.method === 'GET' && p === '/api/admin/audit') return json(res, 200, await usersAdmin.listAudit());
      if (req.method === 'POST' && p === '/api/admin/users') return json(res, 201, await usersAdmin.createUser(user, await readBody(req), opts));
      if (req.method === 'POST' && p === '/api/admin/users/import') {
        const b = await readBody(req, 800000); // up to 1000 rows
        return await jsonWhenDone(res, usersAdmin.importUsers(user, b.rows, opts).then((results) => ({ results })));
      }
      const um = p.match(/^\/api\/admin\/users\/(\d+)(?:\/(reset-password|disable|enable|unlock))?$/);
      if (um) {
        const [, id, act] = um;
        if (req.method === 'PATCH' && !act) return json(res, 200, await usersAdmin.updateUser(user, id, await readBody(req), opts));
        if (req.method === 'DELETE' && !act) return json(res, 200, await usersAdmin.deleteUser(user, id));
        if (req.method === 'POST' && act === 'reset-password') return json(res, 200, await usersAdmin.resetPassword(user, id, opts));
        if (req.method === 'POST' && (act === 'disable' || act === 'enable')) return json(res, 200, await usersAdmin.setActive(user, id, act === 'enable'));
        if (req.method === 'POST' && act === 'unlock') return json(res, 200, await usersAdmin.unlock(user, id));
      }
    }
    json(res, 404, { error: 'Not found.' });
  } catch (err) {
    if (err instanceof usersAdmin.UserError) return json(res, err.code, { error: err.message, ...(err.extra || {}) });
    if (err.sqlState || /^(ER_|ECONNREFUSED|PROTOCOL_)/.test(err.code || '')) {
      // Database problem: log the detail, show the user a plain message
      console.error('Database error:', err.code, err.message);
      return json(res, 500, { error: 'The database is not available right now. Please try again in a minute.' });
    }
    json(res, 400, { error: err.message || 'Bad request.' });
  }
});

// Connect to MySQL first. At Windows start-up the MySQL service may still be starting, so keep retrying.
async function start() {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.init(config.database || {});
      break;
    } catch (err) {
      console.error(`MySQL not reachable (attempt ${attempt}): ${err.code || ''} ${err.message}`);
      if (/ER_ACCESS_DENIED|ER_BAD_DB_ERROR/.test(err.code || '')) {
        console.error('Check the "database" section of config.json (user, password, database name).');
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  server.listen(config.port, () => {
    console.log(`Helpdesk running at http://localhost:${config.port}`);
    console.log(`Other computers on the network: ${config.appUrl}`);
    console.log(`Storage: MySQL database "${(config.database || {}).database || 'helpdesk'}" on ${(config.database || {}).host || '127.0.0.1'}`);
    if (emailReady) console.log(`Email is ON: sending as ${config.smtp.from || config.smtp.user} (signed in as ${config.smtp.user}) via ${config.smtp.host}:${config.smtp.port}${config.smtp.replyTo ? `, replies go to ${config.smtp.replyTo}` : ''}`);
    else console.log(`Email is in TEST MODE (${emailNote}): emails are written to data/outbox.log instead of being sent.`);
    if (emailReady && noReplyNote) console.log(`No-reply email: ${noReplyNote}`);
  });
}
start();
