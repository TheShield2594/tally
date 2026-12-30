// The newer screens and dialogs, used the way a person would, and scanned along the way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, assertAccessible, PHONE } from './helpers.js';

let app;
before(async () => {
  app = await launch();
  await app.server.client().post('/api/auth/register', { username: 'admin', password: 'password123' });
});
after(() => app?.close());

let n = 0;
/** A page signed in to a new account of its own. */
async function account(options) {
  const page = await app.newPage(options);
  await page.goto(app.server.base);
  const username = `user${++n}`;
  await page.evaluate(async (name) => {
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'X-Tally': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await post('/api/auth/login', { username: 'admin', password: 'password123' });
    await post('/api/admin/users', { username: name, password: 'password123' });
    await post('/api/auth/login', { username: name, password: 'password123' });
  }, username);
  page.send = (method, url, body) => page.evaluate(async ([m, u, b]) => (await fetch(u, { method: m, headers: { 'X-Tally': '1', 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) })).json(), [method, url, body]);
  return page;
}

test('statement: choose, correct, add', async () => {
  for (const options of [{}, { theme: 'dark', viewport: PHONE }]) {
    const page = await account(options);
    await app.open(page, 'settings/data');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose a statement (CSV)' }).click();
    const rows = ['04', '05', '06'].flatMap((m) => [`2026-${m}-03,NETFLIX.COM,-15.49`, `2026-${m}-07,WATER CO,-20.00`]);
    await (await chooser).setFiles({ name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from(`Date,Description,Amount\n${rows.join('\n')}\n`) });
    const dialog = page.getByRole('dialog', { name: 'Subscriptions in your statement' });
    await dialog.getByRole('button', { name: 'Add 1 subscription' }).waitFor();
    await dialog.getByText('Check how the file is read').click();
    await assertAccessible(page, 'statement review');
    await dialog.getByLabel('Spending is').selectOption('positive');
    await dialog.getByText(/Nothing repeats/).waitFor();
    await dialog.getByLabel('Spending is').selectOption('negative');
    await dialog.getByRole('checkbox', { name: /Water Co/ }).check();
    await dialog.getByRole('button', { name: 'Add 2 subscriptions' }).click();
    await page.locator('.list-cards').getByText('Water Co').waitFor();
    assert.equal(await page.locator('.list-cards li').count(), 2);
    await page.context().close();
  }
});

test('form: trial price, reminders, split and cancellation page', async () => {
  const page = await account();
  await page.send('POST', '/api/members', { name: 'Sam' });
  await app.open(page, 'subscriptions');
  await page.getByRole('button', { name: 'Add subscription' }).first().click();
  const form = page.getByRole('dialog', { name: 'Add subscription' });
  await form.getByLabel('Name', { exact: true }).fill('netf');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await form.getByLabel('Price', { exact: true }).fill('10.01');
  await form.getByLabel('Split the cost').selectOption('amounts');
  await form.getByRole('checkbox', { name: 'Sam' }).check();
  await form.getByLabel('Me: share').fill('4');
  await form.getByText('6.01 left to share out.').waitFor();
  await form.getByLabel('Sam: share').fill('5');
  await form.getByText('More options').click();
  assert.match(await form.getByLabel('Cancellation page').inputValue(), /netflix\.com/);
  assert.equal(await form.getByLabel('Price during the trial').isDisabled(), true);
  await form.getByLabel('Trial ends').fill('2026-07-01');
  assert.equal(await form.getByLabel('Price during the trial').inputValue(), '0');
  await form.getByLabel('Days before').fill('7, 1');
  await form.getByRole('button', { name: 'Add subscription' }).click();
  await form.getByText(/The shares add up to 9/).waitFor();
  await assertAccessible(page, 'form with a split');
  await form.getByLabel('Sam: share').fill('6.01');
  await form.getByRole('button', { name: 'Add subscription' }).click();
  await form.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: /Netflix/ }).click();
  const details = page.getByRole('dialog', { name: 'Subscription details' });
  await details.getByText('7 and 1 days before').waitFor();
  await details.getByText(/then \$10\.01\/mo from/).waitFor();
  await details.getByRole('link', { name: 'Cancel with the provider' }).waitFor();
  await assertAccessible(page, 'details with trial and split');
  await details.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit subscription' });
  assert.equal(await edit.getByLabel('Sam: share').inputValue(), '6.01');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await edit.waitFor({ state: 'detached' });
  const { subscriptions: [s] } = await page.send('GET', '/api/subscriptions');
  assert.deepEqual([s.trial_price, s.split, s.reminder_days, s.shares.map((x) => x.amount)], [0, 'amounts', [7, 1], [4, 6.01]]);
  await page.context().close();
});

test('pausing and resuming from the details', async () => {
  const page = await account();
  await page.send('POST', '/api/subscriptions', { name: 'Gym', price: 30, currency: 'USD', next_payment: '2026-06-20' });
  await app.open(page, 'subscriptions');
  await page.getByRole('button', { name: /Gym/ }).click();
  const details = page.getByRole('dialog', { name: 'Subscription details' });
  await details.getByRole('button', { name: 'Pause' }).click();
  const pause = page.getByRole('dialog', { name: 'Pause Gym' });
  await pause.getByLabel('Resumes on').fill('2026-08-01');
  await assertAccessible(page, 'pause dialog');
  await pause.getByRole('button', { name: 'Pause' }).click();
  await details.locator('.badge', { hasText: 'Paused until Aug 1' }).waitFor();
  await assertAccessible(page, 'paused details');
  await details.getByRole('button', { name: 'Close' }).click();
  await page.getByText('Nothing matches these filters.').waitFor();
  await page.getByRole('button', { name: 'Paused', exact: true }).click();
  await page.getByRole('button', { name: /Gym/ }).click();
  await details.getByRole('button', { name: 'Resume', exact: true }).click();
  await details.getByRole('button', { name: 'Pause' }).waitFor();
  await page.context().close();
});

test('reminder settings and the read-only key', async () => {
  const page = await account();
  await app.open(page, 'settings/reminders');
  await page.getByLabel('Send at').selectOption('9');
  await page.getByLabel('Days before').fill('soon');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Reminder days must be a number').waitFor();
  await assertAccessible(page, 'reminder settings with an error');
  await page.getByLabel('Days before').fill('7, 1');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved').waitFor();
  const { user } = await page.send('GET', '/api/me');
  assert.deepEqual([user.remind_hour, user.default_reminder_days], [9, [7, 1]]);
  await app.open(page, 'settings/integrations');
  await page.getByRole('button', { name: 'Create read-only key' }).click();
  await page.getByRole('dialog', { name: 'Your read-only key' }).waitFor();
  await page.context().close();
});
