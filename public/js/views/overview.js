import { h, icon, avatar, money, moneyShort, fmtDate, relDays, perUnit, badge, emptyState, toast, enable } from '../ui.js';
import { api } from '../api.js';
import { openForm, openDetail } from '../subscription.js';

export async function overview(ctx) {
  const d = await api.get('/api/dashboard');
  const cur = d.currency;

  if (!d.counts.active && !d.counts.paused && !d.counts.cancelled) {
    return h('div', { class: 'page' },
      pageHead('Overview'),
      h('section', { class: 'card' }, emptyState('Nothing tracked yet', 'Add your first subscription and Tally will work out what you spend each month, what’s due next and what you’ve saved.',
        h('div', { class: 'empty-actions' },
          h('button', { class: 'btn btn-primary', disabled: ctx.offline, onclick: async () => { if (await openForm(ctx)) ctx.refresh(); } }, icon('plus', 18), 'Add subscription'),
          h('a', { class: 'btn btn-ghost', href: '#/settings/data' }, 'Import from Wallos or a file')))));
  }

  const cells = [
    stripCell('Per month', moneyShort(d.monthly_total, cur), `${d.counts.active} active${d.counts.paused ? `, ${d.counts.paused} paused` : ''}${ctx.user.show_my_share && d.my_monthly_total !== d.monthly_total ? ` · my share ${money(d.my_monthly_total, cur)}` : ''}`, 'blue'),
    stripCell('Per year', moneyShort(d.yearly_total, cur), 'at today’s prices', 'lavender'),
    stripCell('Left this month', moneyShort(d.month.remaining, cur), `${moneyShort(d.month.paid, cur)} paid so far`, 'mint'),
    d.budget
      ? h('div', { class: 'strip-cell strip-gauge' }, h('span', { class: 'eyebrow' }, h('i', { class: 'dot tint-peach' }), 'Budget used'),
        gauge(d.budget.used), h('span', { class: 'muted small' }, d.budget.left >= 0 ? `${money(d.budget.left, cur)} left of ${money(d.budget.amount, cur)}` : `${money(-d.budget.left, cur)} over ${money(d.budget.amount, cur)}`))
      : stripCell('Budget', '—', h('a', { href: '#/settings' }, 'Set a monthly budget'), 'peach'),
  ];

  const attention = [
    ...d.overdue.map((s) => attnRow(ctx, s, badge(`${-s.days_until} days overdue`, 'overdue'), `was due ${fmtDate(s.next_payment)}`,
      h('button', { type: 'button', class: 'btn btn-small', disabled: ctx.offline, 'aria-label': `Mark as paid: ${s.name}`, onclick: async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true; // one payment per click, even on a double click
        try {
          await api.post(`/api/subscriptions/${s.id}/pay`);
          toast(`${s.name} marked as paid`);
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
          enable(btn);
        }
      } }, 'Mark as paid'))),
    ...d.price_ups.map((s) => attnRow(ctx, s, badge('Price went up', 'overdue', 'up'),
      `${money(s.last_price_change.old_price, s.currency)} → ${money(s.last_price_change.new_price, s.currency)} on ${fmtDate(s.last_price_change.changed_on)}`)),
    ...d.trials.map((s) => attnRow(ctx, s, badge(s.trial_days === 0 ? 'Trial ends today' : `Trial ends ${relDays(s.trial_days)}`, 'info'), `then ${money(s.price, s.currency)}${perUnit(s.interval_unit, s.interval_count)}`)),
    ...d.cancelling.map((s) => attnRow(ctx, s, badge(`Ends ${fmtDate(s.cancel_at)}`, 'neutral'), 'cancellation planned')),
  ];

  return h('div', { class: 'page' },
    pageHead('Overview', fmtDate(d.today, { weekday: 'long', month: 'long', day: 'numeric' })),
    d.savings.this_year > 0
      ? h('div', { class: 'banner banner-saved' }, icon('sparkle', 18),
        h('span', `You’ve saved ${money(d.savings.this_year, cur)} this year by cancelling ${d.savings.subscriptions} subscription${d.savings.subscriptions === 1 ? '' : 's'}.`))
      : null,
    h('section', { class: 'strip' }, cells),
    h('div', { class: 'two-col' },
      h('section', { class: 'card' },
        h('header', { class: 'card-head' }, h('h2', 'Coming up'), h('a', { href: '#/calendar', class: 'link' }, 'Calendar')),
        d.upcoming.length
          ? h('ul', { class: 'list' }, d.upcoming.map((p) => h('li', null, h('button', { type: 'button', class: 'row', dataset: { focus: `up-${p.subscription_id}` }, onclick: () => openDetail(ctx, p.subscription_id) },
            avatar(p),
            h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, h('span', { class: 'row-name' }, p.name),
                badgeFor(p.date, d.today)),
              h('span', { class: 'row-meta' }, fmtDate(p.date, { weekday: 'short', month: 'short', day: 'numeric' }))),
            h('span', { class: 'row-amount' }, h('strong', money(p.price, p.currency)))))))
          : h('p', { class: 'card-empty' }, 'Nothing due in the next 30 days.')),
      h('div', { class: 'stack' },
        attention.length ? h('section', { class: 'card' }, h('header', { class: 'card-head' }, h('h2', 'Needs a look')), h('ul', { class: 'list' }, attention)) : null,
        h('section', { class: 'card' },
          h('header', { class: 'card-head' }, h('h2', 'Savings')),
          h('dl', { class: 'kvs kvs-card' },
            h('div', { class: 'kv' }, h('dt', 'Cancelled subscriptions'), h('dd', String(d.counts.cancelled))),
            h('div', { class: 'kv' }, h('dt', 'Saved this year'), h('dd', { class: 'saved' }, money(d.savings.this_year, cur))),
            h('div', { class: 'kv' }, h('dt', 'Saved per month going forward'), h('dd', money(d.savings.monthly, cur))))))));
}

