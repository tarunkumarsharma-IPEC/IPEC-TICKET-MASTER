// Facility Booking: seminar / conference halls that staff book for meetings (tables facilities, bookings; see facilities.sql).
//
// Everyone signed in can see the calendar of all pending and approved bookings, book a hall and cancel their own bookings.
// Admins approve or reject requests and manage the list of halls.
//
// Rules:
//  - no two pending / approved bookings of the same hall may overlap (checked inside a transaction);
//  - only within booking hours (config.json "booking.openTime" / "closeTime", default 08:00-18:00), in 15-minute steps;
//  - not in the past, and at most "booking.maxDaysAhead" days ahead (default 60);
//  - a hall with needs_approval = 0 is confirmed at once, otherwise an admin approves it.
// Times are the college's local time, stored and returned as "YYYY-MM-DD HH:MM" text (no time-zone conversion).

const db = require('./db');
const { UserError } = require('./users-admin');
const esc = require('./auth').escapeHtml;

const pool = () => db.pool();
const REQUIREMENTS = ['Projector', 'Microphone / sound', 'Video conferencing', 'AC', 'Refreshments', 'Seating arrangement'];
const STEP = 15; // minutes
const pad = (n) => String(n).padStart(2, '0');
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localStamp = (d) => `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtTime = (hhmm) => { const m = toMin(hhmm); const h = Math.floor(m / 60); return `${h % 12 || 12}:${pad(m % 60)} ${h < 12 ? 'am' : 'pm'}`; };
const fmtDate = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function settings(config) {
  const b = config.booking || {};
  const time = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : d);
  const openTime = time(b.openTime, '08:00'), closeTime = time(b.closeTime, '18:00');
  return {
    enabled: b.enabled !== false,
    openTime, closeTime: toMin(closeTime) > toMin(openTime) ? closeTime : '18:00',
    maxDaysAhead: Number(b.maxDaysAhead) > 0 ? Math.floor(Number(b.maxDaysAhead)) : 60,
    requirements: REQUIREMENTS,
  };
}

// ---------- Reading ----------
const SELECT_BOOKING = `
  SELECT b.id, b.facility_id, f.name AS facility, b.title, b.attendees, b.requirements, b.contact_phone, b.status, b.reason,
         b.decided_by, DATE_FORMAT(b.start_at, '%Y-%m-%d %H:%i') AS start, DATE_FORMAT(b.end_at, '%Y-%m-%d %H:%i') AS end,
         b.created_at, b.booked_by, u.user_id AS by_user_id, u.full_name AS by_name, u.department AS by_dept, u.email AS by_email,
         f.capacity
  FROM bookings b JOIN facilities f ON f.id = b.facility_id LEFT JOIN users u ON u.id = b.booked_by`;

function toBooking(r, me) {
  return {
    id: r.id, facilityId: r.facility_id, facility: r.facility, title: r.title, attendees: r.attendees,
    requirements: r.requirements ? r.requirements.split(', ').filter(Boolean) : [], status: r.status, reason: r.reason,
    date: r.start.slice(0, 10), start: r.start.slice(11), end: r.end.slice(11),
    bookedBy: r.by_name || '(deleted account)', department: r.by_dept || '', capacity: r.capacity,
    createdAt: r.created_at.toISOString(),
    mine: !!me && r.booked_by === me.id,
    // contact details only for the person who booked it and for admins
    ...(me && (me.role === 'admin' || r.booked_by === me.id) ? { phone: r.contact_phone, userId: r.by_user_id, email: r.by_email } : {}),
  };
}

const toFacility = (r) => ({
  id: r.id, name: r.name, block: r.block, room: r.room, capacity: r.capacity, equipment: r.equipment, notes: r.notes,
  needsApproval: !!r.needs_approval, active: !!r.is_active,
});

async function listFacilities(all = false) {
  const [rows] = await pool().query(`SELECT * FROM facilities ${all ? '' : 'WHERE is_active = 1'} ORDER BY name`);
  return rows.map(toFacility);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function validDate(s) {
  if (!DAY.test(String(s || ''))) return false;
  const d = new Date(`${s}T12:00:00`);
  return !Number.isNaN(d.getTime()) && localDate(d) === s;
}

// Pending and approved bookings between two dates (inclusive), for the calendar
async function listRange(me, from, to) {
  if (!validDate(from) || !validDate(to) || to < from) throw new UserError('Please choose a valid date range.');
  if ((new Date(`${to}T12:00:00`) - new Date(`${from}T12:00:00`)) / 86400000 > 62) throw new UserError('Choose at most two months at a time.');
  const [rows] = await pool().query(`${SELECT_BOOKING}
    WHERE b.status IN ('pending','approved') AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`,
  [`${to} 23:59:59`, `${from} 00:00:00`]);
  return rows.map((r) => toBooking(r, me));
}

async function listMine(me) {
  const [rows] = await pool().query(`${SELECT_BOOKING} WHERE b.booked_by = ? ORDER BY b.start_at DESC LIMIT 100`, [me.id]);
  return rows.map((r) => toBooking(r, me));
}

async function listPending(me) {
  const [rows] = await pool().query(`${SELECT_BOOKING} WHERE b.status = 'pending' AND b.end_at > ? ORDER BY b.start_at`, [localStamp(new Date())]);
  return rows.map((r) => toBooking(r, me));
}

async function countPending() {
  const [[{ n }]] = await pool().query("SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending' AND end_at > ?", [localStamp(new Date())]);
  return Number(n);
}

// ---------- Checking a request ----------
function cleanRequest(b, set) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const f = {
    facilityId: Number(b.facilityId), date: s(b.date, 10), start: s(b.start, 5), end: s(b.end, 5),
    title: s(b.title, 210), attendees: Number(b.attendees || 0), phone: s(b.phone, 40),
    requirements: (Array.isArray(b.requirements) ? b.requirements : []).filter((x) => REQUIREMENTS.includes(x)),
  };
  if (!Number.isInteger(f.facilityId) || f.facilityId <= 0) throw new UserError('Please choose a facility.');
  if (!validDate(f.date)) throw new UserError('Please choose a valid date.');
  const tm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!tm.test(f.start) || !tm.test(f.end)) throw new UserError('Please choose a start and end time.');
  const a = toMin(f.start), e = toMin(f.end);
  if (a % STEP || e % STEP) throw new UserError(`Times must be in ${STEP}-minute steps (for example 10:00, 10:15, 10:30).`);
  if (e <= a) throw new UserError('The end time must be after the start time.');
  if (a < toMin(set.openTime) || e > toMin(set.closeTime)) {
    throw new UserError(`Facilities can be booked between ${fmtTime(set.openTime)} and ${fmtTime(set.closeTime)}.`);
  }
  const now = new Date();
  if (`${f.date} ${f.start}` <= localStamp(now)) throw new UserError('That time has already passed. Please choose a later time.');
  const last = new Date(now); last.setDate(last.getDate() + set.maxDaysAhead);
  if (f.date > localDate(last)) throw new UserError(`Bookings can be made at most ${set.maxDaysAhead} days ahead.`);
  return f;
}

function cleanDetails(f) {
  if (!f.title) throw new UserError('Please enter the purpose or meeting title.');
  if (f.title.length > 200) throw new UserError('The title can be at most 200 characters.');
  if (!Number.isInteger(f.attendees) || f.attendees < 1 || f.attendees > 5000) throw new UserError('Please enter the expected number of people (1 to 5000).');
  if (f.phone.length > 30) throw new UserError('The phone number is too long.');
}

async function getFacility(id, conn = pool(), lock = false) {
  const [rows] = await conn.query(`SELECT * FROM facilities WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [Number(id)]);
  if (!rows.length) throw new UserError('No such facility.', 404);
  return rows[0];
}

