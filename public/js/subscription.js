// The add/edit form and the details panel, shared by every view.
import { h, icon, avatar, money, fmtDate, relDays, cycleLabel, perUnit, subBadges, field, select, colorPicker,
  openDialog, confirmDialog, toast, showFormError, spinner, mount, enable } from './ui.js';
import { api, connection } from './api.js';
import { servicePicker } from './service-picker.js';

const today = () => window.tally.today;

/** Who shares the cost. Returns the fields and what to send. */
function splitFields(s, members, price) {
  const people = [{ id: '', name: 'Me' }, ...members];
  const shareOf = (p) => s.shares?.find((x) => String(x.member_id ?? '') === String(p.id));
  const mode = select('split', [['', 'No, one person pays it all'], ['equal', 'Equally'], ['amounts', 'By set amounts']], s.split ?? '');
  const rows = people.map((p) => ({
    ...p,
    box: h('input', { type: 'checkbox', checked: s.split ? !!shareOf(p) : p.id === '' }),
    amount: h('input', { type: 'number', step: '0.01', min: 0, inputmode: 'decimal', value: s.split === 'amounts' ? shareOf(p)?.amount ?? '' : '', 'aria-label': `${p.name}: share` }),
  }));
  const status = h('p', { class: 'muted small', role: 'status' });
  const list = h('fieldset', { class: 'field shares' }, h('legend', 'Shared between'),
    rows.map((r) => h('div', { class: 'share-row' }, h('label', { class: 'check compact' }, r.box, h('span', r.name)), r.amount)), status);
  const chosen = () => rows.filter((r) => r.box.checked);
  const sync = () => {
    list.hidden = !mode.value;
    for (const r of rows) {
      r.amount.hidden = mode.value !== 'amounts';
      r.amount.disabled = !r.box.checked;
    }
    const left = Math.round((Number(price.value) - chosen().reduce((a, r) => a + Number(r.amount.value), 0)) * 100) / 100;
    status.textContent = mode.value === 'amounts' && Number(price.value) ? (left === 0 ? 'Adds up to the price.' : left > 0 ? `${left.toFixed(2)} left to share out.` : `${(-left).toFixed(2)} more than the price.`) : '';
  };
  list.addEventListener('input', sync);
  mode.addEventListener('change', sync);
  price.addEventListener('input', sync);
  sync();
  return {
    el: h('div', { class: 'form' }, field('Split the cost', mode), list),
    value: () => ({ split: mode.value || null, shares: mode.value ? chosen().map((r) => ({ member_id: r.id || null, ...(mode.value === 'amounts' ? { amount: r.amount.value || 0 } : {}) })) : [] }),
  };
}

