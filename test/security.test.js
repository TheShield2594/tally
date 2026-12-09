import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as totp from '../server/lib/totp.js';
import { openDatabase } from '../server/lib/db.js';
import { encryptPayload, vapidKeys, vapidAuthorization, isAllowedEndpoint, pushToUser } from '../server/lib/webpush.js';
import { startServer } from './helpers.js';

// ---------- one-time codes ----------
test('TOTP matches the RFC 6238 test vectors', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totp.totp(secret, 59 * 1000), '287082');
  assert.equal(totp.totp(secret, 1111111109 * 1000), '081804');
  assert.equal(totp.totp(secret, 2000000000 * 1000), '279037');
  assert.deepEqual(totp.base32Decode(secret), Buffer.from('12345678901234567890'));
});

test('codes are accepted one step either side, and never twice', () => {
  // A fixed secret and time, so the codes compared below are known to differ.
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  const t = 1_800_000_000_000;
  assert.equal(new Set([-90_000, -30_000, 0, 30_000].map((d) => totp.totp(secret, t + d))).size, 4);
  const prev = totp.totp(secret, t - 30_000);
  const step = totp.verifyTotp(secret, prev, { time: t });
  assert.equal(step, Math.floor(t / 30000) - 1);
  assert.equal(totp.verifyTotp(secret, prev, { time: t, lastStep: step }), null);
  assert.equal(totp.verifyTotp(secret, totp.totp(secret, t - 90_000), { time: t }), null);
  assert.equal(totp.verifyTotp(secret, 'abcdef', { time: t }), null);
});

// ---------- web push ----------
// Decrypt the way a browser does (RFC 8291), to prove the server's encryption is right.
function browserDecrypt(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const shared = uaEcdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaEcdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ciphertext.subarray(-16));
  const plain = Buffer.concat([d.update(ciphertext.subarray(0, -16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return plain.subarray(0, -1).toString();
}

function fakeBrowser() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}

test('push payloads decrypt in the browser', () => {
  const b = fakeBrowser();
  const body = encryptPayload('{"title":"Hi"}', b.keys.p256dh, b.keys.auth);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(browserDecrypt(body, b.ecdh, b.auth), '{"title":"Hi"}');
});

test('VAPID header is a valid ES256 token for the push service', () => {
  const db = openDatabase(':memory:');
  const keys = vapidKeys(db);
  assert.deepEqual(vapidKeys(db), keys, 'keys are kept');
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'mailto:a@b.c');
  const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, keys.publicKey);
  const [h, c, sig] = token.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.privateJwk.x, y: keys.privateJwk.y }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  db.close();
});

test('only real push services are accepted as endpoints', () => {
  assert.ok(isAllowedEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(isAllowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(isAllowedEndpoint('https://web.push.apple.com/x'));
  assert.ok(!isAllowedEndpoint('http://fcm.googleapis.com/x'));
  assert.ok(!isAllowedEndpoint('https://192.168.1.1/x'));
  assert.ok(!isAllowedEndpoint('https://evil-fcm.googleapis.com.attacker.test/x'));
});

test('expired browser subscriptions are removed', async () => {
  const db = openDatabase(':memory:');
  db.prepare(`INSERT INTO users (id, username, password_hash) VALUES (1, 'u', 'x')`).run();
  const b = fakeBrowser();
  db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, ?, ?, ?)').run('https://fcm.googleapis.com/a', b.keys.p256dh, b.keys.auth);
  db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, ?, ?, ?)').run('https://fcm.googleapis.com/gone', b.keys.p256dh, b.keys.auth);
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(browserDecrypt(init.body, b.ecdh, b.auth));
    assert.match(init.headers.Authorization, /^vapid t=/);
    return { ok: !url.endsWith('gone'), status: url.endsWith('gone') ? 410 : 201 };
  };
  const r = await pushToUser(db, 1, { title: 'T', body: 'B' }, { keys: vapidKeys(db), subject: 'mailto:a@b.c', fetchImpl });
  assert.equal(r.sent, 1);
  assert.deepEqual(seen.map((s) => JSON.parse(s).title), ['T', 'T']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 1);
  db.close();
});

// ---------- two-factor sign-in over the API ----------
let srv, c;
before(async () => {
  srv = await startServer();
  c = srv.client();
  await c.post('/api/auth/register', { username: 'owner', password: 'password123' });
});
after(() => srv.close());

test('two-factor setup, sign-in, recovery codes and turning it off', async () => {
  assert.equal((await c.post('/api/settings/2fa/setup', { password: 'wrong' })).status, 400);
  const setup = (await c.post('/api/settings/2fa/setup', { password: 'password123' })).data;
  assert.match(setup.otpauth, /^otpauth:\/\/totp\/Tally%3Aowner\?secret=/);
  assert.match(setup.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal((await c.post('/api/settings/2fa/enable', { code: 'x00000' })).status, 400);
  const { recovery_codes } = (await c.post('/api/settings/2fa/enable', { code: totp.totp(setup.secret) })).data;
  assert.equal(recovery_codes.length, 10);

  // Password alone is no longer enough.
  const fresh = srv.client();
  const step1 = (await fresh.post('/api/auth/login', { username: 'owner', password: 'password123' })).data;
  assert.equal(step1.two_factor, true);
  assert.equal(step1.user, undefined);
  assert.equal((await fresh.get('/api/me')).status, 401);
  assert.equal((await fresh.post('/api/auth/login/2fa', { ticket: step1.ticket, code: 'x00000' })).status, 400);
  const step2 = await fresh.post('/api/auth/login/2fa', { ticket: step1.ticket, code: recovery_codes[0] });
  assert.equal(step2.status, 200);
  assert.equal(step2.data.recovery_left, 9);
  assert.equal((await fresh.get('/api/me')).data.user.two_factor, true);

  // A recovery code works only once; a ticket only once.
  const again = srv.client();
  const t2 = (await again.post('/api/auth/login', { username: 'owner', password: 'password123' })).data;
  assert.equal((await again.post('/api/auth/login/2fa', { ticket: t2.ticket, code: recovery_codes[0] })).status, 400);
  assert.equal((await again.post('/api/auth/login/2fa', { ticket: step1.ticket, code: recovery_codes[1] })).status, 401);

  // Too many wrong codes ends the attempt.
  for (let i = 0; i < 5; i++) await again.post('/api/auth/login/2fa', { ticket: t2.ticket, code: 'x00000' });
  assert.equal((await again.post('/api/auth/login/2fa', { ticket: t2.ticket, code: recovery_codes[2] })).status, 429);

  assert.equal((await c.post('/api/settings/2fa/disable', { password: 'password123', code: 'x00000' })).status, 400);
  assert.equal((await c.post('/api/settings/2fa/disable', { password: 'password123', code: recovery_codes[3] })).status, 200);
  const plainLogin = (await srv.client().post('/api/auth/login', { username: 'owner', password: 'password123' })).data;
  assert.ok(plainLogin.user);
});

test('push subscriptions are checked and stored per user', async () => {
  const b = fakeBrowser();
  assert.equal((await c.post('/api/push/subscribe', { endpoint: 'https://10.0.0.5/push', keys: b.keys })).status, 400);
  assert.equal((await c.post('/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh: 'x', auth: 'y' } })).status, 400);
  assert.equal((await c.post('/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: b.keys, label: 'Chrome on Linux' })).status, 200);
  const list = (await c.get('/api/push')).data;
  assert.equal(list.devices.length, 1);
  assert.match(list.public_key, /^[\w-]{87}$/);
  await c.post('/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/1' });
  assert.equal((await c.get('/api/push')).data.devices.length, 0);
});
