import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { dueReminders } from '../server/lib/notify.js';

let srv, c;
beforeEach(async () => {
  srv = await startServer({ today: '2026-06-15' });
  c = srv.client();
  await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
});
afterEach(() => srv.close());

const trial = { name: 'Streaming', price: 15.49, currency: 'USD', next_payment: '2026-06-18', trial_end: '2026-06-18', trial_price: 0 };
const add = async (over = {}) => {
  const r = await c.post('/api/subscriptions', { ...trial, ...over });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.subscription;
};
const get = async (url) => (await c.get(url)).data;

test('a trial counts at its own price until it ends, and forecasts use the later one', async () => {
  await c.put('/api/settings', { budget: 100 });
  const s = await add();
  assert.equal(s.current_price, 0);
  assert.equal(s.full_price_from, '2026-06-18');
  let d = await get('/api/dashboard');
  assert.equal(d.monthly_total, 0);
  assert.equal(d.budget.left, 100);
  assert.equal(d.month.remaining, 15.49, 'the first paid date is this month');
  assert.equal(d.upcoming[0].price, 15.49);
  assert.equal((await get('/api/calendar?month=2026-07')).total, 15.49);

  srv.state.today = '2026-06-19';
  d = await get('/api/dashboard');
  assert.equal(d.monthly_total, 15.49);
  assert.equal(d.month.paid, 15.49);
  assert.deepEqual(d.price_ups, [], 'becoming paid isn’t a price rise');
});

test('payments during a trial are logged at the trial price', async () => {
  const s = await add({ next_payment: '2026-06-16', trial_end: '2026-07-16', trial_price: 1 });
  srv.state.today = '2026-07-17';
  const { payments } = (await get(`/api/subscriptions/${s.id}`)).subscription;
  assert.deepEqual(payments.map((p) => [p.paid_on, p.amount]), [['2026-07-16', 15.49], ['2026-06-16', 1]]);

  const manual = await add({ name: 'By hand', auto_renew: false, next_payment: '2026-07-17', trial_end: '2026-08-01', trial_price: 2 });
  await c.post(`/api/subscriptions/${manual.id}/pay`);
  assert.equal((await get(`/api/subscriptions/${manual.id}`)).subscription.total_paid, 2);
});

test('trials without a price of their own work as before, and edits keep the trial price', async () => {
  const old = await add({ trial_price: undefined });
  assert.equal(old.trial_price, null);
  assert.equal(old.monthly_cost, 15.49);

  const s = await add();
  const { trial_price, ...withoutIt } = trial;
  const put = async (body) => (await c.put(`/api/subscriptions/${s.id}`, body)).data.subscription;
  assert.equal((await put({ ...withoutIt, price: 17 })).trial_price, 0);
  assert.equal((await get(`/api/subscriptions/${s.id}`)).subscription.price_history.length, 0, 'the later price was never paid');
  assert.equal((await put({ ...trial, trial_end: null })).trial_price, null);
  assert.equal((await c.post('/api/subscriptions', { ...trial, trial_price: -1 })).data.field, 'trial_price');
});

test('the reminder says what the trial becomes', async () => {
  await add();
  await add({ name: 'Quarterly', trial_price: 1, interval_count: 3 });
  await add({ name: 'Ends with the trial', cancel_at: '2026-06-18' });
  const lines = dueReminders(srv.app.db, 1, '2026-06-15').filter((i) => i.kind === 'trial').map((i) => i.line).sort();
  assert.deepEqual(lines, [
    'Ends with the trial: free trial ends in 3 days (2026-06-18)',
    'Quarterly: trial ends in 3 days, then $15.49 every 3 months (2026-06-18)',
    'Streaming: free trial ends in 3 days, then $15.49 a month (2026-06-18)',
  ]);
});

test('cancelling a free trial saves only what would have been charged', async () => {
  const s = await add();
  await c.post(`/api/subscriptions/${s.id}/cancel`, {});
  srv.state.today = '2026-07-20';
  const { savings } = await get('/api/dashboard');
  assert.equal(savings.this_year, 30.98);
  assert.equal(savings.monthly, 15.49);
});

test('backups keep the trial price', async () => {
  await add();
  const backup = await get('/api/export');
  assert.equal(backup.subscriptions[0].trial_price, 0);
  await c.post('/api/import/tally', backup);
  delete backup.subscriptions[0].trial_price;
  await c.post('/api/import/tally', backup);
  assert.deepEqual((await get('/api/subscriptions')).subscriptions.map((s) => s.trial_price), [0, 0, null]);
});