export function openForm(ctx, sub = null) {
  if (connection.offline) {
    toast('Adding and editing need a connection', 'error');
    return Promise.resolve(null);
  }
  const L = ctx.lists;
  const s = sub || { currency: ctx.user.main_currency, interval_unit: 'month', interval_count: 1, next_payment: today(), auto_renew: 1, notify: ctx.user.default_notify, reminder_days: ctx.user.default_reminder_days, color: 'blue' };
  const currencyOptions = L.currencies.map((c) => [c.code, c.code]);
  if (!currencyOptions.some(([c]) => c === s.currency)) currencyOptions.push([s.currency, s.currency]);

  return openDialog((close) => {
    const unitSel = select('interval_unit', [['month', 'Months'], ['year', 'Years'], ['week', 'Weeks'], ['day', 'Days'], ['once', 'One-time purchase']], s.interval_unit);
    const countInput = h('input', { name: 'interval_count', type: 'number', min: 1, max: 999, value: s.interval_count, inputmode: 'numeric', 'aria-label': 'Every how many' });
    const sync = () => { countInput.disabled = unitSel.value === 'once'; nextLabel.textContent = unitSel.value === 'once' ? 'Purchase date' : 'Next payment'; };
    const nextLabel = h('span', 'Next payment');
    unitSel.addEventListener('change', sync);

    const notifyBox = h('input', { type: 'checkbox', name: 'notify', checked: !!s.notify });
    const logoInput = h('input', { type: 'file', name: 'logo_file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    const picker = servicePicker(s, {
      // Fill in what we know about the service, but never over something the person set.
      onPick: (service) => {
        const category = service && L.categories.find((c) => c.name.toLowerCase() === service.category.toLowerCase());
        suggest(form.elements.url, service?.url ?? '');
        // Another service's cancellation page would be wrong, so this one always follows the service.
        if (!touched.has('cancel_url')) form.elements.cancel_url.value = service?.cancelUrl ?? '';
        suggest(form.elements.category_id, String(category?.id ?? ''));
        const color = service?.color ?? 'blue';
        if (!sub && !touched.has('color')) form.querySelector(`[name=color][value=${color}]`).checked = true;
        picker.setColor(form.elements.color.value);
        syncLogo();
      },
    });
    const touched = new Set();
    const suggest = (input, value) => {
      if (touched.has(input.name) || (sub && s[input.name])) return;
      input.value = value;
    };
    // A trial or planned end is worth a reminder, so entering one turns it on (until the person decides otherwise).
    // Dates that were already there don't count: the reminder was left off with those set.
    const syncReminder = () => {
      if (touched.has('notify') || s.notify) return;
      notifyBox.checked = ['trial_end', 'cancel_at'].some((name) => {
        const { value } = form.elements[name];
        return value && value !== s[name];
      });
    };

    // A trial that's just been entered is usually free. One that was saved without a price of its own stays that way.
    const trialInput = h('input', { name: 'trial_price', type: 'number', step: '0.01', min: 0, value: s.trial_price ?? '', inputmode: 'decimal', placeholder: 'Same as the price' });
    const trialPrice = field('Price during the trial', trialInput, 'Counted until the trial ends; the price above applies after that. 0 if it’s free.');
    const syncTrial = () => {
      trialInput.disabled = !form.elements.trial_end.value;
      if (!s.trial_end && !touched.has('trial_price')) trialInput.value = trialInput.disabled ? '' : 0;
    };

    const priceInput = h('input', { id: 'f-price', name: 'price', type: 'number', step: '0.01', min: 0, required: true, value: s.price ?? '', inputmode: 'decimal', placeholder: '0.00' });
    const split = L.members.length ? splitFields(s, L.members, priceInput) : null;

    let removeLogo = false;
    const logoField = field('Logo', logoInput, 'PNG, JPEG, WebP or GIF, up to 1 MB. Without one, the service’s logo or the first letter is used.');
    const removeBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => {
      removeLogo = !!s.logo;
      logoInput.value = ''; // a file chosen but not saved yet
      picker.clear();
      syncLogo();
      logoInput.focus();
    } }, 'Remove logo');
    const syncLogo = () => { removeBtn.hidden = !picker.hasLogo(); };
    logoField.append(removeBtn);

    const form = h('form', { class: 'dialog-body form', novalidate: true },
      h('header', { class: 'dialog-head' },
        h('h2', sub ? `Edit ${sub.name}` : 'Add subscription'),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
      h('div', { class: 'grid-2' },
        picker.el,
        h('div', { class: 'field price-field' },
          h('label', { for: 'f-price' }, 'Price'),
          h('div', { class: 'joined' },
            priceInput,
            select('currency', currencyOptions, s.currency, { 'aria-label': 'Currency' })))),
      h('div', { class: 'grid-2' },
        h('div', { class: 'field' }, h('label', { for: 'f-cycle' }, 'Billed every'),
          h('div', { class: 'joined' }, countInput, Object.assign(unitSel, { id: 'f-cycle' }))),
        h('div', { class: 'field' }, h('label', { for: 'f-next' }, nextLabel),
          h('input', { id: 'f-next', name: 'next_payment', type: 'date', required: true, value: s.next_payment || today() }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'auto_renew', checked: !!s.auto_renew }),
        h('span', h('strong', 'Renews automatically'), h('small', 'Turn off if you pay by hand; it will show as overdue until you mark it paid.'))),
      h('div', { class: 'grid-3' },
        field('Category', select('category_id', [['', 'None'], ...L.categories.map((c) => [c.id, c.name])], s.category_id)),
        field('Paid with', select('payment_method_id', [['', 'None'], ...L.paymentMethods.map((c) => [c.id, c.name])], s.payment_method_id)),
        field('Paid by', select('member_id', [['', 'Me'], ...L.members.map((c) => [c.id, c.name])], s.member_id))),
      split?.el,
      h('details', { class: 'more', open: !!(sub && (sub.url || sub.cancel_url || sub.notes || sub.trial_end || sub.notify || sub.cancel_at)) },
        h('summary', 'More options'),
        h('div', { class: 'grid-2' },
          field('Trial ends', h('input', { name: 'trial_end', type: 'date', value: s.trial_end || '' })),
          trialPrice),
        h('div', { class: 'grid-2' },
          field('Started on', h('input', { name: 'start_date', type: 'date', value: s.start_date || '' })),
          field('Cancel on', h('input', { name: 'cancel_at', type: 'date', value: s.cancel_at || '' }), 'Stops counting it from this date.')),
        h('div', { class: 'field remind' },
          h('label', { class: 'check' }, notifyBox, h('span', h('strong', 'Remind me'), h('small', 'Sent through the channels in Settings → Reminders.'))),
          h('div', { class: 'joined small' },
            h('input', { id: 'f-remind', name: 'reminder_days', value: s.reminder_days.join(', '), 'aria-label': 'Days before', 'aria-describedby': 'f-remind-hint' }),
            h('span', { class: 'joined-text' }, 'days before')),
          h('small', { class: 'hint', id: 'f-remind-hint' }, 'For more than one, separate them with commas: 7, 1')),
        h('div', { class: 'grid-2' },
          field('Website', h('input', { name: 'url', type: 'url', value: s.url || '', placeholder: 'https://' })),
          field('Cancellation page', h('input', { name: 'cancel_url', type: 'url', value: s.cancel_url || '', placeholder: 'https://' }), 'Where to cancel with the provider. Shown in reminders.')),
        field('Notes', h('textarea', { name: 'notes', rows: 3, maxlength: 5000 }, s.notes || '')),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Color'), colorPicker('color', s.color)),
        logoField),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'btn btn-primary' }, sub ? 'Save changes' : 'Add subscription')));
    sync();
    syncLogo();
    syncTrial();
    form.addEventListener('change', (e) => {
      touched.add(e.target.name);
      if (e.target.name === 'color') picker.setColor(e.target.value);
    });
    for (const name of ['trial_end', 'cancel_at']) form.elements[name].addEventListener('input', syncReminder);
    form.elements.trial_end.addEventListener('input', syncTrial);

    let splitEdited = !sub;
    split?.el.addEventListener('input', () => { splitEdited = true; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const body = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'logo_file'));
      body.auto_renew = fd.has('auto_renew');
      body.notify = fd.has('notify');
      body.service = picker.value();
      // Left alone, a split isn't sent: its shares can be uneven after someone was removed. Set amounts have to match a new price.
      delete body.split; // the form's own field
      const sharing = split?.value();
      if (split && (splitEdited || (sharing.split === 'amounts' && Number(body.price) !== sub.price))) Object.assign(body, sharing);
      if (unitSel.value === 'once') body.interval_count = 1;
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const res = sub ? await api.put(`/api/subscriptions/${sub.id}`, body) : await api.post('/api/subscriptions', body);
        const file = logoInput.files[0];
        const logoUrl = `/api/subscriptions/${res.subscription.id}/logo`;
        if (file || removeLogo) {
          try { await (file ? api.upload(logoUrl, file) : api.del(logoUrl)); } catch (err) { toast(err.message, 'error'); }
        }
        toast(sub ? 'Saved' : `Added ${res.subscription.name}`);
        close(res.subscription);
      } catch (err) {
        showFormError(form, err);
      } finally {
        enable(btn);
      }
    });
    return form;
  }, { className: 'dialog-wide', label: sub ? 'Edit subscription' : 'Add subscription' });
}

