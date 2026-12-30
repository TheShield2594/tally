// Backups (JSON), spreadsheets (CSV) and moving over from Wallos.
import { DatabaseSync } from 'node:sqlite';
import { transaction, plain } from './db.js';
import { bad } from './http.js';
import * as D from './dates.js';
import { COLORS, reminderDays, cancelUrl, storedCancelUrl } from './domain.js';
import { divide, loadShares, saveShares } from './shares.js';
import { getService, matchService } from '../../public/js/services.js';

const SUB_FIELDS = ['name', 'price', 'currency', 'interval_unit', 'interval_count', 'next_payment', 'billing_day', 'start_date', 'auto_renew',
  'url', 'notes', 'color', 'service', 'notify', 'notify_days', 'status', 'trial_end', 'trial_price', 'cancel_at', 'cancelled_at', 'paused_at', 'resume_at'];

export function exportJson(db, user) {
  const all = (sql) => db.prepare(sql).all(user.id).map(plain);
  const cats = all('SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY sort');
  const pms = all('SELECT id, name FROM payment_methods WHERE user_id = ? ORDER BY sort');
  const mems = all('SELECT id, name FROM members WHERE user_id = ? ORDER BY sort');
  const nameOf = (list, id) => list.find((x) => x.id === id)?.name ?? null;
  const shares = loadShares(db, user.id);
  const subs = all('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id').map((s) => {
    const out = Object.fromEntries(SUB_FIELDS.map((f) => [f, s[f]]));
    out.reminder_days = reminderDays(s);
    out.cancel_url = cancelUrl(s);
    out.category = nameOf(cats, s.category_id);
    out.payment_method = nameOf(pms, s.payment_method_id);
    out.member = nameOf(mems, s.member_id);
    const people = shares.get(s.id) ?? [];
    if (people.length > 1) {
      const amounts = divide(s.price, people.map((p) => p.weight), s.currency);
      out.split = s.split;
      out.shares = people.map((p, i) => ({ member: p.name, amount: amounts[i], weight: p.weight }));
    }
    out.payments = db.prepare('SELECT paid_on, amount, currency FROM payments WHERE subscription_id = ? ORDER BY paid_on').all(s.id).map(plain);
    out.price_changes = db.prepare('SELECT old_price, new_price, changed_on FROM price_changes WHERE subscription_id = ? ORDER BY changed_on').all(s.id).map(plain);
    return out;
  });
  return {
    format: 'tally',
    version: 1,
    exported_at: new Date().toISOString(),
    main_currency: user.main_currency,
    budget: user.budget,
    currencies: all('SELECT code, rate FROM currencies WHERE user_id = ? ORDER BY code'),
    categories: cats.map(({ name, color }) => ({ name, color })),
    payment_methods: pms.map(({ name }) => ({ name })),
    members: mems.map(({ name }) => ({ name })),
    subscriptions: subs,
  };
}

/** Find-or-create helpers that map names to this user's ids. */
function lookups(db, userId) {
  const make = (table, withColor) => {
    const cache = new Map(db.prepare(`SELECT id, name FROM ${table} WHERE user_id = ?`).all(userId).map((r) => [r.name.toLowerCase(), r.id]));
    return (name, color) => {
      if (!name || typeof name !== 'string') return null;
      const key = name.trim().toLowerCase();
      if (!key) return null;
      if (!cache.has(key)) {
        const sort = db.prepare(`SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM ${table} WHERE user_id = ?`).get(userId).n;
        const { lastInsertRowid } = withColor
          ? db.prepare(`INSERT INTO ${table} (user_id, name, color, sort) VALUES (?, ?, ?, ?)`).run(userId, name.trim().slice(0, 60), COLORS.includes(color) ? color : COLORS[cache.size % COLORS.length], sort)
          : db.prepare(`INSERT INTO ${table} (user_id, name, sort) VALUES (?, ?, ?)`).run(userId, name.trim().slice(0, 60), sort);
        cache.set(key, Number(lastInsertRowid));
      }
      return cache.get(key);
    };
  };
  return { category: make('categories', true), paymentMethod: make('payment_methods'), member: make('members') };
}

function insertSub(db, userId, s) {
  const cols = Object.keys(s);
  const { lastInsertRowid } = db.prepare(`INSERT INTO subscriptions (user_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`)
    .run(userId, ...cols.map((c) => s[c]));
  return Number(lastInsertRowid);
}

const cleanUnit = (u) => (D.UNITS.includes(u) ? u : 'month');
const cleanDate = (d) => (D.isIsoDate(d) ? d : null);
const cleanCode = (c, fallback) => (typeof c === 'string' && /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : fallback);
const cleanUrl = (u) => {
  if (typeof u !== 'string' || !u.trim()) return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString().slice(0, 500) : null;
  } catch {
    return null;
  }
};
const cleanNum = (n, fallback = 0) => (Number.isFinite(Number(n)) ? Number(n) : fallback);

