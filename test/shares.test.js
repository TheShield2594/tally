import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { divide } from '../server/lib/shares.js';

let srv, c, sam, kim;
beforeEach(async () => {
  srv = await startServer({ today: '2026-06-15' });
  c = srv.client();
  await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
  sam = (await c.post('/api/members', { name: 'Sam' })).data.item.id;
  kim = (await c.post('/api/members', { name: 'Kim' })).data.item.id;
});
afterEach(() => srv.close());

const base = { name: 'Family plan', price: 10, currency: 'USD', next_payment: '2026-06-20' };
const three = () => [{ member_id: null }, { member_id: sam }, { member_id: kim }];
const add = async (over) => {
  const r = await c.post('/api/subscriptions', { ...base, ...over });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.subscription;
};
const amounts = (s) => s.shares.map((x) => x.amount);
const people = async () => Object.fromEntries((await c.get('/api/stats')).data.by_member.map((m) => [m.name ?? 'Me', m.monthly]));

test('division always adds up, in the currency’s own units', () => {
  assert.deepEqual(divide(10, [1, 1, 1], 'USD'), [3.34, 3.33, 3.33]);
  assert.deepEqual(divide(1000, [1, 1, 1], 'JPY'), [334, 333, 333]);
  assert.deepEqual(divide(5, [0, 0], 'USD'), [2.5, 2.5]);
  for (let i = 1; i < 400; i++) {
    const price = i * 0.37;
    const parts = divide(Math.round(price * 100) / 100, [i % 7, 3, (i * 13) % 11, 1], 'USD');
    assert.equal(parts.reduce((a, p) => a + Math.round(p * 100), 0), Math.round(price * 100));
  }
});

test('an equal split is counted by person and follows price changes', async () => {
  const s = await add({ split: 'equal', shares: three() });
  assert.deepEqual(amounts(s), [3.34, 3.33, 3.33]);
  assert.deepEqual(await people(), { Me: 3.33, Sam: 3.33, Kim: 3.33 });
  const more = (await c.put(`/api/subscriptions/${s.id}`, { ...base, price: 20 })).data.subscription;
  assert.equal(more.split, 'equal');
  assert.deepEqual(amounts(more), [6.67, 6.67, 6.66]);
});

test('set amounts must match the price, and keep their proportions when it changes', async () => {
  const wrong = await c.post('/api/subscriptions', { ...base, shares: [{ member_id: null, amount: 4 }, { member_id: sam, amount: 5 }] });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.field, 'split');
  const s = await add({ shares: [{ member_id: null, amount: 7.5 }, { member_id: sam, amount: 2.5 }] });
  assert.equal(s.split, 'amounts');
  assert.deepEqual(await people(), { Me: 7.5, Sam: 2.5 });
  const d = (await c.get('/api/dashboard')).data;
  assert.deepEqual([d.monthly_total, d.my_monthly_total], [10, 7.5]);
  assert.deepEqual(amounts((await c.put(`/api/subscriptions/${s.id}`, { ...base, price: 12.01 })).data.subscription), [9.01, 3]);
});

test('bad shares are refused', async () => {
  const other = srv.client();
  await c.post('/api/admin/users', { username: 'other', password: 'password123' });
  await other.post('/api/auth/login', { username: 'other', password: 'password123' });
  for (const body of [{ split: 'equal' }, { shares: [{ member_id: sam }] }, { shares: [{ member_id: sam }, { member_id: sam }] }, { split: 'half', shares: three() }, { shares: 'Sam' }, { shares: [null, null] }]) {
    assert.equal((await c.post('/api/subscriptions', { ...base, ...body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await other.post('/api/subscriptions', { ...base, shares: three() })).status, 400, 'someone else’s household');
});

test('one-person subscriptions are unchanged, and a split can be undone', async () => {
  const mine = await add();
  assert.deepEqual([mine.split, mine.shares, mine.my_share], [null, [], 10]);
  const theirs = await add({ member_id: sam });
  assert.equal(theirs.my_share, 0);
  assert.deepEqual(await people(), { Me: 10, Sam: 10 });
  await c.put(`/api/subscriptions/${theirs.id}`, { ...base, member_id: sam, shares: three() });
  const undone = (await c.put(`/api/subscriptions/${theirs.id}`, { ...base, member_id: sam, split: null })).data.subscription;
  assert.deepEqual([undone.split, undone.shares], [null, []]);
});

test('a removed person’s share becomes mine', async () => {
  const s = await add({ shares: three() });
  assert.equal((await c.get('/api/members')).data.items.find((m) => m.id === sam).used, 1);
  await c.del(`/api/members/${sam}`);
  assert.deepEqual(amounts((await c.get(`/api/subscriptions/${s.id}`)).data.subscription), [6.67, 3.33]);
  await c.del(`/api/members/${kim}`);
  const alone = (await c.get(`/api/subscriptions/${s.id}`)).data.subscription;
  assert.deepEqual([alone.split, alone.my_share], [null, 10]);
});

test('during a trial, shares follow what’s being paid', async () => {
  const s = await add({ trial_end: '2026-06-20', trial_price: 1, split: 'equal', shares: three().slice(0, 2) });
  assert.deepEqual(s.shares.map((x) => [x.current, x.amount]), [[0.5, 5], [0.5, 5]]);
});

test('backups include the shares', async () => {
  await add({ split: 'equal', shares: three() });
  await add({ shares: [{ member_id: null, amount: 7.5 }, { member_id: sam, amount: 2.5 }] });
  const backup = (await c.get('/api/export')).data;
  await c.post('/api/admin/users', { username: 'second', password: 'password123' });
  const second = srv.client();
  await second.post('/api/auth/login', { username: 'second', password: 'password123' });
  await second.post('/api/import/tally', backup);
  const subs = (await second.get('/api/subscriptions')).data.subscriptions;
  assert.deepEqual(subs.map((s) => [s.split, s.shares.map((x) => [x.name, x.amount])]), [
    ['equal', [[null, 3.34], ['Sam', 3.33], ['Kim', 3.33]]],
    ['amounts', [[null, 7.5], ['Sam', 2.5]]],
  ]);
});

test('uneven equal shares survive a backup, and a free price keeps its proportions', async () => {
  const s = await add({ price: 12, split: 'equal', shares: three() });
  const free = await add({ price: 12, shares: [{ member_id: null, amount: 9 }, { member_id: kim, amount: 3 }] });
  await c.put(`/api/subscriptions/${free.id}`, { ...base, price: 0 });
  await c.del(`/api/members/${sam}`);
  const backup = (await c.get('/api/export')).data;
  await c.del(`/api/subscriptions/${s.id}`);
  await c.del(`/api/subscriptions/${free.id}`);
  await c.post('/api/import/tally', backup);
  const [a, b] = (await c.get('/api/subscriptions')).data.subscriptions;
  assert.deepEqual([a.split, amounts(a)], ['equal', [8, 4]]);
  assert.deepEqual(amounts((await c.put(`/api/subscriptions/${b.id}`, { ...base, price: 12 })).data.subscription), [9, 3]);
});

test('the last person left in a split pays it all, whoever paid before', async () => {
  const s = await add({ member_id: kim, shares: three().slice(0, 2) });
  await c.del(`/api/members/${sam}`);
  const alone = (await c.get(`/api/subscriptions/${s.id}`)).data.subscription;
  assert.deepEqual([alone.split, alone.member_id, alone.my_share], [null, null, 10]);
  assert.equal((await c.get('/api/export')).data.subscriptions[0].member, null);
});
