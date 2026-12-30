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

const get = async (url) => (await c.get(url)).data;
const one = async (id) => (await get(`/api/subscriptions/${id}`)).subscription;
const add = async (over = {}) => (await c.post('/api/subscriptions', { name: 'Gym', price: 30, currency: 'USD', next_payment: '2026-06-17', notify: true, ...over })).data.subscription;
const post = async (id, action, body) => c.post(`/api/subscriptions/${id}/${action}`, body);

test('a paused subscription has no payments, reminders or place in totals', async () => {
  const s = await add();
  assert.equal((await post(s.id, 'pause')).data.subscription.status, 'paused');
  const d = await get('/api/dashboard');
  assert.deepEqual(d.counts, { active: 0, paused: 1, cancelled: 0 });
  assert.equal(d.monthly_total, 0);
  assert.equal(d.month.remaining, 0);
  assert.deepEqual(d.upcoming, []);
  assert.deepEqual(dueReminders(srv.app.db, 1, '2026-06-15'), []);

  srv.state.today = '2026-09-01';
  const later = await one(s.id);
  assert.deepEqual(later.flags, ['paused']);
  assert.deepEqual(later.payments, []);
  assert.equal((await get('/api/dashboard')).savings.this_year, 0, 'pausing isn’t cancelling');
  assert.equal((await post(s.id, 'pay')).status, 400);
});

test('it resumes by itself, with the next payment on or after the resume date', async () => {
  const s = await add();
  await post(s.id, 'pause', { resume_at: '2026-08-18' });
  assert.deepEqual((await get('/api/calendar?month=2026-07')).events, []);
  assert.deepEqual((await get('/api/calendar?month=2026-09')).events.map((e) => e.date), ['2026-09-17']);
  const { token } = (await c.post('/api/settings/calendar-feed')).data;
  const ics = await (await fetch(`${srv.base}/calendar/${token}.ics`)).text();
  assert.doesNotMatch(ics, /DATE:202607|DATE:20260817/);
  assert.match(ics, /DTSTART;VALUE=DATE:20260917/);

  srv.state.today = '2026-08-17';
  assert.equal((await one(s.id)).status, 'paused');
  srv.state.today = '2026-08-18';
  const back = await one(s.id);
  assert.equal(back.status, 'active');
  assert.equal(back.next_payment, '2026-09-17');
  assert.equal(back.resume_at, null);
});

test('payments since the resume date are caught up if nobody looked for a while', async () => {
  const s = await add({ next_payment: '2026-06-30' });
  await post(s.id, 'pause', { resume_at: '2026-08-01' });
  srv.state.today = '2026-10-15';
  const back = await one(s.id);
  assert.deepEqual(back.payments.map((p) => p.paid_on), ['2026-09-30', '2026-08-30']);
  assert.equal(back.next_payment, '2026-10-30');
});

test('resuming by hand, changing the date and cancelling while paused', async () => {
  const s = await add({ next_payment: '2026-06-17' });
  await post(s.id, 'pause');
  srv.state.today = '2026-07-01';
  const changed = (await post(s.id, 'pause', { resume_at: '2026-07-10' })).data.subscription;
  assert.equal(changed.paused_at, '2026-06-15');
  assert.equal((await post(s.id, 'pause', { resume_at: '2026-07-01' })).data.field, 'resume_at');
  const back = (await post(s.id, 'resume')).data.subscription;
  assert.equal(back.next_payment, '2026-07-17');

  await post(s.id, 'pause');
  const gone = (await post(s.id, 'cancel')).data.subscription;
  assert.equal(gone.status, 'cancelled');
  assert.equal(gone.paused_at, null);
  assert.equal((await post(s.id, 'pause')).status, 400);
  srv.state.today = '2026-07-20';
  assert.equal((await get('/api/dashboard')).savings.this_year, 30, 'counts from cancelling, not from the pause');
});

test('a planned cancellation during the pause still happens', async () => {
  const s = await add({ cancel_at: '2026-07-20' });
  await post(s.id, 'pause', { resume_at: '2026-08-01' });
  srv.state.today = '2026-08-02';
  const gone = await one(s.id);
  assert.equal(gone.status, 'cancelled');
  assert.equal(gone.cancelled_at, '2026-07-20');
  assert.deepEqual(gone.payments, []);
});

test('editing keeps the pause, and one-time purchases can’t be paused', async () => {
  const s = await add();
  await post(s.id, 'pause', { resume_at: '2026-08-01' });
  const r = (await c.put(`/api/subscriptions/${s.id}`, { name: 'Gym 2', price: 30, currency: 'USD', next_payment: '2026-06-17' })).data.subscription;
  assert.equal(r.status, 'paused');
  assert.equal(r.resume_at, '2026-08-01');
  const once = await add({ interval_unit: 'once' });
  assert.equal((await post(once.id, 'pause')).status, 400);
});

test('backups and spreadsheets keep the pause', async () => {
  const s = await add();
  await post(s.id, 'pause', { resume_at: '2026-08-01' });
  await c.post('/api/import/tally', await get('/api/export'));
  const subs = (await get('/api/subscriptions')).subscriptions;
  assert.deepEqual(subs.map((x) => [x.status, x.paused_at, x.resume_at]), Array(2).fill(['paused', '2026-06-15', '2026-08-01']));
  await c.post('/api/import/csv', await get('/api/export.csv'), { raw: true });
  assert.equal((await get('/api/dashboard')).counts.paused, 4);
});

test('the first full payment after a trial waits for the pause to end', async () => {
  const s = await add({ trial_end: '2026-06-20', trial_price: 0 });
  assert.equal(s.full_price_from, '2026-07-17');
  assert.equal((await post(s.id, 'pause')).data.subscription.full_price_from, null);
  assert.equal((await post(s.id, 'pause', { resume_at: '2026-08-18' })).data.subscription.full_price_from, '2026-09-17');
});
