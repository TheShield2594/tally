// Scans every screen and dialog with axe for WCAG 2.2 A and AA failures.
import { test, before, after, describe } from 'node:test';
import { launch, assertAccessible, DESKTOP, PHONE } from './helpers.js';
import { totp } from '../../server/lib/totp.js';

const SCREENS = ['', 'subscriptions', 'calendar', 'insights', 'settings', 'settings/lists', 'settings/currencies',
  'settings/reminders', 'settings/integrations', 'settings/data', 'settings/account'];

describe('sample data', { concurrency: true }, () => {
  let app;
  before(async () => { app = await launch({ demo: true }); });
  after(() => app?.close());

  for (const theme of ['light', 'dark']) {
    for (const [size, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
      const look = `${theme}, ${size}`;

      test(`screens: ${look}`, async (t) => {
        const page = await app.newPage({ theme, viewport });
        for (const route of SCREENS) {
          await t.test(route || 'overview', async () => {
            await app.open(page, route);
            await assertAccessible(page, `${route || 'overview'} (${look})`);
          });
        }
      });

      test(`sign-in: ${look}`, async () => {
        const page = await app.newPage({ theme, viewport, signIn: false });
        await page.goto(app.server.base);
        await page.getByRole('heading', { name: 'Sign in' }).waitFor();
        await assertAccessible(page, `sign-in (${look})`);
      });

      test(`dialogs and states: ${look}`, async () => {
        const page = await app.newPage({ theme, viewport });
        await app.open(page, 'subscriptions');

        await page.getByRole('button', { name: 'Cancelled', exact: true }).click();
        await page.locator('.row-dim').first().waitFor();
        await assertAccessible(page, `cancelled subscriptions (${look})`);
        await page.getByRole('button', { name: 'Active', exact: true }).click();

        await page.getByRole('button', { name: /Phone plan/ }).click();
        const details = page.getByRole('dialog', { name: 'Subscription details' });
        await details.locator('.kvs').waitFor();
        await assertAccessible(page, `subscription details (${look})`);

        for (const action of ['Cancel', 'Delete']) {
          await details.getByRole('button', { name: action, exact: true }).click();
          await page.getByRole('dialog', { name: `${action} Phone plan` }).waitFor();
          await assertAccessible(page, `${action} dialog (${look})`);
          await page.keyboard.press('Escape');
        }
        await details.getByRole('button', { name: 'Close' }).click();

        await page.getByRole('button', { name: 'Add subscription' }).click();
        const form = page.getByRole('dialog', { name: 'Add subscription' });
        await form.getByLabel('Name', { exact: true }).fill('a');
        await page.keyboard.press('ArrowDown');
        await assertAccessible(page, `service suggestions (${look})`);
        await form.getByLabel('Name', { exact: true }).fill('');
        await form.getByText('More options').click();
        await form.getByRole('button', { name: 'Add subscription' }).click();
        await form.getByText('Name is required').waitFor();
        await assertAccessible(page, `subscription form with an error (${look})`);

        await app.open(page, 'insights');
        await page.getByText('Show the figures as a table').click();
        await assertAccessible(page, `chart figures (${look})`);
      });
    }
  }
});

// The demo turns these off, so they need an ordinary account.
test('first run, account security and admin', async () => {
  const app = await launch();
  try {
    const page = await app.newPage();
    await page.goto(app.server.base);
    await page.getByRole('heading', { name: 'Welcome to Tally' }).waitFor();
    await assertAccessible(page, 'first-run setup');
    await page.getByLabel('Username').fill('alex');
    await page.getByLabel('Password').fill('password123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Nothing tracked yet').waitFor();
    await assertAccessible(page, 'empty overview');

    await app.open(page, 'settings/admin');
    await assertAccessible(page, 'users');

    await app.open(page, 'settings/reminders');
    await page.getByRole('button', { name: 'Email' }).click();
    await page.getByRole('dialog').waitFor();
    await assertAccessible(page, 'reminder channel dialog');

    await app.open(page, 'settings/integrations');
    await page.getByRole('button', { name: 'Create key', exact: true }).click();
    await page.getByRole('dialog', { name: 'Your API key' }).waitFor();
    await assertAccessible(page, 'API key dialog');

    await app.open(page, 'settings/account');
    await page.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
    await page.getByLabel('Your password').waitFor();
    await assertAccessible(page, 'password dialog');
    await page.getByLabel('Your password').fill('password123');
    await page.getByRole('button', { name: 'Continue' }).click();
    const secret = (await page.locator('.secret').textContent()).replace(/\s/g, '');
    await assertAccessible(page, 'two-factor setup');
    await page.getByLabel(/6-digit code/).fill(totp(secret));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await page.getByRole('dialog', { name: 'Recovery codes' }).waitFor();
    await assertAccessible(page, 'recovery codes');

    const other = await app.newPage();
    await other.goto(app.server.base);
    await other.getByLabel('Username').fill('alex');
    await other.getByLabel('Password').fill('password123');
    await other.getByRole('button', { name: 'Sign in' }).click();
    await other.getByRole('heading', { name: 'Two-factor sign-in' }).waitFor();
    await assertAccessible(other, 'two-factor sign-in');
  } finally {
    await app.close();
  }
});
