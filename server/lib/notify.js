// Reminder channels and the hourly job that sends reminders.
import { sendMail } from './smtp.js';
import { listSubscriptions, rollForward, firstFullPayment, monthlyTotal, round2 } from './domain.js';
import * as D from './dates.js';
import { plain } from './db.js';
import { userPushSubscriptions, pushToUser } from './webpush.js';

/** Fields each channel type needs. `secret` fields are never sent back to the browser. */
export const CHANNEL_TYPES = {
  email: { label: 'Email', fields: [
    { key: 'to', label: 'Send to', required: true },
    { key: 'from', label: 'From', required: true },
    { key: 'host', label: 'SMTP server', required: true },
    { key: 'port', label: 'Port', placeholder: '587' },
    { key: 'secure', label: 'Use TLS from the start (port 465)', type: 'checkbox' },
    { key: 'user', label: 'Username' },
    { key: 'pass', label: 'Password', secret: true },
  ] },
  ntfy: { label: 'ntfy', fields: [
    { key: 'url', label: 'Server', placeholder: 'https://ntfy.sh', required: true },
    { key: 'topic', label: 'Topic', required: true },
    { key: 'token', label: 'Access token', secret: true },
  ] },
  discord: { label: 'Discord', fields: [{ key: 'webhook', label: 'Webhook URL', required: true, secret: true }] },
  slack: { label: 'Slack or Mattermost', fields: [{ key: 'webhook', label: 'Incoming webhook URL', required: true, secret: true }] },
  telegram: { label: 'Telegram', fields: [
    { key: 'token', label: 'Bot token', required: true, secret: true },
    { key: 'chat_id', label: 'Chat ID', required: true },
  ] },
  gotify: { label: 'Gotify', fields: [
    { key: 'url', label: 'Server', required: true },
    { key: 'token', label: 'App token', required: true, secret: true },
  ] },
  pushover: { label: 'Pushover', fields: [
    { key: 'user', label: 'User key', required: true, secret: true },
    { key: 'token', label: 'App token', required: true, secret: true },
  ] },
  webhook: { label: 'Webhook (JSON)', fields: [
    { key: 'url', label: 'URL', required: true },
    { key: 'header', label: 'Authorization header', secret: true },
  ] },
};

export function redactConfig(type, config) {
  const def = CHANNEL_TYPES[type];
  const out = {};
  for (const f of def?.fields ?? []) {
    if (config[f.key] == null || config[f.key] === '') continue;
    out[f.key] = f.secret ? '••••••' : config[f.key];
  }
  return out;
}

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
}

const trimSlash = (s) => String(s).replace(/\/+$/, '');

