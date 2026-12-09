import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv;
let alex;
before(async () => {
  srv = await startServer({ today: '2026-06-15' });
  alex = srv.client();
});
after(() => srv.close());

const sub = (over = {}) => ({ name: 'Streaming', price: 15, currency: 'USD', next_payment: '2026-06-20', ...over });

test('first account becomes admin; sign-ups then close', async () => {
  assert.equal((await alex.get('/api/auth/status')).data.needs_setup, true);
  const r = await alex.post('/api/auth/register', { username: 'alex', password: 'password123', main_currency: 'USD' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.is_admin, true);
  const other = srv.client();
  const closed = await other.post('/api/auth/register', { username: 'sam', password: 'password123' });
  assert.equal(closed.status, 403);
});

test('writes without the app header are refused (CSRF guard)', async () => {
  const res = await fetch(`${srv.base}/api/subscriptions`, { method: 'POST', headers: { Cookie: alex.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(sub()) });
  assert.equal(res.status, 403);
});

test('wrong password is rejected and rate limited', async () => {
  const c = srv.client();
  for (let i = 0; i < 10; i++) assert.equal((await c.post('/api/auth/login', { username: 'alex', password: 'nope' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: 'alex', password: 'password123' })).status, 429);
});

test('validation errors name the field', async () => {
  const r = await alex.post('/api/subscriptions', sub({ price: 'abc' }));
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'price');
  assert.match(r.data.error, /Price/);
  const r2 = await alex.post('/api/subscriptions', sub({ next_payment: '2026-02-30' }));
  assert.equal(r2.status, 400);
});

test('dashboard totals, renewals and budget', async () => {
  await alex.put('/api/settings', { budget: 100 });
  await alex.post('/api/subscriptions', sub({ name: 'Monthly', price: 10, next_payment: '2026-06-20' }));
  await alex.post('/api/subscriptions', sub({ name: 'Yearly', price: 120, interval_unit: 'year', next_payment: '2027-01-01' }));
  const d = (await alex.get('/api/dashboard')).data;
  assert.equal(d.monthly_total, 20);
  assert.equal(d.yearly_total, 240);
  assert.equal(d.budget.left, 80);
  assert.deepEqual(d.upcoming.map((u) => u.name), ['Monthly']);
});

test('automatic renewals are logged as payments when their date passes', async () => {
  const { data } = await alex.post('/api/subscriptions', sub({ name: 'Rolls', price: 5, next_payment: '2026-06-16' }));
  srv.state.today = '2026-08-20';
  const list = (await alex.get('/api/subscriptions')).data.subscriptions;
  const s = list.find((x) => x.id === data.subscription.id);
  assert.equal(s.next_payment, '2026-09-16');
  const detail = (await alex.get(`/api/subscriptions/${s.id}`)).data.subscription;
  assert.deepEqual(detail.payments.map((p) => p.paid_on), ['2026-08-16', '2026-07-16', '2026-06-16']);
  srv.state.today = '2026-06-15';
});

test('manual renewals go overdue until marked paid', async () => {
  srv.state.today = '2026-07-10';
  const { data } = await alex.post('/api/subscriptions', sub({ name: 'Phone', price: 25, next_payment: '2026-07-01', auto_renew: false }));
  let s = data.subscription;
  assert.ok(s.flags.includes('overdue'));
  s = (await alex.post(`/api/subscriptions/${s.id}/pay`)).data.subscription;
  assert.equal(s.next_payment, '2026-08-01');
  assert.ok(!s.flags.includes('overdue'));
  srv.state.today = '2026-06-15';
});

test('price changes are recorded and flagged', async () => {
  const { data } = await alex.post('/api/subscriptions', sub({ name: 'Cloud', price: 9.99 }));
  const s = (await alex.put(`/api/subscriptions/${data.subscription.id}`, sub({ name: 'Cloud', price: 11.99 }))).data.subscription;
  assert.ok(s.flags.includes('price_up'));
  assert.equal(s.last_price_change.old_price, 9.99);
});

test('cancelling counts what it saves this year', async () => {
  const c = srv.client();
  srv.state.today = '2026-01-01';
  await c.post('/api/auth/login', { username: 'alex', password: 'password123' }).catch(() => {});
  // A separate user keeps the numbers clean.
  const admin = alex;
  await admin.post('/api/admin/users', { username: 'saver', password: 'password123' });
  const saver = srv.client();
  await saver.post('/api/auth/login', { username: 'saver', password: 'password123' });
  const { data } = await saver.post('/api/subscriptions', sub({ name: 'Gym', price: 40, next_payment: '2026-01-15' }));
  srv.state.today = '2026-03-01';
  await saver.get('/api/dashboard'); // logs Jan 15 and Feb 15
  await saver.post(`/api/subscriptions/${data.subscription.id}/cancel`, { date: '2026-01-20' }); // undoes Feb 15
  srv.state.today = '2026-06-15';
  const d = (await saver.get('/api/dashboard')).data;
  // Feb, Mar, Apr, May and Jun 15 were not paid.
  assert.equal(d.savings.this_year, 200);
  assert.equal(d.savings.subscriptions, 1);
  const detail = (await saver.get(`/api/subscriptions/${data.subscription.id}`)).data.subscription;
  assert.deepEqual(detail.payments.map((p) => p.paid_on), ['2026-01-15']);
});

test('people cannot see or change each other’s subscriptions', async () => {
  const saver = srv.client();
  await saver.post('/api/auth/login', { username: 'saver', password: 'password123' });
  const mine = (await alex.get('/api/subscriptions')).data.subscriptions[0];
  assert.equal((await saver.get(`/api/subscriptions/${mine.id}`)).status, 404);
  assert.equal((await saver.put(`/api/subscriptions/${mine.id}`, sub())).status, 404);
  assert.equal((await saver.del(`/api/subscriptions/${mine.id}`)).status, 404);
  const cat = (await alex.get('/api/categories')).data.items[0];
  assert.equal((await saver.post('/api/subscriptions', sub({ category_id: cat.id }))).status, 400);
  assert.equal((await saver.get('/api/admin')).status, 403);
});

test('foreign currencies convert with the stored rate', async () => {
  await alex.post('/api/currencies', { code: 'EUR', rate: 0.8 });
  const { data } = await alex.post('/api/subscriptions', sub({ name: 'Euro thing', price: 8, currency: 'EUR' }));
  assert.equal(data.subscription.monthly_cost, 10);
});

test('changing the main currency re-bases rates', async () => {
  const c = srv.client();
  await alex.post('/api/admin/users', { username: 'rebase', password: 'password123' });
  await c.post('/api/auth/login', { username: 'rebase', password: 'password123' });
  await c.post('/api/currencies', { code: 'EUR', rate: 0.5 });
  await c.put('/api/settings', { main_currency: 'EUR' });
  const items = (await c.get('/api/currencies')).data.items;
  assert.equal(items.find((x) => x.code === 'EUR').rate, 1);
  assert.equal(items.find((x) => x.code === 'USD').rate, 2);
});

test('logo upload accepts images only', async () => {
  const { data } = await alex.post('/api/subscriptions', sub({ name: 'With logo' }));
  const id = data.subscription.id;
  const bad = await alex.post(`/api/subscriptions/${id}/logo`, '<svg onload=alert(1)>', { raw: true, headers: { 'Content-Type': 'image/svg+xml' } });
  assert.equal(bad.status, 400);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff3f0005fe02fea7d6a4a10000000049454e44ae426082', 'hex');
  const ok = await alex.post(`/api/subscriptions/${id}/logo`, png, { raw: true, headers: { 'Content-Type': 'image/png' } });
  assert.equal(ok.status, 200);
  const img = await fetch(`${srv.base}/logos/${ok.data.logo}`);
  assert.equal(img.headers.get('content-type'), 'image/png');
});

test('calendar feed serves iCalendar with a private link', async () => {
  const { token } = (await alex.post('/api/settings/calendar-feed')).data;
  const res = await fetch(`${srv.base}/calendar/${token}.ics`);
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(text, /^BEGIN:VCALENDAR/);
  assert.match(text, /DTSTART;VALUE=DATE:2026/);
  assert.equal((await fetch(`${srv.base}/calendar/nope.ics`)).status, 404);
});

test('API keys work as bearer tokens without the app header', async () => {
  const { api_key } = (await alex.post('/api/settings/api-key')).data;
  const res = await fetch(`${srv.base}/api/subscriptions`, { headers: { Authorization: `Bearer ${api_key}` } });
  assert.equal(res.status, 200);
  const write = await fetch(`${srv.base}/api/subscriptions`, { method: 'POST', headers: { Authorization: `Bearer ${api_key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(sub({ name: 'From script' })) });
  assert.equal(write.status, 200);
  assert.equal((await fetch(`${srv.base}/api/subscriptions`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
});

test('backup round-trips into another account', async () => {
  const backup = (await alex.get('/api/export')).data;
  assert.equal(backup.format, 'tally');
  await alex.post('/api/admin/users', { username: 'restore', password: 'password123' });
  const c = srv.client();
  await c.post('/api/auth/login', { username: 'restore', password: 'password123' });
  const r = await c.post('/api/import/tally', backup);
  assert.equal(r.data.imported, backup.subscriptions.length);
  const names = (await c.get('/api/subscriptions')).data.subscriptions.map((s) => s.name).sort();
  assert.deepEqual(names, backup.subscriptions.map((s) => s.name).sort());
});

test('CSV export guards against spreadsheet formulas and imports back', async () => {
  await alex.post('/api/subscriptions', sub({ name: '=HYPERLINK("x")' }));
  const csv = (await alex.get('/api/export.csv')).data;
  assert.match(csv, /'=HYPERLINK/);
  const c = srv.client();
  await alex.post('/api/admin/users', { username: 'csv', password: 'password123' });
  await c.post('/api/auth/login', { username: 'csv', password: 'password123' });
  const r = await c.post('/api/import/csv', 'name,price,interval_unit,next_payment,category\n"Paper, daily",4.5,monthly,2026-07-01,News\n', { raw: true, headers: { 'Content-Type': 'text/csv' } });
  assert.equal(r.data.imported, 1);
  const s = (await c.get('/api/subscriptions')).data.subscriptions[0];
  assert.equal(s.name, 'Paper, daily');
  assert.equal(s.category_name, 'News');
});

test('an exported CSV imports back with the original names', async () => {
  const csv = (await alex.get('/api/export.csv')).data;
  const c = srv.client();
  await alex.post('/api/admin/users', { username: 'csvtrip', password: 'password123' });
  await c.post('/api/auth/login', { username: 'csvtrip', password: 'password123' });
  const r = await c.post('/api/import/csv', csv, { raw: true, headers: { 'Content-Type': 'text/csv' } });
  assert.equal(r.status, 200);
  const names = (await c.get('/api/subscriptions')).data.subscriptions.map((x) => x.name);
  assert.ok(names.includes('=HYPERLINK("x")'), names.join(' | '));
});
