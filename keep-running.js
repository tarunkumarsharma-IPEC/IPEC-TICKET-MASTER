// Keeps the Helpdesk server running: starts server.js, writes everything it prints to
// data/server.log (with the date and time), and starts it again if it ever stops.
// Helpdesk-Server.vbs runs this file; Stop-Helpdesk.bat stops it together with the server.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const DATA = path.join(DIR, 'data');
const LOG = path.join(DATA, 'server.log');
const OLD_LOG = path.join(DATA, 'server.old.log');
const MAX_LOG = 5 * 1024 * 1024; // keep the log under 5 MB: the older part moves to server.old.log

fs.mkdirSync(DATA, { recursive: true });

function stamp() {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
}

function log(line) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > MAX_LOG) fs.renameSync(LOG, OLD_LOG);
    fs.appendFileSync(LOG, `[${stamp()}] ${line}\r\n`);
  } catch { /* never let logging stop the server */ }
}

// Pass each printed line to the log, with the time it was printed
function pipe(stream, prefix) {
  let rest = '';
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop();
    for (const l of lines) if (l.trim()) log(prefix + l);
  });
  stream.on('end', () => { if (rest.trim()) log(prefix + rest); rest = ''; });
}

let recent = []; // times of recent stops, to slow down if it keeps stopping straight away

function start() {
  log('Starting the Helpdesk server');
  const child = spawn(process.execPath, [path.join(DIR, 'server.js')], { cwd: DIR, windowsHide: true });
  pipe(child.stdout, '');
  pipe(child.stderr, 'ERROR: ');
  child.on('error', (err) => log(`ERROR: could not start the server: ${err.message}`));
  child.on('exit', (code, signal) => {
    const now = Date.now();
    recent = recent.filter((t) => now - t < 60000).concat(now);
    const wait = recent.length >= 5 ? 60 : 5; // 5 stops within a minute: wait a minute before trying again
    log(`The server stopped (${signal ? 'signal ' + signal : 'exit code ' + code}). Starting it again in ${wait} seconds.`);
    setTimeout(start, wait * 1000);
  });
}

log('---------- Helpdesk keep-running started ----------');
start();
