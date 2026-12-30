import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from './helpers.js';
import { runReminders, untilNextHour } from '../server/lib/notify.js';

let srv, c, hook, got, down;
const log = { warn() {}, error: (m, e) => assert.fail(`${m} ${e}`) };
beforeEach(async () => {
  srv = await startServer({ today: '2026-06-01' });
  c = srv.client();
  got = [];
  down = false;
  await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
  hook = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      if (down) { res.statusCode = 500; return res.end(); }
      got.push(...JSON.parse(b).items.map((i) => i.text));
      res.end('ok');
    });
  });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  await c.post('/api/channels', { type: 'webhook', config: { url: `http://127.0.0.1:${hook.address().port}/` } });
});
afterEach(async () => { hook.closeAllConnections(); hook.close(); await srv.close(); });

const base = { name: 'Gym', price: 30, currency: 'USD', next_payment: '2026-06-20' };
const add = async (over) => {
  const r = await c.post('/api/subscriptions', { ...base, notify: true, ...over });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.subscription;
};
/** Run the job on a day in June and return what it sent. */
const run = async (day, hour = 12) => {
  got = [];
  await runReminders(srv.app.db, { today: `2026-06-${String(day).padStart(2, '0')}`, hour, log });
  return got;
};

test('each of several reminders goes out once', async () => {
  await add({ reminder_days: [1, 7] });
  const sent = {};
  for (let day = 10; day <= 20; day++) for (const hour of [0, 9]) for (const t of await run(day, hour)) (sent[day] ??= []).push(t);
  assert.deepEqual(sent, { 13: ['Gym: $30.00 in 7 days (2026-06-20)'], 19: ['Gym: $30.00 tomorrow (2026-06-20)'] });
});

test('missed days are made up with one reminder, not several', async () => {
  await add({ reminder_days: '7, 1' });
  assert.deepEqual(await run(16), ['Gym: $30.00 in 4 days (2026-06-20)']);
  assert.deepEqual(await run(17), []);
  assert.equal((await run(20)).length, 1, 'the last one is late but still useful');
  assert.deepEqual(await run(20), []);

  await add({ name: 'New', reminder_days: [7, 3, 1] });
  assert.deepEqual(await run(19), ['New: $30.00 tomorrow (2026-06-20)']);
  assert.deepEqual(await run(20), []);
});

test('a reminder that couldn’t be delivered is tried again', async () => {
  await add({ reminder_days: [3] });
  down = true;
  await run(17);
  down = false;
  assert.equal((await run(17, 13)).length, 1);
});

test('reminders wait for the chosen hour, and a missed hour is made up', async () => {
  assert.equal((await c.put('/api/settings', { remind_hour: 9 })).data.user.remind_hour, 9);
  await add({ reminder_days: [3] });
  assert.deepEqual(await run(17, 8), []);
  assert.equal((await run(17, 11)).length, 1);
  assert.deepEqual(await run(17, 12), []);
  assert.equal((await c.put('/api/settings', { remind_hour: '' })).data.user.remind_hour, null);
  assert.equal((await c.put('/api/settings', { remind_hour: 24 })).status, 400);
});

test('trials and planned cancellations follow the same list', async () => {
  await add({ next_payment: '2026-07-10', trial_end: '2026-06-20', trial_price: 0, reminder_days: [5, 1] });
  await add({ name: 'Ends', next_payment: '2026-07-10', cancel_at: '2026-06-20', reminder_days: [5, 0] });
  const kinds = {};
  for (let day = 10; day <= 20; day++) for (const t of await run(day)) kinds[day] = [...(kinds[day] ?? []), t.split(':')[0]].sort();
  assert.deepEqual(kinds, { 15: ['Ends', 'Gym'], 19: ['Ends', 'Gym'] });
});