/** Side panel (bottom sheet on phones) with everything about one subscription. */
export function openDetail(ctx, id) {
  return openDialog((close) => {
    const body = h('div', { class: 'sheet-body' }, spinner());
    const load = async () => {
      const { subscription: s } = await api.get(`/api/subscriptions/${id}`);
      const cur = ctx.user.main_currency;
      // Each action disables its button until it finishes, so a double click can't run it twice,
      // and shows any error instead of failing silently.
      const act = (label, fn, cls = 'btn-ghost', ic) => h('button', { type: 'button', class: ['btn', cls], disabled: connection.offline, onclick: async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        try { await fn(); } catch (err) { toast(err.message, 'error'); } finally { enable(btn); }
      } }, ic && icon(ic, 16), label);
      const done = async () => {
        ctx.refresh();
        try { await load(); } catch (err) { toast(err.message, 'error'); close(); }
      };

      const actions = [];
      if (s.status === 'active') {
        if ((s.flags.includes('overdue') || !s.auto_renew) && !s.paid) actions.push(act('Mark as paid', async () => { await api.post(`/api/subscriptions/${s.id}/pay`); toast('Payment logged'); await done(); }, 'btn-primary', 'check'));
        actions.push(act('Edit', async () => { if (await openForm(ctx, s)) done(); }, 'btn-ghost', 'edit'));
        if (s.interval_unit !== 'once') actions.push(act('Pause', async () => { if (await pauseDialog(s)) done(); }, 'btn-ghost', 'pause'));
        actions.push(act('Cancel', async () => { if (await cancelDialog(s)) done(); }, 'btn-ghost', 'x'));
      } else if (s.status === 'paused') {
        actions.push(act('Resume', async () => { await api.post(`/api/subscriptions/${s.id}/resume`); toast('Resumed'); await done(); }, 'btn-primary', 'refresh'));
        actions.push(act('Resume date', async () => { if (await pauseDialog(s)) done(); }, 'btn-ghost', 'calendar'));
        actions.push(act('Edit', async () => { if (await openForm(ctx, s)) done(); }, 'btn-ghost', 'edit'));
        actions.push(act('Cancel', async () => { if (await cancelDialog(s)) done(); }, 'btn-ghost', 'x'));
      } else {
        actions.push(act('Reactivate', async () => { await api.post(`/api/subscriptions/${s.id}/reactivate`); toast('Reactivated'); await done(); }, 'btn-primary', 'refresh'));
        actions.push(act('Edit', async () => { if (await openForm(ctx, s)) done(); }, 'btn-ghost', 'edit'));
      }
      actions.push(act('Delete', async () => {
        if (await confirmDialog({ title: `Delete ${s.name}?`, text: 'Its payment history goes too. To keep counting what you saved, cancel it instead.', confirm: 'Delete', danger: true })) {
          await api.del(`/api/subscriptions/${s.id}`);
          toast('Deleted');
          ctx.refresh();
          close();
        }
      }, 'btn-ghost danger-text', 'trash'));

      const row = (k, val) => val == null || val === '' ? null : h('div', { class: 'kv' }, h('dt', k), h('dd', val));
      mount(body,
        h('header', { class: 'sheet-head' },
          avatar(s, 'lg'),
          h('div', { class: 'sheet-title' }, h('h2', s.name), h('div', { class: 'badges' }, subBadges(s))),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
        h('div', { class: 'sheet-price' },
          h('span', { class: 'big' }, money(s.current_price, s.currency)), h('span', { class: 'muted' }, perUnit(s.interval_unit, s.interval_count) || ' once'),
          s.currency !== cur && s.interval_unit !== 'once' ? h('div', { class: 'muted small' }, `≈ ${money(s.monthly_cost, cur)} a month`) : null,
          s.full_price_from ? h('div', { class: 'muted small' }, `then ${money(s.price, s.currency)}${perUnit(s.interval_unit, s.interval_count)} from ${fmtDate(s.full_price_from)}`) : null),
        h('div', { class: 'actions-row' }, actions),
        h('dl', { class: 'kvs' },
          row(s.interval_unit === 'once' ? 'Bought' : s.status === 'active' ? 'Next payment' : 'Was due', s.next_payment && s.status !== 'paused' ? `${fmtDate(s.next_payment, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}${s.status === 'active' ? ` · ${relDays(s.days_until)}` : ''}` : null),
          row('Billing', `${cycleLabel(s.interval_unit, s.interval_count)} · ${s.auto_renew ? 'renews automatically' : 'paid by hand'}`),
          s.interval_unit !== 'once' ? row('Per month / year', `${money(s.monthly_cost, cur)} / ${money(s.yearly_cost, cur)}`) : null,
          row('Category', s.category_name), row('Paid with', s.payment_method_name), row('Paid by', s.member_name),
          s.shares.length ? row(s.split === 'equal' ? 'Split equally' : 'Split', s.shares.map((x) => h('div', `${x.name ?? 'Me'}: ${money(x.current, s.currency)}`))) : null,
          row(s.trial_price > 0 ? 'Trial ends' : 'Free trial ends', s.trial_end && fmtDate(s.trial_end)),
          row('Paused on', s.paused_at && fmtDate(s.paused_at)),
          row('Resumes on', s.status === 'paused' ? (s.resume_at ? fmtDate(s.resume_at) : 'When you say so') : null),
          row('Cancels on', s.cancel_at && fmtDate(s.cancel_at)),
          row('Cancelled on', s.cancelled_at && fmtDate(s.cancelled_at)),
          row('Started', s.start_date && fmtDate(s.start_date)),
          row('Reminder', s.notify ? `${listDays(s.reminder_days)} before` : 'Off'),
          row('Website', s.url && h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, new URL(s.url).host)),
          row('To cancel', s.cancel_url && cancelLink(s)),
          row('Paid so far', s.total_paid ? money(s.total_paid, s.currency) : null)),
        s.notes ? h('section', { class: 'sheet-section' }, h('h3', 'Notes'), h('p', { class: 'notes' }, s.notes)) : null,
        s.price_history?.length ? h('section', { class: 'sheet-section' }, h('h3', 'Price changes'),
          h('ul', { class: 'mini-list' }, s.price_history.map((p) => h('li',
            h('span', fmtDate(p.changed_on)),
            h('span', `${money(p.old_price, s.currency)} → `, h('strong', { class: p.new_price > p.old_price ? 'up' : 'down' }, money(p.new_price, s.currency))))))) : null,
        !s.payments ? h('p', { class: 'muted small' }, 'Changes and the payment history need a connection.') : s.payments.length ? h('section', { class: 'sheet-section' }, h('h3', 'Payment history'),
          h('ul', { class: 'mini-list' }, s.payments.map((p) => h('li', h('span', fmtDate(p.paid_on)), h('span', money(p.amount, p.currency)))))) : null);
    };
    load().catch((err) => { toast(err.message, 'error'); close(); });
    return body;
  }, { className: 'sheet', label: 'Subscription details' });
}

