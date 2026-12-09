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
