import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv;
let c;
before(async () => {
  srv = await startServer({ today: '2026-06-15' });
  c = srv.client();
  await c.post('/api/auth/register', { username: 'robin', password: 'password123', main_currency: 'USD' });
});
after(() => srv.close());

const sub = (over = {}) => ({ name: 'Streaming', price: 15, currency: 'USD', next_payment: '2026-06-20', ...over });
const count = async () => (await c.get('/api/subscriptions')).data.subscriptions.length;

test('JSON bodies must be objects', async () => {
  for (const body of [null, [], 5, 'text']) {
    const r = await c.post('/api/subscriptions', body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
});

test('blank or non-numeric prices are rejected', async () => {
  for (const price of ['  ', [], {}, true]) {
    const r = await c.post('/api/subscriptions', sub({ price }));
    assert.equal(r.status, 400, JSON.stringify(price));
    assert.equal(r.data.field, 'price');
  }
  assert.equal((await c.post('/api/subscriptions', sub({ name: 'Free', price: 0 }))).status, 200);
});

test('an invalid cancellation date saves nothing', async () => {
  const before = await count();
  const r = await c.post('/api/subscriptions', sub({ status: 'cancelled', cancelled_at: 'soon' }));
  assert.equal(r.status, 400);
  assert.equal(await count(), before);
  const ok = await c.post('/api/subscriptions', sub({ name: 'Old', status: 'cancelled', cancelled_at: '2026-05-01' }));
  assert.equal(ok.data.subscription.status, 'cancelled');
  assert.equal(ok.data.subscription.cancelled_at, '2026-05-01');
});

test('dates far in the past or before year 1000 are refused', async () => {
  assert.equal((await c.post('/api/subscriptions', sub({ next_payment: '0099-12-31' }))).status, 400);
  const r = await c.post('/api/subscriptions', sub({ next_payment: '1800-01-01', interval_unit: 'day' }));
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'next_payment');
});

test('a one-time purchase can be paid once and leaves the forecast', async () => {
  const { subscription: s } = (await c.post('/api/subscriptions', sub({ name: 'Course', interval_unit: 'once', next_payment: '2026-06-25', auto_renew: false }))).data;
  assert.equal((await c.post(`/api/subscriptions/${s.id}/pay`)).status, 200);
  const again = await c.post(`/api/subscriptions/${s.id}/pay`);
  assert.equal(again.status, 400);
  const detail = (await c.get(`/api/subscriptions/${s.id}`)).data.subscription;
  assert.equal(detail.paid, true);
  assert.equal(detail.payments.length, 1);
  const june = (await c.get('/api/calendar?month=2026-06')).data;
  const mine = june.events.filter((e) => e.subscription_id === s.id).map((e) => e.state);
  assert.deepEqual(mine, ['paid']);
});

test('cancelling keeps automatic renewals that were already due', async () => {
  const { subscription: s } = (await c.post('/api/subscriptions', sub({ name: 'Gym', next_payment: '2026-06-16' }))).data;
  srv.state.today = '2026-06-20';
  const r = await c.post(`/api/subscriptions/${s.id}/cancel`, { date: '2026-06-20' });
  assert.equal(r.data.subscription.status, 'cancelled');
  const detail = (await c.get(`/api/subscriptions/${s.id}`)).data.subscription;
  assert.deepEqual(detail.payments.map((p) => p.paid_on), ['2026-06-16']);
  srv.state.today = '2026-06-15';
});

test('reactivating with a new date moves the billing day', async () => {
  const { subscription: s } = (await c.post('/api/subscriptions', sub({ name: 'Paper', next_payment: '2026-07-31', status: 'cancelled', cancelled_at: '2026-06-01' }))).data;
  const r = await c.post(`/api/subscriptions/${s.id}/reactivate`, { next_payment: '2026-07-15' });
  assert.equal(r.data.subscription.billing_day, 15);
});

test('a currency used by past payments cannot be removed', async () => {
  const { subscription: s } = (await c.post('/api/subscriptions', sub({ name: 'Euro', currency: 'EUR', auto_renew: false, next_payment: '2026-06-10' }))).data;
  await c.post(`/api/subscriptions/${s.id}/pay`);
  await c.put(`/api/subscriptions/${s.id}`, { ...sub({ name: 'Euro', currency: 'USD', auto_renew: false }), next_payment: s.next_payment });
  const r = await c.del('/api/currencies/EUR');
  assert.equal(r.status, 400);
  assert.match(r.data.error, /payments/);
});

test('malformed cookies and path escapes do not break requests', async () => {
  const res = await fetch(`${srv.base}/api/me`, { headers: { Cookie: `junk=%E0%A4%A; ${c.cookie}` } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user?.username, 'robin');
  assert.equal((await c.get('/api/subscriptions/%E0%A4%A')).status, 400);
});

test('a too-large upload gets a 413 answer', async () => {
  const { subscription: s } = (await c.post('/api/subscriptions', sub({ name: 'Logo' }))).data;
  const r = await c.post(`/api/subscriptions/${s.id}/logo`, Buffer.alloc(1_100_000, 1), { raw: true, headers: { 'Content-Type': 'image/png' } });
  assert.equal(r.status, 413);
});

// ---------- unit checks for review fixes ----------
import { chunkLines, pushBody } from '../server/lib/notify.js';
import { verifyTotp } from '../server/lib/totp.js';
import { RateLimiter } from '../server/lib/auth.js';
import { nextCycle } from '../server/lib/dates.js';

test('long reminder lists are split between lines, within the limit', () => {
  const body = Array.from({ length: 40 }, (_, i) => `• ${'x'.repeat(120)} ${i}`).join('\n');
  const parts = chunkLines(body, 4000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 4000));
  assert.equal(parts.join('\n'), body);
});

test('push reminders stay small and say how many more there are', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ line: `${'y'.repeat(120)} ${i}` }));
  const text = pushBody(items);
  assert.ok(Buffer.byteLength(text) < 1600);
  assert.match(text, /and \d+ more in Tally$/);
});