/** [7, 1] → "7 and 1 days" */
const listDays = (days) => `${new Intl.ListFormat('en', { type: 'conjunction' }).format(days.map(String))} day${days.length === 1 && days[0] === 1 ? '' : 's'}`;

const cancelLink = (s) => h('a', { href: s.cancel_url, target: '_blank', rel: 'noopener noreferrer' }, 'Cancel with the provider');

/** Pause, or change when a paused subscription resumes. */
export function pauseDialog(s) {
  const paused = s.status === 'paused';
  const tomorrow = new Date(Date.parse(today()) + 86400000).toISOString().slice(0, 10);
  return openDialog((close) => {
    const form = h('form', { class: 'dialog-body dialog-small' },
      h('h2', paused ? `When does ${s.name} resume?` : `Pause ${s.name}`),
      h('p', { class: 'muted' }, 'While it’s paused it has no payments or reminders and isn’t in your totals. Tally only keeps track: pause it with the provider too.'),
      field('Resumes on', h('input', { type: 'date', name: 'resume_at', min: tomorrow, value: s.resume_at || '' }), 'Optional. It becomes active again by itself, with the next payment on or after this date.'),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close(false) }, paused ? 'Close' : 'Keep it running'),
        h('button', { type: 'submit', class: 'btn btn-primary' }, paused ? 'Save' : 'Pause')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { value } = form.elements.resume_at;
      try {
        await api.post(`/api/subscriptions/${s.id}/pause`, { resume_at: value });
        toast(value ? `Paused until ${fmtDate(value)}` : 'Paused');
        close(true);
      } catch (err) { showFormError(form, err); }
    });
    return form;
  });
}

