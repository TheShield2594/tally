import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

let app, server, base, dir, cookie = '';
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'X-Tally': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, data: await res.json().catch(() => null) };
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-demo-'));
  app = createApp({ dataDir: dir, demo: true, today: () => '2026-06-15' });
  server = http.createServer((q, s) => app.handle(q, s));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise((r) => server.close(r)); app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the sign-in screen offers the demo account and sign-ups are closed', async () => {
  const st = (await call('GET', '/api/auth/status')).data;
  assert.deepEqual(st.demo, { username: 'demo', password: 'demo' });
  assert.equal(st.registration_open, false);
  assert.equal((await call('POST', '/api/auth/register', { username: 'x', password: 'password123' })).status, 403);
});

test('demo / demo signs in to a filled-in account', async () => {
  const r = await call('POST', '/api/auth/login', { username: 'demo', password: 'demo' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.demo, true);
  assert.equal(r.data.user.is_admin, false);
  const d = (await call('GET', '/api/dashboard')).data;
  assert.ok(d.counts.active >= 8);
  assert.ok(d.overdue.length >= 1);
  assert.ok(d.trials.length >= 1);
  assert.ok(d.price_ups.length >= 1);
  assert.ok(d.savings.this_year > 0);
  const stats = (await call('GET', '/api/stats')).data;
  assert.ok(stats.months.slice(0, 11).some((m) => m.paid > 0), 'has payment history');
});

test('anything that sends, uploads or changes the login is off in the demo', async () => {
  const blocked = [
    ['POST', '/api/settings/password', { current: 'demo', password: 'password123' }],
    ['POST', '/api/settings/2fa/setup', { password: 'demo' }],
    ['POST', '/api/settings/api-key'],
    ['POST', '/api/channels', { type: 'webhook', config: { url: 'https://example.com' } }],
    ['POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/x' }],
    ['POST', '/api/currencies/refresh'],
    ['POST', '/api/statement', {}],
    ['POST', '/api/import/tally', { format: 'tally', subscriptions: [] }],
    ['GET', '/api/admin'],
  ];
  for (const [m, u, b] of blocked) assert.equal((await call(m, u, b)).status, 403, `${m} ${u}`);
  // Ordinary use still works.
  const s = await call('POST', '/api/subscriptions', { name: 'Tried it', price: 3, currency: 'USD', next_payment: '2026-06-20' });
  assert.equal(s.status, 200);
});

test('resetting rebuilds the demo and signs visitors out', async () => {
  app.resetDemo();
  assert.equal((await call('GET', '/api/me')).status, 401);
  await call('POST', '/api/auth/login', { username: 'demo', password: 'demo' });
  const names = (await call('GET', '/api/subscriptions')).data.subscriptions.map((s) => s.name);
  assert.ok(!names.includes('Tried it'));
});
