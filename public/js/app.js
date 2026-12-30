import { h, icon, logo, mount, spinner, toast, focusKey, restoreFocus, enable } from './ui.js';
import { api, check, connection, setMe } from './api.js';
import { canSave, forget } from './offline.js';
import { shortcutsOn } from './shortcuts.js';
import { openForm } from './subscription.js';
import { authScreen } from './views/auth.js';
import { overview } from './views/overview.js';
import { subscriptions } from './views/subscriptions.js';
import { calendar } from './views/calendar.js';
import { insights } from './views/insights.js';
import { settings } from './views/settings.js';

const NAV = [
  ['overview', 'Overview', 'home', '#/'],
  ['subscriptions', 'Subscriptions', 'list', '#/subscriptions'],
  ['calendar', 'Calendar', 'calendar', '#/calendar'],
  ['insights', 'Insights', 'chart', '#/insights'],
];
const VIEWS = { overview, subscriptions, calendar, insights, settings };

const app = document.getElementById('app');
const media = matchMedia('(prefers-color-scheme: dark)');
window.tally = { today: new Date().toISOString().slice(0, 10), applyTheme };

function applyTheme(pref) {
  const dark = pref === 'dark' || (pref !== 'light' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  try { localStorage.setItem('tally-theme', pref || 'system'); } catch {}
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0d0e14' : '#e6e9f0');
}
media.addEventListener('change', () => applyTheme(ctx.user?.theme));

const ctx = {
  user: null,
  get offline() { return connection.offline; },
  lists: { categories: [], paymentMethods: [], members: [], currencies: [] },
  async reloadLists() {
    const [c, p, m, cur] = await Promise.all([api.get('/api/categories'), api.get('/api/payment-methods'), api.get('/api/members'), api.get('/api/currencies')]);
    ctx.lists = { categories: c.items, paymentMethods: p.items, members: m.items, currencies: cur.items };
  },
  setUser(u) {
    ctx.user = u;
    applyTheme(u.theme);
    render({ keepScroll: true });
    saveSoon();
  },
  refresh: () => { render({ keepScroll: true }); saveSoon(); },
  async signOut() {
    try {
      await api.post('/api/auth/logout');
    } catch (err) {
      // Still signed in on the server: say so rather than appearing to sign out.
      if (err.status !== 401) { toast(`Couldn’t sign out: ${err.message}`, 'error'); return; }
    }
    await forget();
    location.hash = '#/';
    boot();
  },
};

let shell;
let content;
let notice;
let renderSeq = 0;

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const name = parts[0] && VIEWS[parts[0]] ? parts[0] : 'overview';
  return { name, arg: parts[1] };
}

function buildShell() {
  const add = async () => { if (await openForm(ctx)) ctx.refresh(); };
  notice = h('div', { class: 'offline-slot', role: 'status' });
  content = h('main', { id: 'main', class: 'content', tabindex: -1 });
  shell = h('div', { class: 'shell' },
    h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); content.focus(); } }, 'Skip to content'),
    h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/', 'aria-label': 'Tally home' }, logo(30), h('span', { class: 'wordmark' }, 'Tally')),
      h('nav', { class: 'tabs', 'aria-label': 'Main' }, NAV.map(([key, label, ic, href]) => h('a', { href, 'aria-label': label, dataset: { key } }, icon(ic, 18), h('span', label)))),
      h('div', { class: 'topbar-end' },
        ctx.user?.demo ? h('span', { class: 'demo-pill', title: 'Sample data. It resets every hour.' }, 'Demo') : null,
        h('button', { class: 'btn btn-primary hide-sm', disabled: ctx.offline, dataset: { add: '' }, onclick: add }, icon('plus', 18), 'Add subscription'),
        h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings', dataset: { key: 'settings' } }, icon('settings')))),
    notice,
    content,
    h('nav', { class: 'bottombar', 'aria-label': 'Main' },
      NAV.slice(0, 2).map(navItem),
      h('button', { class: 'fab', disabled: ctx.offline, dataset: { add: '' }, 'aria-label': 'Add subscription', onclick: add }, icon('plus', 24)),
      NAV.slice(2).map(navItem)));
  mount(app, shell);
}

/** Say when the screen shows saved data, and from when. */
function showConnection() {
  shell.querySelectorAll('[data-add]').forEach((b) => { b.disabled = ctx.offline; });
  if (!ctx.offline) { if (notice.firstChild) mount(notice); return; }
  const at = connection.since && new Date(connection.since);
  const sameDay = at && at.toDateString() === new Date().toDateString();
  const when = at && at.toLocaleString(undefined, { ...(sameDay ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
  const text = `Offline${when ? `, last updated ${when}` : ''}. Adding and editing need a connection.`;
  if (notice.textContent.startsWith(text)) return; // don't announce the same thing again
  mount(notice, h('div', { class: 'banner banner-offline' }, h('span', { class: 'grow' }, text),
    h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      if (!await check()) { toast('Still can’t reach Tally', 'error'); enable(btn); }
    } }, 'Retry')));
}

