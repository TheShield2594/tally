import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

test('the summary has the totals and the next few payments', async () => {
  const srv = await startServer({ today: '2026-06-15' });
  try {
    const c = srv.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    for (const [name, day] of [['A', 18], ['B', 16], ['C', 20]]) await c.post('/api/subscriptions', { name, price: 5, currency: 'USD', next_payment: `2026-06-${day}` });
    const s = (await c.get('/api/summary?limit=2')).data;
    assert.deepEqual(s, {
      today: '2026-06-15', currency: 'USD', monthly_total: 15, left_this_month: 15, paid_this_month: 0, budget_left: null, overdue: 0,
      next_payments: [{ name: 'B', date: '2026-06-16', days_until: 1, amount: 5, currency: 'USD' }, { name: 'A', date: '2026-06-18', days_until: 3, amount: 5, currency: 'USD' }],
    });
    assert.equal((await c.get('/api/summary?limit=99')).status, 400);
  } finally { await srv.close(); }
});

test('a read-only key sees totals and nothing else', async () => {
  const srv = await startServer({ today: '2026-06-15' });
  try {
    const c = srv.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    const { id } = (await c.post('/api/subscriptions', { name: 'A', price: 5, currency: 'USD', next_payment: '2026-06-18' })).data.subscription;
    const key = (await c.post('/api/settings/read-key')).data.api_key;
    const full = (await c.post('/api/settings/api-key')).data.api_key;
    assert.equal((await c.get('/api/me')).data.user.has_read_key, true);
    const call = async (method, url, k = key) => (await fetch(srv.base + url, { method, headers: { Authorization: `Bearer ${k}`, 'X-Tally': '1', 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' })).status;

    for (const url of ['/api/summary', '/api/dashboard', '/api/subscriptions', `/api/subscriptions/${id}`, '/api/stats', '/api/calendar']) assert.equal(await call('GET', url), 200, url);
    // Anything not opened to it is refused.
    for (const [method, url] of [['GET', '/api/export'], ['GET', '/api/export.csv'], ['GET', '/api/channels'], ['GET', '/api/push'], ['GET', '/api/settings/calendar-feed'], ['GET', '/api/admin'], ['GET', '/api/me'],
      ['POST', '/api/subscriptions'], ['PUT', `/api/subscriptions/${id}`], ['DELETE', `/api/subscriptions/${id}`], ['POST', `/api/subscriptions/${id}/pay`], ['PUT', '/api/settings'],
      ['POST', '/api/settings/api-key'], ['POST', '/api/settings/read-key'], ['POST', '/api/import/csv']]) assert.equal(await call(method, url), 403, `${method} ${url}`);
    assert.equal(await call('PUT', '/api/settings', full), 200);

    await c.del('/api/settings/read-key');
    assert.equal(await call('GET', '/api/summary'), 401);
    assert.equal(await call('GET', '/api/summary', full), 200, 'the other key still works');
  } finally { await srv.close(); }
});
