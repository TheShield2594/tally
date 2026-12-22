import { h, icon, logo, mount, spinner, toast, focusKey, restoreFocus } from './ui.js';
import { api } from './api.js';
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
  lists: { categories: [], paymentMethods: [], members: [], currencies: [] },
  async reloadLists() {
    const [c, p, m, cur] = await Promise.all([api.get('/api/categories'), api.get('/api/payment-methods'), api.get('/api/members'), api.get('/api/currencies')]);
    ctx.lists = { categories: c.items, paymentMethods: p.items, members: m.items, currencies: cur.items };
  },
  setUser(u) {
    ctx.user = u;
    applyTheme(u.theme);
    render({ keepScroll: true });
  },
  refresh: () => render({ keepScroll: true }),
  async signOut() {
    try {
      await api.post('/api/auth/logout');
    } catch (err) {
      // Still signed in on the server: say so rather than appearing to sign out.
      if (err.status !== 401) { toast(`Couldn’t sign out: ${err.message}`, 'error'); return; }
    }
    location.hash = '#/';
    boot();
  },
};

let shell;
let content;
let renderSeq = 0;

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const name = parts[0] && VIEWS[parts[0]] ? parts[0] : 'overview';
  return { name, arg: parts[1] };
}

function buildShell() {
  const add = async () => { if (await openForm(ctx)) ctx.refresh(); };
  content = h('main', { id: 'main', class: 'content', tabindex: -1 });
  shell = h('div', { class: 'shell' },
    h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); content.focus(); } }, 'Skip to content'),
    h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/', 'aria-label': 'Tally home' }, logo(30), h('span', { class: 'wordmark' }, 'Tally')),
      h('nav', { class: 'tabs', 'aria-label': 'Main' }, NAV.map(([key, label, ic, href]) => h('a', { href, 'aria-label': label, dataset: { key } }, icon(ic, 18), h('span', label)))),
      h('div', { class: 'topbar-end' },
        ctx.user?.demo ? h('span', { class: 'demo-pill', title: 'Sample data. It resets every hour.' }, 'Demo') : null,
        h('button', { class: 'btn btn-primary hide-sm', onclick: add }, icon('plus', 18), 'Add subscription'),
        h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings', dataset: { key: 'settings' } }, icon('settings')))),
    content,
    h('nav', { class: 'bottombar', 'aria-label': 'Main' },
      NAV.slice(0, 2).map(navItem),
      h('button', { class: 'fab', 'aria-label': 'Add subscription', onclick: add }, icon('plus', 24)),
      NAV.slice(2).map(navItem)));
  mount(app, shell);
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
  try {
    const el = await VIEWS[name](ctx, arg);
    if (seq !== renderSeq) return;
    mount(content, el);
    if (!keepScroll && document.activeElement === content) restoreFocus(content, key);
    if (keepScroll) scrollTo(0, y); else scrollTo(0, 0);
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err.status === 401) return;
    mount(content, h('div', { class: 'page' }, h('section', { class: 'card card-pad' }, h('h2', 'Couldn’t load this page'), h('p', { class: 'muted' }, err.message),
      h('button', { class: 'btn btn-ghost', onclick: () => render() }, 'Try again'))));
  }
}

async function boot() {
  shell = null;
  mount(app, h('div', { class: 'boot' }, logo(48)));
  try {
    const { user, today } = await api.get('/api/me');
    window.tally.today = today;
    ctx.user = user;
    applyTheme(user.theme);
    await ctx.reloadLists();
    render();
  } catch (err) {
    if (err.status !== 401) {
      mount(app, h('div', { class: 'boot' }, h('p', `Can’t reach the server: ${err.message}`), h('button', { class: 'btn btn-ghost', onclick: boot }, 'Retry')));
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
      mount(app, h('div', { class: 'boot' }, h('p', `Can’t reach the server: ${e.message}`), h('button', { class: 'btn btn-ghost', onclick: boot }, 'Retry')));
      return;
    }
    mount(app, authScreen(status, () => boot()));
  }
}

window.addEventListener('hashchange', () => render());
window.addEventListener('tally:signed-out', () => { if (ctx.user) { toast('Signed out', 'error'); ctx.user = null; boot(); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'n' && shortcutsOn() && ctx.user && !e.metaKey && !e.ctrlKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    openForm(ctx).then((s) => s && ctx.refresh());
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
