// Billing rules: costs, renewals, savings and the numbers behind each view.
import * as D from './dates.js';
import { transaction, plain } from './db.js';

export const COLORS = ['blue', 'lavender', 'mint', 'gray', 'peach', 'rose'];
const PRICE_UP_WINDOW_DAYS = 90;
const SOON_DAYS = 7;

const exact = (s) => s.monthly_exact ?? s.monthly_cost;

export function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function rateMap(db, userId) {
  const rates = {};
  for (const r of db.prepare('SELECT code, rate FROM currencies WHERE user_id = ?').all(userId)) {
    rates[r.code] = r.rate > 0 ? r.rate : 1;
  }
  return rates;
}

/** Rates are stored as "units of this currency per 1 unit of the main currency". */
export function toMain(amount, code, rates) {
  const rate = rates[code];
  return rate > 0 ? amount / rate : amount;
}

export function monthlyCost(sub) {
  return sub.price * D.paymentsPerMonth(sub.interval_unit, sub.interval_count);
}

/**
 * Bring a user's subscriptions up to date for `today`:
 *  - auto-renewing subscriptions whose date has passed are logged as paid
 *    and moved to their next billing date;
 *  - planned cancellations whose date has arrived take effect.
 */
export function rollForward(db, userId, today) {
  const subs = db.prepare(`SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active'`).all(userId);
  const insertPayment = db.prepare('INSERT INTO payments (subscription_id, user_id, paid_on, amount, currency) VALUES (?, ?, ?, ?, ?)');
  const hasPayment = db.prepare('SELECT 1 FROM payments WHERE subscription_id = ? AND paid_on = ?');
  const setNext = db.prepare(`UPDATE subscriptions SET next_payment = ?, updated_at = datetime('now') WHERE id = ?`);
  const cancel = db.prepare(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, updated_at = datetime('now') WHERE id = ?`);

  transaction(db, () => {
    for (const s of subs) {
      if (s.next_payment && s.auto_renew) {
        const stop = s.cancel_at && s.cancel_at <= today ? s.cancel_at : today;
        let cur = s.next_payment;
        let guard = 0;
        while (cur && cur < stop && guard++ < 5000) {
          if (!hasPayment.get(s.id, cur)) insertPayment.run(s.id, userId, cur, s.price, s.currency);
          const next = D.nextCycle(cur, s.interval_unit, s.interval_count, s.billing_day);
          if (!next) break; // one-time purchase: logged once, date kept
          cur = next;
        }
        if (cur !== s.next_payment && s.interval_unit !== 'once') setNext.run(cur, s.id);
      }
      if (s.cancel_at && s.cancel_at <= today) cancel.run(s.cancel_at, s.id);
    }
  });
}

/** Whether a one-time purchase has already been paid. */
export function isPaidOnce(db, sub) {
  return sub.interval_unit === 'once' && !!db.prepare('SELECT 1 FROM payments WHERE subscription_id = ?').get(sub.id);
}

/** Log the due payment of a manually renewed subscription and move it on one cycle. */
export function markPaid(db, sub, today) {
  const paidOn = sub.next_payment || today;
  const next = D.nextCycle(paidOn, sub.interval_unit, sub.interval_count, sub.billing_day);
  transaction(db, () => {
    db.prepare('INSERT INTO payments (subscription_id, user_id, paid_on, amount, currency) VALUES (?, ?, ?, ?, ?)')
      .run(sub.id, sub.user_id, paidOn, sub.price, sub.currency);
    db.prepare(`UPDATE subscriptions SET next_payment = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(next ?? paidOn, sub.id);
  });
}

function lastPriceChange(db, subId) {
  return db.prepare('SELECT old_price, new_price, changed_on FROM price_changes WHERE subscription_id = ? ORDER BY changed_on DESC, id DESC LIMIT 1').get(subId);
}

/** Add the computed fields the interface shows next to each subscription. */
export function decorate(db, sub, rates, today) {
  const s = plain(sub);
  const recurring = s.interval_unit !== 'once';
  const monthly = recurring ? toMain(monthlyCost(s), s.currency, rates) : 0;
  s.monthly_cost = round2(monthly);
  s.yearly_cost = round2(monthly * 12);
  // Unrounded, for totals: summing rounded per-item costs drifts (100/year shows as 99.96).
  Object.defineProperty(s, 'monthly_exact', { value: monthly, enumerable: false });
  s.price_main = round2(toMain(s.price, s.currency, rates));
  s.days_until = s.next_payment ? D.diffDays(today, s.next_payment) : null;
  s.paid = !recurring && isPaidOnce(db, s);

  const change = lastPriceChange(db, s.id);
  s.last_price_change = change ? plain(change) : null;

  const active = s.status === 'active';
  const flags = [];
  if (active && s.next_payment && s.days_until < 0 && !s.auto_renew && recurring) flags.push('overdue');
  if (active && s.days_until != null && s.days_until >= 0 && s.days_until <= SOON_DAYS && (recurring || s.days_until >= 0)) flags.push('renewing');
  if (active && s.trial_end && s.trial_end >= today) flags.push('trial');
  if (active && s.cancel_at) flags.push('cancelling');
  if (change && change.new_price > change.old_price && D.diffDays(change.changed_on, today) <= PRICE_UP_WINDOW_DAYS) flags.push('price_up');
  if (!active) flags.push('cancelled');
  s.flags = flags;
  s.trial_days = s.trial_end ? D.diffDays(today, s.trial_end) : null;
  return s;
}

