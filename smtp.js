// Minimal SMTP client using only Node.js built-ins (no npm install needed).
// Supports implicit TLS (port 465, secure: true) and STARTTLS (port 587, secure: false),
// with AUTH LOGIN. Messages are sent as UTF-8 plain text + HTML (multipart/alternative), base64-encoded.

const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

function addressOf(s) {
  const m = String(s).match(/<([^>]+)>/);
  return (m ? m[1] : String(s)).trim();
}

function encodeHeader(text) {
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function encodeFrom(from) {
  const m = String(from).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m && m[1] ? `${encodeHeader(m[1].replace(/^"|"$/g, ''))} <${m[2]}>` : addressOf(from);
}

// Plain-text copy of the HTML: mail servers trust messages that carry both versions more than HTML only
function htmlToText(html) {
  return String(html)
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (m, href, text) => (text.replace(/<[^>]+>/g, '') === href ? href : `${text} (${href})`))
    .replace(/<\/(p|div|tr|h\d|li|table)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, '  ').replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');

// From a no-reply address, say so at the bottom of every email
const isNoReply = (from) => /^no-?reply@/i.test(addressOf(from || ''));
const NO_REPLY_NOTE = '<p style="margin-top:18px;color:#888;font-size:12px">This is an automated message from the HelpDesk. Please do not reply to this email.</p>';
function addNoReplyNote(html) {
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, NO_REPLY_NOTE + '</body>') : html + NO_REPLY_NOTE;
}

function buildMessage({ from, to, cc, subject, html, replyTo }) {
  const boundary = `=_hd_${crypto.randomBytes(12).toString('hex')}`;
  const body = [
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(htmlToText(html)),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html),
    `--${boundary}--`, '',
  ].join('\r\n');
  const domain = addressOf(from).split('@')[1] || 'localhost';
  const headers = [
    `From: ${encodeFrom(from)}`,
    ...(replyTo ? [`Reply-To: ${encodeFrom(replyTo)}`] : []),
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'Auto-Submitted: auto-generated', // tells mail servers not to send out-of-office replies back
    'X-Auto-Response-Suppress: All',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  return headers.join('\r\n') + '\r\n\r\n' + body;
}

// Wraps a socket so each call to next() resolves with one complete SMTP reply.
function replyReader(sock) {
  let buf = '';
  let waiter = null;
  let failure = null;
  const tryResolve = () => {
    if (!waiter) return;
    if (failure) { const w = waiter; waiter = null; return w.reject(failure); }
    const m = buf.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n/);
    if (!m) return;
    const end = m.index + m[0].length;
    const text = buf.slice(0, end);
    buf = buf.slice(end);
    const w = waiter; waiter = null;
    w.resolve({ code: Number(m[1]), text: text.trim() });
  };
  sock.on('data', (d) => { buf += d.toString('utf8'); tryResolve(); });
  sock.on('error', (e) => { failure = e; tryResolve(); });
  sock.on('close', () => { failure = failure || new Error('SMTP connection closed unexpectedly'); tryResolve(); });
  return {
    next: () => new Promise((resolve, reject) => { waiter = { resolve, reject }; tryResolve(); }),
    detach: () => { sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close'); },
  };
}

async function sendMail(smtp, { to, cc = [], subject, html }) {
  const host = smtp.host;
  const port = Number(smtp.port);
  const timeoutMs = 30000;

  let sock = smtp.secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });
  sock.setTimeout(timeoutMs, () => sock.destroy(new Error('SMTP server did not respond in time')));
  let reader = replyReader(sock);

  const expect = async (codes, step) => {
    const r = await reader.next();
    if (!codes.includes(r.code)) throw new Error(`${step} failed: ${r.text}`);
    return r;
  };
  const cmd = async (line, codes, step) => {
    sock.write(line + '\r\n');
    return expect(codes, step || line.split(' ')[0]);
  };

  try {
    if (smtp.secure) await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
    await expect([220], 'Connect');
    const hello = `EHLO ${os.hostname().replace(/[^A-Za-z0-9.-]/g, '') || 'helpdesk'}`;
    const ehlo = await cmd(hello, [250], 'EHLO');

    if (!smtp.secure) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('Server does not offer STARTTLS; use port 465 with "secure": true');
      await cmd('STARTTLS', [220]);
      reader.detach();
      sock = await new Promise((res, rej) => {
        const t = tls.connect({ socket: sock, servername: host }, () => res(t));
        t.once('error', rej);
      });
      sock.setTimeout(timeoutMs, () => sock.destroy(new Error('SMTP server did not respond in time')));
      reader = replyReader(sock);
      await cmd(hello, [250], 'EHLO');
    }

    if (smtp.user) {
      await cmd('AUTH LOGIN', [334], 'AUTH');
      await cmd(Buffer.from(smtp.user).toString('base64'), [334], 'AUTH user');
      await cmd(Buffer.from(smtp.pass || '').toString('base64'), [235], 'Login (check the email and App Password)');
    }

    await cmd(`MAIL FROM:<${addressOf(smtp.from || smtp.user)}>`, [250], 'MAIL FROM');
    for (const rcpt of [...to, ...cc]) await cmd(`RCPT TO:<${addressOf(rcpt)}>`, [250, 251], `Recipient ${rcpt}`);
    await cmd('DATA', [354]);
    const from = smtp.from || smtp.user;
    const body = isNoReply(from) && smtp.noReplyNote !== false ? addNoReplyNote(html) : html;
    sock.write(buildMessage({ from, to, cc, subject, html: body, replyTo: smtp.replyTo }) + '\r\n.\r\n');
    await expect([250], 'Sending message');
    sock.write('QUIT\r\n');
  } finally {
    setTimeout(() => sock.destroy(), 500);
  }
}

module.exports = { sendMail, buildMessage, htmlToText };
