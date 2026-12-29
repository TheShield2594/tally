// What a scan can't see: keyboard use, where focus goes, announcements, narrow screens.
import { test, beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './helpers.js';

/** Wait for focus to settle on the element, and fail saying where it went instead. */
async function assertFocused(locator, message) {
  const el = await locator.elementHandle();
  const page = locator.page();
  await page.waitForFunction((e) => document.activeElement === e, el, { timeout: 3000 }).catch(async () => {
    const where = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120));
    assert.fail(`${message}; focus is on ${where}`);
  });
}

describe('with sample data', () => {
  let app, page;
  beforeEach(async () => { app = await launch({ demo: true }); page = await app.newPage(); });
  afterEach(() => app?.close());

  test('Enter on "Mark as paid" pays, without opening the details', async () => {
    await app.open(page);
    const pay = page.getByRole('button', { name: /^Mark as paid/ });
    await pay.focus();
    const paid = page.waitForResponse((r) => r.url().endsWith('/pay'));
    await page.keyboard.press('Enter');
    assert.equal((await paid).status(), 200);
    await pay.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('dialog').count(), 0);
    await assertFocused(page.locator('main h1'), 'focus should move to the heading once the button is gone');
  });

  test('Space opens a row, and closing it gives focus back', async () => {
    await app.open(page);
    const row = page.locator('.card', { hasText: 'Needs a look' }).getByRole('button', { name: /Phone plan/ }).first();
    await row.focus();
    await page.keyboard.press('Space');
    const details = page.getByRole('dialog', { name: 'Subscription details' });
    await details.locator('.kvs').waitFor();
    await page.keyboard.press('Escape');
    await details.waitFor({ state: 'detached' });
    await assertFocused(row, 'focus should return to the row');
  });

  test('closing a nested dialog gives focus back to its button', async () => {
    await app.open(page, 'subscriptions');
    await page.getByRole('button', { name: /Phone plan/ }).click();
    const del = page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true });
    await del.focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('dialog', { name: 'Delete Phone plan?' });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await confirm.waitFor({ state: 'detached' });
    await assertFocused(del, 'focus should return to Delete');
  });

  test('Escape closes only the top dialog, even from a date field', async () => {
    await app.open(page, 'subscriptions');
    await page.getByRole('button', { name: /Phone plan/ }).click();
    const details = page.getByRole('dialog', { name: 'Subscription details' });
    const cancel = details.getByRole('button', { name: 'Cancel', exact: true });
    await cancel.click();
    const top = page.getByRole('dialog', { name: 'Cancel Phone plan' });
    await top.getByLabel('Stops on').focus();
    await page.keyboard.press('Escape');
    await top.waitFor({ state: 'detached' });
    await assertFocused(cancel, 'the details should still be open, with focus on Cancel');
  });

  test('changing month keeps focus and announces the month', async () => {
    await app.open(page, 'calendar');
    await page.getByRole('button', { name: 'Next month' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('status').filter({ hasText: 'July 2026' }).waitFor({ state: 'attached' });
    await assertFocused(page.getByRole('button', { name: 'Next month' }), 'focus should stay on the button');
  });

  test('a month is not announced after leaving the calendar', async () => {
    await app.open(page, 'calendar');
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/api/calendar*', async (route) => { await held; await route.continue(); });
    await page.getByRole('button', { name: 'Next month' }).click();
    await page.getByRole('link', { name: 'Subscriptions' }).first().click();
    await page.getByRole('heading', { name: 'Subscriptions' }).waitFor();
    const answered = page.waitForResponse('**/api/calendar*');
    release();
    await (await answered).finished();
    await page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
    assert.equal(await page.getByText('July 2026').count(), 0);
  });

  test('the calendar says in words what is paid or overdue', async () => {
    await app.open(page, 'calendar');
    const names = await page.locator('.cal-ev').allTextContents();
    assert.ok(names.some((n) => /Phone plan.*Overdue/.test(n)), names.join('\n'));
    assert.ok(names.some((n) => /, paid/.test(n)), names.join('\n'));
  });

  test('a service can be picked with the keyboard and fills in the form', async () => {
    await app.open(page);
    await page.keyboard.press('n');
    const form = page.getByRole('dialog', { name: 'Add subscription' });
    const name = form.getByRole('combobox', { name: 'Name', exact: true });
    await name.pressSequentially('disc');
    const list = form.getByRole('listbox', { name: 'Services' });
    await list.waitFor();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await form.isVisible(), true, 'Escape should close only the list');
    await page.keyboard.press('ArrowDown');
    const id = await name.getAttribute('aria-activedescendant');
    assert.equal(await page.locator(`#${id}`).textContent(), 'Discord Nitro');
    await page.keyboard.press('Enter');
    assert.equal(await name.inputValue(), 'Discord Nitro');
    await assertFocused(name, 'focus should stay in the field');

    await form.getByText('More options').click();
    assert.equal(await form.getByLabel('Website').inputValue(), 'https://discord.com');
    assert.equal(await form.getByLabel('Category').evaluate((e) => e.selectedOptions[0].text), 'Entertainment');
    assert.equal(await form.locator('.picker-preview img').count(), 1);

    // Typing something else drops what the service filled in, but not what the person typed.
    await form.getByLabel('Category').selectOption({ label: 'Other' });
    await name.fill('Gym');
    assert.equal(await form.locator('.picker-preview img').count(), 0);
    assert.equal(await form.getByLabel('Website').inputValue(), '');
    assert.equal(await form.getByLabel('Category').evaluate((e) => e.selectedOptions[0].text), 'Other');
  });

  test('a saved service shows its logo, which can be removed', async () => {
    await app.open(page, 'subscriptions');
    await page.getByRole('button', { name: 'Add subscription' }).click();
    const add = page.getByRole('dialog', { name: 'Add subscription' });
    await add.getByLabel('Name', { exact: true }).fill('spot');
    await add.getByRole('option', { name: 'Spotify' }).click();
    await add.getByLabel('Price', { exact: true }).fill('11');
    await add.getByRole('button', { name: 'Add subscription' }).click();
    const row = page.getByRole('button', { name: /^Spotify/ });
    await row.locator('img[src="/services/spotify.svg"]').waitFor();

    await row.click();
    const details = page.getByRole('dialog', { name: 'Subscription details' });
    await details.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit subscription' });
    if (!await edit.getByRole('button', { name: 'Remove logo' }).isVisible()) await edit.getByText('More options').click();
    await edit.getByRole('button', { name: 'Remove logo' }).click();
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await edit.waitFor({ state: 'detached' });
    await details.locator('.sheet-head .avatar', { hasText: 'S' }).waitFor();
  });

  test('setting a trial end turns the reminder on unless it was turned off', async () => {
    await app.open(page);
    await page.keyboard.press('n');
    const form = page.getByRole('dialog', { name: 'Add subscription' });
    await form.getByText('More options').click();
    const remind = form.getByLabel('Remind me');
    const trial = form.getByLabel('Free trial ends');
    await trial.fill('2026-07-01');
    assert.equal(await remind.isChecked(), true);
    await trial.fill('');
    assert.equal(await remind.isChecked(), false);
    await trial.fill('2026-07-01');
    await remind.uncheck();
    await trial.fill('2026-07-02');
    assert.equal(await remind.isChecked(), false);
  });

  test('clearing a date does not turn the reminder on because another date is set', async () => {
    await app.open(page, 'subscriptions');
    const headers = { 'X-Tally': '1' };
    const res = await page.request.post(`${app.server.base}/api/subscriptions`, { headers, data: {
      name: 'Two dates', price: 5, currency: 'USD', next_payment: '2026-07-01', trial_end: '2026-06-01', cancel_at: '2026-08-01', notify: false } });
    assert.equal(res.status(), 200);
    await app.open(page, 'subscriptions');
    await page.getByRole('button', { name: /^Two dates/ }).click();
    await page.getByRole('dialog', { name: 'Subscription details' }).getByRole('button', { name: 'Edit' }).click();
    const form = page.getByRole('dialog', { name: 'Edit Two dates' }).or(page.getByRole('dialog', { name: 'Edit subscription' }));
    const remind = form.getByLabel('Remind me');
    await form.getByLabel('Cancel on').fill('');
    assert.equal(await remind.isChecked(), false);
    await form.getByLabel('Cancel on').fill('2026-09-01');
    assert.equal(await remind.isChecked(), true, 'a new date still turns it on');
  });

  test('"Remove logo" also drops a file chosen but not yet saved', async () => {
    await app.open(page);
    await page.keyboard.press('n');
    const form = page.getByRole('dialog', { name: 'Add subscription' });
    await form.getByLabel('Name', { exact: true }).fill('spot');
    await form.getByRole('option', { name: 'Spotify' }).click();
    await form.getByText('More options').click();
    const file = form.locator('input[name=logo_file]');
    await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('png') });
    await form.getByRole('button', { name: 'Remove logo' }).click();
    assert.equal(await file.evaluate((e) => e.files.length), 0);
  });

  test('a field error is tied to its field, which gets focus', async () => {
    await app.open(page);
    await page.keyboard.press('n');
    const form = page.getByRole('dialog', { name: 'Add subscription' });
    await form.getByRole('button', { name: 'Add subscription' }).click();
    await form.getByText('Name is required').waitFor();
    const name = form.getByLabel('Name', { exact: true });
    await assertFocused(name, 'the invalid field should have focus');
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
    const described = await name.evaluate((e) => (e.getAttribute('aria-describedby') || '').split(' ').map((id) => document.getElementById(id)?.textContent).join(' '));
    assert.match(described, /Name is required/);
  });

  test('messages reach screen readers while a dialog is open, and outlive it', async () => {
    await app.open(page);
    await page.keyboard.press('n');
    const form = page.getByRole('dialog', { name: 'Add subscription' });
    await form.waitFor();
    await page.evaluate(async () => (await import('/js/ui.js')).toast('Something failed', 'error'));
    // Everything outside an open modal dialog is hidden from assistive technology.
    assert.equal(await form.getByRole('status').getByText('Something failed').count(), 1);
    await page.keyboard.press('Escape');
    await page.locator('body > [role=status]').getByText('Something failed').waitFor();
    assert.equal(await form.count(), 0);
  });

  test('the N shortcut can be turned off, and stays off', async () => {
    await app.open(page, 'settings');
    await page.getByLabel(/Press N/).uncheck();
    await app.open(page);
    await page.keyboard.press('n');
    await page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
    assert.equal(await page.getByRole('dialog').count(), 0);
  });

  test('the chart\'s figures are available as text', async () => {
    await app.open(page, 'insights');
    await page.getByText('Show the figures as a table').click();
    assert.match(await page.getByRole('row', { name: /June 2026/ }).textContent(), /\$\d/);
  });

  test('nothing is cut off or scrolls sideways at 320px', async () => {
    const narrow = await app.newPage({ viewport: { width: 320, height: 700 } });
    for (const route of ['', 'subscriptions', 'calendar', 'insights', 'settings', 'settings/lists', 'settings/currencies',
      'settings/reminders', 'settings/integrations', 'settings/data', 'settings/account']) {
      await app.open(narrow, route);
      const spill = await narrow.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const out = [...document.querySelectorAll('main *')]
          .filter((e) => !e.closest('svg, .settings-nav') && !e.matches('.sr-only') && e.getBoundingClientRect().right > width + 0.5)
          .map((e) => `${e.tagName}.${e.className} "${e.textContent.slice(0, 30)}"`);
        return document.documentElement.scrollWidth > width ? [`page is ${document.documentElement.scrollWidth}px wide`, ...out] : out;
      });
      assert.deepEqual(spill, [], `${route || 'overview'} at 320px`);
    }
  });

  // axe doesn't check the contrast of anything but text (1.4.11 asks for 3:1).
  test('focus rings and field borders stand out in both themes', async () => {
    for (const theme of ['light', 'dark']) {
      const themed = await app.newPage({ theme });
      await app.open(themed);
      const low = await themed.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('i'));
        const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
        // Paint `over` on `under`, so see-through colors count as what's really seen.
        const seen = (...vars) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const v of vars) { probe.style.color = `var(${v})`; ctx.fillStyle = getComputedStyle(probe).color; ctx.fillRect(0, 0, 1, 1); }
          const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const out = [];
        for (const line of ['--focus', '--control-line']) {
          for (const under of ['--card', '--bg']) {
            const [hi, lo] = [seen(under, line), seen(under)].sort((a, b) => b - a);
            const ratio = (hi + 0.05) / (lo + 0.05);
            if (ratio < 3) out.push(`${line} on ${under}: ${ratio.toFixed(2)}:1`);
          }
        }
        return out;
      });
      assert.deepEqual(low, [], `${theme} theme`);
    }
  });
});

test('"Turn on notifications" can be used again after an error', async () => {
  const app = await launch();
  try {
    const page = await app.newPage();
    await page.addInitScript(() => {
      window.Notification = class { static permission = 'default'; static async requestPermission() { return 'denied'; } };
    });
    await page.goto(app.server.base);
    await page.getByLabel('Username').fill('alex');
    await page.getByLabel('Password').fill('password123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Nothing tracked yet').waitFor();
    await app.open(page, 'settings/reminders');
    const button = page.getByRole('button', { name: 'Turn on notifications' });
    await button.focus();
    await page.keyboard.press('Enter');
    await page.getByText(/Notifications are blocked/).waitFor();
    await assertFocused(button, 'focus should return to the button');
    assert.equal(await button.isDisabled(), false);
  } finally {
    await app.close();
  }
});
