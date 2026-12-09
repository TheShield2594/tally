// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291),
// built on node:crypto.
import crypto from 'node:crypto';
import { getSetting, setSetting, plain } from './db.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');

// Browsers' push services. Only these hosts receive requests, so a crafted
// "subscription" can't make the server call into your network.
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export function isAllowedEndpoint(endpoint, { allowAny = false } = {}) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  return allowAny || PUSH_HOSTS.some((re) => re.test(u.hostname));
}

/** The server's VAPID key pair, created on first use and kept in the database. */
export function vapidKeys(db) {
  const stored = getSetting(db, 'vapid');
  if (stored) return JSON.parse(stored);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const keys = { publicKey: b64u(publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)), privateJwk: jwk };
  setSetting(db, 'vapid', JSON.stringify(keys));
  return keys;
}

export function vapidAuthorization(endpoint, keys, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Encrypt a payload for one subscription (RFC 8291, single record). */
export function encryptPayload(payload, p256dh, authSecret, { salt = crypto.randomBytes(16), ecdh } = {}) {
  const uaPublic = fromB64u(p256dh);
  const auth = fromB64u(authSecret);
  if (uaPublic.length !== 65 || auth.length < 16) throw new Error('Bad subscription keys');
  if (!ecdh) {
    ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

export class PushGone extends Error {}

export async function sendPush(sub, message, { keys, subject, fetchImpl = fetch } = {}) {
  const text = JSON.stringify(message);
  // RFC 8291: a 4096-byte push body leaves 3993 bytes for the message.
  if (Buffer.byteLength(text) > 3993) throw new Error('Notification is too long to send');
  const body = encryptPayload(text, sub.p256dh, sub.auth);
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      Urgency: 'normal',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: vapidAuthorization(sub.endpoint, keys, subject),
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404 || res.status === 410) throw new PushGone('Subscription expired');
  if (!res.ok) throw new Error(`Push service answered ${res.status}`);
}

export function userPushSubscriptions(db, userId) {
  return db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId).map(plain);
}

/** Send to every browser a user turned notifications on in. Expired ones are removed. */
export async function pushToUser(db, userId, message, opts = {}) {
  const subs = userPushSubscriptions(db, userId).filter((s) => !opts.endpoint || s.endpoint === opts.endpoint);
  const results = await Promise.allSettled(subs.map((s) => sendPush(s, message, opts)));
  results.forEach((r, i) => {
    // Match the whole registration, not just the id: the device may have been
    // re-registered (or its id reused) while this push was in flight.
    if (r.status === 'rejected' && r.reason instanceof PushGone) {
      const s = subs[i];
      db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND endpoint = ? AND p256dh = ? AND auth = ?').run(s.id, s.endpoint, s.p256dh, s.auth);
    }
  });
  return { sent: results.filter((r) => r.status === 'fulfilled').length, failed: results.filter((r) => r.status === 'rejected').map((r) => r.reason.message), total: subs.length };
}