function cleanReminders(raw) {
  const day = (n) => Math.max(0, Math.min(60, Math.round(cleanNum(n, 3))));
  const days = Array.isArray(raw.reminder_days) ? [...new Set(raw.reminder_days.map(day))].sort((a, b) => b - a).slice(0, 5) : [];
  return days.length ? { notify_days: days[0], reminder_days: days.join(',') } : { notify_days: day(raw.notify_days), reminder_days: null };
}

export function importJson(db, user, data, { ensureCurrency }) {
  if (!data || data.format !== 'tally' || !Array.isArray(data.subscriptions)) throw bad('That file isn’t a Tally backup');
  return transaction(db, () => {
    // Backup rates are relative to the backup's main currency. Re-base them on this
    // account's main currency through the backup's rate for it, when it has one.
    const backupMain = cleanCode(data.main_currency) || user.main_currency;
    const ourRate = backupMain === user.main_currency ? 1
      : Number((data.currencies || []).find((c) => cleanCode(c.code) === user.main_currency)?.rate) || null;
    for (const c of data.currencies || []) {
      const code = cleanCode(c.code);
      if (!code || code === user.main_currency) continue;
      ensureCurrency(user.id, code);
      const rate = code === backupMain ? 1 : Number(c.rate);
      if (rate > 0 && ourRate > 0) db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(rate / ourRate, user.id, code);
    }
    const find = lookups(db, user.id);
    for (const c of data.categories || []) find.category(c.name, c.color);
    for (const p of data.payment_methods || []) find.paymentMethod(p.name);
    for (const m of data.members || []) find.member(m.name);

    let count = 0;
    for (const raw of data.subscriptions) {
      if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue;
      const currency = cleanCode(raw.currency, user.main_currency);
      ensureCurrency(user.id, currency);
      const next = cleanDate(raw.next_payment) || D.today();
      // Files from elsewhere (and older backups) don't name a service, so go by the subscription's name.
      const service = (raw.service === undefined ? matchService(raw.name) : getService(raw.service))?.id ?? null;
      const id = insertSub(db, user.id, {
        name: raw.name.trim().slice(0, 120),
        price: Math.max(0, cleanNum(raw.price)),
        currency,
        interval_unit: cleanUnit(raw.interval_unit),
        interval_count: Math.max(1, Math.min(999, Math.round(cleanNum(raw.interval_count, 1)))),
        next_payment: next,
        billing_day: Math.min(31, Math.max(1, Math.round(cleanNum(raw.billing_day, +next.slice(8, 10))))),
        start_date: cleanDate(raw.start_date),
        auto_renew: raw.auto_renew === 0 || raw.auto_renew === false ? 0 : 1,
        url: cleanUrl(raw.url),
        notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 5000) : null,
        color: COLORS.includes(raw.color) ? raw.color : 'blue',
        service,
        cancel_url: raw.cancel_url === undefined ? null : storedCancelUrl(cleanUrl(raw.cancel_url), service),
        notify: raw.notify ? 1 : 0,
        ...cleanReminders(raw),
        status: ['cancelled', 'paused'].includes(raw.status) ? raw.status : 'active',
        trial_end: cleanDate(raw.trial_end),
        trial_price: cleanDate(raw.trial_end) && raw.trial_price != null ? Math.max(0, cleanNum(raw.trial_price)) : null,
        cancel_at: cleanDate(raw.cancel_at),
        cancelled_at: cleanDate(raw.cancelled_at),
        paused_at: raw.status === 'paused' ? cleanDate(raw.paused_at) : null,
        resume_at: raw.status === 'paused' ? cleanDate(raw.resume_at) : null,
        category_id: find.category(raw.category),
        payment_method_id: find.paymentMethod(raw.payment_method),
        member_id: find.member(raw.member),
      });
      if (Array.isArray(raw.shares)) {
        const equal = raw.split === 'equal';
        // The weight says more than the amount: after someone was removed, "equal" shares needn't be.
        const people = raw.shares.filter(Boolean).map((x) => ({ member_id: find.member(x.member), weight: x.weight != null ? Math.max(0, cleanNum(x.weight)) : equal ? 1 : Math.max(0, cleanNum(x.amount)) }));
        if (new Set(people.map((p) => p.member_id)).size > 1) {
          saveShares(db, id, people);
          db.prepare('UPDATE subscriptions SET split = ? WHERE id = ?').run(equal ? 'equal' : 'amounts', id);
        }
      }
      for (const p of raw.payments || []) {
        if (cleanDate(p.paid_on)) db.prepare('INSERT INTO payments (subscription_id, user_id, paid_on, amount, currency) VALUES (?, ?, ?, ?, ?)').run(id, user.id, p.paid_on, cleanNum(p.amount), cleanCode(p.currency, currency));
      }
      for (const p of raw.price_changes || []) {
        if (cleanDate(p.changed_on)) db.prepare('INSERT INTO price_changes (subscription_id, old_price, new_price, changed_on) VALUES (?, ?, ?, ?)').run(id, cleanNum(p.old_price), cleanNum(p.new_price), p.changed_on);
      }
      count++;
    }
    return { imported: count };
  });
}