export function listSubscriptions(db, userId, today) {
  const rates = rateMap(db, userId);
  const rows = db.prepare(`
    SELECT s.*, c.name AS category_name, c.color AS category_color,
           pm.name AS payment_method_name, m.name AS member_name
    FROM subscriptions s
    LEFT JOIN categories c ON c.id = s.category_id
    LEFT JOIN payment_methods pm ON pm.id = s.payment_method_id
    LEFT JOIN members m ON m.id = s.member_id
    WHERE s.user_id = ?
    ORDER BY s.status = 'cancelled', s.next_payment IS NULL, s.next_payment, s.name COLLATE NOCASE`).all(userId);
  return rows.map((r) => decorate(db, r, rates, today));
}

/** What cancelling has saved this calendar year: payments that would have happened but didn't. */
export function savings(subs, today) {
  const yearStart = `${today.slice(0, 4)}-01-01`;
  let total = 0;
  let count = 0;
  let monthly = 0;
  for (const s of subs) {
    if (s.status !== 'cancelled' || !s.cancelled_at) continue;
    if (s.interval_unit === 'once') continue;
    const cost = monthlyCost(s);
    monthly += s.price ? exact(s) : 0;
    const from = s.cancelled_at > yearStart ? s.cancelled_at : yearStart;
    // The first payment that would have been taken after cancelling.
    const first = D.firstAfter(s.next_payment || s.cancelled_at, s.cancelled_at, s.interval_unit, s.interval_count, s.billing_day);
    const missed = D.occurrences(first, s.interval_unit, s.interval_count, s.billing_day, from, today);
    if (missed.length && cost > 0) {
      total += missed.length * s.price_main;
      count++;
    }
  }
  return { this_year: round2(total), subscriptions: count, monthly: round2(monthly), yearly: round2(monthly * 12) };
}

