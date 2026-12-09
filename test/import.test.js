import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from './helpers.js';

// A small database shaped like a Wallos install (table and column names only).
function makeWallosDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE user (id INTEGER PRIMARY KEY, username TEXT, email TEXT, password TEXT, main_currency INTEGER);
    CREATE TABLE currencies (id INTEGER PRIMARY KEY, name TEXT, symbol TEXT, code TEXT, rate TEXT, user_id INTEGER);
    CREATE TABLE cycles (id INTEGER PRIMARY KEY, days INTEGER, name TEXT);
    CREATE TABLE frequencies (id INTEGER PRIMARY KEY, name INTEGER);
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT, user_id INTEGER);
    CREATE TABLE payment_methods (id INTEGER PRIMARY KEY, name TEXT, icon TEXT, user_id INTEGER);
    CREATE TABLE household (id INTEGER PRIMARY KEY, name TEXT, user_id INTEGER);
    CREATE TABLE subscriptions (id INTEGER PRIMARY KEY, name TEXT, logo TEXT, price REAL, currency_id INTEGER, next_payment DATE,
      cycle INTEGER, frequency INTEGER, notes TEXT, payment_method_id INTEGER, payer_user_id INTEGER, category_id INTEGER,
      notify BOOLEAN, url TEXT, inactive BOOLEAN, notify_days_before INTEGER, user_id INTEGER, cancellation_date DATE, auto_renew BOOLEAN);
    INSERT INTO user VALUES (1, 'admin', 'a@example.test', 'x', 1), (2, 'other', 'b@example.test', 'x', 3);
    INSERT INTO currencies VALUES (1, 'Euro', '€', 'EUR', '1', 1), (2, 'US Dollar', '$', 'USD', '1.10', 1), (3, 'Euro', '€', 'EUR', '1', 2);
    INSERT INTO cycles VALUES (1, 1, 'Daily'), (2, 7, 'Weekly'), (3, 30, 'Monthly'), (4, 365, 'Yearly');
    INSERT INTO frequencies VALUES (1, 1), (2, 2), (3, 3);
    INSERT INTO categories VALUES (1, 'No category', 1), (2, 'Entertainment', 1), (3, 'Hidden', 2);
    INSERT INTO payment_methods VALUES (1, 'PayPal', '', 1), (2, 'Visa', '', 1);
    INSERT INTO household VALUES (1, 'admin', 1), (2, 'Jamie', 1);
    INSERT INTO subscriptions VALUES
      (1, 'Streaming', 'a.png', 9.99, 1, '2026-07-01', 3, 1, 'family plan', 2, 2, 2, 1, 'example.com', 0, 5, 1, NULL, 1),
      (2, 'Software', NULL, 110, 2, '2027-02-01', 4, 1, NULL, 1, 1, 1, 0, NULL, 0, -1, 1, NULL, 1),
      (3, 'Gym', NULL, 30, 1, '2026-03-01', 3, 3, NULL, NULL, 1, 1, 0, NULL, 1, 3, 1, '2026-02-10', 1),
      (4, 'Not mine', NULL, 5, 3, '2026-07-01', 3, 1, NULL, NULL, 1, 3, 0, NULL, 0, 3, 2, NULL, 1);
  `);
  db.close();
}

let srv, c, dir;
before(async () => {
  srv = await startServer({ today: '2026-06-15' });
  c = srv.client();
  await c.post('/api/auth/register', { username: 'me', password: 'password123', main_currency: 'USD' });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallos-'));
});
after(async () => { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('imports one Wallos account into a fresh Tally account', async () => {
  const file = path.join(dir, 'wallos.db');
  makeWallosDb(file);
  const r = await c.post('/api/import/wallos', fs.readFileSync(file), { raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.imported, 3);
  assert.equal(r.data.main_currency, 'EUR'); // empty account takes the Wallos main currency

  const subs = (await c.get('/api/subscriptions')).data.subscriptions;
  const by = Object.fromEntries(subs.map((s) => [s.name, s]));
  assert.ok(!by['Not mine']);

  assert.equal(by.Streaming.interval_unit, 'month');
  assert.equal(by.Streaming.category_name, 'Entertainment');
  assert.equal(by.Streaming.payment_method_name, 'Visa');
  assert.equal(by.Streaming.member_name, 'Jamie');
  assert.equal(by.Streaming.notify, 1);
  assert.equal(by.Streaming.notify_days, 5);
  assert.equal(by.Streaming.url, 'https://example.com/');

  assert.equal(by.Software.interval_unit, 'year');
  assert.equal(by.Software.currency, 'USD');
  assert.equal(by.Software.category_name, null); // "No category" is dropped
  assert.equal(by.Software.notify_days, 3);

  assert.equal(by.Gym.interval_count, 3);
  assert.equal(by.Gym.status, 'cancelled');
  assert.equal(by.Gym.cancelled_at, '2026-02-10');

  const cur = (await c.get('/api/currencies')).data.items;
  assert.equal(cur.find((x) => x.code === 'USD').rate, 1.1);
});

test('can pick another Wallos user by name, and rejects other files', async () => {
  const file = path.join(dir, 'wallos.db');
  await c.post('/api/admin/users', { username: 'second', password: 'password123', main_currency: 'EUR' });
  const s = srv.client();
  await s.post('/api/auth/login', { username: 'second', password: 'password123' });
  const r = await s.post('/api/import/wallos?user=other', fs.readFileSync(file), { raw: true });
  assert.equal(r.data.imported, 1);
  assert.equal((await s.get('/api/subscriptions')).data.subscriptions[0].name, 'Not mine');
  const missing = await s.post('/api/import/wallos?user=nobody', fs.readFileSync(file), { raw: true });
  assert.equal(missing.status, 400);
  const junk = await s.post('/api/import/wallos', Buffer.from('not a database'), { raw: true });
  assert.equal(junk.status, 400);
});