test('a missing 2FA secret never verifies', () => {
  assert.equal(verifyTotp(null, '123456'), null);
});

test('the sign-in limiter forgets expired keys but keeps lockouts', () => {
  const l = new RateLimiter({ max: 2, windowMs: 1000 });
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    l.lastSweep = now;
    l.hit('old'); l.hit('locked'); l.hit('locked');
    now += 1500;
    l.hit('locked'); l.hit('locked');
    assert.equal(l.check('new'), true);
    assert.equal(l.hits.has('old'), false);
    assert.equal(l.check('locked'), false);
  } finally {
    Date.now = realNow;
  }
});

test('billing stops at the last supported date', () => {
  assert.equal(nextCycle('9999-12-01', 'month', 1, 1), null);
  assert.equal(nextCycle('9999-11-01', 'month', 1, 1), '9999-12-01');
});

test('a sign-in waiting for its code is voided by a password change', async () => {
  const a = srv.client();
  await c.post('/api/admin/users', { username: 'tfa', password: 'password123' });
  await a.post('/api/auth/login', { username: 'tfa', password: 'password123' });
  const setup = (await a.post('/api/settings/2fa/setup', { password: 'password123' })).data;
  const { totp } = await import('../server/lib/totp.js');
  await a.post('/api/settings/2fa/enable', { code: totp(setup.secret, Date.now()) });
  const b = srv.client();
  const step1 = (await b.post('/api/auth/login', { username: 'tfa', password: 'password123' })).data;
  assert.equal(step1.two_factor, true);
  await a.post('/api/settings/password', { current: 'password123', password: 'password456' });
  const r = await b.post('/api/auth/login/2fa', { ticket: step1.ticket, code: totp(setup.secret, Date.now() + 30_000) });
  assert.equal(r.status, 401);
});

test('restoring a backup from another main currency converts its rates', async () => {
  const d = srv.client();
  await c.post('/api/admin/users', { username: 'usd', password: 'password123', main_currency: 'USD' });
  await d.post('/api/auth/login', { username: 'usd', password: 'password123' });
  const backup = { format: 'tally', main_currency: 'EUR', currencies: [{ code: 'EUR', rate: 1 }, { code: 'USD', rate: 1.1 }], subscriptions: [{ name: 'Euro thing', price: 110, currency: 'EUR', interval_unit: 'month', next_payment: '2026-07-01' }] };
  assert.equal((await d.post('/api/import/tally', backup)).status, 200);
  const eur = (await d.get('/api/currencies')).data.items.find((x) => x.code === 'EUR');
  assert.ok(Math.abs(eur.rate - 1 / 1.1) < 1e-9, String(eur.rate));
});

test('totals are summed before rounding', async () => {
  const k = srv.client();
  await c.post('/api/admin/users', { username: 'yearly', password: 'password123' });
  await k.post('/api/auth/login', { username: 'yearly', password: 'password123' });
  for (let i = 0; i < 3; i++) {
    await k.post('/api/subscriptions', { name: `Yearly ${i}`, price: 100, currency: 'USD', next_payment: '2026-09-01', interval_unit: 'year' });
  }
  const d = (await k.get('/api/dashboard')).data;
  assert.equal(d.yearly_total, 300);
});

test('daily and weekly schedules reach far-apart dates directly', async () => {
  const D = await import('../server/lib/dates.js');
  assert.equal(D.firstAfter('2200-01-01', '2026-01-01', 'day', 1), '2026-01-02');
  assert.equal(D.firstAfter('2026-03-01', '2026-01-10', 'week', 2), '2026-01-18');
  assert.equal(D.firstAfter('2026-01-08', '2026-01-08', 'week', 1), '2026-01-15');
});
