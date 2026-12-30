// Keeps the last answer for the main screens, to show when the server can't be reached.
//
// The saved data belongs to one signed-in person. Every answer says whose it is (X-Tally-User),
// and everything is deleted when they sign out, when the server says they aren't signed in, and
// before anything is saved for someone else.
//
// Browsers only offer this storage over HTTPS or on localhost; elsewhere nothing is saved.

const NAME = 'tally-data';
const KEEP = /^\/api\/(me|categories|payment-methods|members|currencies|dashboard|subscriptions|stats|calendar\?month=\d{4}-\d{2})$/;
const DETAIL = /^\/api\/subscriptions\/(\d+)$/;

const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (() => {
  // localStorage is what tells other tabs that the data was deleted, so both are needed.
  try { localStorage.setItem('tally-data-test', '1'); localStorage.removeItem('tally-data-test');
    // There's always an epoch, so that removing it is a change too.
    if (!localStorage.getItem('tally-data-epoch')) localStorage.setItem('tally-data-epoch', 'first');
    return 'caches' in window;
  } catch { return false; }
})();

// Set when a deletion couldn't be recorded: this tab then saves and shows nothing until one can.
let stopped = null;

/** Changes each time the saved data is deleted, in any tab. */
export const epoch = () => stopped ?? read('tally-data-epoch');

export const canSave = store;
export const keeps = (url) => KEEP.test(url);

/** Delete everything that's saved. Returns the new epoch. */
export async function forget() {
  if (!store) return;
  // First, so an answer still on its way (here or in another tab) isn't saved afterwards.
  const mine = `${Date.now()}-${Math.random()}`;
  try { localStorage.setItem('tally-data-epoch', mine); stopped = null; } catch {
    stopped = mine;
    try { localStorage.removeItem('tally-data-epoch'); } catch { /* blocked altogether, in every tab */ } // works when full, and other tabs see it
  }
  try { localStorage.removeItem('tally-data-user'); } catch { /* the data itself still goes */ }
  await caches.delete(NAME).catch(() => {});
  return mine;
}

let queue = Promise.resolve();
/** Save an answer. `started` is the epoch from when it was asked for, `asked` the time. One at a time, so the newest wins. */
export function save(url, ...rest) {
  if (!store || !keeps(url)) return Promise.resolve();
  queue = queue.then(() => put(url, ...rest));
  return queue;
}

async function put(url, user, data, started, asked) {
  // Without an epoch, the next deletion might go unnoticed.
  if (!user || !started || stopped || epoch() !== started) return;
  try {
    const owner = read('tally-data-user');
    if (owner && owner !== user) {
      started = await forget();
      if (stopped || epoch() !== started) return; // deleted again meanwhile, by a sign-out in another tab
    }
    localStorage.setItem('tally-data-user', user);
    const cache = await caches.open(NAME);
    // An answer that was asked for earlier can arrive later. A time in the future only means the clock was changed.
    const old = await (await cache.match(url))?.json();
    if (old?.user === user && old.at > asked && old.at <= Date.now()) return;
    await cache.put(url, new Response(JSON.stringify({ user, at: asked, data }), { headers: { 'Content-Type': 'application/json' } }));
    if (epoch() !== started) await cache.delete(url);
  } catch { /* storage is full or blocked: carry on without it */ }
}

/** The saved answer, as { data, at }, or null. With `user`, only if it's theirs. */
export async function saved(url, user) {
  if (!store || stopped) return null;
  const detail = DETAIL.exec(url);
  try {
    if (!await caches.has(NAME)) return null;
    const res = await (await caches.open(NAME)).match(detail ? '/api/subscriptions' : url);
    const copy = res && await res.json();
    if (!copy || copy.user !== read('tally-data-user') || (user && copy.user !== user)) return null;
    if (!detail) return { data: copy.data, at: copy.at };
    // The list has everything about a subscription except its payments and price changes.
    const subscription = copy.data.subscriptions.find((s) => s.id === Number(detail[1]));
    return subscription ? { data: { subscription }, at: copy.at } : null;
  } catch { return null; }
}
