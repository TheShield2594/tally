import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SERVICES, matchService, searchServices } from '../public/js/services.js';
import { startServer } from './helpers.js';

const LOGOS = new URL('../public/services/', import.meta.url);

test('every listed service is complete and has its logo', () => {
  const colors = ['blue', 'lavender', 'mint', 'gray', 'peach', 'rose'];
  for (const s of SERVICES) {
    assert.match(s.id, /^[a-z0-9-]+$/);
    assert.ok(URL.canParse(s.url), s.url);
    assert.ok(colors.includes(s.color), s.id);
    assert.equal(fs.existsSync(new URL(`${s.id}.svg`, LOGOS)), s.logo, s.id);
  }
  assert.equal(new Set(SERVICES.map((s) => s.id)).size, SERVICES.length);
  assert.equal(fs.readdirSync(LOGOS).length, SERVICES.filter((s) => s.logo).length);
});

test('services are found by name, part of a name or another name', () => {
  const first = (q) => searchServices(q)[0]?.name;
  assert.equal(first('net'), 'Netflix');
  assert.equal(first('disney plus'), 'Disney+');
  assert.equal(first('fitness'), undefined);
  assert.equal(first('openai'), 'ChatGPT');
  assert.equal(first('icloud'), 'iCloud+');
  assert.ok(searchServices('music').some((s) => s.name === 'Apple Music'));
  assert.equal(searchServices('').length, 8);
  assert.equal(matchService('NETFLIX')?.id, 'netflix');
  assert.equal(matchService('Net'), null);
  assert.equal(matchService(null), null);
});

test('the chosen service is stored, kept, cleared, backed up and matched on import', async () => {
  const s = await startServer();
  try {
    const c = s.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    const base = { name: 'Netflix', price: 10, currency: 'USD', next_payment: '2026-07-01' };
    const { subscription: sub } = (await c.post('/api/subscriptions', { ...base, service: 'netflix' })).data;
    assert.equal(sub.service, 'netflix');
    const url = `/api/subscriptions/${sub.id}`;
    assert.equal((await c.put(url, base)).data.subscription.service, 'netflix', 'older scripts that leave it out don’t lose it');
    assert.equal((await c.get('/api/dashboard')).data.upcoming[0].service, 'netflix');
    assert.equal((await c.get('/api/calendar?month=2026-07')).data.events[0].service, 'netflix');

    const backup = (await c.get('/api/export')).data;
    assert.equal(backup.subscriptions[0].service, 'netflix');
    assert.equal((await c.put(url, { ...base, service: null })).data.subscription.service, null);
    assert.equal((await c.put(url, { ...base, service: '../x' })).data.subscription.service, null, 'unknown ids are ignored');

    await c.post('/api/import/csv', 'name,price\nSpotify,11\nGym,30\n', { raw: true });
    const byName = Object.fromEntries((await c.get('/api/subscriptions')).data.subscriptions.map((x) => [x.name, x.service]));
    assert.deepEqual(byName, { Netflix: null, Spotify: 'spotify', Gym: null });

    const logo = await fetch(`${s.base}/services/netflix.svg`);
    assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
  } finally {
    await s.close();
  }
});

test('new trials and planned cancellations are reminded about unless turned down', async () => {
  const s = await startServer();
  try {
    const c = s.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    const add = async (extra) => (await c.post('/api/subscriptions', { name: 'A', price: 1, currency: 'USD', next_payment: '2026-07-01', ...extra })).data.subscription;
    assert.equal((await add({})).notify, 0);
    assert.equal((await add({ trial_end: '2026-06-30' })).notify, 1);
    assert.equal((await add({ cancel_at: '2026-06-30' })).notify, 1);
    assert.equal((await add({ trial_end: '2026-06-30', notify: false })).notify, 0);
    const sub = await add({});
    const cancel = async (body) => (await c.post(`/api/subscriptions/${sub.id}/cancel`, { date: '2026-06-30', ...body })).data.subscription.notify;
    assert.equal(await cancel({}), 0);
    assert.equal(await cancel({ notify: true }), 1);
  } finally {
    await s.close();
  }
});