// Overlapping pending / approved bookings of the hall, and the free gaps that day
async function slotInfo(f, set, conn = pool(), exceptId = 0) {
  const [clash] = await conn.query(`${SELECT_BOOKING}
    WHERE b.facility_id = ? AND b.status IN ('pending','approved') AND b.id <> ? AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`,
  [f.facilityId, exceptId, `${f.date} ${f.end}`, `${f.date} ${f.start}`]);
  const [day] = await conn.query(
    `SELECT DATE_FORMAT(start_at, '%H:%i') AS s, DATE_FORMAT(end_at, '%H:%i') AS e FROM bookings
     WHERE facility_id = ? AND status IN ('pending','approved') AND id <> ? AND start_at < ? AND end_at > ? ORDER BY start_at`,
    [f.facilityId, exceptId, `${f.date} 23:59:59`, `${f.date} 00:00:00`]);
  // Free gaps of at least 30 minutes within booking hours, not in the past
  const now = new Date();
  let cursor = toMin(set.openTime);
  if (f.date === localDate(now)) cursor = Math.max(cursor, Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / STEP) * STEP);
  const close = toMin(set.closeTime), free = [];
  for (const d of day) {
    const s = toMin(d.s), e = toMin(d.e);
    if (s - cursor >= 30) free.push({ start: toHHMM(cursor), end: toHHMM(Math.min(s, close)) });
    cursor = Math.max(cursor, e);
  }
  if (close - cursor >= 30) free.push({ start: toHHMM(cursor), end: toHHMM(close) });
  return { clashes: clash.map((r) => ({ title: r.title, start: r.start.slice(11), end: r.end.slice(11), status: r.status, bookedBy: r.by_name || '', department: r.by_dept || '' })), free };
}