const needsConnection = () => h('div', { class: 'page' }, h('header', { class: 'page-head' }, h('h1', 'Settings')),
  h('section', { class: 'card card-pad' }, h('h2', 'Settings need a connection'), h('p', { class: 'muted' }, 'You can open them again once Tally can be reached.')));

let saveTimer;
/** Fetch the main screens in the background so they're there when the server can't be reached. */
function saveSoon() {
  clearTimeout(saveTimer);
  if (!canSave) return;
  saveTimer = setTimeout(async () => {
    const [y, m] = window.tally.today.split('-').map(Number);
    const month = (n) => new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    for (const url of ['/api/me', '/api/dashboard', '/api/subscriptions', '/api/stats', `/api/calendar?month=${month(0)}`, `/api/calendar?month=${month(1)}`]) {
      if (!ctx.user || ctx.offline) return;
      try { await api.get(url); } catch { return; }
    }
  }, 2000);
}

function navItem([key, label, ic, href]) {
  return h('a', { href, dataset: { key } }, icon(ic, 22), h('span', label));
}

async function render({ keepScroll = false } = {}) {
  if (!ctx.user) return;
  if (!shell || !shell.isConnected) buildShell();
  const { name, arg } = route();
  shell.querySelectorAll('[data-key]').forEach((a) => (a.dataset.key === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  document.title = `${name === 'overview' ? 'Overview' : name[0].toUpperCase() + name.slice(1)} · Tally`;
  const seq = ++renderSeq;
  const y = scrollY;
  const key = focusKey(content);
  if (!keepScroll) mount(content, spinner());
  connection.since = null; // each screen finds out how old its own data is
  try {
    const el = name === 'settings' && ctx.offline ? needsConnection() : await VIEWS[name](ctx, arg);
    if (seq !== renderSeq) return;
    showConnection();
    mount(content, el);
    if (!keepScroll && document.activeElement === content) restoreFocus(content, key);
    if (keepScroll) scrollTo(0, y); else scrollTo(0, 0);
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err.status === 401) return;
    showConnection();
    mount(content, h('div', { class: 'page' }, h('section', { class: 'card card-pad' }, h('h2', 'Couldn’t load this page'), h('p', { class: 'muted' }, err.message),
      h('button', { class: 'btn btn-ghost', onclick: () => render() }, 'Try again'))));
  }
}

/** Start the app. `signedIn` is who just signed in, so nobody else's saved data can stand in for theirs. */
async function boot(signedIn = null) {
  shell = null;
  setMe(signedIn);
  clearTimeout(saveTimer);
  mount(app, h('div', { class: 'boot' }, logo(48)));
  try {
    const { user, today } = await api.get('/api/me');
    window.tally.today = today;
    ctx.user = user;
    setMe(user);
    applyTheme(user.theme);
    await ctx.reloadLists();
    render();
    saveSoon();
  } catch (err) {
    if (err.status !== 401) {
      mount(app, h('div', { class: 'boot' }, h('p', err.message), h('button', { class: 'btn btn-ghost', onclick: () => boot(signedIn) }, 'Retry')));
      return;
    }
    ctx.user = null;
    let saved = 'system';
    try { saved = localStorage.getItem('tally-theme') || 'system'; } catch {}
    applyTheme(saved);
    let status;
    try {
      status = await api.get('/api/auth/status');
    } catch (e) {
      mount(app, h('div', { class: 'boot' }, h('p', e.message), h('button', { class: 'btn btn-ghost', onclick: () => boot() }, 'Retry')));
      return;
    }
    mount(app, authScreen(status, async (user) => { await forget(); boot(user); }));
  }
}

window.addEventListener('hashchange', () => render());
window.addEventListener('tally:signed-out', () => { if (ctx.user) { toast('Signed out', 'error'); ctx.user = null; boot(); } });
window.addEventListener('tally:other-user', () => { if (ctx.user) { ctx.user = null; boot(); } });
window.addEventListener('tally:connection', async () => {
  if (!ctx.user) return;
  if (!ctx.offline) {
    // The saved copy may be from another day, and other people may have changed the lists.
    try {
      const { user, today } = await api.get('/api/me');
      window.tally.today = today;
      ctx.user = user;
      await ctx.reloadLists();
    } catch { return; } // gone again, or signed out: those have their own events
    if (!ctx.user) return;
    saveSoon();
  }
  render({ keepScroll: true });
});
const recheck = () => { if (ctx.user && ctx.offline && document.visibilityState === 'visible') check(); };
window.addEventListener('online', recheck);
document.addEventListener('visibilitychange', recheck);
setInterval(recheck, 30_000);
document.addEventListener('keydown', (e) => {
  if (e.key === 'n' && shortcutsOn() && ctx.user && !e.metaKey && !e.ctrlKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    openForm(ctx).then((s) => s && ctx.refresh());
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
