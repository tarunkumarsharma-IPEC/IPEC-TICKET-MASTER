// Helpdesk user accounts, from the command line.
//   node manage-users.js list
//   node manage-users.js add          (details come from Add-Helpdesk-User.ps1 through environment variables)
//   node manage-users.js disable <UserID>
//   node manage-users.js enable  <UserID>
// New accounts get a temporary password and must set their own at first sign-in.

const fs = require('fs');
const path = require('path');
const db = require('./db');
const auth = require('./auth');

(async () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  await db.init(config.database || {});
  const pool = db.pool();
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'list') {
      const [rows] = await pool.query('SELECT user_id, full_name, email, department, role, is_active, must_change, last_login_at FROM users ORDER BY user_id');
      if (!rows.length) console.log('No user accounts yet.');
      for (const u of rows) {
        console.log(`${u.user_id.padEnd(12)} ${u.full_name.padEnd(28)} ${u.role.padEnd(6)} ${u.is_active ? 'active  ' : 'DISABLED'} ${u.must_change ? 'must set password' : ''}  ${u.email}`);
      }
    } else if (cmd === 'add') {
      const e = process.env;
      await auth.addUser({
        userId: (e.HD_USER_ID || '').trim(), name: (e.HD_NAME || '').trim(), email: (e.HD_EMAIL || '').trim(),
        department: (e.HD_DEPT || '').trim(), role: (e.HD_ROLE || 'user').trim(), password: e.HD_TEMP_PASSWORD || '',
        tempDays: Number(config.tempPasswordDays) > 0 ? Number(config.tempPasswordDays) : 7,
      });
      console.log(`Account ${e.HD_USER_ID} created. At first sign-in they must set their own password.`);
    } else if ((cmd === 'disable' || cmd === 'enable') && arg) {
      const [r] = await pool.query('UPDATE users SET is_active = ?, updated_at = ? WHERE user_id = ?', [cmd === 'enable' ? 1 : 0, new Date(), arg]);
      if (cmd === 'disable') await pool.query('DELETE s FROM sessions s JOIN users u ON u.id = s.user_ref WHERE u.user_id = ?', [arg]);
      console.log(r.affectedRows ? `Account ${arg} ${cmd}d.` : `No account with User ID ${arg}.`);
    } else {
      console.log('Usage: node manage-users.js list | add | disable <UserID> | enable <UserID>');
    }
  } catch (err) {
    console.error(err.code === 'ER_DUP_ENTRY' ? 'That User ID already has an account.' : `Error: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
