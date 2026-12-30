import { canSave, epoch, forget, keeps, save, saved } from './offline.js';

// How long to wait before showing saved data. Away from home, a server on the home network often
// doesn't refuse the connection; it just never answers.
const PATIENCE = 6000;
const MORE_PATIENCE = 30_000; // once it has answered later than that

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.field = body?.field;
  }
}

/** The server couldn't be reached at all. */
export class Unreachable extends ApiError {
  constructor() {
    super(0, { error: 'Can’t reach Tally. Check your connection and try again.' });
  }
}

/** Whether the server can be reached, and how old the data on screen is if not. */
export const connection = { offline: false, since: null };
let me = null; // the id of who's using this tab
let slow = false; // reachable, but slower than PATIENCE

export const setMe = (user) => { me = user ? String(user.id) : null; };

const tell = (name) => window.dispatchEvent(new CustomEvent(name));
function setOffline(offline) {
  if (connection.offline === offline) return;
  connection.offline = offline;
  if (!offline) connection.since = null;
  tell('tally:connection');
}

async function request(method, url, body, { raw = false, signal } = {}) {
  const headers = { 'X-Tally': '1' };
  let payload;
  if (raw) {
    payload = body;
    if (body?.type) headers['Content-Type'] = body.type;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const started = epoch();
  const asked = Date.now();
  let res;
  let data;
  let json;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal });
    json = res.headers.get('content-type')?.includes('json');
    data = json ? await res.json() : await res.text();
  } catch {
    throw new Unreachable();
  }
  // A proxy in front of Tally answers like this when Tally itself is down.
  if (!json && [502, 503, 504].includes(res.status)) throw new Unreachable();
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    await forget();
    tell('tally:signed-out');
  }
  if (!res.ok) {
    setOffline(false);
    throw new ApiError(res.status, data);
  }
  const user = res.headers.get('x-tally-user');
  // Someone else signed in from another tab: start again as them rather than mix the two.
  if (me && user && user !== me) {
    tell('tally:other-user');
    throw new ApiError(401, { error: 'Signed in as someone else' });
  }
  if (method === 'GET') await save(url, user, data, started, asked);
  setOffline(false);
  return data;
}

async function get(url) {
  // Kept answers, plus a subscription's details, which can come from the saved list.
  const started = epoch();
  const user = me;
  const copy = canSave && (keeps(url) || /^\/api\/subscriptions\/\d+$/.test(url)) ? await saved(url, me) : null;
  if (!copy) return request('GET', url).catch(unreached);
  const useCopy = () => {
    // Signed out in another tab while this was waiting: the copy in hand is no longer ours to show.
    if (epoch() !== started || me !== user) return unreached(new Unreachable());
    connection.since = Math.min(connection.since ?? Infinity, copy.at);
    setOffline(true);
    return copy.data;
  };
  if (connection.offline) {
    check(); // back to fresh data as soon as the server answers
    return useCopy();
  }
  let late = false;
  const fresh = request('GET', url).then((data) => { if (late) slow = true; return data; });
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(() => { late = true; resolve(null); }, slow ? MORE_PATIENCE : PATIENCE); });
  try {
    const first = await Promise.race([fresh.then((data) => ({ data })), waited]);
    if (first) return first.data;
    fresh.catch(() => {}); // still welcome if it arrives: it's saved and ends offline mode
    return useCopy();
  } catch (err) {
    if (err instanceof Unreachable) return useCopy();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function unreached(err) {
  if (err instanceof Unreachable && me) setOffline(true);
  throw err;
}

let checking = null;
/** See whether the server can be reached now. */
export function check() {
  // Given up on after a while, so one that hangs doesn't stop the next.
  checking ??= request('GET', '/api/me', undefined, { signal: AbortSignal.timeout(10_000) }).catch(unreached).then(() => true, () => false).finally(() => { checking = null; });
  return checking;
}

const change = (method, url, body, options) => request(method, url, body, options).catch(unreached);

export const api = {
  get,
  post: (u, b = {}) => change('POST', u, b),
  put: (u, b = {}) => change('PUT', u, b),
  del: (u) => change('DELETE', u),
  upload: (u, file) => change('POST', u, file, { raw: true }),
};