/** Every expected payment of active subscriptions between `from` and `to`. */
export function schedule(subs, from, to) {
  const out = [];
  for (const s of subs) {
    if (s.status !== 'active' || !s.next_payment) continue;
    if (s.paid) continue; // a one-time purchase that's already paid
    // A planned cancellation stops payments from that day on.
    const end = s.cancel_at && s.cancel_at <= to ? D.addDays(s.cancel_at, -1) : to;
    const dates = s.interval_unit === 'once'
      ? (s.next_payment >= from && s.next_payment <= end ? [s.next_payment] : [])
      : D.occurrences(s.next_payment, s.interval_unit, s.interval_count, s.billing_day, from, end, 400);
    for (const date of dates) {
      out.push({ date, subscription_id: s.id, name: s.name, price: s.price, currency: s.currency, amount_main: s.price_main, color: s.color, logo: s.logo, service: s.service });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export function dashboard(db, user, today) {
  rollForward(db, user.id, today);
  const subs = listSubscriptions(db, user.id, today);
  const rates = rateMap(db, user.id);
  const active = subs.filter((s) => s.status === 'active');
  const monthStart = D.startOfMonth(today);
  const monthEnd = D.endOfMonth(today);

  const monthlyTotal = active.reduce((a, s) => a + exact(s), 0);
  const paidThisMonth = db.prepare('SELECT amount, currency FROM payments WHERE user_id = ? AND paid_on BETWEEN ? AND ?')
    .all(user.id, monthStart, monthEnd)
    .reduce((a, p) => a + toMain(p.amount, p.currency, rates), 0);
  const remaining = schedule(active, today, monthEnd);
  const overdue = active.filter((s) => s.flags.includes('overdue'));
  const stillToPay = remaining.reduce((a, p) => a + p.amount_main, 0) + overdue.reduce((a, s) => a + s.price_main, 0);

  return {
    today,
    currency: user.main_currency,
    counts: { active: active.length, cancelled: subs.length - active.length },
    monthly_total: round2(monthlyTotal),
    yearly_total: round2(monthlyTotal * 12),
    month: { paid: round2(paidThisMonth), remaining: round2(stillToPay), total: round2(paidThisMonth + stillToPay) },
    budget: user.budget ? { amount: user.budget, left: round2(user.budget - monthlyTotal), used: monthlyTotal / user.budget } : null,
    upcoming: schedule(active.filter((s) => !s.flags.includes('overdue')), today, D.addDays(today, 30)).slice(0, 12),
    overdue: overdue.map(pick),
    trials: active.filter((s) => s.trial_end && s.trial_days >= 0 && s.trial_days <= 14).map(pick),
    cancelling: active.filter((s) => s.cancel_at).map(pick),
    price_ups: subs.filter((s) => s.flags.includes('price_up')).map(pick),
    savings: savings(subs, today),
  };
}

function pick(s) {
  return {
    id: s.id, name: s.name, price: s.price, currency: s.currency, price_main: s.price_main,
    next_payment: s.next_payment, days_until: s.days_until, color: s.color, logo: s.logo, service: s.service,
    trial_end: s.trial_end, trial_days: s.trial_days, cancel_at: s.cancel_at, last_price_change: s.last_price_change,
  };
}

export function stats(db, user, today) {
  rollForward(db, user.id, today);
  const subs = listSubscriptions(db, user.id, today);
  const rates = rateMap(db, user.id);
  const active = subs.filter((s) => s.status === 'active');

  const group = (key, label, colorKey) => {
    const map = new Map();
    for (const s of active) {
      const k = s[key] ?? 0;
      const entry = map.get(k) || { id: k || null, name: s[label] || null, color: colorKey ? s[colorKey] : null, monthly: 0, count: 0 };
      entry.monthly += exact(s);
      entry.count++;
      map.set(k, entry);
    }
    return [...map.values()].map((e) => ({ ...e, monthly: round2(e.monthly) })).sort((a, b) => b.monthly - a.monthly);
  };

  // Twelve months back from actual payments, twelve forward from the schedule.
  const months = [];
  const thisMonth = D.startOfMonth(today);
  const paid = db.prepare('SELECT paid_on, amount, currency FROM payments WHERE user_id = ? AND paid_on >= ?')
    .all(user.id, D.addMonths(thisMonth, -11));
  const future = schedule(active, today, D.endOfMonth(D.addMonths(thisMonth, 11)));
  for (let i = -11; i <= 11; i++) {
    const start = D.addMonths(thisMonth, i);
    const key = start.slice(0, 7);
    const actual = paid.filter((p) => p.paid_on.startsWith(key)).reduce((a, p) => a + toMain(p.amount, p.currency, rates), 0);
    const projected = future.filter((p) => p.date.startsWith(key)).reduce((a, p) => a + p.amount_main, 0);
    months.push({ month: key, paid: round2(actual), projected: round2(i < 0 ? 0 : projected) });
  }

  const top = [...active].sort((a, b) => b.monthly_cost - a.monthly_cost).slice(0, 5).map(pick);
  const lifetime = db.prepare('SELECT amount, currency FROM payments WHERE user_id = ?').all(user.id)
    .reduce((a, p) => a + toMain(p.amount, p.currency, rates), 0);

  return {
    currency: user.main_currency,
    monthly_total: round2(active.reduce((a, s) => a + exact(s), 0)),
    by_category: group('category_id', 'category_name', 'category_color'),
    by_member: group('member_id', 'member_name'),
    by_payment_method: group('payment_method_id', 'payment_method_name'),
    months,
    top,
    lifetime_paid: round2(lifetime),
    savings: savings(subs, today),
  };
}

export function calendar(db, user, month, today) {
  rollForward(db, user.id, today);
  const start = `${month}-01`;
  const end = D.endOfMonth(start);
  const subs = listSubscriptions(db, user.id, today);
  const rates = rateMap(db, user.id);
  const active = subs.filter((s) => s.status === 'active');
  const names = new Map(subs.map((s) => [s.id, s]));

  const events = [];
  for (const p of db.prepare('SELECT * FROM payments WHERE user_id = ? AND paid_on BETWEEN ? AND ?').all(user.id, start, end)) {
    const s = names.get(p.subscription_id);
    events.push({ date: p.paid_on, subscription_id: p.subscription_id, name: s?.name ?? 'Deleted', price: p.amount, currency: p.currency, amount_main: round2(toMain(p.amount, p.currency, rates)), color: s?.color ?? 'gray', logo: s?.logo, service: s?.service, state: 'paid' });
  }
  for (const s of active.filter((x) => x.flags.includes('overdue'))) {
    if (s.next_payment >= start && s.next_payment <= end) {
      events.push({ date: s.next_payment, subscription_id: s.id, name: s.name, price: s.price, currency: s.currency, amount_main: s.price_main, color: s.color, logo: s.logo, service: s.service, state: 'overdue' });
    }
  }
  const from = today > start ? today : start;
  for (const e of schedule(active.filter((x) => !x.flags.includes('overdue')), from, end)) {
    events.push({ ...e, state: 'upcoming' });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const total = events.reduce((a, e) => a + e.amount_main, 0);
  return { month, today, currency: user.main_currency, events, total: round2(total) };
}
