// Maintenance commands, run inside the container or install folder:
//   node server/cli.js reset-2fa <username>      turn off two-factor sign-in for someone locked out
//   node server/cli.js reset-password <username> <new password>
import path from 'node:path';
import { openDatabase, transaction } from './lib/db.js';
import { hashPassword } from './lib/auth.js';

const [cmd, username, value] = process.argv.slice(2);
const db = openDatabase(path.join(path.resolve(process.env.DATA_DIR || './data'), 'tally.db'));
const user = username && db.prepare('SELECT id FROM users WHERE username = ?').get(username);

if (!['reset-2fa', 'reset-password'].includes(cmd) || !username) {
  console.log('Usage:\n  node server/cli.js reset-2fa <username>\n  node server/cli.js reset-password <username> <new password>');
  process.exit(1);
}
if (!user) {
  console.error(`No user named ${username}`);
  process.exit(1);
}
if (cmd === 'reset-2fa') {
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_pending = NULL, recovery_codes = NULL, totp_last_step = -1 WHERE id = ?').run(user.id);
  console.log(`Two-factor sign-in is off for ${username}.`);
} else {
  if (!value || value.length < 8) {
    console.error('The new password needs at least 8 characters.');
    process.exit(1);
  }
  const hash = hashPassword(value);
  transaction(db, () => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  });
  console.log(`Password changed for ${username}; they've been signed out everywhere.`);
}
db.close();