function badgeFor(date, today) {
  const days = Math.round((new Date(date) - new Date(today)) / 86400000);
  if (days <= 7) return badge(days === 0 ? 'Today' : `Renews ${relDays(days)}`, 'renewing');
  return null;
}

export function pageHead(title, sub, ...actions) {
  return h('header', { class: 'page-head' }, h('div', h('h1', title), sub && h('p', { class: 'muted' }, sub)), actions.length ? h('div', { class: 'page-actions' }, actions) : null);
}

function stripCell(label, value, sub, tint) {
  return h('div', { class: 'strip-cell' }, h('span', { class: 'eyebrow' }, h('i', { class: ['dot', `tint-${tint}`] }), label), h('strong', { class: 'strip-value' }, value), sub && h('span', { class: 'muted small' }, sub));
}

/** Half-circle gauge for budget use. Turns to the warning color past 100%. */
function gauge(used) {
  const pct = Math.max(0, Math.min(1, used));
  const r = 52, cx = 64, cy = 62, len = Math.PI * r;
  const arc = `M${cx - r},${cy} A${r},${r} 0 0 1 ${cx + r},${cy}`;
  const fill = h('path', { d: arc, class: ['gauge-fill', used > 1 && 'over', used > 0.85 && used <= 1 && 'warn'].filter(Boolean).join(' '), 'stroke-dasharray': `${len * pct} ${len}` });
  return h('div', { class: 'gauge', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(used * 100), 'aria-label': 'Budget used' },
    h('svg', { viewBox: '0 0 128 70', width: 128, height: 70, 'aria-hidden': 'true' }, h('path', { d: arc, class: 'gauge-track' }), fill),
    h('strong', { class: 'gauge-value' }, `${Math.round(used * 100)}%`));
}

function attnRow(ctx, s, b, text, action) {
  // The action sits beside the row's button, not inside it, so each works on its own from the keyboard.
  return h('li', { class: action && 'row-split' }, h('button', { type: 'button', class: 'row', dataset: { focus: `attn-${s.id}` }, onclick: () => openDetail(ctx, s.id) },
    avatar(s),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, h('span', { class: 'row-name' }, s.name), b), h('span', { class: 'row-meta' }, text)),
    action ? null : h('span', { class: 'row-amount' }, h('strong', money(s.current_price, s.currency)))), action);
}
