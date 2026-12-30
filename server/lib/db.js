import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Each entry moves the schema forward one version. Never edit a shipped
// migration; add a new one instead.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    main_currency TEXT NOT NULL DEFAULT 'USD',
    budget REAL,
    theme TEXT NOT NULL DEFAULT 'system',
    api_key_hash TEXT,
    calendar_token TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE currencies (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    rate REAL NOT NULL DEFAULT 1,
    UNIQUE(user_id, code)
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE payment_methods (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE members (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL,
    interval_unit TEXT NOT NULL DEFAULT 'month',
    interval_count INTEGER NOT NULL DEFAULT 1,
    next_payment TEXT,
    billing_day INTEGER,
    start_date TEXT,
    auto_renew INTEGER NOT NULL DEFAULT 1,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    payment_method_id INTEGER REFERENCES payment_methods(id) ON DELETE SET NULL,
    member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
    url TEXT,
    notes TEXT,
    logo TEXT,
    color TEXT NOT NULL DEFAULT 'blue',
    notify INTEGER NOT NULL DEFAULT 0,
    notify_days INTEGER NOT NULL DEFAULT 3,
    status TEXT NOT NULL DEFAULT 'active',
    trial_end TEXT,
    cancel_at TEXT,
    cancelled_at TEXT,
    last_notified TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX subscriptions_user ON subscriptions(user_id);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY,
    subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    paid_on TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL
  );
  CREATE INDEX payments_user_date ON payments(user_id, paid_on);

  CREATE TABLE price_changes (
    id INTEGER PRIMARY KEY,
    subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    old_price REAL NOT NULL,
    new_price REAL NOT NULL,
    changed_on TEXT NOT NULL
  );

  CREATE TABLE channels (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1
  );
  `,
  `
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_pending TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT -1;
  ALTER TABLE users ADD COLUMN recovery_codes TEXT;

  CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    label TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX push_user ON push_subscriptions(user_id);
  `,
  `
  CREATE INDEX payments_sub_date ON payments(subscription_id, paid_on);
  `,
  `
  ALTER TABLE subscriptions ADD COLUMN service TEXT;
  `,
  // What a trial costs until trial_end; "price" is what it becomes. Null: the trial has no price of its own.
  `
  ALTER TABLE subscriptions ADD COLUMN trial_price REAL;
  `,
  `
  ALTER TABLE subscriptions ADD COLUMN paused_at TEXT;
  ALTER TABLE subscriptions ADD COLUMN resume_at TEXT;
  `,
  // Null: use the service's own cancellation page, if it has one. Empty: cleared by hand.
  `
  ALTER TABLE subscriptions ADD COLUMN cancel_url TEXT;
  `,
  // reminder_days: "7,1", or null for just notify_days. remind_hour: null sends as soon as a reminder is due.
  `
  ALTER TABLE subscriptions ADD COLUMN reminder_days TEXT;
  ALTER TABLE users ADD COLUMN remind_hour INTEGER;
  ALTER TABLE users ADD COLUMN default_notify INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN default_reminder_days TEXT NOT NULL DEFAULT '3';
  ALTER TABLE users ADD COLUMN budget_alert INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN budget_alerted INTEGER NOT NULL DEFAULT 0;
  `,
  // split: "equal", "amounts" or null for one person. A null member is the account holder.
  `
  ALTER TABLE subscriptions ADD COLUMN split TEXT;
  CREATE TABLE subscription_shares (
    id INTEGER PRIMARY KEY,
    subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
    weight REAL NOT NULL
  );
  CREATE INDEX shares_sub ON subscription_shares(subscription_id);
  CREATE INDEX shares_member ON subscription_shares(member_id);
  ALTER TABLE users ADD COLUMN show_my_share INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE users ADD COLUMN read_key_hash TEXT;
  `,
];

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value == null ? null : String(value));
}

/** node:sqlite returns null-prototype rows; make them plain objects. */
export function plain(row) {
  return row ? { ...row } : row;
}