/** Split a reminder body into parts of at most `max` characters, breaking between lines. */
export function chunkLines(body, max) {
  const parts = [];
  let cur = '';
  for (const line of body.split('\n')) {
    const piece = line.length > max ? line.slice(0, max - 1) + '…' : line;
    if (cur && cur.length + 1 + piece.length > max) {
      parts.push(cur);
      cur = piece;
    } else {
      cur = cur ? `${cur}\n${piece}` : piece;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

// Send the parts one after another; the reminder only counts as sent if all of them go through.
async function sendParts(body, max, sendOne) {
  for (const part of chunkLines(body, max)) await sendOne(part);
}

/** Send one message to one channel. `msg` has a title, a body and the items it covers. */
export async function deliver(channel, msg) {
  const c = channel.config;
  switch (channel.type) {
    case 'email':
      return sendMail({ host: c.host, port: c.port, secure: !!c.secure, user: c.user, pass: c.pass }, { from: c.from, to: c.to, subject: msg.title, text: msg.body });
    case 'ntfy':
      return fetch(`${trimSlash(c.url)}/${encodeURIComponent(c.topic)}`, {
        method: 'POST',
        body: msg.body,
        headers: { Title: encodeURIComponent(msg.title), 'X-Title': msg.title.replace(/[^\x20-\x7e]/g, ''), Tags: 'calendar', ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) },
        signal: AbortSignal.timeout(15000),
      }).then((r) => { if (!r.ok) throw new Error(`ntfy answered ${r.status}`); });
    case 'discord':
      return sendParts(msg.body, 4000, (part) => post(c.webhook, { username: 'Tally', embeds: [{ title: msg.title, description: part, color: 0x3d6fd6 }] }));
    case 'slack':
      return post(c.webhook, { text: `*${msg.title}*\n${msg.body}` });
    case 'telegram':
      // Telegram allows 4096 characters per message, title included.
      return sendParts(msg.body, 4096 - msg.title.length - 2, (part) => post(`https://api.telegram.org/bot${c.token}/sendMessage`, { chat_id: c.chat_id, text: `${msg.title}\n\n${part}` }));
    case 'gotify':
      return post(`${trimSlash(c.url)}/message`, { title: msg.title, message: msg.body, priority: 5 }, { 'X-Gotify-Key': c.token });
    case 'pushover':
      return post('https://api.pushover.net/1/messages.json', { token: c.token, user: c.user, title: msg.title, message: msg.body });
    case 'webhook':
      return post(c.url, { title: msg.title, message: msg.body, items: msg.items }, c.header ? { Authorization: c.header } : {});
    default:
      throw new Error(`Unknown channel type ${channel.type}`);
  }
}

export function userChannels(db, userId, onlyEnabled = true) {
  return db.prepare(`SELECT * FROM channels WHERE user_id = ? ${onlyEnabled ? 'AND enabled = 1' : ''}`).all(userId)
    .map((r) => ({ ...plain(r), config: JSON.parse(r.config || '{}') }));
}

function money(amount, currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function when(days) {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

const EVERY = { day: ['a day', 'days'], week: ['a week', 'weeks'], month: ['a month', 'months'], year: ['a year', 'years'] };
function every(unit, count) {
  if (!EVERY[unit]) return '';
  return count === 1 ? ` ${EVERY[unit][0]}` : ` every ${count} ${EVERY[unit][1]}`;
}

/** "free trial ends in 3 days, then $15.49 a month (2026-06-18)" */
function trialLine(s) {
  const then = s.price > 0 && firstFullPayment(s) ? `, then ${money(s.price, s.currency)}${every(s.interval_unit, s.interval_count)}` : '';
  return `${s.name}: ${s.trial_price > 0 ? '' : 'free '}trial ends ${when(s.trial_days)}${then} (${s.trial_end})`;
}

// What was sent is kept in last_notified, separated by spaces: "2026-06-17@7" is the payment on that
// date, sent 7 days ahead. Trials and planned cancellations look the same after "trial:" and "cancel:";
// "overdue:2026-06-01" is only ever sent once. Keys from before there could be several reminders have
// no "@": they stand for the first one.
const sentKeys = (s) => (s.last_notified || '').split(' ').filter(Boolean);

/** Whether a reminder for `what` should go out with `days` to go. */
function isDue(s, what, days, leads) {
  if (days < 0) return false;
  // Several can be due at once after missed days; the closest one covers the rest.
  const lead = Math.min(...leads.filter((l) => days <= l));
  if (!Number.isFinite(lead)) return false;
  return !sentKeys(s).some((k) => {
    const [name, at] = k.split('@');
    return name === what && Number(at ?? Math.max(...leads)) <= lead;
  });
}

/**
 * Work out which reminders are due for a user today. Each one listed for a subscription
 * (7 days before, 1 day before) goes out once per billing date, trial and planned cancellation.
 */
export function dueReminders(db, userId, today, subs = listSubscriptions(db, userId, today)) {
  const items = [];
  const add = (s, kind, key, line) => items.push({ id: s.id, cancel_url: s.cancel_url, kind, key, line });
  for (const s of subs) {
    if (s.status !== 'active' || !s.notify) continue;
    const leads = s.reminder_days;
    // Nothing is taken on or after the day a planned cancellation takes effect.
    const willPay = !s.paid && !(s.cancel_at && s.next_payment >= s.cancel_at);
    if (willPay && s.next_payment && isDue(s, s.next_payment, s.days_until, leads)) {
      add(s, 'payment', `${s.next_payment}@${s.days_until}`, `${s.name}: ${money(s.due_price, s.currency)} ${when(s.days_until)} (${s.next_payment})`);
    } else if (s.flags.includes('overdue') && !sentKeys(s).includes(`overdue:${s.next_payment}`)) {
      add(s, 'overdue', `overdue:${s.next_payment}`, `${s.name}: ${money(s.due_price, s.currency)} was due ${s.next_payment}`);
    }
    if (s.trial_end && isDue(s, `trial:${s.trial_end}`, s.trial_days, leads)) add(s, 'trial', `trial:${s.trial_end}@${s.trial_days}`, trialLine(s));
    if (s.cancel_at) {
      // It's marked cancelled on the day itself, so the day before is the last chance to say so.
      const days = D.diffDays(today, s.cancel_at);
      if (isDue(s, `cancel:${s.cancel_at}`, days, leads.map((l) => Math.max(1, l)))) {
        add(s, 'cancellation', `cancel:${s.cancel_at}@${days}`, `${s.name}: planned to end ${when(days)} (${s.cancel_at})`);
      }
    }
  }
  // Every reminder but "overdue" is a chance to stop paying, so say where.
  for (const i of items) if (i.kind !== 'overdue' && i.cancel_url) i.line += `. To cancel with the provider: ${i.cancel_url}`;
  return items;
}

/** An alert when the monthly total has gone over the budget: once, until it's back under. */
function budgetAlert(db, user, subs) {
  if (!user.budget_alert || !user.budget) return null;
  const total = round2(monthlyTotal(subs));
  if (total <= user.budget) {
    if (user.budget_alerted) db.prepare('UPDATE users SET budget_alerted = 0 WHERE id = ?').run(user.id);
    return null;
  }
  if (user.budget_alerted) return null;
  const m = (n) => money(n, user.main_currency);
  return { id: null, kind: 'budget', line: `Your subscriptions now cost ${m(total)} a month, ${m(round2(total - user.budget))} over your budget of ${m(user.budget)}` };
}

export async function runReminders(db, { now = new Date(), today = D.today(now), hour = now.getHours(), log = console, push = null, skipUser = () => false } = {}) {
  const users = db.prepare('SELECT id, main_currency, budget, budget_alert, budget_alerted, remind_hour FROM users').all();
  const get = db.prepare('SELECT last_notified FROM subscriptions WHERE id = ?');
  const set = db.prepare('UPDATE subscriptions SET last_notified = ? WHERE id = ?');
  const mark = (key, sid) => {
    const what = (k) => k.split('@')[0];
    const keys = sentKeys(get.get(sid) || {}).filter((k) => what(k) !== what(key));
    keys.push(key);
    // Keep the newest payment keys, plus the latest trial and cancellation keys on their own so
    // daily payment reminders can't push them out and repeat those reminders.
    const latest = (prefix) => keys.filter((k) => k.startsWith(prefix)).slice(-1);
    const others = keys.filter((k) => !/^(trial|cancel):/.test(k)).slice(-8);
    set.run([...others, ...latest('trial:'), ...latest('cancel:')].join(' '), sid);
  };
  for (const user of users) {
    const { id } = user;
    try {
      if (skipUser(id)) continue;
      // Any hour from the chosen one on will do, so a missed hour is made up later in the day.
      if (user.remind_hour != null && hour < user.remind_hour) continue;
      rollForward(db, id, today);
      const channels = userChannels(db, id);
      const browsers = push ? userPushSubscriptions(db, id).length : 0;
      if (!channels.length && !browsers) continue;
      const subs = listSubscriptions(db, id, today);
      const items = dueReminders(db, id, today, subs);
      const overBudget = budgetAlert(db, user, subs);
      if (overBudget) items.push(overBudget);
      if (!items.length) continue;
      const title = items.length === 1 ? 'Tally: 1 reminder' : `Tally: ${items.length} reminders`;
      const body = items.map((i) => `• ${i.line}`).join('\n');
      const results = await Promise.allSettled(channels.map((c) => deliver(c, { title, body, items: items.map(({ id: sid, kind, line, cancel_url }) => ({ subscription_id: sid, kind, text: line, cancel_url })) })));
      results.forEach((r, i) => { if (r.status === 'rejected') log.warn(`Reminder via ${channels[i].type} failed: ${r.reason?.message}`); });
      let delivered = results.some((r) => r.status === 'fulfilled');
      if (browsers) {
        const p = await pushToUser(db, id, { title, body: pushBody(items), url: items.length === 1 && !overBudget ? '/#/subscriptions' : '/#/', tag: `tally-${today}` }, push);
        p.failed.forEach((m) => log.warn(`Browser notification failed: ${m}`));
        if (p.sent) delivered = true;
      }
      if (delivered) {
        for (const i of items) if (i.key) mark(i.key, i.id);
        if (overBudget) db.prepare('UPDATE users SET budget_alerted = 1 WHERE id = ?').run(id);
      }
    } catch (err) {
      log.error(`Reminders for user ${id} failed:`, err);
    }
  }
}

// A push message must stay under about 4 KB once encrypted; keep the text well below that
// and point to the app for the rest.
export function pushBody(items, max = 1500) {
  const lines = [];
  let used = 0;
  for (const [i, item] of items.entries()) {
    const line = `• ${item.line}`;
    const bytes = Buffer.byteLength(line) + 1;
    if (used + bytes > max) {
      lines.push(`…and ${items.length - i} more in Tally`);
      break;
    }
    lines.push(line);
    used += bytes;
  }
  return lines.join('\n');
}

const HOUR = 60 * 60000;
/** Milliseconds until just after the clock next strikes the hour. */
export const untilNextHour = (now = new Date()) => HOUR - (now.getMinutes() * 60000 + now.getSeconds() * 1000 + now.getMilliseconds()) + 5000;

/** Checks shortly after starting, then on every hour, so reminders go out at the hour people chose. */
export function startScheduler(db, { log = console, ...opts } = {}) {
  let running = false;
  let timer;
  const tick = async () => {
    if (running) return; // a slow channel is still being waited on; two at once could send twice
    running = true;
    try {
      await runReminders(db, { log, ...opts });
    } catch (e) {
      log.error('Reminder job failed:', e);
    } finally {
      running = false;
    }
  };
  const hourly = () => { timer = setTimeout(() => { tick(); hourly(); }, untilNextHour()); timer.unref(); };
  const first = setTimeout(tick, 15000);
  first.unref();
  hourly();
  return () => { clearTimeout(first); clearTimeout(timer); };
}
