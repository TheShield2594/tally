import { h, money, moneyShort, avatar, emptyState } from '../ui.js';
import { api } from '../api.js';
import { openDetail } from '../subscription.js';
import { pageHead } from './overview.js';

export async function insights(ctx) {
  const d = await api.get('/api/stats');
  const cur = d.currency;
  if (!d.monthly_total && !d.lifetime_paid && !d.savings?.this_year && !d.months.some((m) => m.projected || m.paid)) {
    return h('div', { class: 'page' }, pageHead('Insights'), h('section', { class: 'card' }, emptyState('No numbers yet', 'Insights fill in once you add subscriptions.')));
  }
  const next12 = d.months.slice(11).reduce((a, m) => a + m.projected, 0);
  const past12 = d.months.slice(0, 11).reduce((a, m) => a + m.paid, 0) + d.months[11].paid;

  return h('div', { class: 'page' },
    pageHead('Insights', 'Where the money goes, and where it’s heading'),
    h('section', { class: 'strip' },
      stat('Per month', money(d.monthly_total, cur)),
      stat('Next 12 months', moneyShort(next12, cur), 'projected from renewals'),
      stat('Last 12 months', moneyShort(past12, cur), 'logged payments'),
      stat('Saved this year', money(d.savings.this_year, cur), `${d.savings.subscriptions} cancelled`, 'saved')),
    h('section', { class: 'card' },
      h('header', { class: 'card-head' }, h('div', h('h2', 'Spending by month'), h('p', { class: 'muted small' }, 'Logged payments before this month, expected renewals from now on')),
        h('div', { class: 'legend' }, h('span', { class: 'key key-paid' }), 'Paid', h('span', { class: 'key key-proj' }), 'Expected')),
      monthChart(d.months, cur)),
    h('div', { class: 'two-col' },
      breakdown('By category', d.by_category, cur, 'No category'),
      h('section', { class: 'card' },
        h('header', { class: 'card-head' }, h('h2', 'Most expensive')),
        h('ul', { class: 'list' }, d.top.map((s) => h('li', null, h('button', { type: 'button', class: 'row', onclick: () => openDetail(ctx, s.id) },
          avatar(s), h('span', { class: 'row-main' }, h('span', { class: 'row-name' }, s.name)),
          h('span', { class: 'row-amount' }, h('strong', money(s.current_price, s.currency))))))))),
    h('div', { class: 'two-col' },
      breakdown('By person', d.by_member, cur, 'Me'),
      breakdown('By payment method', d.by_payment_method, cur, 'Not set')));
}

function stat(label, value, sub, cls) {
  return h('div', { class: 'strip-cell' }, h('span', { class: 'eyebrow' }, label), h('strong', { class: ['strip-value', cls] }, value), sub && h('span', { class: 'muted small' }, sub));
}

/** Horizontal bars: one hue, length carries the value, labels carry the identity. */
function breakdown(title, rows, cur, noneLabel) {
  const total = rows.reduce((a, r) => a + r.monthly, 0) || 1;
  const max = Math.max(...rows.map((r) => r.monthly), 1);
  return h('section', { class: 'card' },
    h('header', { class: 'card-head' }, h('h2', title), h('span', { class: 'muted small' }, 'per month')),
    rows.length ? h('ul', { class: 'bars' }, rows.map((r) => {
      const fill = h('span', { class: 'bar-fill' });
      fill.style.width = `${(r.monthly / max) * 100}%`;
      return h('li', { class: 'bar-row', title: `${r.name || noneLabel}: ${money(r.monthly, cur)} a month, ${r.count} subscription${r.count === 1 ? '' : 's'}` },
        h('span', { class: 'bar-label' }, r.name || noneLabel),
        h('span', { class: 'bar-track' }, fill),
        h('span', { class: 'bar-value' }, money(r.monthly, cur), h('small', `${Math.round((r.monthly / total) * 100)}%`)));
    })) : h('p', { class: 'card-empty' }, 'Nothing yet.'));
}

function monthChart(months, cur) {
  const W = 760, H = 220, padL = 52, padB = 26, padT = 10;
  const vals = months.map((m) => m.paid + m.projected);
  const max = niceMax(Math.max(...vals, 1));
  const bw = (W - padL) / months.length;
  const y = (v) => padT + (H - padT - padB) * (1 - v / max);
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Monthly spending, past and projected. The figures are in the table that follows.' },
    h('defs', h('pattern', { id: 'hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      h('rect', { width: 6, height: 6, class: 'hatch-bg' }), h('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'hatch-line' }))));
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    svg.append(h('line', { x1: padL, x2: W, y1: y(v), y2: y(v), class: 'grid' }),
      h('text', { x: padL - 8, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' }, moneyShort(v, cur).replace(/\.00$/, '')));
  }
  months.forEach((m, i) => {
    const x = padL + i * bw + bw * 0.18;
    const w = bw * 0.64;
    const proj = i >= 11 ? m.projected : 0;
    const g = h('g', { class: 'bar-g' },
      h('title', `${label(m.month, true)}: ${[m.paid && `${money(m.paid, cur)} paid`, proj && `${money(proj, cur)} expected`].filter(Boolean).join(', ') || 'nothing'}`),
      h('rect', { x: padL + i * bw, y: padT, width: bw, height: H - padT - padB, class: 'hit' }));
    const base = H - padB;
    if (m.paid > 0) {
      const hp = Math.max(2, base - y(m.paid));
      g.append(h('path', { d: roundTop(x, base - hp, w, hp, proj > 0 ? 0 : Math.min(4, w / 2, hp)), class: 'bar-paid' }));
    }
    if (proj > 0) {
      const bottom = m.paid > 0 ? y(m.paid) - 2 : base; // 2px gap between stacked parts
      const hj = Math.max(2, bottom - y(m.paid + proj));
      g.append(h('path', { d: roundTop(x, bottom - hj, w, hj, Math.min(4, w / 2, hj)), class: 'bar-proj' }));
    }
    if (i % 2 === 1 || months.length <= 12) g.append(h('text', { x: x + w / 2, y: H - 8, class: ['axis', i === 11 && 'axis-now'].filter(Boolean).join(' '), 'text-anchor': 'middle' }, label(m.month)));
    svg.append(g);
  });
  svg.append(h('line', { x1: padL, x2: W, y1: H - padB, y2: H - padB, class: 'baseline' }));
  return h('div', { class: 'chart-wrap' }, svg, monthTable(months, cur));
}

/** The chart's numbers as text, for anyone who can't see it or can't hover over the bars. */
function monthTable(months, cur) {
  return h('details', { class: 'chart-data' }, h('summary', 'Show the figures as a table'),
    h('div', { class: 'table-scroll', tabindex: 0, role: 'region', 'aria-label': 'Spending by month, figures' }, h('table', { class: 'table' },
      h('thead', h('tr', ['Month', 'Paid', 'Expected'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', months.map((m, i) => h('tr',
        h('th', { scope: 'row' }, label(m.month, true)),
        h('td', m.paid ? money(m.paid, cur) : '–'),
        h('td', i >= 11 && m.projected ? money(m.projected, cur) : '–')))))));
}

function roundTop(x, y, w, hgt, r) {
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

function label(month, long) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, long ? { month: 'long', year: 'numeric' } : { month: 'short' });
}
