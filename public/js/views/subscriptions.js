import { h, icon, money, emptyState, select, mount } from '../ui.js';
import { api } from '../api.js';
import { openForm, subRow } from '../subscription.js';
import { pageHead } from './overview.js';

const state = { q: '', status: 'active', category: '', sort: 'next' };

export async function subscriptions(ctx) {
  const { subscriptions: all, currency } = await api.get('/api/subscriptions');
  const listEl = h('div');
  const totals = h('p', { class: 'muted', role: 'status' });

  const render = () => {
    const q = state.q.trim().toLowerCase();
    let rows = all.filter((s) =>
      (state.status === 'all' || s.status === state.status)
      && (!state.category || String(s.category_id ?? 'none') === state.category)
      && (!q || [s.name, s.notes, s.category_name, s.payment_method_name, s.member_name, ...s.shares.map((x) => x.name)].some((t) => t && t.toLowerCase().includes(q))));
    const sorters = {
      next: (a, b) => (a.next_payment || '9999').localeCompare(b.next_payment || '9999'),
      name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      price: (a, b) => b.monthly_cost - a.monthly_cost,
    };
    rows = rows.sort(sorters[state.sort]);
    const monthly = rows.filter((s) => s.status === 'active').reduce((a, s) => a + s.monthly_cost, 0);
    totals.textContent = `${rows.length} shown · ${money(monthly, currency)} a month`;

    if (!all.length) {
      mount(listEl, h('section', { class: 'card' }, emptyState('No subscriptions yet', 'Add one to get started.', addBtn(ctx))));
      return;
    }
    if (!rows.length) {
      mount(listEl, h('section', { class: 'card' }, h('p', { class: 'card-empty' }, 'Nothing matches these filters.')));
      return;
    }
    // Group by category when sorting by name or price would lose that context? Keep one list.
    mount(listEl, h('ul', { class: 'list list-cards' }, rows.map((s) => subRow(ctx, s))));
  };

  const cats = [['', 'All categories'], ...ctx.lists.categories.map((c) => [String(c.id), c.name]), ['none', 'No category']];
  const seg = (value, label) => h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': String(state.status === value), onclick: (e) => {
    state.status = value;
    e.currentTarget.parentElement.querySelectorAll('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
    render();
  } }, label);

  const toolbar = h('div', { class: 'toolbar' },
    h('label', { class: 'search' }, icon('search', 18),
      h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search subscriptions', value: state.q, oninput: (e) => { state.q = e.target.value; render(); } })),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Status' }, seg('active', 'Active'), seg('paused', 'Paused'), seg('cancelled', 'Cancelled'), seg('all', 'All')),
    select('category', cats, state.category, { 'aria-label': 'Category', onchange: (e) => { state.category = e.target.value; render(); } }),
    select('sort', [['next', 'Next payment'], ['name', 'Name'], ['price', 'Monthly cost']], state.sort, { 'aria-label': 'Sort by', onchange: (e) => { state.sort = e.target.value; render(); } }));

  render();
  return h('div', { class: 'page' }, pageHead('Subscriptions'), toolbar, totals, listEl);
}

function addBtn(ctx) {
  return h('button', { class: 'btn btn-primary', disabled: ctx.offline, onclick: async () => { if (await openForm(ctx)) ctx.refresh(); } }, icon('plus', 18), 'Add subscription');
}
