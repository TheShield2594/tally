import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { SERVICES, getService } from '../public/js/services.js';
import { dueReminders } from '../server/lib/notify.js';

let srv, c;
beforeEach(async () => {
  srv = await startServer({ today: '2026-06-15' });
  c = srv.client();
  await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
});
afterEach(() => srv.close());

const base = { name: 'Netflix', price: 10, currency: 'USD', next_payment: '2026-06-17', service: 'netflix' };
const PAGE = getService('netflix').cancelUrl;
const add = async (over) => (await c.post('/api/subscriptions', { ...base, ...over })).data.subscription;

test('listed cancellation pages are secure addresses', () => {
  const links = SERVICES.filter((s) => s.cancelUrl);
  assert.ok(links.length > 20);
  for (const s of links) assert.equal(new URL(s.cancelUrl).protocol, 'https:', s.id);
});

test('a service brings its link, which can be changed or cleared', async () => {
  const s = await add();
  assert.equal(s.cancel_url, PAGE);
  const put = async (over) => (await c.put(`/api/subscriptions/${s.id}`, { ...base, ...over })).data.subscription.cancel_url;
  assert.equal(await put({ cancel_url: 'example.com/stop' }), 'https://example.com/stop');
  assert.equal(await put({}), 'https://example.com/stop', 'leaving it out keeps it');
  assert.equal(await put({ cancel_url: '' }), null);
  assert.equal(await put({}), null, 'stays cleared');
  assert.equal(await put({ cancel_url: PAGE }), PAGE);
  assert.equal(await put({ service: null }), null, 'the link leaves with the service');
  const bad = await c.put(`/api/subscriptions/${s.id}`, { ...base, cancel_url: 'javascript:alert(1)' });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.field, 'cancel_url');
});

test('backups keep links, including cleared ones', async () => {
  await add();
  await add({ cancel_url: 'https://example.com/stop' });
  await add({ cancel_url: '' });
  const backup = (await c.get('/api/export')).data;
  assert.deepEqual(backup.subscriptions.map((s) => s.cancel_url), [PAGE, 'https://example.com/stop', null]);
  await c.post('/api/import/tally', backup);
  const again = (await c.get('/api/export')).data.subscriptions.slice(3);
  assert.deepEqual(again.map((s) => s.cancel_url), [PAGE, 'https://example.com/stop', null]);
});

test('trial, renewal and cancellation reminders include the link; overdue ones don’t', async () => {
  await add({ notify: true, trial_end: '2026-06-17' });
  await add({ notify: true, next_payment: '2026-07-01', cancel_at: '2026-06-17' });
  await add({ notify: true, auto_renew: false, next_payment: '2026-06-01' });
  const items = dueReminders(srv.app.db, 1, '2026-06-15');
  assert.deepEqual(items.map((i) => [i.kind, i.line.endsWith(`To cancel with the provider: ${PAGE}`)]).sort(),
    [['cancellation', true], ['overdue', false], ['payment', true], ['trial', true]]);
});
