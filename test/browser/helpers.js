import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { startServer } from '../helpers.js';

const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export const DESKTOP = { width: 1280, height: 900 };
export const PHONE = { width: 390, height: 844 };

/** A server and a browser. `demo` gives a signed-in account full of sample data. */
export async function launch({ demo = false } = {}) {
  const server = await startServer({ demo });
  const browser = await chromium.launch();
  let signedIn;

  const newPage = async ({ theme = 'light', viewport = DESKTOP, signIn = demo, serviceWorkers = 'block' } = {}) => {
    if (signIn) signedIn ??= await demoSession(browser, server.base);
    const context = await browser.newContext({
      viewport, colorScheme: theme, reducedMotion: 'reduce', locale: 'en-US', serviceWorkers,
      bypassCSP: true, // lets axe be injected
      storageState: signIn ? signedIn : undefined,
    });
    context.setDefaultTimeout(10_000);
    return context.newPage();
  };

  return {
    server,
    newPage,
    /** Load a screen from scratch and wait until it's drawn. */
    async open(page, route = '') {
      await page.goto('about:blank');
      await page.goto(`${server.base}/#/${route}`);
      await page.locator('main h1').waitFor();
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

async function demoSession(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base);
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await page.locator('.strip').waitFor();
  const state = await context.storageState();
  await context.close();
  return state;
}

// axe can't measure text over a gradient and skips it. The dark theme's cards are gradients under
// light text, so scan them in their lightest color, where contrast is at its lowest.
const FLAT = `
  body, select { background-image: none !important; }
  :root[data-theme="dark"] :is(.card, .strip, .list-cards .row, .auth-card) { background: #191A27 !important; }`;

/** Fail with a readable list if axe finds a WCAG 2.2 A or AA problem on the page as it is now. */
export async function assertAccessible(page, screen) {
  if (!await page.evaluate(() => 'axe' in window)) {
    await page.addStyleTag({ content: FLAT });
    await page.evaluate(axeSource);
  }
  const violations = await page.evaluate(async (tags) => (await window.axe.run(document, {
    runOnly: tags,
    // Not tagged as WCAG by axe, but an unnamed dialog fails 4.1.2.
    rules: { 'aria-dialog-name': { enabled: true } },
  })).violations, WCAG);
  const report = violations.flatMap((v) => v.nodes.map((n) => `  ${v.id}: ${n.target.join(' ')}\n    ${n.failureSummary.replace(/\n\s*/g, '\n      ')}`));
  assert.equal(report.length, 0, `${screen}: ${report.length} accessibility problem(s)\n${report.join('\n')}`);
}