// ---------- CSV ----------
const CSV_COLUMNS = ['name', 'price', 'currency', 'interval_count', 'interval_unit', 'next_payment', 'auto_renew', 'category', 'payment_method', 'member', 'status', 'url', 'notes'];

function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets from running it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCsv(db, user) {
  const data = exportJson(db, user);
  const rows = [CSV_COLUMNS.join(',')];
  for (const s of data.subscriptions) rows.push(CSV_COLUMNS.map((c) => csvCell(c === 'auto_renew' ? (s[c] ? 'yes' : 'no') : s[c])).join(','));
  return rows.join('\r\n') + '\r\n';
}

export function parseCsv(text, separator = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const UNIT_WORDS = { day: 'day', daily: 'day', days: 'day', week: 'week', weekly: 'week', weeks: 'week', month: 'month', monthly: 'month', months: 'month', year: 'year', yearly: 'year', annual: 'year', annually: 'year', years: 'year', once: 'once', lifetime: 'once', 'one-time': 'once' };

export function importCsv(db, user, text, { ensureCurrency, today }) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw bad('The CSV file has no rows');
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = (r, name) => {
    const i = head.indexOf(name);
    return i >= 0 ? (r[i] ?? '').trim().replace(/^'(?=[=+\-@])/, '') : '';
  };
  if (!head.includes('name') || !head.includes('price')) throw bad('The CSV needs at least "name" and "price" columns');
  const subs = rows.slice(1).map((r) => {
    const next = col(r, 'next_payment');
    return {
      format: 'tally',
      name: col(r, 'name'),
      price: cleanNum(col(r, 'price').replace(/[^\d.,-]/g, '').replace(',', '.')),
      currency: col(r, 'currency') || user.main_currency,
      interval_count: col(r, 'interval_count') || 1,
      interval_unit: UNIT_WORDS[col(r, 'interval_unit').toLowerCase()] || 'month',
      next_payment: D.isIsoDate(next) ? next : today,
      auto_renew: /^(no|false|0)$/i.test(col(r, 'auto_renew')) ? 0 : 1,
      category: col(r, 'category'),
      payment_method: col(r, 'payment_method'),
      member: col(r, 'member'),
      status: col(r, 'status').toLowerCase(),
      cancelled_at: col(r, 'status').toLowerCase() === 'cancelled' ? today : null,
      paused_at: today,
      url: col(r, 'url'),
      notes: col(r, 'notes'),
    };
  });
  return importJson(db, user, { format: 'tally', main_currency: user.main_currency, subscriptions: subs }, { ensureCurrency });
}

// ---------- Wallos ----------
// Reads a Wallos SQLite database (wallos.db). Only table and column names are
// relied on; any column a given Wallos version lacks is skipped.
export function importWallos(db, user, file, { ensureCurrency, today, wallosUser }) {
  let src;
  try {
    src = new DatabaseSync(file, { readOnly: true });
  } catch {
    throw bad('Couldn’t open that database file');
  }
  try {
    const tables = new Set(src.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((t) => t.name));
    if (!tables.has('subscriptions') || !tables.has('currencies')) throw bad('That file isn’t a Wallos database');
    const cols = (t) => new Set(src.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    const subCols = cols('subscriptions');
    const perUser = subCols.has('user_id');

    // Which Wallos account to bring over.
    let wUser = null;
    if (tables.has('user')) {
      const users = src.prepare('SELECT * FROM user ORDER BY id').all().map(plain);
      wUser = (wallosUser && users.find((u) => String(u.username).toLowerCase() === String(wallosUser).toLowerCase())) || users[0] || null;
      if (wallosUser && wUser && String(wUser.username).toLowerCase() !== String(wallosUser).toLowerCase()) throw bad(`No Wallos user named ${wallosUser}`);
    }
    const scope = (table) => (perUser && wUser && cols(table).has('user_id') ? { sql: ' WHERE user_id = ?', args: [wUser.id] } : { sql: '', args: [] });
    const rows = (table) => {
      if (!tables.has(table)) return [];
      const s = scope(table);
      return src.prepare(`SELECT * FROM ${table}${s.sql}`).all(...s.args).map(plain);
    };

    const currencies = rows('currencies');
    const curById = new Map(currencies.map((c) => [c.id, c]));
    const theirMain = wUser && curById.get(wUser.main_currency)?.code;
    const cycles = new Map(rows('cycles').map((c) => [c.id, c]));
    const freqs = new Map(rows('frequencies').map((f) => [f.id, Number(f.name) || 1]));
    const cats = new Map(rows('categories').map((c) => [c.id, c.name]));
    const pms = new Map(rows('payment_methods').map((p) => [p.id, p.name]));
    const household = new Map(rows('household').map((h) => [h.id, h.name]));
    const subs = rows('subscriptions');

    const unitFor = (cycleId) => {
      const c = cycles.get(cycleId);
      const days = c ? Number(c.days) : { 1: 1, 2: 7, 3: 30, 4: 365 }[cycleId];
      if (days === 1) return 'day';
      if (days === 7) return 'week';
      if (days >= 28 && days <= 31) return 'month';
      if (days >= 365) return 'year';
      return 'month';
    };

    return transaction(db, () => {
      const hasSubs = db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ?').get(user.id);
      let main = user.main_currency;
      if (!hasSubs && theirMain && theirMain !== main) {
        // A fresh account takes over the Wallos main currency, so rates carry over as they are.
        main = theirMain;
        ensureCurrency(user.id, main);
        db.prepare('UPDATE users SET main_currency = ? WHERE id = ?').run(main, user.id);
      }
      const pivot = Number(currencies.find((c) => c.code === main)?.rate) || null;
      const used = currencies.filter((c) => subs.some((x) => x.currency_id === c.id) && c.code !== main);
      if (used.length && !pivot) {
        throw bad(`This Wallos database has no exchange rate for ${main}, so its other currencies can’t be converted. Add ${main} in Wallos${theirMain ? `, or set your main currency to ${theirMain}` : ''} first.`);
      }
      for (const c of currencies) {
        if (!subs.some((s) => s.currency_id === c.id) || c.code === main) continue;
        ensureCurrency(user.id, c.code);
        const rate = Number(c.rate);
        if (rate > 0 && pivot) db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(rate / pivot, user.id, c.code);
      }
      db.prepare('UPDATE currencies SET rate = 1 WHERE user_id = ? AND code = ?').run(user.id, main);

      const find = lookups(db, user.id);
      let count = 0;
      for (const s of subs) {
        const currency = curById.get(s.currency_id)?.code || main;
        ensureCurrency(user.id, currency);
        const next = cleanDate(s.next_payment) || today;
        const inactive = !!Number(s.inactive);
        const cancelDate = cleanDate(s.cancellation_date);
        const categoryName = cats.get(s.category_id);
        const memberName = household.get(s.payer_user_id);
        const lifetime = subCols.has('cycle') && cycles.get(s.cycle) && /life|once|one/i.test(cycles.get(s.cycle).name);
        insertSub(db, user.id, {
          name: String(s.name || 'Untitled').slice(0, 120),
          price: Math.max(0, cleanNum(s.price)),
          currency,
          interval_unit: lifetime ? 'once' : unitFor(s.cycle),
          interval_count: Math.max(1, freqs.get(s.frequency) || Number(s.frequency) || 1),
          next_payment: next,
          billing_day: +next.slice(8, 10),
          start_date: cleanDate(s.start_date),
          auto_renew: s.auto_renew === undefined || s.auto_renew === null ? 1 : Number(s.auto_renew) ? 1 : 0,
          url: cleanUrl(s.url),
          notes: [s.notes, s.description].filter((x) => typeof x === 'string' && x.trim()).join('\n\n').slice(0, 5000) || null,
          color: COLORS[count % 4],
          service: matchService(s.name)?.id ?? null,
          notify: Number(s.notify) ? 1 : 0,
          notify_days: Number(s.notify_days_before) >= 0 ? Math.min(60, Number(s.notify_days_before)) : 3,
          status: inactive ? 'cancelled' : 'active',
          cancelled_at: inactive ? (cancelDate && cancelDate <= today ? cancelDate : today) : null,
          cancel_at: !inactive && cancelDate && cancelDate > today ? cancelDate : null,
          category_id: categoryName && !/^no category$/i.test(categoryName) ? find.category(categoryName) : null,
          payment_method_id: find.paymentMethod(pms.get(s.payment_method_id)),
          member_id: memberName ? find.member(memberName) : null,
        });
        count++;
      }
      return { imported: count, main_currency: main, wallos_user: wUser?.username ?? null };
    });
  } finally {
    src.close();
  }
}
