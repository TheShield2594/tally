import { h, icon, avatar, money, parseDate, mount, toast, announce } from '../ui.js';
import { api } from '../api.js';
import { openDetail } from '../subscription.js';
import { pageHead } from './overview.js';

let current = null;

const longDate = (date) => parseDate(date).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

function shift(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export async function calendar(ctx) {
  current ??= window.tally.today.slice(0, 7);
  const wrap = h('div', { class: 'page' });

  let latest = 0;
  // Resolves to the month's name once drawn, or null if a newer request took over.
  const load = async () => {
    // Only the newest request may draw, so quick clicks can't mix two months.
    const ticket = ++latest;
    const month = current;
    const data = await api.get(`/api/calendar?month=${month}`);
    if (ticket !== latest) return null;
    const title = parseDate(`${month}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const byDay = new Map();
    for (const e of data.events) (byDay.get(e.date) || byDay.set(e.date, []).get(e.date)).push(e);

    const first = parseDate(`${month}-01`);
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const weekStart = 1; // Monday
    const lead = (first.getDay() - weekStart + 7) % 7;
    const weekdays = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' }));

    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'cal-cell cal-pad', 'aria-hidden': 'true' }));
    for (let d = 1; d <= days; d++) {
      const date = `${month}-${String(d).padStart(2, '0')}`;
      const evs = byDay.get(date) || [];
      cells.push(h('div', { class: ['cal-cell', date === data.today && 'is-today', date < data.today && 'is-past'] },
        h('span', { class: 'cal-day' }, d, date === data.today ? h('span', { class: 'sr-only' }, ', today') : null),
        evs.map((e) => h('button', { type: 'button', class: ['cal-ev', `ev-${e.state}`, `tint-${e.color}`], onclick: () => openDetail(ctx, e.subscription_id) },
          h('span', { class: 'cal-ev-name' }, e.name), ' ',
          h('span', { class: 'cal-ev-amt' }, e.state === 'paid' ? icon('check', 11) : null, money(e.price, e.currency)),
          e.state === 'overdue' ? h('span', { class: 'cal-ev-state' }, ' Overdue') : null,
          h('span', { class: 'sr-only' }, `${e.state === 'paid' ? ', paid' : e.state === 'overdue' ? '' : ', due'}, ${longDate(date)}`)))));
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
          h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => go(shift(month, -1)) }, icon('left')),
          h('span', { class: 'month-title' }, title),
          h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => go(shift(month, 1)) }, icon('right')),
          month !== data.today.slice(0, 7) ? h('button', { class: 'btn btn-small btn-ghost', onclick: () => go(data.today.slice(0, 7)) }, 'Today') : null)),
      h('section', { class: 'card cal-card' },
        h('div', { class: 'cal-grid cal-head' }, weekdays.map((w) => h('div', w))),
        h('div', { class: 'cal-grid' }, cells)),
      h('section', { class: 'card cal-agenda' }, h('header', { class: 'card-head' }, h('h2', 'This month')), agenda),
      h('p', { class: 'muted small' }, 'Want these in your own calendar app? Turn on the calendar feed in ', h('a', { href: '#/settings/integrations' }, 'Settings → Integrations'), '.'));
    return title;
  };
  // Move to another month; if it can't load, stay on the one that's shown.
  const go = async (month) => {
    const shown = current;
    current = month;
    try {
      const drawn = await load();
      if (drawn && wrap.isConnected) announce(drawn);
    } catch (err) {
      if (current === month) current = shown;
      toast(`Couldn’t load that month: ${err.message}`, 'error');
    }
  };
  await load();
  return wrap;
}
