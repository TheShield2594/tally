// Demo mode: one shared account (demo / demo) with realistic sample data,
// rebuilt from scratch on start and on a timer so visitors can't break it.
import * as D from './dates.js';
import { transaction } from './db.js';
import { saveShares } from './shares.js';

export const DEMO_USERNAME = 'demo';

// [name, price, currency, unit, count, days until next payment, category, color, extras]
const SUBSCRIPTIONS = [
  ['Streaming plan', 15.49, 'USD', 'month', 1, 3, 'Entertainment', 'blue', { notify: 1, payment: 'Credit card', splitWith: 'Sam' }],
  ['Music', 10.99, 'USD', 'month', 1, 9, 'Music', 'rose', { payment: 'PayPal', member: 'Sam' }],
  ['Cloud storage', 11.99, 'USD', 'month', 1, 12, 'Cloud & storage', 'lavender', { payment: 'Credit card', priceUpDaysAgo: 6, oldPrice: 9.99 }],
  ['Newspaper', 8, 'EUR', 'month', 1, 19, 'News & reading', 'peach', { payment: 'Bank transfer', trialInDays: 5, trialPrice: 0, historyMonths: 0 }],
  ['Fitness app', 12.99, 'USD', 'month', 1, 21, 'Health & fitness', 'mint', { payment: 'Credit card', historyMonths: 7 }],
  ['Phone plan', 25, 'USD', 'month', 1, -5, 'Utilities', 'gray', { payment: 'Bank transfer', manual: true }],
  ['Design tools', 59.99, 'USD', 'year', 1, 83, 'Software', 'mint', { payment: 'Debit card' }],
  ['Password manager', 36, 'USD', 'year', 1, 183, 'Software', 'blue', { payment: 'Credit card' }],
  ['Kids’ games', 6.99, 'USD', 'month', 1, 26, 'Entertainment', 'lavender', { payment: 'PayPal', member: 'Sam', cancelInDays: 26 }],
  ['Meal planner', 9.99, 'USD', 'month', 1, 14, 'Other', 'mint', { payment: 'PayPal', historyMonths: 5, pausedDaysAgo: 10, resumeInDays: 40 }],
  ['Language course', 89, 'USD', 'once', 1, -40, 'Other', 'peach', { payment: 'Credit card' }],
];

// [name, price, months since cancelling, category, color]
const CANCELLED = [
  ['Video games pass', 16.99, 8, 'Entertainment', 'lavender'],
  ['Meal kit', 59.99, 6, 'Other', 'peach'],
  ['Second streaming service', 11.99, 3, 'Entertainment', 'rose'],
];

export function seedDemo(db, { today, createUser }) {
  transaction(db, () => db.prepare('DELETE FROM users WHERE username = ?').run(DEMO_USERNAME));
  const userId = createUser({ username: DEMO_USERNAME, password: DEMO_USERNAME, isAdmin: false, mainCurrency: 'USD', allowShortPassword: true });

  transaction(db, () => {
    db.prepare('UPDATE users SET budget = 150, theme = ? WHERE id = ?').run('system', userId);
    db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(0.92, userId, 'EUR');
    db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(0.79, userId, 'GBP');
    db.prepare('INSERT INTO members (user_id, name, sort) VALUES (?, ?, 0)').run(userId, 'Sam');

    const id = (table, name) => db.prepare(`SELECT id FROM ${table} WHERE user_id = ? AND name = ?`).get(userId, name)?.id ?? null;
    const insert = db.prepare(`INSERT INTO subscriptions (user_id, name, price, currency, interval_unit, interval_count, next_payment, billing_day,
      auto_renew, category_id, payment_method_id, member_id, color, notify, notify_days, status, trial_end, cancel_at, cancelled_at, url, notes, start_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 3, ?, ?, ?, ?, ?, ?, ?)`);
    const set = (id, col, value) => db.prepare(`UPDATE subscriptions SET ${col} = ? WHERE id = ?`).run(value, id);
    const pay = db.prepare('INSERT INTO payments (subscription_id, user_id, paid_on, amount, currency) VALUES (?, ?, ?, ?, ?)');

    for (const [name, price, currency, unit, count, days, category, color, x] of SUBSCRIPTIONS) {
      const next = D.addDays(today, days);
      const historyMonths = x.historyMonths ?? 11;
      const started = unit === 'once' ? next : D.addMonths(next, -(unit === 'year' ? 24 : historyMonths + 1));
      const { lastInsertRowid } = insert.run(userId, name, price, currency, unit, count, next, +next.slice(8, 10),
        x.manual ? 0 : 1, id('categories', category), id('payment_methods', x.payment), x.member ? id('members', x.member) : null, color,
        x.notify ? 1 : 0, 'active', x.trialInDays ? D.addDays(today, x.trialInDays) : null, x.cancelInDays ? D.addDays(today, x.cancelInDays) : null,
        null, null, name === 'Streaming plan' ? 'Family plan, shared with Sam.' : null, started);
      const subId = Number(lastInsertRowid);
      if (x.pausedDaysAgo) {
        set(subId, 'status', 'paused');
        set(subId, 'paused_at', D.addDays(today, -x.pausedDaysAgo));
        set(subId, 'resume_at', D.addDays(today, x.resumeInDays));
      }
      if (x.splitWith) {
        set(subId, 'split', 'equal');
        saveShares(db, subId, [{ member_id: null, weight: 1 }, { member_id: id('members', x.splitWith), weight: 1 }]);
      }
      if (x.trialPrice != null) set(subId, 'trial_price', x.trialPrice);

      // Payment history up to today.
      if (unit === 'once') {
        pay.run(subId, userId, next, price, currency);
      } else {
        let d = D.prevCycle(next, unit, count, +next.slice(8, 10));
        for (let i = 0; d >= started && i < 24; i++, d = D.prevCycle(d, unit, count, +next.slice(8, 10))) {
          if (d < today) pay.run(subId, userId, d, x.oldPrice && d < D.addDays(today, -x.priceUpDaysAgo) ? x.oldPrice : x.trialPrice ?? price, currency);
        }
      }
      if (x.oldPrice) {
        db.prepare('INSERT INTO price_changes (subscription_id, old_price, new_price, changed_on) VALUES (?, ?, ?, ?)').run(subId, x.oldPrice, price, D.addDays(today, -x.priceUpDaysAgo));
      }
    }

    for (const [name, price, monthsAgo, category, color] of CANCELLED) {
      const cancelled = D.addMonths(today, -monthsAgo);
      const billingDay = Math.min(28, +cancelled.slice(8, 10) + 4);
      const next = `${cancelled.slice(0, 8)}${String(billingDay).padStart(2, '0')}`;
      const { lastInsertRowid } = insert.run(userId, name, price, 'USD', 'month', 1, next, billingDay, 1, id('categories', category), id('payment_methods', 'Credit card'),
        null, color, 0, 'cancelled', null, null, cancelled, null, null, D.addMonths(cancelled, -10));
      for (let i = 1; i <= 6; i++) pay.run(Number(lastInsertRowid), userId, D.addMonths(next, -i), price, 'USD');
    }
  });
  return userId;
}