// Live check from the booking form: is this slot free?
async function check(b, set) {
  const f = cleanRequest(b, set);
  const fac = await getFacility(f.facilityId);
  if (!fac.is_active) throw new UserError('This facility cannot be booked at the moment.');
  const info = await slotInfo(f, set);
  return { ok: !info.clashes.length, ...info, overCapacity: !!(fac.capacity && f.attendees > fac.capacity), capacity: fac.capacity };
}

// ---------- Emails ----------
const box = (inner) => `<div style="font-family:Arial,sans-serif;font-size:14px">${inner}</div>`;
function detailTable(r) {
  const rows = [['Facility', r.facility], ['Date', fmtDate(r.date)], ['Time', `${fmtTime(r.start)} – ${fmtTime(r.end)}`],
    ['Purpose', r.title], ['People', r.attendees], ['Requirements', r.requirements.join(', ') || '-'], ['Booked by', `${r.bookedBy}${r.department ? ' (' + r.department + ')' : ''}`]];
  return `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">${rows.map(([k, v]) =>
    `<tr><td style="border:1px solid #ccc;background:#f4f4f4;font-weight:bold">${k}</td><td style="border:1px solid #ccc">${esc(v)}</td></tr>`).join('')}</table>`;
}
const pageLink = (opts) => `<p>Facility calendar: <a href="${esc(opts.appUrl)}/facilities">${esc(opts.appUrl)}/facilities</a></p>`;

function mailBooker(r, opts, subject, intro) {
  if (!r.email) return;
  opts.send({ to: [r.email], subject, html: box(`<p>Dear ${esc(r.bookedBy)},</p><p>${intro}</p>${detailTable(r)}${pageLink(opts)}`) });
}
async function mailAdmins(r, opts) {
  const [admins] = await pool().query("SELECT email FROM users WHERE role = 'admin' AND is_active = 1 AND email <> ''");
  if (!admins.length) return;
  opts.send({
    to: admins.map((a) => a.email),
    subject: `Booking request: ${r.facility}, ${fmtDate(r.date)} ${fmtTime(r.start)}–${fmtTime(r.end)}`,
    html: box(`<p>A new facility booking is waiting for approval:</p>${detailTable(r)}
      ${r.capacity && r.attendees > r.capacity ? `<p style="color:#b45309"><b>Note:</b> ${r.attendees} people, but the hall seats ${r.capacity}.</p>` : ''}
      <p>Approve or reject it on the Facility Booking page: <a href="${esc(opts.appUrl)}/facilities">${esc(opts.appUrl)}/facilities</a></p>`),
  });
}

async function getBooking(id, me, conn = pool()) {
  const [rows] = await conn.query(`${SELECT_BOOKING} WHERE b.id = ?`, [Number(id)]);
  if (!rows.length) throw new UserError('No such booking.', 404);
  return toBooking(rows[0], me);
}