export function cancelDialog(s) {
  return openDialog((close) => {
    const dateInput = h('input', { type: 'date', name: 'date', value: s.status === 'active' && s.next_payment && s.next_payment > today() && s.auto_renew ? s.next_payment : today() });
    const remindBox = h('input', { type: 'checkbox', name: 'notify', checked: true });
    const remind = h('label', { class: 'check' }, remindBox, h('span', h('strong', 'Remind me before it ends'), h('small', 'Sent through the channels in Settings → Reminders.')));
    const sync = () => { remind.hidden = !(dateInput.value > today()); };
    dateInput.addEventListener('input', sync);
    sync();
    const form = h('form', { class: 'dialog-body dialog-small' },
      h('h2', `Cancel ${s.name}`),
      h('p', 'Tally only keeps track; it doesn’t cancel anything for you.', s.cancel_url ? [' ', cancelLink(s), ' first.'] : ' Cancel with the provider too.'),
      h('p', { class: 'muted' }, 'Pick the day it stops. A future date keeps it running until then, which is handy when you’ve already paid for the period.'),
      field('Stops on', dateInput),
      remind,
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close(false) }, 'Keep it'),
        h('button', { type: 'submit', class: 'btn btn-danger' }, 'Cancel subscription')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.post(`/api/subscriptions/${s.id}/cancel`, { date: dateInput.value, ...(remind.hidden ? {} : { notify: remindBox.checked }) });
        toast(dateInput.value > today() ? `Ends ${fmtDate(dateInput.value)}` : 'Cancelled');
        close(true);
      } catch (err) { showFormError(form, err); }
    });
    return form;
  });
}

