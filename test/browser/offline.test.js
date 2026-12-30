// Saved data: shown only when the server can't be reached, only to the person it belongs to.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, assertAccessible, PHONE } from './helpers.js';

let app;
const people = {};
before(async () => {
  app = await launch();
  const admin = app.server.client();
  await admin.post('/api/auth/register', { username: 'admin', password: 'password123' });
  for (const name of ['ann', 'ben', 'cat', 'dan', 'eve', 'fay']) {
    await admin.post('/api/admin/users', { username: name, password: 'password123' });
    people[name] = app.server.client();
    await people[name].post('/api/auth/login', { username: name, password: 'password123' });
    await people[name].post('/api/subscriptions', { name: `Gym of ${name}`, price: 30, currency: 'USD', next_payment: '2026-06-20' });
  }
});
after(() => app?.close());

async function signIn(page, username) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.topbar').waitFor();
  await page.locator('main h1').waitFor();
}
async function open(username, options) {
  const page = await app.newPage(options);
  await page.goto(app.server.base);
  await signIn(page, username);
  return page;
}
const savedUrls = (page) => page.evaluate(async () => (await caches.has('tally-data')) ? (await (await caches.open('tally-data')).keys()).map((r) => new URL(r.url).pathname) : []);
/** Wait until the last of the background requests has been saved. */
const allSaved = (page) => page.evaluate(async () => {
  for (let i = 0; i < 100; i++) {
    if (await caches.match('/api/calendar?month=2026-07', { cacheName: 'tally-data' })) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The main screens were never saved');
});
const go = (page, route) => page.evaluate((r) => { location.hash = `#/${r}`; }, route);
const banner = (page) => page.getByText(/^Offline, last updated .+Adding and editing need a connection/);

test('every main screen opens offline, and nothing can be changed', async () => {
  for (const options of [{}, { theme: 'dark', viewport: PHONE }]) {
    const page = await open('ann', options);
    await allSaved(page);
    await page.context().setOffline(true);
    for (const [route, heading] of [['subscriptions', 'Subscriptions'], ['calendar', 'Calendar'], ['insights', 'Insights'], ['', 'Overview'], ['settings', 'Settings']]) {
      await go(page, route);
      await page.getByRole('heading', { level: 1, name: heading }).waitFor();
      // Settings shows no saved data, so there's no time to give.
      await (route === 'settings' ? page.getByText(/^Offline\. Adding/) : banner(page)).waitFor();
      await assertAccessible(page, `offline ${heading}`);
    }
    await page.getByText('Settings need a connection').waitFor();
    assert.equal(await page.locator('[data-add]:not(:disabled)').count(), 0);
    await go(page, 'subscriptions');
    await page.getByRole('button', { name: /Gym of ann/ }).click();
    const details = page.getByRole('dialog', { name: 'Subscription details' });
    await details.getByText('the payment history need a connection').waitFor();
    assert.equal(await details.locator('.actions-row button:not(:disabled)').count(), 0);
    await assertAccessible(page, 'offline details');
    await details.getByRole('button', { name: 'Close' }).click();
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('n');
    await page.getByText('Adding and editing need a connection', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.context().close();
  }
});

test('fresh data is used whenever the server answers', async () => {
  const page = await open('ben');
  await allSaved(page);
  await people.ben.post('/api/subscriptions', { name: 'Newspaper', price: 5, currency: 'USD', next_payment: '2026-06-21' });
  await go(page, 'subscriptions');
  await page.getByRole('button', { name: /Newspaper/ }).waitFor();
  assert.equal(await banner(page).count(), 0);

  await page.context().setOffline(true);
  await go(page, 'calendar');
  await banner(page).waitFor();
  await go(page, 'subscriptions');
  await page.getByRole('button', { name: /Newspaper/ }).waitFor();
  await people.ben.post('/api/subscriptions', { name: 'Radio', price: 5, currency: 'USD', next_payment: '2026-06-22' });
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Still can’t reach Tally').waitFor();
  await page.context().setOffline(false); // the browser says it's online again
  await page.getByRole('button', { name: /Radio/ }).waitFor();
  await banner(page).waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-add]:disabled').count(), 0);
  await page.context().close();
});

test('a proxy’s error page and a server that never answers count as offline; Tally’s own errors don’t', async () => {
  const page = await open('cat');
  await allSaved(page);
  await page.route('**/api/dashboard', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Something broke"}' }));
  await go(page, 'subscriptions');
  await go(page, '');
  await page.getByText('Something broke').waitFor();
  assert.equal(await banner(page).count(), 0);
  await page.unroute('**/api/dashboard');

  await page.route('**/api/**', (r) => r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
  await go(page, 'subscriptions');
  await banner(page).waitFor();
  await page.getByRole('button', { name: /Gym of cat/ }).waitFor();
  await page.unroute('**/api/**');
  await page.getByRole('button', { name: 'Retry' }).click();
  await banner(page).waitFor({ state: 'detached' });

  await page.route('**/api/**', () => {}); // never answered
  await go(page, 'insights');
  await page.getByRole('heading', { name: 'Insights' }).waitFor();
  await banner(page).waitFor();
  await page.context().close();
});

test('signing out deletes the data, even an answer that arrives afterwards', async () => {
  const page = await open('dan');
  await allSaved(page);
  assert.ok((await savedUrls(page)).includes('/api/subscriptions'));
  // Another tab asks for something and only gets its answer after the sign-out.
  const other = await page.context().newPage();
  await other.goto(app.server.base);
  await other.locator('main h1').waitFor();
  let release;
  const held = new Promise((r) => { release = r; });
  const asked = new Promise((resolve) => {
    other.route('**/api/stats', async (r) => { const response = await r.fetch(); resolve(); await held; await r.fulfill({ response }).catch(() => {}); });
  });
  await go(other, 'insights');
  await asked;

  await go(page, 'settings/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  release();
  await other.waitForTimeout(500);
  assert.deepEqual(await savedUrls(page), []);
  await page.context().setOffline(true);
  await go(other, 'subscriptions');
  await other.getByText('Couldn’t load this page').waitFor();
  assert.equal(await other.getByText('Gym of dan').count(), 0);
  await page.context().close();
});

test('someone else using the browser never sees it', async () => {
  const page = await open('eve');
  await allSaved(page);
  // The session ends without a sign-out, then someone else signs in from another tab.
  await page.context().clearCookies();
  const other = await page.context().newPage();
  await other.goto(app.server.base);
  await other.getByRole('heading', { name: 'Sign in' }).waitFor();
  assert.deepEqual(await savedUrls(other), []);
  await signIn(other, 'fay');
  await allSaved(other);
  const owners = await other.evaluate(async () => {
    const cache = await caches.open('tally-data');
    return [...new Set(await Promise.all((await cache.keys()).map(async (k) => (await (await cache.match(k)).json()).user)))];
  });
  assert.equal(owners.length, 1);
  // Eve's tab can't read Fay's data offline, and becomes Fay's once it reaches the server.
  await page.context().setOffline(true);
  await go(page, 'subscriptions');
  await page.getByText('Couldn’t load this page').waitFor();
  assert.equal(await page.getByText('Gym of fay').count(), 0);
  await page.context().setOffline(false);
  await page.getByRole('button', { name: /Gym of fay/ }).waitFor();
  assert.equal(await page.getByText('Gym of eve').count(), 0);
  await page.context().close();
});

test('the installed app starts from nothing but what’s saved', async () => {
  const page = await open('ann', { serviceWorkers: 'allow' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator('main h1').waitFor();
  await allSaved(page);
  await page.context().setOffline(true);
  await page.reload();
  await banner(page).waitFor();
  await go(page, 'subscriptions');
  await page.getByRole('button', { name: /Gym of ann/ }).waitFor();
  // A new version of the app's files mustn't take the data with it.
  assert.ok((await savedUrls(page)).includes('/api/dashboard'));
  await page.context().close();
});

test('signing in never falls back to the person before', async () => {
  const page = await app.newPage();
  await page.goto(app.server.base); // stays on the sign-in screen while Ann signs in and out of sight
  const other = await page.context().newPage();
  await other.goto(app.server.base);
  await signIn(other, 'ann');
  await allSaved(other);
  await page.route('**/api/me', (r) => r.abort());
  await page.getByLabel('Username').fill('ben');
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('Can’t reach Tally').waitFor();
  assert.equal(await page.locator('.topbar').count(), 0);
  await page.unroute('**/api/me');
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.locator('.topbar').waitFor();
  await go(page, 'subscriptions');
  await page.getByRole('button', { name: /Gym of ben/ }).waitFor();
  assert.equal(await page.getByText('Gym of ann').count(), 0);
  await page.context().close();
});

test('a copy read before a sign-out isn’t shown after it', async () => {
  const page = await open('cat');
  await allSaved(page);
  let arrive;
  let fail;
  const arrived = new Promise((ok) => { arrive = ok; });
  const failed = new Promise((ok) => { fail = ok; });
  await page.route(/\/api\/subscriptions\/\d+$/, async (r) => { arrive(); await failed; await r.abort(); });
  await go(page, 'subscriptions');
  await page.getByRole('button', { name: /Gym of cat/ }).click();
  await arrived;
  await page.evaluate(async () => (await import('/js/offline.js')).forget());
  fail();
  await page.getByText('Can’t reach Tally').first().waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.context().close();
});

test('an older answer doesn’t replace a newer one', async () => {
  const page = await open('cat');
  await allSaved(page);
  const prices = await page.evaluate(async () => {
    const { save, saved, epoch } = await import('/js/offline.js');
    const user = localStorage.getItem('tally-data-user');
    const now = Date.now();
    const put = (price, asked) => save('/api/subscriptions', user, { price }, epoch(), asked);
    const price = async () => (await saved('/api/subscriptions', user)).data.price;
    await Promise.all([put(50, now), put(30, now - 1000)]);
    const kept = await price();
    await put(60, Date.now());
    return [kept, await price()];
  });
  assert.deepEqual(prices, [50, 60]);
  await page.context().close();
});

test('another tab notices a deletion even when storage is full', async () => {
  const page = await open('dan');
  await allSaved(page);
  const other = await page.context().newPage();
  await other.goto(app.server.base);
  await other.locator('main h1').waitFor();
  await other.waitForTimeout(3000); // its own background requests
  let arrive;
  let release;
  const arrived = new Promise((ok) => { arrive = ok; });
  const released = new Promise((ok) => { release = ok; });
  await other.route('**/api/subscriptions', async (r) => { arrive(); await released; await r.continue(); });
  const answer = other.evaluate(async () => (await (await import('/js/api.js')).api.get('/api/subscriptions')).subscriptions.length);
  await arrived;
  await page.evaluate(async () => {
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
    await (await import('/js/offline.js')).forget();
  });
  release();
  assert.equal(await answer, 1);
  assert.deepEqual(await savedUrls(other), []);
  // Another failure couldn't be noticed, so nothing is saved until the app is opened again.
  await other.evaluate(async () => (await import('/js/api.js')).api.get('/api/subscriptions'));
  assert.deepEqual(await savedUrls(other), []);
  await other.reload();
  await allSaved(other);
  await page.context().close();
});

test('storage that stops working doesn’t get in the way of signing in', async () => {
  const page = await open('dan');
  await allSaved(page);
  await page.context().clearCookies();
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
  await go(page, 'subscriptions');
  await signIn(page, 'eve');
  await page.getByRole('button', { name: /Gym of eve/ }).waitFor();
  assert.deepEqual(await savedUrls(page), []);
  await page.context().close();
});