test('reminders sent before the upgrade aren’t repeated', async () => {
  const s = await add({ reminder_days: [3] });
  srv.app.db.prepare(`UPDATE subscriptions SET reminder_days = NULL, last_notified = '2026-06-20 trial:2026-06-20', trial_end = '2026-06-20' WHERE id = ?`).run(s.id);
  assert.deepEqual(await run(18), []);
  await c.put(`/api/subscriptions/${s.id}`, { ...base, notify: true, reminder_days: [3, 1] });
  assert.equal((await run(19)).length, 1, 'one that was added since still goes out');
});

test('changing the days doesn’t repeat a reminder that was already closer', async () => {
  const s = await add({ reminder_days: [3] });
  assert.equal((await run(18)).length, 1);
  await c.put(`/api/subscriptions/${s.id}`, { ...base, notify: true, reminder_days: [5] });
  assert.deepEqual(await run(18, 13), []);
});

test('notify_days still works, and defaults apply to new subscriptions', async () => {
  const s = await add({ notify_days: 5 });
  assert.deepEqual([s.notify_days, s.reminder_days], [5, [5]]);
  const put = async (over) => (await c.put(`/api/subscriptions/${s.id}`, { ...base, notify: true, ...over })).data.subscription.reminder_days;
  assert.deepEqual(await put({ reminder_days: '1,7,7' }), [7, 1]);
  assert.deepEqual(await put({ notify_days: 7 }), [7, 1], 'an older script saving back what it read keeps the list');
  assert.deepEqual(await put({}), [7, 1]);
  assert.deepEqual(await put({ notify_days: 2 }), [2]);
  assert.equal((await c.post('/api/subscriptions', { ...base, reminder_days: '7, soon' })).data.field, 'reminder_days');
  assert.equal((await c.post('/api/subscriptions', { ...base, reminder_days: '' })).status, 400);

  assert.equal((await add({ notify: undefined })).notify, 0);
  await c.put('/api/settings', { default_notify: true, default_reminder_days: '14, 2' });
  const fresh = await add({ notify: undefined });
  assert.deepEqual([fresh.notify, fresh.reminder_days], [1, [14, 2]]);
  assert.equal((await add({ notify: false })).notify, 0);

  await c.post('/api/import/tally', { format: 'tally', subscriptions: [{ ...base, name: 'Old backup', notify_days: 6 }, { ...base, name: 'New backup', reminder_days: [1, 9] }] });
  const by = Object.fromEntries((await c.get('/api/export')).data.subscriptions.map((x) => [x.name, x.reminder_days]));
  assert.deepEqual([by['Old backup'], by['New backup']], [[6], [9, 1]]);
});

test('going over the budget is announced once, until it’s back under', async () => {
  await c.put('/api/settings', { budget: 50, budget_alert: true });
  await add({ notify: false });
  assert.deepEqual(await run(2), []);
  const extra = await add({ name: 'Extra', notify: false });
  assert.deepEqual(await run(2), ['Your subscriptions now cost $60.00 a month, $10.00 over your budget of $50.00']);
  assert.deepEqual(await run(3), []);
  await c.post(`/api/subscriptions/${extra.id}/pause`);
  assert.deepEqual(await run(4), []);
  await c.post(`/api/subscriptions/${extra.id}/resume`);
  assert.equal((await run(5)).length, 1);
  await c.put('/api/settings', { theme: 'dark' });
  assert.deepEqual(await run(6), [], 'saving other settings doesn’t repeat it');
  await c.put('/api/settings', { budget: 55 });
  assert.equal((await run(6)).length, 1, 'a new budget is a fresh start');
  await c.put('/api/settings', { budget: 10, budget_alert: false });
  assert.deepEqual(await run(7), []);
});

test('the job runs on the hour', () => {
  assert.equal(untilNextHour(new Date(2026, 5, 1, 8, 59, 0)), 65000);
  assert.equal(untilNextHour(new Date(2026, 5, 1, 9, 0, 0)), 3605000);
});