/** One row in a list of subscriptions: logo, name, badges, price. */
export function subRow(ctx, s, { onOpen } = {}) {
  const cur = ctx.user.main_currency;
  const meta = [cycleLabel(s.interval_unit, s.interval_count), s.category_name, s.status === 'active' && s.next_payment ? `next ${fmtDate(s.next_payment)}` : null, s.full_price_from && `then ${money(s.price, s.currency)}`].filter(Boolean).join(' · ');
  return h('li', null, h('button', { type: 'button', class: ['row', s.status !== 'active' && 'row-dim'], dataset: { focus: `sub-${s.id}` }, onclick: () => (onOpen ? onOpen(s) : openDetail(ctx, s.id)) },
    avatar(s),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, h('span', { class: 'row-name' }, s.name), h('span', { class: 'badges' }, subBadges(s))),
      h('span', { class: 'row-meta' }, meta)),
    h('span', { class: 'row-amount' },
      h('strong', money(s.current_price, s.currency)),
      ctx.user.show_my_share && s.my_share !== s.current_price ? h('small', { class: 'my-share' }, `my share ${money(s.my_share, s.currency)}`) : null,
      s.interval_unit === 'once' ? h('small', 'one-time')
        : s.currency !== cur || s.interval_unit !== 'month' || s.interval_count !== 1 ? h('small', `${money(s.monthly_cost, cur)}/mo`) : null)));
}
