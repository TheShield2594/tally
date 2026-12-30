// Billing rules: costs, renewals, savings and the numbers behind each view.
import * as D from './dates.js';
import { transaction, plain } from './db.js';
import { divide, loadShares } from './shares.js';
import { getService } from '../../public/js/services.js';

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

/** Whether the trial has a price of its own that still applies on `date`. The trial's last day is already full price. */
export const onTrialPrice = (sub, date) => sub.trial_price != null && !!sub.trial_end && date < sub.trial_end;

/** What a payment on `date` costs. */
export const priceOn = (sub, date) => (onTrialPrice(sub, date) ? sub.trial_price : sub.price);

/** The first payment at the full price, or null if it's cancelled before that or paused with no end. */
export function firstFullPayment(sub) {
  if (!sub.trial_end || !sub.next_payment) return null;
  const paused = sub.status === 'paused';
  if (paused && !sub.resume_at) return null;
  const [first] = D.occurrences(paused ? paymentAfterPause(sub, sub.resume_at) : sub.next_payment, sub.interval_unit, sub.interval_count, sub.billing_day, sub.trial_end, '9999-12-31', 1);
  return first && !(sub.cancel_at && sub.cancel_at <= first) ? first : null;
}

/** Where to cancel with the provider: the subscription's own link, else its service's. */
export const cancelUrl = (sub) => (sub.cancel_url ?? getService(sub.service)?.cancelUrl) || null;

/** How to store a link: null when it's what the service gives anyway, so corrections to the list reach it; empty when cleared. */
export const storedCancelUrl = (url, service) => (url === (getService(service)?.cancelUrl ?? null) ? null : url ?? '');

/** How many days ahead to send reminders, largest first. */
export const reminderDays = (sub) => (sub.reminder_days ? sub.reminder_days.split(',').map(Number) : [sub.notify_days]);

export function monthlyCost(sub, price = sub.price) {
  return price * D.paymentsPerMonth(sub.interval_unit, sub.interval_count);
}

/** A paused subscription's first payment once it's running again on `date`: on its usual schedule, on or after that day. */
export function paymentAfterPause(sub, date) {
  if (!sub.next_payment || sub.next_payment >= date) return sub.next_payment ?? date;
  return D.firstAfter(sub.next_payment, D.addDays(date, -1), sub.interval_unit, sub.interval_count, sub.billing_day);
}

/** Take a subscription off pause as of `date`. */
export function resume(db, sub, date) {
  const next = paymentAfterPause(sub, date);
  db.prepare(`UPDATE subscriptions SET status = 'active', paused_at = NULL, resume_at = NULL, next_payment = ?, updated_at = datetime('now') WHERE id = ?`).run(next, sub.id);
  return { ...sub, status: 'active', paused_at: null, resume_at: null, next_payment: next };
}

/**
 * Bring a user's subscriptions up to date for `today`:
 *  - paused subscriptions whose resume date has arrived become active again;
 *  - auto-renewing subscriptions whose date has passed are logged as paid
 *    and moved to their next billing date;
 *  - planned cancellations whose date has arrived take effect.
 */
export function rollForward(db, userId, today) {
  const subs = db.prepare(`SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'paused')`).all(userId);
  const insertPayment = db.prepare('INSERT INTO payments (subscription_id, user_id, paid_on, amount, currency) VALUES (?, ?, ?, ?, ?)');
  const hasPayment = db.prepare('SELECT 1 FROM payments WHERE subscription_id = ? AND paid_on = ?');
  const setNext = db.prepare(`UPDATE subscriptions SET next_payment = ?, updated_at = datetime('now') WHERE id = ?`);
  const cancel = db.prepare(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, paused_at = NULL, resume_at = NULL, updated_at = datetime('now') WHERE id = ?`);

  transaction(db, () => {
    for (let s of subs) {
      // A cancellation planned for before the resume date comes first, so it never resumes.
      if (s.status === 'paused' && s.resume_at && s.resume_at <= today && !(s.cancel_at && s.cancel_at <= s.resume_at)) s = resume(db, s, s.resume_at);
      if (s.status === 'active' && s.next_payment && s.auto_renew) {
        const stop = s.cancel_at && s.cancel_at <= today ? s.cancel_at : today;
        let cur = s.next_payment;
        let guard = 0;
        while (cur && cur < stop && guard++ < 5000) {
          if (!hasPayment.get(s.id, cur)) insertPayment.run(s.id, userId, cur, priceOn(s, cur), s.currency);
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
      .run(sub.id, sub.user_id, paidOn, priceOn(sub, paidOn), sub.currency);
    db.prepare(`UPDATE subscriptions SET next_payment = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(next ?? paidOn, sub.id);
  });
}

