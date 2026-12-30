import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Router, HttpError, bad, notFound, send, serveFile, parseCookies, readJson, readBody } from './lib/http.js';
import { openDatabase, transaction, getSetting, setSetting, plain } from './lib/db.js';
import * as auth from './lib/auth.js';
import * as D from './lib/dates.js';
import { getService } from '../public/js/services.js';
import * as domain from './lib/domain.js';
import { saveShares, settleShares } from './lib/shares.js';
import * as v from './lib/validate.js';
import { CHANNEL_TYPES, redactConfig, deliver, userChannels } from './lib/notify.js';
import { exportJson, exportCsv, importJson, importWallos, importCsv } from './lib/transfer.js';
import { readStatement } from './lib/statement.js';
import { buildIcs } from './lib/ics.js';
import * as totp from './lib/totp.js';
import { qrSvg } from './lib/qr.js';
import { vapidKeys, isAllowedEndpoint, pushToUser, userPushSubscriptions } from './lib/webpush.js';
import { seedDemo, DEMO_USERNAME } from './lib/demo.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, '..', 'public');
const COOKIE = 'tally_session';
const DEFAULT_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'];
const DEFAULT_CATEGORIES = [
  ['Entertainment', 'lavender'], ['Music', 'rose'], ['Software', 'blue'], ['Cloud & storage', 'gray'],
  ['News & reading', 'peach'], ['Health & fitness', 'mint'], ['Utilities', 'gray'], ['Other', 'blue'],
];
const DEFAULT_PAYMENT_METHODS = ['Credit card', 'Debit card', 'PayPal', 'Bank transfer'];

