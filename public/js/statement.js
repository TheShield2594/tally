// Finding subscriptions in a bank statement: check the columns, choose what to add.
import { h, icon, avatar, badge, money, fmtDate, cycleLabel, field, select, openDialog, toast, mount, enable } from './ui.js';
import { api } from './api.js';

const key = (s) => [s.name, s.price, s.currency, s.interval_unit, s.first_seen].join('|');

/** Resolves to how many subscriptions were added. */
export function reviewStatement(ctx, file, first) {
  const currency = ctx.user.main_currency;
  let result = first;
  let choice = {};
  let applied = {}; // the choices behind the result on screen
  let added = 0;
  let adding = false;
  const done = new Set();
  const picked = new Map(); // choices survive a change of columns

  const build = (close) => {
    const columns = h('div');
    const found = h('div', { class: 'stack-sm' });
    const status = h('p', { class: 'muted', role: 'status' });
    const add = h('button', { type: 'submit', class: 'btn btn-primary' });
    let latest = 0;
    let reading = false;

    const canAdd = (s) => !s.tracked?.same_plan && !done.has(key(s));
    const isOn = (s) => picked.get(key(s)) ?? (!!s.service && !s.tracked && !s.stopped);
    const chosen = () => result.suggestions.filter((s) => canAdd(s) && isOn(s));
    const syncAdd = () => {
      const n = chosen().length;
      add.textContent = n ? `Add ${n} subscription${n === 1 ? '' : 's'}` : 'Add';
      add.disabled = !n || reading || adding;
    };

    // Reading the file again with other columns; only the newest answer is shown.
    const reread = async (name, value) => {
      if (adding) { drawColumns(); return; }
      choice = { ...choice, [name]: value };
      const asked = choice;
      const ticket = ++latest;
      reading = true;
      syncAdd();
      try {
        const res = await api.upload(`/api/statement?${new URLSearchParams(asked)}`, file);
        if (ticket !== latest) return;
        result = res;
        applied = asked;
      } catch (err) {
        if (ticket !== latest) return;
        choice = applied; // back to what's on screen
        toast(err.message, 'error');
      }
      reading = false;
      draw();
    };

    const drawColumns = () => {
      const m = result.mapping;
      const names = result.columns.map((c, i) => [i, c]);
      const pick = (label, name, options, hint) => field(label, select(name, options, m[name], { onchange: (e) => reread(name, e.target.value) }), hint);
      mount(columns, h('details', { class: 'more', open: columns.querySelector('details')?.open ?? !result.suggestions.length },
        h('summary', 'Check how the file is read'),
        h('div', { class: 'table-scroll', tabindex: 0, role: 'region', 'aria-label': 'First lines of the file' }, h('table', { class: 'table' },
          h('thead', h('tr', result.columns.map((c) => h('th', { scope: 'col' }, c)))),
          h('tbody', result.sample.map((r) => h('tr', r.map((c) => h('td', c))))))),
        h('div', { class: 'grid-3' }, pick('Date', 'date', names), pick('Description', 'description', names), pick('Amount', 'amount', names)),
        h('div', { class: 'grid-3' },
          pick('Dates are', 'date_order', [['dmy', 'Day first'], ['mdy', 'Month first']]),
          pick('Decimals', 'decimal', [['.', '1,234.56'], [',', '1.234,56']]),
          m.signed ? pick('Spending is', 'spending', [['negative', 'Below zero'], ['positive', 'Above zero']]) : null)));
    };

    const row = (s) => {
      const text = `${cycleLabel(s.interval_unit, s.interval_count)} · seen ${s.times} times, last ${fmtDate(s.last_seen)}`;
      const what = [avatar({ ...s, color: 'blue' }),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, h('strong', { class: 'row-name' }, s.name),
            done.has(key(s)) ? badge('Added', 'saved', 'check') : s.tracked ? badge(!s.tracked.same_plan ? `You track ${s.tracked.name}` : s.tracked.status === 'cancelled' ? 'Tracked, cancelled' : 'Already tracked', s.tracked.same_plan ? 'saved' : 'neutral', s.tracked.same_plan && 'check') : s.stopped ? badge('Looks stopped', 'neutral') : null),
          h('span', { class: 'row-meta' }, text), h('span', { class: 'row-meta' }, s.description)),
        h('span', { class: 'row-amount' }, h('strong', money(s.price, s.currency)))];
      if (!canAdd(s)) return h('li', { class: 'found' }, h('span', { class: 'found-row' }, what));
      const box = h('input', { type: 'checkbox', checked: isOn(s), 'aria-label': `${s.name}, ${money(s.price, s.currency)}, ${text}`, onchange: () => { picked.set(key(s), box.checked); syncAdd(); } });
      return h('li', { class: 'found' }, h('label', { class: 'found-row' }, box, what));
    };

    const draw = () => {
      const fresh = result.suggestions.filter((s) => !s.tracked && !done.has(key(s))).length;
      status.textContent = `${result.rows} rows read, ${result.payments} of them spending${result.skipped ? `, ${result.skipped} not understood` : ''}. `
        + (fresh ? `${fresh} possible subscription${fresh === 1 ? '' : 's'} you don’t track yet.` : 'No new subscriptions found.');
      drawColumns();
      mount(found, result.suggestions.length
        ? h('ul', { class: 'edit-list' }, result.suggestions.map(row))
        : h('p', { class: 'muted' }, 'Nothing repeats at a steady interval. Check the columns, or try a file that covers more months.'));
      syncAdd();
    };

    const form = h('form', { class: 'dialog-body form' },
      h('header', { class: 'dialog-head' }, h('h2', 'Subscriptions in your statement'), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => adding || close() }, icon('x'))),
      status, columns, found,
      h('p', { class: 'muted small' }, 'Tick the ones to add; you can edit them afterwards. Nothing else from the file is kept.'),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => adding || close() }, 'Cancel'), add));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (reading || adding) return;
      adding = true;
      syncAdd();
      try {
        for (const s of chosen()) {
          await api.post('/api/subscriptions', { name: s.name, service: s.service, price: s.price, currency: s.currency || currency, interval_unit: s.interval_unit, interval_count: s.interval_count, next_payment: s.next_payment });
          // Marked as it goes, so trying again after an error doesn't add it twice.
          done.add(key(s));
          added++;
        }
        close();
      } catch (err) {
        toast(err.message, 'error');
        adding = false;
        draw();
        enable(add);
        syncAdd();
      }
    });
    draw();
    return form;
  };
  // However it's closed, what was added stays added.
  return openDialog(build, { className: 'dialog-wide', label: 'Subscriptions in your statement', canDismiss: () => !adding }).then(() => added);
}