function lastPriceChange(db, subId) {
  return db.prepare('SELECT old_price, new_price, changed_on FROM price_changes WHERE subscription_id = ? ORDER BY changed_on DESC, id DESC LIMIT 1').get(subId);
}

/** Add the computed fields the interface shows next to each subscription. */
export function decorate(db, sub, rates, today, shares = []) {
  const s = plain(sub);
  const recurring = s.interval_unit !== 'once';
  const active = s.status === 'active';
  // What it costs now. Something cancelled during its trial would have gone on to cost the full price.
  s.current_price = active ? priceOn(s, today) : s.price;
  const monthly = recurring ? toMain(monthlyCost(s, s.current_price), s.currency, rates) : 0;
  s.monthly_cost = round2(monthly);
  s.cancel_url = cancelUrl(s);
  s.reminder_days = reminderDays(s);
  s.yearly_cost = round2(monthly * 12);
  // Unrounded, for totals: summing rounded per-item costs drifts (100/year shows as 99.96).
  Object.defineProperty(s, 'monthly_exact', { value: monthly, enumerable: false });
  s.price_main = round2(toMain(s.price, s.currency, rates));
  s.due_price = s.next_payment ? priceOn(s, s.next_payment) : s.current_price;
  s.due_main = round2(toMain(s.due_price, s.currency, rates));
  s.full_price_from = s.trial_price != null && s.trial_end > today ? firstFullPayment(s) : null;
  Object.defineProperty(s, 'rate', { value: toMain(1, s.currency, rates), enumerable: false });
  s.days_until = s.next_payment ? D.diffDays(today, s.next_payment) : null;
  s.paid = !recurring && isPaidOnce(db, s);

  // Who carries the cost, as fractions of it: everyone in a split, else whoever pays.
  const weight = shares.reduce((a, x) => a + x.weight, 0);
  const people = shares.length
    ? shares.map((x) => ({ member_id: x.member_id, name: x.name, part: weight > 0 ? x.weight / weight : 1 / shares.length }))
    : [{ member_id: s.member_id, name: s.member_name ?? null, part: 1 }];
  Object.defineProperty(s, 'people', { value: people, enumerable: false });
  const parts = people.map((p) => p.part);
  const now = divide(s.current_price, parts, s.currency);
  const full = divide(s.price, parts, s.currency);
  const split = people.length > 1;
  s.split = split ? s.split : null;
  s.shares = split ? people.map((p, i) => ({ member_id: p.member_id, name: p.name, amount: full[i], current: now[i] })) : [];
  const mine = people.findIndex((p) => p.member_id == null);
  s.my_share = mine >= 0 ? now[mine] : 0;
  s.my_monthly = round2(mine >= 0 ? monthly * parts[mine] : 0);
  Object.defineProperty(s, 'my_exact', { value: mine >= 0 ? monthly * parts[mine] : 0, enumerable: false });

  const change = lastPriceChange(db, s.id);
  s.last_price_change = change ? plain(change) : null;

  const flags = [];
  if (active && s.next_payment && s.days_until < 0 && !s.auto_renew && recurring) flags.push('overdue');
  if (active && s.days_until != null && s.days_until >= 0 && s.days_until <= SOON_DAYS && (recurring || s.days_until >= 0)) flags.push('renewing');
  if (active && s.trial_end && s.trial_end >= today) flags.push('trial');
  if (active && s.cancel_at) flags.push('cancelling');
  if (change && change.new_price > change.old_price && D.diffDays(change.changed_on, today) <= PRICE_UP_WINDOW_DAYS) flags.push('price_up');
  if (s.status === 'paused') flags.push('paused');
  if (s.status === 'cancelled') flags.push('cancelled');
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
    ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, s.next_payment IS NULL, s.next_payment, s.name COLLATE NOCASE`).all(userId);
  const shares = loadShares(db, userId);
  return rows.map((r) => decorate(db, r, rates, today, shares.get(r.id)));
}

/** What active subscriptions cost a month, unrounded. */
export const monthlyTotal = (subs) => subs.filter((s) => s.status === 'active').reduce((a, s) => a + exact(s), 0);

/** What cancelling has saved this calendar year: payments that would have happened but didn't. */
export function savings(subs, today) {
  const yearStart = `${today.slice(0, 4)}-01-01`;
  let total = 0;
  let count = 0;
  let monthly = 0;
  for (const s of subs) {
    if (s.status !== 'cancelled' || !s.cancelled_at) continue;
    if (s.interval_unit === 'once') continue;
    monthly += s.price ? exact(s) : 0;
    const from = s.cancelled_at > yearStart ? s.cancelled_at : yearStart;
    // The first payment that would have been taken after cancelling.
    const first = D.firstAfter(s.next_payment || s.cancelled_at, s.cancelled_at, s.interval_unit, s.interval_count, s.billing_day);
    const missed = D.occurrences(first, s.interval_unit, s.interval_count, s.billing_day, from, today);
    const saved = missed.reduce((a, date) => a + round2(priceOn(s, date) * s.rate), 0);
    if (saved > 0) {
      total += saved;
      count++;
    }
  }
  return { this_year: round2(total), subscriptions: count, monthly: round2(monthly), yearly: round2(monthly * 12) };
}

/** Every expected payment between `from` and `to`: active subscriptions, and paused ones from their resume date on. */
export function schedule(subs, from, to) {
  const out = [];
  for (const s of subs) {
    if (!s.next_payment) continue;
    if (s.status !== 'active' && !(s.status === 'paused' && s.resume_at)) continue;
    if (s.paid) continue; // a one-time purchase that's already paid
    const first = s.status === 'paused' ? paymentAfterPause(s, s.resume_at) : s.next_payment;
    // A planned cancellation stops payments from that day on.
    const end = s.cancel_at && s.cancel_at <= to ? D.addDays(s.cancel_at, -1) : to;
    const dates = s.interval_unit === 'once'
      ? (first >= from && first <= end ? [first] : [])
      : D.occurrences(first, s.interval_unit, s.interval_count, s.billing_day, from, end, 400);
    for (const date of dates) {
      const price = priceOn(s, date);
      out.push({ date, subscription_id: s.id, name: s.name, price, currency: s.currency, amount_main: round2(price * s.rate), color: s.color, logo: s.logo, service: s.service });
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

  const total = monthlyTotal(subs);
  const paidThisMonth = db.prepare('SELECT amount, currency FROM payments WHERE user_id = ? AND paid_on BETWEEN ? AND ?')
    .all(user.id, monthStart, monthEnd)
    .reduce((a, p) => a + toMain(p.amount, p.currency, rates), 0);
  const remaining = schedule(subs, today, monthEnd);
  const overdue = active.filter((s) => s.flags.includes('overdue'));
  const stillToPay = remaining.reduce((a, p) => a + p.amount_main, 0) + overdue.reduce((a, s) => a + s.due_main, 0);

  return {
    today,
    currency: user.main_currency,
    counts: { active: active.length, paused: subs.filter((s) => s.status === 'paused').length, cancelled: subs.filter((s) => s.status === 'cancelled').length },
    monthly_total: round2(total),
    yearly_total: round2(total * 12),
    my_monthly_total: round2(active.reduce((a, s) => a + s.my_exact, 0)),
    month: { paid: round2(paidThisMonth), remaining: round2(stillToPay), total: round2(paidThisMonth + stillToPay) },
    budget: user.budget ? { amount: user.budget, left: round2(user.budget - total), used: total / user.budget } : null,
    upcoming: schedule(subs.filter((s) => !s.flags.includes('overdue')), today, D.addDays(today, 30)).slice(0, 12),
    overdue: overdue.map(pick),
    trials: active.filter((s) => s.trial_end && s.trial_days >= 0 && s.trial_days <= 14).map(pick),
    cancelling: active.filter((s) => s.cancel_at).map(pick),
    price_ups: subs.filter((s) => s.flags.includes('price_up')).map(pick),
    savings: savings(subs, today),
  };
}

function pick(s) {
  return {
    id: s.id, name: s.name, price: s.price, currency: s.currency, price_main: s.price_main, current_price: s.current_price, due_price: s.due_price,
    interval_unit: s.interval_unit, interval_count: s.interval_count,
    next_payment: s.next_payment, days_until: s.days_until, color: s.color, logo: s.logo, service: s.service,
    trial_end: s.trial_end, trial_days: s.trial_days, cancel_at: s.cancel_at, last_price_change: s.last_price_change,
  };
}

/** The few numbers a widget or a home automation sensor needs. */
export function summary(db, user, today, limit = 5) {
  const d = dashboard(db, user, today);
  return {
    today,
    currency: d.currency,
    monthly_total: d.monthly_total,
    left_this_month: d.month.remaining,
    paid_this_month: d.month.paid,
    budget_left: d.budget?.left ?? null,
    overdue: d.overdue.length,
    next_payments: d.upcoming.slice(0, limit).map((p) => ({ name: p.name, date: p.date, days_until: D.diffDays(today, p.date), amount: p.price, currency: p.currency })),
  };
}

export function stats(db, user, today) {
  rollForward(db, user.id, today);
  const subs = listSubscriptions(db, user.id, today);
  const rates = rateMap(db, user.id);
  const active = subs.filter((s) => s.status === 'active');

  const sorted = (map) => [...map.values()].map((e) => ({ ...e, monthly: round2(e.monthly) })).sort((a, b) => b.monthly - a.monthly);
  const group = (key, label, colorKey) => {
    const map = new Map();
    for (const s of active) {
      const k = s[key] ?? 0;
      const entry = map.get(k) || { id: k || null, name: s[label] || null, color: colorKey ? s[colorKey] : null, monthly: 0, count: 0 };
      entry.monthly += exact(s);
      entry.count++;
      map.set(k, entry);
    }
    return sorted(map);
  };

  const byMember = new Map();
  for (const s of active) {
    for (const p of s.people) {
      const entry = byMember.get(p.member_id ?? 0) || { id: p.member_id ?? null, name: p.name, color: null, monthly: 0, count: 0 };
      entry.monthly += exact(s) * p.part;
      entry.count++;
      byMember.set(p.member_id ?? 0, entry);
    }
  }

  // Twelve months back from actual payments, twelve forward from the schedule.
  const months = [];
  const thisMonth = D.startOfMonth(today);
  const paid = db.prepare('SELECT paid_on, amount, currency FROM payments WHERE user_id = ? AND paid_on >= ?')
    .all(user.id, D.addMonths(thisMonth, -11));
  const future = schedule(subs, today, D.endOfMonth(D.addMonths(thisMonth, 11)));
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
    monthly_total: round2(monthlyTotal(subs)),
    by_category: group('category_id', 'category_name', 'category_color'),
    by_member: sorted(byMember),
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
      events.push({ date: s.next_payment, subscription_id: s.id, name: s.name, price: s.due_price, currency: s.currency, amount_main: s.due_main, color: s.color, logo: s.logo, service: s.service, state: 'overdue' });
    }
  }
  const from = today > start ? today : start;
  for (const e of schedule(subs.filter((x) => !x.flags.includes('overdue')), from, end)) {
    events.push({ ...e, state: 'upcoming' });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const total = events.reduce((a, e) => a + e.amount_main, 0);
  return { month, today, currency: user.main_currency, events, total: round2(total) };
}