export function createApp({
  dataDir, dbFile, today = () => D.today(), trustProxy = false, ratesUrl = 'https://api.frankfurter.dev/v1',
  demo = false, pushSubject = 'https://github.com/TheShield2594/tally', pushAllowAnyEndpoint = false,
} = {}) {
  const db = openDatabase(dbFile ?? path.join(dataDir, 'tally.db'));
  const logoDir = path.join(dataDir ?? path.dirname(dbFile), 'logos');
  fs.mkdirSync(logoDir, { recursive: true });
  const loginLimiter = new auth.RateLimiter({ max: 10, windowMs: 15 * 60000 });
  const codeLimiter = new auth.RateLimiter({ max: 6, windowMs: 15 * 60000 });
  const pending2fa = new Map(); // short-lived tickets between the password and code steps
  const push = { keys: vapidKeys(db), subject: pushSubject, allowAny: pushAllowAnyEndpoint };
  const isDemoUser = (u) => demo && u?.username === DEMO_USERNAME;
  const userOut = (u) => ({ ...auth.publicUser(u), demo: isDemoUser(u) });
  const r = new Router();

  // ---------- helpers ----------
  const owned = (table, id, userId) => {
    if (id == null || id === '') return null;
    const n = Number(id);
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ? AND user_id = ?`).get(n, userId);
    if (!row) throw bad(`Unknown ${table.replace('_', ' ').replace(/s$/, '')}`);
    return n;
  };

  const getSub = (id, userId) => {
    const row = db.prepare('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?').get(Number(id), userId);
    if (!row) throw notFound('Subscription not found');
    return plain(row);
  };

  const ensureCurrency = (userId, code) => {
    db.prepare('INSERT OR IGNORE INTO currencies (user_id, code, rate) VALUES (?, ?, 1)').run(userId, code);
  };

  const seedUser = (userId, mainCurrency) => {
    const codes = [mainCurrency, ...DEFAULT_CURRENCIES.filter((c) => c !== mainCurrency)];
    for (const c of codes) ensureCurrency(userId, c);
    DEFAULT_CATEGORIES.forEach(([name, color], i) => db.prepare('INSERT INTO categories (user_id, name, color, sort) VALUES (?, ?, ?, ?)').run(userId, name, color, i));
    DEFAULT_PAYMENT_METHODS.forEach((name, i) => db.prepare('INSERT INTO payment_methods (user_id, name, sort) VALUES (?, ?, ?)').run(userId, name, i));
  };

  const createUser = ({ username, password, isAdmin, mainCurrency = 'USD', allowShortPassword = false }) => {
    const name = v.str(username, 'Username', { required: true, min: 2, max: 40 });
    if (!/^[\w.@-]+$/.test(name)) throw bad('Username can use letters, numbers, dots, dashes and underscores', { field: 'username' });
    if (typeof password !== 'string' || (password.length < 8 && !allowShortPassword)) throw bad('Password needs at least 8 characters', { field: 'password' });
    if (password.length > 200) throw bad('Password is too long', { field: 'password' });
    const currency = v.currencyCode(mainCurrency, 'Main currency');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) throw bad('That username is taken', { field: 'username' });
    return transaction(db, () => {
      const { lastInsertRowid } = db.prepare('INSERT INTO users (username, password_hash, is_admin, main_currency) VALUES (?, ?, ?, ?)')
        .run(name, auth.hashPassword(password), isAdmin ? 1 : 0, currency);
      const id = Number(lastInsertRowid);
      seedUser(id, currency);
      return id;
    });
  };

  const isSecure = (req) => (trustProxy && req.headers['x-forwarded-proto'] === 'https') || !!req.socket.encrypted;
  const setSessionCookie = (req, res, token, maxAge) => {
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure(req) ? '; Secure' : ''}`);
  };
  const clientIp = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';

  // ---------- auth ----------
  r.get('/api/auth/status', () => {
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    if (demo) return { needs_setup: false, registration_open: false, demo: { username: DEMO_USERNAME, password: DEMO_USERNAME } };
    return { needs_setup: users === 0, registration_open: users === 0 || getSetting(db, 'allow_registration') === '1' };
  }, { public: true });

  r.post('/api/auth/register', async ({ req, res, body }) => {
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    if (demo || (users > 0 && getSetting(db, 'allow_registration') !== '1')) throw new HttpError(403, 'Sign-ups are closed. Ask an admin for an account.');
    const id = createUser({ username: body.username, password: body.password, isAdmin: users === 0, mainCurrency: body.main_currency || 'USD' });
    const { token, maxAge } = auth.createSession(db, id);
    setSessionCookie(req, res, token, maxAge);
    return { user: userOut(plain(db.prepare('SELECT * FROM users WHERE id = ?').get(id))) };
  }, { public: true });

  // Password checks run off the event loop; cap how many run at once so a flood of
  // sign-ins for many usernames can't queue up unbounded work.
  let loginsInFlight = 0;
  const MAX_LOGINS_IN_FLIGHT = 16;
  r.post('/api/auth/login', async ({ req, res, body }) => {
    const key = `${clientIp(req)}|${String(body.username || '').toLowerCase()}`;
    if (!loginLimiter.check(key)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
    if (loginsInFlight >= MAX_LOGINS_IN_FLIGHT) throw new HttpError(503, 'The server is busy. Try again in a moment.');
    const u = plain(db.prepare('SELECT * FROM users WHERE username = ?').get(String(body.username || '')));
    loginsInFlight++;
    let ok;
    try {
      ok = await auth.verifyPasswordAsync(String(body.password || ''), u?.password_hash);
    } finally {
      loginsInFlight--;
    }
    if (!ok) {
      loginLimiter.hit(key);
      throw new HttpError(401, 'Wrong username or password');
    }
    loginLimiter.reset(key);
    if (u.totp_enabled) {
      const ticket = auth.randomToken();
      // Bound to the credentials it was issued for: a password change or 2FA reset voids it.
      pending2fa.set(ticket, { userId: u.id, expires: Date.now() + 5 * 60000, hash: u.password_hash, secret: u.totp_secret });
      for (const [k, t] of pending2fa) if (t.expires < Date.now()) pending2fa.delete(k);
      return { two_factor: true, ticket };
    }
    const { token, maxAge } = auth.createSession(db, u.id);
    setSessionCookie(req, res, token, maxAge);
    return { user: userOut(u) };
  }, { public: true });

  // Accepts a code from the authenticator app or one of the recovery codes.
  const checkSecondFactor = (u, code) => {
    const step = totp.verifyTotp(u.totp_secret, code, { lastStep: u.totp_last_step });
    if (step != null) {
      db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, u.id);
      return 'totp';
    }
    const clean = String(code || '').trim().toLowerCase();
    const hashes = JSON.parse(u.recovery_codes || '[]');
    const i = hashes.indexOf(auth.sha256(clean));
    if (clean && i >= 0) {
      hashes.splice(i, 1);
      db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(hashes), u.id);
      return 'recovery';
    }
    return null;
  };

  r.post('/api/auth/login/2fa', ({ req, res, body }) => {
    const t = pending2fa.get(String(body.ticket || ''));
    if (!t || t.expires < Date.now()) throw new HttpError(401, 'That sign-in took too long. Start again.');
    const key = `2fa|${t.userId}`;
    if (!codeLimiter.check(key)) {
      pending2fa.delete(body.ticket);
      throw new HttpError(429, 'Too many wrong codes. Try again in a few minutes.');
    }
    const u = plain(db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId));
    if (!u || !u.totp_enabled || u.password_hash !== t.hash || u.totp_secret !== t.secret) {
      pending2fa.delete(body.ticket);
      throw new HttpError(401, 'Your sign-in details changed. Start again.');
    }
    const used = checkSecondFactor(u, body.code);
    if (!used) {
      codeLimiter.hit(key);
      throw bad('That code didn’t work', { field: 'code' });
    }
    pending2fa.delete(body.ticket);
    codeLimiter.reset(key);
    const { token, maxAge } = auth.createSession(db, u.id);
    setSessionCookie(req, res, token, maxAge);
    const left = JSON.parse(plain(db.prepare('SELECT recovery_codes FROM users WHERE id = ?').get(u.id)).recovery_codes || '[]').length;
    return { user: userOut(u), recovery_used: used === 'recovery', recovery_left: left };
  }, { public: true });

  r.post('/api/auth/logout', ({ req, res }) => {
    auth.destroySession(db, parseCookies(req.headers.cookie)[COOKIE]);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return { ok: true };
  }, { public: true });

  r.get('/api/me', ({ user }) => ({ user: userOut(user), today: today() }));

  // ---------- two-factor sign-in ----------
  const requirePassword = (user, password) => {
    if (!auth.verifyPassword(String(password || ''), user.password_hash)) throw bad('Password is wrong', { field: 'password' });
  };
  const newRecoveryCodes = (userId) => {
    const codes = totp.recoveryCodes();
    db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(codes.map((c) => auth.sha256(c))), userId);
    return codes;
  };

  r.get('/api/settings/2fa', ({ user }) => ({
    enabled: !!user.totp_enabled,
    recovery_left: JSON.parse(user.recovery_codes || '[]').length,
  }));
  r.post('/api/settings/2fa/setup', ({ user, body }) => {
    requirePassword(user, body.password);
    if (user.totp_enabled) throw bad('Two-factor sign-in is already on');
    const secret = totp.generateSecret();
    db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, user.id);
    const url = totp.otpauthUrl({ secret, account: user.username });
    let qr = null;
    try {
      qr = `data:image/svg+xml;base64,${Buffer.from(qrSvg(url)).toString('base64')}`;
    } catch {
      // Too long for the QR encoder; the secret key can still be typed in.
    }
    return { secret, otpauth: url, qr };
  }, { demoBlocked: true });
  r.post('/api/settings/2fa/enable', ({ user, body }) => {
    if (!user.totp_pending) throw bad('Start the setup again');
    const step = totp.verifyTotp(user.totp_pending, body.code);
    if (step == null) throw bad('That code didn’t match. Check the time on your phone and try the newest code.', { field: 'code' });
    db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(step, user.id);
    return { recovery_codes: newRecoveryCodes(user.id) };
  }, { demoBlocked: true });
  r.post('/api/settings/2fa/disable', ({ user, body }) => {
    requirePassword(user, body.password);
    if (!user.totp_enabled) return { ok: true };
    if (!checkSecondFactor(user, body.code)) throw bad('That code didn’t work', { field: 'code' });
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_pending = NULL, recovery_codes = NULL, totp_last_step = -1 WHERE id = ?').run(user.id);
    return { ok: true };
  }, { demoBlocked: true });
  r.post('/api/settings/2fa/recovery', ({ user, body }) => {
    requirePassword(user, body.password);
    if (!user.totp_enabled) throw bad('Two-factor sign-in is off');
    return { recovery_codes: newRecoveryCodes(user.id) };
  }, { demoBlocked: true });

  // ---------- browser notifications ----------
  r.get('/api/push', ({ user }) => ({ public_key: push.keys.publicKey, devices: userPushSubscriptions(db, user.id).map((s) => ({ id: s.id, endpoint: s.endpoint, label: s.label, created_at: s.created_at })) }));
  r.post('/api/push/subscribe', ({ user, body }) => {
    const endpoint = String(body.endpoint || '');
    if (!isAllowedEndpoint(endpoint, { allowAny: push.allowAny })) throw bad('This browser’s push service isn’t supported');
    const p256dh = String(body.keys?.p256dh || '');
    const authKey = String(body.keys?.auth || '');
    if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,32}$/.test(authKey)) throw bad('Subscription keys are missing');
    const label = v.str(body.label, 'Label', { max: 80 });
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, label) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`).run(user.id, endpoint, p256dh, authKey, label);
    return { ok: true };
  }, { demoBlocked: true });
  r.post('/api/push/unsubscribe', ({ user, body }) => {
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND (endpoint = ? OR id = ?)').run(user.id, String(body.endpoint || ''), Number(body.id) || 0);
    return { ok: true };
  });
  r.post('/api/push/test', async ({ user, body }) => {
    // With an endpoint, test just that device (the browser the button was pressed in).
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint : undefined;
    const result = await pushToUser(db, user.id, { title: 'Tally', body: 'Notifications are working. Reminders will show up like this.', url: '/#/' }, { ...push, endpoint });
    if (!result.total) throw bad('Turn on notifications in this browser first');
    if (!result.sent) throw new HttpError(502, `Sending failed: ${result.failed[0]}`);
    return result;
  }, { demoBlocked: true });

  // ---------- subscriptions ----------
  // Validators report the label people see; the form needs the input name.
  const SUB_FIELD_NAMES = {
    Name: 'name', Price: 'price', Currency: 'currency', 'Billing interval': 'interval_count', 'Next payment': 'next_payment',
    'Start date': 'start_date', Website: 'url', 'Cancellation page': 'cancel_url', Notes: 'notes', 'Reminder days': 'reminder_days', 'Trial end': 'trial_end', 'Trial price': 'trial_price', 'Cancel on': 'cancel_at',
  };
  const readSub = (body, user, existing) => {
    try {
      return readSubFields(body, user, existing);
    } catch (err) {
      if (err instanceof HttpError && err.details?.field) err.details.field = SUB_FIELD_NAMES[err.details.field] ?? err.details.field;
      throw err;
    }
  };
  // `reminder_days` lists them all. `notify_days` is the older field for a single one: sending back
  // the number that was read leaves the list alone, and any other number replaces it.
  const readReminders = (body, user, existing) => {
    let days;
    if (body.reminder_days !== undefined) days = v.reminderDays(body.reminder_days);
    else if (body.notify_days != null && body.notify_days !== '' && !(existing && Number(body.notify_days) === existing.notify_days)) days = v.reminderDays(body.notify_days);
    else days = existing ? domain.reminderDays(existing) : v.reminderDays(user.default_reminder_days);
    return { notify_days: days[0], reminder_days: days.join(',') };
  };
  /** Who shares the cost: undefined to leave it as it is, [] for one person. */
  const readShares = (body, user, price) => {
    if (body.shares === undefined && body.split === undefined) return undefined;
    const list = body.split === null || body.split === '' ? [] : body.shares ?? [];
    const fail = (msg) => { throw bad(msg, { field: 'split' }); };
    if (!Array.isArray(list) || list.some((x) => !x || typeof x !== 'object')) fail('Shares must be a list of people');
    if (!list.length && !body.split) return { split: null, shares: [] };
    const split = body.split ?? (list.every((x) => x.amount != null) ? 'amounts' : 'equal');
    if (!['equal', 'amounts'].includes(split)) fail('Split must be equal or amounts');
    const shares = list.map((x) => ({
      member_id: owned('members', x.member_id, user.id),
      weight: split === 'equal' ? 1 : v.num(x.amount, 'Share', { required: true, min: 0, max: 1e9 }),
    }));
    if (shares.length < 2) fail('Choose at least two people to split it between');
    if (new Set(shares.map((x) => x.member_id)).size < shares.length) fail('Each person can only have one share');
    const sum = shares.reduce((a, x) => a + x.weight, 0);
    if (split === 'amounts' && Math.abs(sum - price) > 0.0005) fail(`The shares add up to ${domain.round2(sum)}, but the price is ${price}`);
    return { split, shares };
  };
  const readSubFields = (body, user, existing) => {
    const userId = user.id;
    const s = {
      name: v.str(body.name, 'Name', { required: true, min: 1, max: 120 }),
      price: v.num(body.price, 'Price', { required: true, min: 0, max: 1e9 }),
      currency: v.currencyCode(body.currency),
      interval_unit: v.unit(body.interval_unit),
      interval_count: v.num(body.interval_count ?? 1, 'Billing interval', { min: 1, max: 999, integer: true }) ?? 1,
      next_payment: v.date(body.next_payment, 'Next payment', { required: true }),
      start_date: v.date(body.start_date, 'Start date'),
      auto_renew: body.auto_renew === undefined ? 1 : v.bool(body.auto_renew) ? 1 : 0,
      category_id: owned('categories', body.category_id, userId),
      payment_method_id: owned('payment_methods', body.payment_method_id, userId),
      member_id: owned('members', body.member_id, userId),
      url: v.url(body.url),
      notes: v.str(body.notes, 'Notes', { max: 5000 }),
      color: v.color(body.color),
      service: body.service === undefined ? existing?.service ?? null : getService(body.service)?.id ?? null,
      // Trials and planned cancellations are easy to forget, so new ones get a reminder unless it's turned down.
      notify: (body.notify === undefined ? !existing && !!(user.default_notify || body.trial_end || body.cancel_at) : v.bool(body.notify)) ? 1 : 0,
      ...readReminders(body, user, existing),
      trial_end: v.date(body.trial_end, 'Trial end'),
      trial_price: body.trial_price === undefined ? existing?.trial_price ?? null : v.num(body.trial_price, 'Trial price', { min: 0, max: 1e9 }),
      cancel_at: v.date(body.cancel_at, 'Cancel on'),
    };
    s.cancel_url = body.cancel_url === undefined ? existing?.cancel_url ?? null : domain.storedCancelUrl(v.url(body.cancel_url, 'Cancellation page'), s.service);
    if (!s.trial_end) s.trial_price = null;
    if (s.cancel_at && s.cancel_at < today() && !existing) throw bad('Cancel date is in the past. Add it as cancelled instead.', { field: 'cancel_at' });
    const dateChanged = !existing || existing.next_payment !== s.next_payment || existing.interval_unit !== s.interval_unit;
    s.billing_day = dateChanged ? Number(s.next_payment.slice(8, 10)) : existing.billing_day;
    // April 30 can be the 31st in a short month, which the date alone doesn't say. One that doesn't fit the date is left over from another.
    const day = Number(body.billing_day);
    if (dateChanged && Number.isInteger(day) && day > s.billing_day && day <= 31 && D.addMonths(s.next_payment, 0, day) === s.next_payment) s.billing_day = day;
    // A date typed in the past for an automatic renewal means "it renews on this
    // day each cycle": move it to the next one without inventing payment history.
    if (dateChanged && s.auto_renew && s.interval_unit !== 'once') {
      let guard = 0;
      while (s.next_payment < today() && guard++ < 50000) s.next_payment = D.nextCycle(s.next_payment, s.interval_unit, s.interval_count, s.billing_day);
      if (s.next_payment < today()) throw bad('Next payment is too far in the past', { field: 'next_payment' });
    }
    ensureCurrency(userId, s.currency);
    return s;
  };

  r.get('/api/subscriptions', ({ user }) => {
    domain.rollForward(db, user.id, today());
    return { subscriptions: domain.listSubscriptions(db, user.id, today()), currency: user.main_currency };
  }, { readKey: true });

  r.post('/api/subscriptions', ({ user, body }) => {
    const s = readSub(body, user);
    if (body.status === 'cancelled') {
      s.status = 'cancelled';
      s.cancelled_at = v.date(body.cancelled_at, 'Cancelled on') || today();
    }
    const sharing = readShares(body, user, s.price);
    s.split = sharing?.split ?? null;
    const cols = Object.keys(s);
    const { lastInsertRowid } = transaction(db, () => {
      const added = db.prepare(`INSERT INTO subscriptions (user_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`)
        .run(user.id, ...cols.map((c) => s[c]));
      if (sharing) saveShares(db, Number(added.lastInsertRowid), sharing.shares);
      return added;
    });
    domain.rollForward(db, user.id, today());
    return { subscription: subOut(Number(lastInsertRowid), user) };
  });

  const subOut = (id, user) => domain.listSubscriptions(db, user.id, today()).find((s) => s.id === id);

  r.get('/api/subscriptions/:id', ({ user, params }) => {
    getSub(params.id, user.id);
    domain.rollForward(db, user.id, today());
    const s = subOut(Number(params.id), user);
    s.payments = db.prepare('SELECT paid_on, amount, currency FROM payments WHERE subscription_id = ? ORDER BY paid_on DESC LIMIT 24').all(s.id).map(plain);
    s.price_history = db.prepare('SELECT old_price, new_price, changed_on FROM price_changes WHERE subscription_id = ? ORDER BY changed_on DESC, id DESC').all(s.id).map(plain);
    s.total_paid = domain.round2(db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM payments WHERE subscription_id = ?').get(s.id).t);
    return { subscription: s };
  }, { readKey: true });

  r.put('/api/subscriptions/:id', ({ user, params, body }) => {
    const existing = getSub(params.id, user.id);
    const s = readSub(body, user, existing);
    const sharing = readShares(body, user, s.price);
    if (sharing) s.split = sharing.split;
    transaction(db, () => {
      if (sharing) saveShares(db, existing.id, sharing.shares);
      // Until the trial ends nobody has paid the later price, so correcting it isn't a price change.
      if (s.price !== existing.price && !domain.onTrialPrice(s, today())) {
        db.prepare('INSERT INTO price_changes (subscription_id, old_price, new_price, changed_on) VALUES (?, ?, ?, ?)').run(existing.id, existing.price, s.price, today());
      }
      const cols = Object.keys(s);
      db.prepare(`UPDATE subscriptions SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
        .run(...cols.map((c) => s[c]), existing.id);
    });
    domain.rollForward(db, user.id, today());
    return { subscription: subOut(existing.id, user) };
  });

  r.delete('/api/subscriptions/:id', ({ user, params }) => {
    const s = getSub(params.id, user.id);
    db.prepare('DELETE FROM subscriptions WHERE id = ?').run(s.id);
    removeLogoFile(s.logo);
    return { ok: true };
  });

  r.post('/api/subscriptions/:id/pay', ({ user, params }) => {
    getSub(params.id, user.id);
    domain.rollForward(db, user.id, today());
    const s = getSub(params.id, user.id);
    if (s.status !== 'active') throw bad(`This subscription is ${s.status}`);
    if (s.interval_unit === 'once' && domain.isPaidOnce(db, s)) throw bad('This purchase is already paid');
    domain.markPaid(db, s, today());
    return { subscription: subOut(s.id, user) };
  });

  r.post('/api/subscriptions/:id/cancel', ({ user, params, body }) => {
    const on = v.date(body.date, 'Date') || today();
    getSub(params.id, user.id);
    // Log automatic renewals that were already due, so cancelling doesn't drop them.
    domain.rollForward(db, user.id, today());
    const s = getSub(params.id, user.id);
    if (on > today()) {
      const notify = body.notify === undefined ? s.notify : v.bool(body.notify) ? 1 : 0;
      db.prepare(`UPDATE subscriptions SET cancel_at = ?, notify = ?, updated_at = datetime('now') WHERE id = ?`).run(on, notify, s.id);
    } else {
      transaction(db, () => {
        // Cancelling with an earlier date undoes renewals logged after it.
        const undone = db.prepare('SELECT MIN(paid_on) AS first FROM payments WHERE subscription_id = ? AND paid_on > ?').get(s.id, on).first;
        db.prepare('DELETE FROM payments WHERE subscription_id = ? AND paid_on > ?').run(s.id, on);
        db.prepare(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, cancel_at = NULL, paused_at = NULL, resume_at = NULL, next_payment = COALESCE(?, next_payment), updated_at = datetime('now') WHERE id = ?`).run(on, undone, s.id);
      });
    }
    return { subscription: subOut(s.id, user) };
  });

  // Pausing something already paused changes its resume date.
  r.post('/api/subscriptions/:id/pause', ({ user, params, body }) => {
    const resumeAt = v.date(body.resume_at, 'Resume date');
    if (resumeAt && resumeAt <= today()) throw bad('The resume date must be in the future', { field: 'resume_at' });
    getSub(params.id, user.id);
    // Log automatic renewals that were already due, so pausing doesn't drop them.
    domain.rollForward(db, user.id, today());
    const s = getSub(params.id, user.id);
    if (s.status === 'cancelled') throw bad('This subscription is cancelled');
    if (s.interval_unit === 'once') throw bad('A one-time purchase can’t be paused');
    db.prepare(`UPDATE subscriptions SET status = 'paused', paused_at = ?, resume_at = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(s.status === 'paused' ? s.paused_at : today(), resumeAt, s.id);
    return { subscription: subOut(s.id, user) };
  });

  r.post('/api/subscriptions/:id/resume', ({ user, params }) => {
    getSub(params.id, user.id);
    domain.rollForward(db, user.id, today());
    const s = getSub(params.id, user.id);
    if (s.status === 'cancelled') throw bad('This subscription is cancelled');
    if (s.status === 'paused') domain.resume(db, s, today());
    return { subscription: subOut(s.id, user) };
  });

  r.post('/api/subscriptions/:id/reactivate', ({ user, params, body }) => {
    const s = getSub(params.id, user.id);
    let next = v.date(body.next_payment, 'Next payment') || s.next_payment || today();
    if (!body.next_payment && s.interval_unit !== 'once') {
      let guard = 0;
      while (next < today() && guard++ < 5000) next = D.nextCycle(next, s.interval_unit, s.interval_count, s.billing_day);
    }
    const billingDay = body.next_payment ? Number(next.slice(8, 10)) : s.billing_day;
    db.prepare(`UPDATE subscriptions SET status = 'active', cancelled_at = NULL, cancel_at = NULL, paused_at = NULL, resume_at = NULL, next_payment = ?, billing_day = ?, updated_at = datetime('now') WHERE id = ?`).run(next, billingDay, s.id);
    return { subscription: subOut(s.id, user) };
  });

  // ---------- logos ----------
  const IMAGE_TYPES = [
    { ext: 'png', sig: [0x89, 0x50, 0x4e, 0x47] },
    { ext: 'jpg', sig: [0xff, 0xd8, 0xff] },
    { ext: 'gif', sig: [0x47, 0x49, 0x46, 0x38] },
    { ext: 'webp', sig: [0x52, 0x49, 0x46, 0x46], extra: (b) => b.slice(8, 12).toString('ascii') === 'WEBP' },
  ];
  const removeLogoFile = (name) => {
    if (name && /^[\w-]+\.(png|jpg|gif|webp)$/.test(name)) fs.rm(path.join(logoDir, name), { force: true }, () => {});
  };

  r.post('/api/subscriptions/:id/logo', async ({ user, params, req }) => {
    const s = getSub(params.id, user.id);
    const buf = await readBody(req, 1_000_000);
    const type = IMAGE_TYPES.find((t) => t.sig.every((b, i) => buf[i] === b) && (!t.extra || t.extra(buf)));
    if (!type) throw bad('Use a PNG, JPEG, GIF or WebP image');
    const name = `${crypto.randomBytes(12).toString('hex')}.${type.ext}`;
    fs.writeFileSync(path.join(logoDir, name), buf);
    // The subscription may have been deleted (and its id reused) while the upload was arriving.
    const { changes } = db.prepare('UPDATE subscriptions SET logo = ? WHERE id = ? AND user_id = ? AND created_at = ?').run(name, s.id, user.id, s.created_at);
    if (!changes) {
      removeLogoFile(name);
      throw notFound('Subscription not found');
    }
    removeLogoFile(s.logo);
    return { logo: name };
  }, { raw: true, demoBlocked: true });

  r.delete('/api/subscriptions/:id/logo', ({ user, params }) => {
    const s = getSub(params.id, user.id);
    db.prepare('UPDATE subscriptions SET logo = NULL WHERE id = ?').run(s.id);
    removeLogoFile(s.logo);
    return { ok: true };
  });

  // ---------- views ----------
  r.get('/api/summary', ({ user, query }) => domain.summary(db, user, today(), v.num(query.get('limit'), 'Limit', { min: 1, max: 12, integer: true }) ?? 5), { readKey: true });
  r.get('/api/dashboard', ({ user }) => domain.dashboard(db, user, today()), { readKey: true });
  r.get('/api/stats', ({ user }) => domain.stats(db, user, today()), { readKey: true });
  r.get('/api/calendar', ({ user, query }) => {
    const month = query.get('month') || today().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Month must look like 2026-01');
    return domain.calendar(db, user, month, today());
  }, { readKey: true });

  // ---------- lists: categories, payment methods, members ----------
  const listRoutes = (base, table, { withColor = false } = {}) => {
    r.get(base, ({ user }) => ({
      items: db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM subscriptions s WHERE ${table === 'members' ? 's.member_id = t.id OR s.id IN (SELECT subscription_id FROM subscription_shares WHERE member_id = t.id)' : table === 'categories' ? 's.category_id = t.id' : 's.payment_method_id = t.id'}) AS used
        FROM ${table} t WHERE t.user_id = ? ORDER BY t.sort, t.name COLLATE NOCASE`).all(user.id).map(plain),
    }));
    r.post(base, ({ user, body }) => {
      const name = v.str(body.name, 'Name', { required: true, min: 1, max: 60 });
      const sort = db.prepare(`SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM ${table} WHERE user_id = ?`).get(user.id).n;
      const { lastInsertRowid } = withColor
        ? db.prepare(`INSERT INTO ${table} (user_id, name, color, sort) VALUES (?, ?, ?, ?)`).run(user.id, name, v.color(body.color), sort)
        : db.prepare(`INSERT INTO ${table} (user_id, name, sort) VALUES (?, ?, ?)`).run(user.id, name, sort);
      return { item: plain(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(lastInsertRowid)) };
    });
    r.put(`${base}/:id`, ({ user, params, body }) => {
      const id = owned(table, params.id, user.id);
      const name = v.str(body.name, 'Name', { required: true, min: 1, max: 60 });
      if (withColor) db.prepare(`UPDATE ${table} SET name = ?, color = ? WHERE id = ?`).run(name, v.color(body.color), id);
      else db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(name, id);
      return { item: plain(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)) };
    });
    r.delete(`${base}/:id`, ({ user, params }) => {
      const id = owned(table, params.id, user.id);
      transaction(db, () => {
        db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
        if (table === 'members') settleShares(db, user.id);
      });
      return { ok: true };
    });
  };
  listRoutes('/api/categories', 'categories', { withColor: true });
  listRoutes('/api/payment-methods', 'payment_methods');
  listRoutes('/api/members', 'members');

  // ---------- currencies ----------
  r.get('/api/currencies', ({ user }) => ({
    main: user.main_currency,
    items: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = c.user_id AND s.currency = c.code) AS used
      FROM currencies c WHERE c.user_id = ? ORDER BY c.code = ? DESC, c.code`).all(user.id, user.main_currency).map(plain),
    rates_updated: getSetting(db, `rates_updated:${user.id}`),
  }));
  r.post('/api/currencies', ({ user, body }) => {
    const code = v.currencyCode(body.code);
    const rate = v.num(body.rate ?? 1, 'Rate', { min: 1e-9, max: 1e9 }) ?? 1;
    db.prepare('INSERT INTO currencies (user_id, code, rate) VALUES (?, ?, ?) ON CONFLICT(user_id, code) DO UPDATE SET rate = excluded.rate').run(user.id, code, code === user.main_currency ? 1 : rate);
    return { ok: true };
  });
  r.put('/api/currencies/:code', ({ user, params, body }) => {
    const code = v.currencyCode(params.code);
    if (code === user.main_currency) throw bad('The main currency always has a rate of 1');
    const rate = v.num(body.rate, 'Rate', { required: true, min: 1e-9, max: 1e9 });
    db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(rate, user.id, code);
    return { ok: true };
  });
  r.delete('/api/currencies/:code', ({ user, params }) => {
    const code = v.currencyCode(params.code);
    if (code === user.main_currency) throw bad('You can’t remove your main currency');
    if (db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND currency = ?').get(user.id, code)) throw bad('Subscriptions still use this currency');
    if (db.prepare('SELECT 1 FROM payments WHERE user_id = ? AND currency = ?').get(user.id, code)) throw bad('Past payments use this currency, so its rate is still needed');
    db.prepare('DELETE FROM currencies WHERE user_id = ? AND code = ?').run(user.id, code);
    return { ok: true };
  });
  r.post('/api/currencies/refresh', async ({ user }) => {
    const codes = db.prepare('SELECT code FROM currencies WHERE user_id = ? AND code != ?').all(user.id, user.main_currency).map((c) => c.code);
    if (!codes.length) return { updated: 0 };
    let data;
    try {
      const res = await fetch(`${ratesUrl}/latest?base=${user.main_currency}&symbols=${codes.join(',')}`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      data = await res.json();
    } catch (err) {
      throw new HttpError(502, `Couldn’t reach the exchange-rate service (${err.message})`);
    }
    const now = db.prepare('SELECT main_currency FROM users WHERE id = ?').get(user.id);
    if (!now || now.main_currency !== user.main_currency) throw new HttpError(409, 'Your main currency changed while fetching rates. Try again.');
    let updated = 0;
    for (const [code, rate] of Object.entries(data.rates || {})) {
      if (typeof rate === 'number' && rate > 0) updated += Number(db.prepare('UPDATE currencies SET rate = ? WHERE user_id = ? AND code = ?').run(rate, user.id, code).changes);
    }
    setSetting(db, `rates_updated:${user.id}`, new Date().toISOString());
    return { updated, missing: codes.filter((c) => !(c in (data.rates || {}))) };
  }, { demoBlocked: true });

  // ---------- settings ----------
  r.put('/api/settings', ({ user, body }) => {
    const theme = ['system', 'light', 'dark'].includes(body.theme) ? body.theme : user.theme;
    const budget = body.budget === undefined ? user.budget : v.num(body.budget, 'Budget', { min: 0, max: 1e9 });
    const main = body.main_currency ? v.currencyCode(body.main_currency, 'Main currency') : user.main_currency;
    const remindHour = body.remind_hour === undefined ? user.remind_hour : v.num(body.remind_hour, 'Send at', { min: 0, max: 23, integer: true });
    const defaultNotify = body.default_notify === undefined ? user.default_notify : v.bool(body.default_notify) ? 1 : 0;
    const defaultDays = body.default_reminder_days === undefined ? user.default_reminder_days : v.reminderDays(body.default_reminder_days, 'Reminder days').join(',');
    const budgetAlert = body.budget_alert === undefined ? user.budget_alert : v.bool(body.budget_alert) ? 1 : 0;
    const myShare = body.show_my_share === undefined ? user.show_my_share : v.bool(body.show_my_share) ? 1 : 0;
    // A different budget, or turning the alert back on, is a fresh start.
    const alerted = budgetAlert && user.budget_alert && (budget || null) === user.budget ? user.budget_alerted : 0;
    transaction(db, () => {
      if (main !== user.main_currency) {
        ensureCurrency(user.id, main);
        // Re-base every rate on the new main currency.
        const pivot = db.prepare('SELECT rate FROM currencies WHERE user_id = ? AND code = ?').get(user.id, main).rate || 1;
        db.prepare('UPDATE currencies SET rate = rate / ? WHERE user_id = ?').run(pivot, user.id);
        db.prepare('UPDATE currencies SET rate = 1 WHERE user_id = ? AND code = ?').run(user.id, main);
      }
      db.prepare(`UPDATE users SET theme = ?, budget = ?, main_currency = ?, remind_hour = ?, default_notify = ?, default_reminder_days = ?,
        budget_alert = ?, budget_alerted = ?, show_my_share = ? WHERE id = ?`).run(theme, budget || null, main, remindHour, defaultNotify, defaultDays, budgetAlert, alerted, myShare, user.id);
    });
    return { user: userOut(plain(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id))) };
  });

  r.post('/api/settings/password', ({ user, body }) => {
    if (!auth.verifyPassword(String(body.current || ''), user.password_hash)) throw bad('Current password is wrong', { field: 'current' });
    if (typeof body.password !== 'string' || body.password.length < 8) throw bad('New password needs at least 8 characters', { field: 'password' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(body.password), user.id);
    return { ok: true };
  }, { demoBlocked: true });

  // The read-only key opens only the routes marked readKey: what you spend, never settings, exports or changes.
  for (const [path, column, prefix] of [['api-key', 'api_key_hash', 'tly_'], ['read-key', 'read_key_hash', 'tlyr_']]) {
    r.post(`/api/settings/${path}`, ({ user }) => {
      const key = `${prefix}${auth.randomToken(24)}`;
      db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(auth.sha256(key), user.id);
      return { api_key: key };
    }, { demoBlocked: true });
    r.delete(`/api/settings/${path}`, ({ user }) => {
      db.prepare(`UPDATE users SET ${column} = NULL WHERE id = ?`).run(user.id);
      return { ok: true };
    });
  }

  r.get('/api/settings/calendar-feed', ({ user }) => ({ token: user.calendar_token }));
  r.post('/api/settings/calendar-feed', ({ user }) => {
    const token = auth.randomToken(24);
    db.prepare('UPDATE users SET calendar_token = ? WHERE id = ?').run(token, user.id);
    return { token };
  });
  r.delete('/api/settings/calendar-feed', ({ user }) => {
    db.prepare('UPDATE users SET calendar_token = NULL WHERE id = ?').run(user.id);
    return { ok: true };
  });

  // ---------- notification channels ----------
  const readChannel = (body, existing) => {
    const type = existing?.type ?? body.type;
    const def = CHANNEL_TYPES[type];
    if (!def) throw bad('Unknown channel type');
    const config = {};
    for (const f of def.fields) {
      let val = body.config?.[f.key];
      if (f.secret && (val === '••••••' || val === undefined) && existing) val = existing.config[f.key];
      if (f.type === 'checkbox') val = v.bool(val);
      else val = v.str(val, f.label, { required: f.required, max: 500 });
      if (f.key === 'url' || f.key === 'webhook') val = v.url(val, f.label);
      config[f.key] = val;
    }
    return { type, name: v.str(body.name, 'Name', { max: 60 }) || def.label, config, enabled: body.enabled === undefined ? 1 : v.bool(body.enabled) ? 1 : 0 };
  };
  const channelOut = (c) => ({ id: c.id, type: c.type, name: c.name, enabled: !!c.enabled, config: redactConfig(c.type, c.config) });
  const getChannel = (id, userId) => {
    const c = userChannels(db, userId, false).find((x) => x.id === Number(id));
    if (!c) throw notFound('Channel not found');
    return c;
  };

  r.get('/api/channels', ({ user }) => ({ types: CHANNEL_TYPES, items: userChannels(db, user.id, false).map(channelOut) }));
  r.post('/api/channels', ({ user, body }) => {
    const c = readChannel(body);
    const { lastInsertRowid } = db.prepare('INSERT INTO channels (user_id, type, name, config, enabled) VALUES (?, ?, ?, ?, ?)').run(user.id, c.type, c.name, JSON.stringify(c.config), c.enabled);
    return { item: channelOut(getChannel(lastInsertRowid, user.id)) };
  }, { demoBlocked: true });
  r.put('/api/channels/:id', ({ user, params, body }) => {
    const existing = getChannel(params.id, user.id);
    const c = readChannel(body, existing);
    db.prepare('UPDATE channels SET name = ?, config = ?, enabled = ? WHERE id = ?').run(c.name, JSON.stringify(c.config), c.enabled, existing.id);
    return { item: channelOut(getChannel(existing.id, user.id)) };
  }, { demoBlocked: true });
  r.delete('/api/channels/:id', ({ user, params }) => {
    const c = getChannel(params.id, user.id);
    db.prepare('DELETE FROM channels WHERE id = ?').run(c.id);
    return { ok: true };
  });
  r.post('/api/channels/:id/test', async ({ user, params }) => {
    const c = getChannel(params.id, user.id);
    try {
      await deliver(c, { title: 'Tally test message', body: 'Reminders from Tally will arrive here.', items: [] });
    } catch (err) {
      throw new HttpError(502, `Sending failed: ${err.message}`);
    }
    return { ok: true };
  }, { demoBlocked: true });

  // ---------- import / export ----------
  r.get('/api/export', ({ user, res }) => {
    res.setHeader('Content-Disposition', `attachment; filename="tally-${today()}.json"`);
    return exportJson(db, user);
  });
  r.get('/api/export.csv', ({ user }) => ({
    __raw: exportCsv(db, user),
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="tally-${today()}.csv"` },
  }));
  r.post('/api/import/tally', ({ user, body }) => importJson(db, user, body, { ensureCurrency }), { demoBlocked: true });
  r.post('/api/import/csv', async ({ user, req }) => {
    const buf = await readBody(req, 5_000_000);
    return importCsv(db, user, buf.toString('utf8'), { ensureCurrency, today: today() });
  }, { raw: true, demoBlocked: true });
  // Only reads the file: suggestions come back for the person to confirm, and nothing is kept.
  r.post('/api/statement', async ({ user, req, query }) => {
    const buf = await readBody(req, 5_000_000);
    const subs = domain.listSubscriptions(db, user.id, today());
    return readStatement(buf, { choice: Object.fromEntries(query), today: today(), currency: user.main_currency, subs });
  }, { raw: true, demoBlocked: true });
  r.post('/api/import/wallos', async ({ user, req, query }) => {
    const buf = await readBody(req, 100_000_000);
    if (buf.slice(0, 16).toString('latin1') !== 'SQLite format 3\0') throw bad('That file isn’t a Wallos database (wallos.db)');
    const tmp = path.join(dataDir ?? path.dirname(dbFile), `import-${crypto.randomBytes(6).toString('hex')}.db`);
    fs.writeFileSync(tmp, buf);
    try {
      return importWallos(db, user, tmp, { ensureCurrency, today: today(), wallosUser: query.get('user') });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }, { raw: true, demoBlocked: true });

  // ---------- admin ----------
  r.get('/api/admin', ({ user }) => {
    requireAdmin(user);
    return {
      allow_registration: getSetting(db, 'allow_registration') === '1',
      users: db.prepare('SELECT id, username, is_admin, totp_enabled, created_at, (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id) AS subscriptions FROM users u ORDER BY id').all().map(plain),
    };
  });
  r.put('/api/admin/settings', ({ user, body }) => {
    requireAdmin(user);
    setSetting(db, 'allow_registration', v.bool(body.allow_registration) ? '1' : '0');
    return { ok: true };
  });
  r.post('/api/admin/users', ({ user, body }) => {
    requireAdmin(user);
    const id = createUser({ username: body.username, password: body.password, isAdmin: v.bool(body.is_admin), mainCurrency: body.main_currency || user.main_currency });
    return { id };
  });
  r.delete('/api/admin/users/:id', ({ user, params }) => {
    requireAdmin(user);
    const id = Number(params.id);
    if (id === user.id) throw bad('You can’t delete your own account here');
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return { ok: true };
  });
  r.post('/api/admin/users/:id/reset-2fa', ({ user, params }) => {
    requireAdmin(user);
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_pending = NULL, recovery_codes = NULL, totp_last_step = -1 WHERE id = ?').run(Number(params.id));
    return { ok: true };
  });
  const requireAdmin = (u) => { if (!u.is_admin) throw new HttpError(403, 'Admins only'); };

  // ---------- calendar feed ----------
  const icsFeed = (token, res) => {
    const u = token && plain(db.prepare('SELECT * FROM users WHERE calendar_token = ?').get(token));
    if (!u) throw notFound();
    domain.rollForward(db, u.id, today());
    const subs = domain.listSubscriptions(db, u.id, today());
    const events = domain.schedule(subs, D.addMonths(today(), -1), D.addMonths(today(), 12));
    send(res, 200, buildIcs(events), { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=900' });
  };

  // ---------- request handling ----------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    try {
      if (pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      if (pathname === '/healthz') return send(res, 200, { ok: true });
      let m;
      if ((m = /^\/calendar\/([\w-]+)\.ics$/.exec(pathname))) return icsFeed(m[1], res);
      if ((m = /^\/logos\/([\w-]+\.(png|jpg|gif|webp))$/.exec(pathname))) {
        if (!serveFile(res, logoDir, m[1], { cache: 'private, max-age=31536000, immutable' })) send(res, 404, 'Not found');
        return;
      }
      const isAsset = /\.\w+$/.test(pathname);
      const ok = serveFile(res, PUBLIC, pathname === '/' ? 'index.html' : pathname, {
        cache: isAsset && !pathname.endsWith('.webmanifest') && !pathname.endsWith('sw.js') ? 'public, max-age=300' : 'no-cache',
        fallback: isAsset ? undefined : 'index.html',
      });
      if (!ok) send(res, 404, 'Not found');
    } catch (err) {
      fail(res, err);
    }
  }

  async function handleApi(req, res, url) {
    const match = r.match(req.method, url.pathname);
    if (!match) return send(res, 404, { error: 'Not found' });
    if (match.methodNotAllowed) return send(res, 405, { error: 'Method not allowed' });
    const { route, params } = match;

    let user = null;
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
    let readOnly = false;
    if (bearer) ({ user, readOnly } = auth.userFromApiKey(db, bearer.trim()) ?? { user: null, readOnly: false });
    else user = auth.userFromSession(db, parseCookies(req.headers.cookie)[COOKIE]);

    // Browsers can't add custom headers to cross-site form posts, so requiring
    // one on every write from a cookie session blocks CSRF.
    if (req.method !== 'GET' && !bearer && req.headers['x-tally'] !== '1') {
      return send(res, 403, { error: 'Missing request header' });
    }
    // Whose data this is, so the browser never shows what it saved for one person to another.
    if (user && !bearer) res.setHeader('X-Tally-User', String(user.id));
    if (!route.opts.public && !user) return send(res, 401, { error: 'Please sign in' });
    if (readOnly && !route.opts.readKey) return send(res, 403, { error: 'This key is read-only and can’t be used here' });
    if (route.opts.demoBlocked && isDemoUser(user)) return send(res, 403, { error: 'That’s turned off in the demo.' });

    const body = route.opts.raw || req.method === 'GET' ? {} : await readJson(req, 20_000_000);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Request body must be a JSON object' });
    const result = await route.handler({ req, res, params, query: url.searchParams, body, user });
    if (res.writableEnded) return;
    if (result && result.__raw !== undefined) return send(res, 200, result.__raw, result.headers);
    send(res, 200, result ?? { ok: true });
  }

  function fail(res, err) {
    if (res.headersSent) return res.end();
    // After a too-large upload, close the connection once the 413 has been sent.
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...(err.details || {}) }, err.status === 413 ? { Connection: 'close' } : {});
    console.error(err);
    send(res, 500, { error: 'Something went wrong on the server' });
  }

  const resetDemo = () => seedDemo(db, { today: today(), createUser });
  if (demo) resetDemo();

  return { handle, db, push, resetDemo, isDemoUserId: (id) => demo && db.prepare('SELECT username FROM users WHERE id = ?').get(id)?.username === DEMO_USERNAME, close: () => db.close() };
}
