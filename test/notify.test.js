import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { openDatabase } from '../server/lib/db.js';
import { runReminders, dueReminders } from '../server/lib/notify.js';
import { markPaid } from '../server/lib/domain.js';
import { sendMail } from '../server/lib/smtp.js';
import { buildIcs } from '../server/lib/ics.js';
import { parseCsv } from '../server/lib/transfer.js';

function seed(db) {
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')`).run();
  db.prepare(`INSERT INTO currencies (user_id, code, rate) VALUES (1, 'USD', 1)`).run();
  const add = db.prepare(`INSERT INTO subscriptions (user_id, name, price, currency, next_payment, billing_day, notify, notify_days, auto_renew, trial_end) VALUES (1, ?, ?, 'USD', ?, 1, ?, 3, ?, ?)`);
  add.run('Due soon', 10, '2026-06-17', 1, 1, null);
  add.run('Not yet', 10, '2026-06-30', 1, 1, null);
  add.run('Quiet', 10, '2026-06-16', 0, 1, null);
  add.run('Late', 25, '2026-06-01', 1, 0, null);
  add.run('Trial', 5, '2026-07-10', 1, 1, '2026-06-16');
}

test('reminders go out once per billing date and reach a webhook', async () => {
  const db = openDatabase(':memory:');
  seed(db);
  const got = [];
  const hook = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => { got.push(JSON.parse(b)); res.end('ok'); });
  });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  db.prepare(`INSERT INTO channels (user_id, type, name, config) VALUES (1, 'webhook', 'hook', ?)`).run(JSON.stringify({ url: `http://127.0.0.1:${hook.address().port}/` }));

  const due = dueReminders(db, 1, '2026-06-15').map((i) => i.kind + ':' + i.line.split(':')[0]).sort();
  assert.deepEqual(due, ['overdue:Late', 'payment:Due soon', 'trial:Trial']);

  const log = { warn: (m) => assert.fail(m), error: (m, e) => assert.fail(`${m} ${e}`) };
  await runReminders(db, { today: '2026-06-15', log });
  assert.equal(got.length, 1);
  assert.equal(got[0].items.length, 3);
  await runReminders(db, { today: '2026-06-15', log });
  assert.equal(got.length, 1, 'nothing is sent twice');

  hook.close();
  db.close();
});

test('a planned cancellation is announced, and payments it prevents are not', async () => {
  const db = openDatabase(':memory:');
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')`).run();
  const add = db.prepare(`INSERT INTO subscriptions (user_id, name, price, currency, next_payment, billing_day, notify, notify_days, cancel_at) VALUES (1, ?, 5, 'USD', ?, 1, ?, ?, ?)`);
  add.run('Ends on renewal', '2026-06-17', 1, 3, '2026-06-17');
  add.run('Renews first', '2026-06-16', 1, 3, '2026-06-18');
  add.run('Same-day reminders', '2026-07-01', 1, 0, '2026-06-16');
  add.run('Later', '2026-07-01', 1, 3, '2026-06-30');
  add.run('Reminders off', '2026-06-17', 0, 3, '2026-06-17');
  const due = () => dueReminders(db, 1, '2026-06-15').map((i) => `${i.kind}: ${i.line}`).sort();
  assert.deepEqual(due(), [
    'cancellation: Ends on renewal: planned to end in 2 days (2026-06-17)',
    'cancellation: Renews first: planned to end in 3 days (2026-06-18)',
    'cancellation: Same-day reminders: planned to end tomorrow (2026-06-16)',
    'payment: Renews first: $5.00 tomorrow (2026-06-16)',
  ]);

  const hook = http.createServer((req, res) => { req.resume(); res.end('ok'); });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  db.prepare(`INSERT INTO channels (user_id, type, name, config) VALUES (1, 'webhook', 'hook', ?)`).run(JSON.stringify({ url: `http://127.0.0.1:${hook.address().port}/` }));
  await runReminders(db, { today: '2026-06-15' });
  assert.deepEqual(due(), [], 'nothing is sent twice');
  hook.close();
  db.close();
});

test('paying by hand does not repeat reminders that were already sent', () => {
  const db = openDatabase(':memory:');
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')`).run();
  db.prepare(`INSERT INTO subscriptions (id, user_id, name, price, currency, interval_unit, next_payment, billing_day, notify, auto_renew, trial_end, last_notified) VALUES
    (1, 1, 'Trial', 5, 'USD', 'month', '2026-06-16', 16, 1, 0, '2026-06-17', '2026-06-16 trial:2026-06-17'),
    (2, 1, 'Bought early', 5, 'USD', 'once', '2026-06-16', 16, 1, 0, NULL, NULL)`).run();
  for (const id of [1, 2]) markPaid(db, db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id), '2026-06-15');
  assert.deepEqual(dueReminders(db, 1, '2026-06-15'), []);
  db.close();
});

test('SMTP client speaks the protocol and authenticates', async () => {
  const lines = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let inData = false;
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        lines.push(line);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 queued\r\n'); }
          continue;
        }
        if (/^EHLO/.test(line)) sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH PLAIN/.test(line)) sock.write('235 ok\r\n');
        else if (/^(MAIL|RCPT)/.test(line)) sock.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') sock.end('221 bye\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await sendMail({ host: '127.0.0.1', port: server.address().port, user: 'me', pass: 'secret', allowInsecure: true },
    { from: 'Tally <tally@example.test>', to: 'you@example.test', subject: 'Héllo', text: 'Line one\n.dot line' });
  server.close();
  assert.ok(lines.includes('MAIL FROM:<tally@example.test>'));
  assert.ok(lines.includes('RCPT TO:<you@example.test>'));
  assert.ok(lines.some((l) => l.startsWith('Subject: =?UTF-8?B?')));
  assert.equal(Buffer.from(lines.find((l) => l.startsWith('AUTH PLAIN')).slice(11), 'base64').toString(), '\0me\0secret');
});

test('SMTP client refuses to send a password without TLS', async () => {
  const server = net.createServer((sock) => {
    sock.write('220 hi\r\n');
    sock.on('data', (d) => { if (/^EHLO/.test(d)) sock.write('250 test\r\n'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await assert.rejects(sendMail({ host: '127.0.0.1', port: server.address().port, user: 'me', pass: 'x' }, { from: 'a@b.c', to: 'd@e.f', subject: 's', text: 't' }), /STARTTLS/);
  server.close();
});

test('iCalendar output escapes text and folds long lines', () => {
  const ics = buildIcs([{ date: '2026-12-31', subscription_id: 7, name: 'A, very; long name '.repeat(5), price: 3, currency: 'USD' }], new Date('2026-01-01T00:00:00Z'));
  assert.match(ics, /DTSTART;VALUE=DATE:20261231/);
  assert.match(ics, /DTEND;VALUE=DATE:20270101/);
  assert.match(ics, /A\\, very\\; long/);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
});

test('CSV parser handles quotes, commas and new lines', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","he said ""hi""\nthen left"\n'), [['a', 'b'], ['x, y', 'he said "hi"\nthen left']]);
});
