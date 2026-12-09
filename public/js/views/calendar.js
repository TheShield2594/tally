import { h, icon, avatar, money, parseDate, mount } from '../ui.js';
import { api } from '../api.js';
import { openDetail } from '../subscription.js';
import { pageHead } from './overview.js';

let current = null;

function shift(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export async function calendar(ctx) {
  current ??= window.tally.today.slice(0, 7);
  const wrap = h('div', { class: 'page' });

  const load = async () => {
    const data = await api.get(`/api/calendar?month=${current}`);
    const title = parseDate(`${current}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const byDay = new Map();
    for (const e of data.events) (byDay.get(e.date) || byDay.set(e.date, []).get(e.date)).push(e);

    const first = parseDate(`${current}-01`);
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const weekStart = 1; // Monday
    const lead = (first.getDay() - weekStart + 7) % 7;
    const weekdays = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' }));

    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'cal-cell cal-pad', 'aria-hidden': 'true' }));
    for (let d = 1; d <= days; d++) {
      const date = `${current}-${String(d).padStart(2, '0')}`;
      const evs = byDay.get(date) || [];
      cells.push(h('div', { class: ['cal-cell', date === data.today && 'is-today', date < data.today && 'is-past'] },
        h('span', { class: 'cal-day' }, d),
        evs.map((e) => h('button', { type: 'button', class: ['cal-ev', `ev-${e.state}`, `tint-${e.color}`], title: `${e.name} · ${money(e.price, e.currency)}`, onclick: () => openDetail(ctx, e.subscription_id) },
          h('span', { class: 'cal-ev-name' }, e.name), h('span', { class: 'cal-ev-amt' }, money(e.price, e.currency))))));
    }

    const agenda = data.events.length
      ? h('ul', { class: 'list' }, data.events.map((e) => h('li', null, h('button', { type: 'button', class: 'row', onclick: () => openDetail(ctx, e.subscription_id) },
        avatar(e),
        h('span', { class: 'row-main' }, h('span', { class: 'row-name' }, e.name),
          h('span', { class: 'row-meta' }, `${parseDate(e.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })} · ${e.state === 'paid' ? 'paid' : e.state === 'overdue' ? 'overdue' : 'due'}`)),
        h('span', { class: 'row-amount' }, h('strong', money(e.price, e.currency)))))))
      : h('p', { class: 'card-empty' }, 'No payments this month.');

    mount(wrap,
      pageHead('Calendar', `${money(data.total, data.currency)} across ${data.events.length} payment${data.events.length === 1 ? '' : 's'}`,
        h('div', { class: 'month-nav' },
          h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => { current = shift(current, -1); load(); } }, icon('left')),
          h('span', { class: 'month-title' }, title),
          h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => { current = shift(current, 1); load(); } }, icon('right')),
          current !== data.today.slice(0, 7) ? h('button', { class: 'btn btn-small btn-ghost', onclick: () => { current = data.today.slice(0, 7); load(); } }, 'Today') : null)),
      h('section', { class: 'card cal-card' },
        h('div', { class: 'cal-grid cal-head' }, weekdays.map((w) => h('div', w))),
        h('div', { class: 'cal-grid' }, cells)),
      h('section', { class: 'card cal-agenda' }, h('header', { class: 'card-head' }, h('h2', 'This month')), agenda),
      h('p', { class: 'muted small' }, 'Want these in your own calendar app? Turn on the calendar feed in ', h('a', { href: '#/settings/integrations' }, 'Settings → Integrations'), '.'));
  };
  await load();
  return wrap;
}