// ---------- Changes ----------
async function create(me, b, set, opts) {
  if (!set.enabled) throw new UserError('Facility booking is switched off.', 403);
  const f = cleanRequest(b, set);
  cleanDetails(f);
  const conn = await pool().getConnection();
  let id, fac;
  try {
    await conn.beginTransaction();
    fac = await getFacility(f.facilityId, conn, true); // locks the hall, so two people cannot grab the same slot at once
    if (!fac.is_active) throw new UserError('This facility cannot be booked at the moment.');
    const info = await slotInfo(f, set, conn);
    if (info.clashes.length) {
      const c = info.clashes[0];
      const err = new UserError(`${fac.name} is already booked ${fmtTime(c.start)} – ${fmtTime(c.end)} for "${c.title}". Please choose another time.`, 409);
      err.extra = info;
      throw err;
    }
    const t = new Date();
    const [res] = await conn.query(
      `INSERT INTO bookings (facility_id, booked_by, title, attendees, requirements, contact_phone, start_at, end_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [f.facilityId, me.id, f.title, f.attendees, f.requirements.join(', '), f.phone, `${f.date} ${f.start}:00`, `${f.date} ${f.end}:00`,
        fac.needs_approval ? 'pending' : 'approved', t, t]);
    id = res.insertId;
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  const r = await getBooking(id, me);
  if (r.status === 'approved') mailBooker(r, opts, `Booking confirmed: ${r.facility}, ${fmtDate(r.date)}`, 'Your booking is confirmed.');
  else {
    mailBooker(r, opts, `Booking request received: ${r.facility}, ${fmtDate(r.date)}`, 'Your booking request has been received. The slot is held for you while the HelpDesk admin approves it; you will get another email then.');
    await mailAdmins(r, opts);
  }
  return r;
}

async function decide(admin, id, approve, reason, opts) {
  reason = String(reason || '').trim().slice(0, 500);
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [Number(id)]);
    if (!rows.length) throw new UserError('No such booking.', 404);
    if (rows[0].status !== 'pending') throw new UserError(`This booking is already ${rows[0].status}.`, 409);
    await conn.query('UPDATE bookings SET status = ?, decided_by = ?, decided_at = ?, reason = ?, updated_at = ? WHERE id = ?',
      [approve ? 'approved' : 'rejected', admin.user_id, new Date(), approve ? '' : reason, new Date(), rows[0].id]);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  const r = await getBooking(id, admin);
  if (approve) mailBooker(r, opts, `Booking approved: ${r.facility}, ${fmtDate(r.date)}`, 'Your booking has been approved.');
  else mailBooker(r, opts, `Booking not approved: ${r.facility}, ${fmtDate(r.date)}`, `Your booking request was not approved.${reason ? ` Reason: ${esc(reason)}` : ''} The slot is free again; you can choose another time.`);
  return r;
}

// The person who booked it can cancel; an admin can cancel any booking (with a reason that is emailed)
async function cancel(me, id, reason, opts) {
  const r0 = await getBooking(id, me);
  const isAdmin = me.role === 'admin';
  if (!r0.mine && !isAdmin) throw new UserError('You can cancel only your own bookings.', 403);
  if (!['pending', 'approved'].includes(r0.status)) throw new UserError(`This booking is already ${r0.status}.`, 409);
  if (`${r0.date} ${r0.end}` <= localStamp(new Date())) throw new UserError('This booking is already over.', 409);
  reason = String(reason || '').trim().slice(0, 500);
  const [res] = await pool().query(
    "UPDATE bookings SET status = 'cancelled', decided_by = ?, decided_at = ?, reason = ?, updated_at = ? WHERE id = ? AND status IN ('pending','approved')",
    [me.user_id, new Date(), reason, new Date(), r0.id]);
  if (!res.affectedRows) throw new UserError('This booking was just changed. Please refresh.', 409);
  const r = await getBooking(id, me);
  if (!r0.mine) mailBooker(r, opts, `Booking cancelled: ${r.facility}, ${fmtDate(r.date)}`, `The HelpDesk admin cancelled your booking.${reason ? ` Reason: ${esc(reason)}` : ''}`);
  return r;
}

// ---------- Facilities (admin) ----------
function cleanFacility(b) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const f = {
    name: s(b.name, 110), block: s(b.block, 25), room: s(b.room, 35), capacity: Number(b.capacity || 0),
    equipment: s(b.equipment, 510), notes: s(b.notes, 510), needsApproval: b.needsApproval !== false, active: b.active !== false,
  };
  if (!f.name) throw new UserError('Facility name is required.');
  if (f.name.length > 100) throw new UserError('Facility name can be at most 100 characters.');
  if (f.block.length > 20 || f.room.length > 30) throw new UserError('Block or room is too long.');
  if (!Number.isInteger(f.capacity) || f.capacity < 0 || f.capacity > 100000) throw new UserError('Seats must be a whole number.');
  if (f.equipment.length > 500 || f.notes.length > 500) throw new UserError('Equipment and notes can be at most 500 characters each.');
  return f;
}

async function saveFacility(id, b) {
  const f = cleanFacility(b);
  const t = new Date();
  try {
    if (id) {
      await getFacility(id);
      await pool().query('UPDATE facilities SET name = ?, block = ?, room = ?, capacity = ?, equipment = ?, notes = ?, needs_approval = ?, is_active = ?, updated_at = ? WHERE id = ?',
        [f.name, f.block, f.room, f.capacity, f.equipment, f.notes, f.needsApproval ? 1 : 0, f.active ? 1 : 0, t, Number(id)]);
    } else {
      const [res] = await pool().query(
        'INSERT INTO facilities (name, block, room, capacity, equipment, notes, needs_approval, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [f.name, f.block, f.room, f.capacity, f.equipment, f.notes, f.needsApproval ? 1 : 0, f.active ? 1 : 0, t, t]);
      id = res.insertId;
    }
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new UserError(`A facility called "${f.name}" already exists.`, 409);
    throw err;
  }
  return toFacility(await getFacility(id));
}

module.exports = { settings, listFacilities, listRange, listMine, listPending, countPending, check, create, decide, cancel, saveFacility, REQUIREMENTS };
