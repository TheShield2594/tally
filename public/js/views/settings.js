import { h, icon, money, fmtDate, field, select, colorPicker, toast, confirmDialog, openDialog, showFormError, mount, enable } from '../ui.js';
import { shortcutsOn, setShortcuts } from '../shortcuts.js';
import { api } from '../api.js';
import { pageHead } from './overview.js';
import { reviewStatement } from '../statement.js';

const SECTIONS = [
  ['general', 'General'],
  ['lists', 'Categories & lists'],
  ['currencies', 'Currencies'],
  ['reminders', 'Reminders'],
  ['integrations', 'Integrations'],
  ['data', 'Import & export'],
  ['account', 'Account'],
  ['admin', 'Users', (u) => u.is_admin],
];

export async function settings(ctx, section = 'general') {
  const visible = SECTIONS.filter(([, , show]) => !show || show(ctx.user));
  if (!visible.some(([k]) => k === section)) section = 'general';
  const view = { general, lists, currencies, reminders, integrations, data, account, admin }[section];
  const content = h('div', { class: 'settings-content' }, await view(ctx).catch((err) => h('p', { class: 'card-empty' }, err.message)));
  return h('div', { class: 'page' },
    pageHead('Settings'),
    ctx.user.demo ? h('div', { class: 'banner banner-demo' }, icon('sparkle', 18), h('span', 'You’re in the demo. Changing the password, two-factor sign-in, notifications, reminder channels, imports and exchange-rate updates are turned off here.')) : null,
    h('div', { class: 'settings' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' },
        visible.map(([k, label]) => h('a', { href: k === 'general' ? '#/settings' : `#/settings/${k}`, 'aria-current': k === section ? 'page' : null }, label))),
      content));
}

const card = (title, desc, ...body) => h('section', { class: 'card card-pad' }, h('h2', title), desc && h('p', { class: 'muted' }, desc), ...body);

// ---------- general ----------
async function general(ctx) {
  const { items } = await api.get('/api/currencies');
  const u = ctx.user;
  const form = h('form', { class: 'form' },
    h('div', { class: 'grid-2' },
      field('Main currency', select('main_currency', items.map((c) => [c.code, c.code]), u.main_currency), 'Totals are shown in this currency. Add more under Currencies.'),
      field('Monthly budget', h('input', { name: 'budget', type: 'number', min: 0, step: '0.01', value: u.budget ?? '', placeholder: 'No budget', inputmode: 'decimal' }), 'Optional. Shown as a gauge on the overview.')),
    ctx.lists.members.length ? h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'show_my_share', checked: u.show_my_share }),
      h('span', h('strong', 'Show my share'), h('small', 'Next to the full price of anything you split with, or that’s paid by, someone else.'))) : null,
    h('fieldset', { class: 'field' }, h('legend', 'Appearance'),
      h('div', { class: 'seg' }, [['system', 'Match system'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) =>
        h('label', { class: 'seg-btn seg-radio' }, h('input', { type: 'radio', name: 'theme', value: v, checked: u.theme === v }), l)))),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save')));
  form.addEventListener('change', (e) => { if (e.target.name === 'theme') window.tally.applyTheme(e.target.value); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    if (form.elements.show_my_share) fd.show_my_share = form.elements.show_my_share.checked;
    try {
      const { user } = await api.put('/api/settings', fd);
      ctx.setUser(user);
      toast('Saved');
    } catch (err) { showFormError(form, err); }
  });
  const keys = h('input', { type: 'checkbox', checked: shortcutsOn(), onchange: () => { setShortcuts(keys.checked); toast(keys.checked ? 'Shortcut on' : 'Shortcut off'); } });
  return h('div', { class: 'stack' }, card('General', null, form),
    card('Keyboard', null, h('label', { class: 'check' }, keys,
      h('span', h('strong', 'Press N to add a subscription'), h('small', 'Turn this off if you use speech input or press it by accident. Applies to this browser.')))));
}

// ---------- categories, payment methods, household ----------
async function lists(ctx) {
  return h('div', { class: 'stack' },
    await listEditor(ctx, '/api/categories', 'Categories', 'Group subscriptions and see spending by category.', true),
    await listEditor(ctx, '/api/payment-methods', 'Payment methods', 'Cards and accounts you pay with.'),
    await listEditor(ctx, '/api/members', 'Household', 'People who pay for subscriptions or share their cost. Leave empty if it’s only you.'));
}

async function listEditor(ctx, url, title, desc, withColor = false) {
  const wrap = h('div');
  const draw = async () => {
    const { items } = await api.get(url);
    const add = h('form', { class: 'inline-add' },
      h('input', { name: 'name', placeholder: `Add to ${title.toLowerCase()}`, 'aria-label': `New ${title.toLowerCase()} name`, maxlength: 60, required: true }),
      h('button', { class: 'btn btn-ghost', type: 'submit' }, icon('plus', 16), 'Add'));
    add.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.post(url, { name: add.name.value, color: 'blue' }); await ctx.reloadLists(); draw(); } catch (err) { toast(err.message, 'error'); }
    });
    mount(wrap, card(title, desc,
      items.length ? h('ul', { class: 'edit-list' }, items.map((it) => h('li',
        withColor ? h('span', { class: ['dot', 'dot-lg', `tint-${it.color}`] }) : null,
        h('span', { class: 'grow' }, it.name, it.used ? h('small', { class: 'muted' }, ` · ${it.used} subscription${it.used === 1 ? '' : 's'}`) : null),
        h('button', { class: 'icon-btn', 'aria-label': `Edit ${it.name}`, onclick: async () => {
          const res = await editItem(it, withColor);
          if (res) { await api.put(`${url}/${it.id}`, res); await ctx.reloadLists(); draw(); }
        } }, icon('edit', 16)),
        h('button', { class: 'icon-btn', 'aria-label': `Remove ${it.name}`, onclick: async () => {
          if (await confirmDialog({ title: `Remove ${it.name}?`, text: !it.used ? null : url === '/api/members' ? 'What they pay for, and their share of anything that’s split, becomes yours.' : 'Subscriptions using it keep working; they just lose this label.', confirm: 'Remove', danger: true })) {
            await api.del(`${url}/${it.id}`); await ctx.reloadLists(); draw();
          }
        } }, icon('trash', 16))))) : h('p', { class: 'muted small' }, 'None yet.'),
      add));
  };
  await draw();
  return wrap;
}

function editItem(it, withColor) {
  return openDialog((close) => {
    const form = h('form', { class: 'dialog-body dialog-small form' },
      h('h2', 'Rename'),
      field('Name', h('input', { name: 'name', value: it.name, maxlength: 60, required: true, autofocus: true })),
      withColor ? h('div', { class: 'field' }, h('span', { class: 'label' }, 'Color'), colorPicker('color', it.color)) : null,
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn btn-primary' }, 'Save')));
    form.addEventListener('submit', (e) => { e.preventDefault(); close(Object.fromEntries(new FormData(form))); });
    return form;
  });
}

// ---------- currencies ----------
async function currencies(ctx) {
  const wrap = h('div');
  const draw = async () => {
    const { main, items, rates_updated } = await api.get('/api/currencies');
    const add = h('form', { class: 'inline-add' },
      h('input', { name: 'code', placeholder: 'Code, e.g. JPY', maxlength: 3, required: true, 'aria-label': 'Currency code', class: 'upper' }),
      h('input', { name: 'rate', type: 'number', step: 'any', min: 0, placeholder: `Rate per 1 ${main}`, 'aria-label': 'Rate' }),
      h('button', { class: 'btn btn-ghost' }, icon('plus', 16), 'Add'));
    add.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.post('/api/currencies', { code: add.code.value, rate: add.rate.value || 1 }); await ctx.reloadLists(); draw(); } catch (err) { toast(err.message, 'error'); }
    });
    mount(wrap, card('Currencies', `Rates say how much of each currency equals 1 ${main}. They turn foreign prices into your totals.`,
      h('table', { class: 'table' },
        h('thead', h('tr', h('th', 'Code'), h('th', `Per 1 ${main}`), h('th', 'Used by'), h('th', h('span', { class: 'sr-only' }, 'Actions')))),
        h('tbody', items.map((c) => {
          const rate = h('input', { type: 'number', step: 'any', min: 0, value: c.rate, disabled: c.code === main, 'aria-label': `${c.code} rate` });
          rate.addEventListener('change', async () => { try { await api.put(`/api/currencies/${c.code}`, { rate: rate.value }); toast(`${c.code} updated`); } catch (err) { toast(err.message, 'error'); } });
          return h('tr',
            h('td', h('strong', c.code), c.code === main ? h('small', { class: 'muted' }, ' main') : null),
            h('td', rate),
            h('td', c.used ? `${c.used}` : '–'),
            h('td', { class: 'right' }, c.code !== main && !c.used ? h('button', { class: 'icon-btn', 'aria-label': `Remove ${c.code}`, onclick: async () => { await api.del(`/api/currencies/${c.code}`); await ctx.reloadLists(); draw(); } }, icon('trash', 16)) : null));
        }))),
      add,
      h('div', { class: 'form-actions spread' },
        h('span', { class: 'muted small' }, rates_updated ? `Last fetched ${new Date(rates_updated).toLocaleString()}` : 'Rates are set by hand until you fetch them.'),
        h('button', { class: 'btn btn-ghost', onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const r = await api.post('/api/currencies/refresh');
            toast(r.missing?.length ? `Updated ${r.updated}. No rate for ${r.missing.join(', ')}` : `Updated ${r.updated} rate${r.updated === 1 ? '' : 's'}`);
            draw();
          } catch (err) { toast(err.message, 'error'); enable(btn); }
        } }, icon('refresh', 16), 'Fetch today’s rates'))));
  };
  await draw();
  return wrap;
}

// ---------- reminders ----------
async function reminders(ctx) {
  const wrap = h('div', { class: 'stack' });
  const browserCard = h('div');
  const draw = async () => {
    const { types, items } = await api.get('/api/channels');
    await drawBrowser(ctx, browserCard);
    mount(wrap, browserCard, reminderDefaults(ctx), card('Other channels', 'Where else reminders go. Turn reminders on for each subscription in its edit form.',
      items.length ? h('ul', { class: 'edit-list' }, items.map((c) => h('li',
        icon('bell', 18),
        h('span', { class: 'grow' }, h('strong', c.name), h('small', { class: 'muted' }, ` · ${types[c.type]?.label}${c.enabled ? '' : ' · paused'}`)),
        h('button', { class: 'btn btn-small btn-ghost', onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try { await api.post(`/api/channels/${c.id}/test`); toast('Test sent'); } catch (err) { toast(err.message, 'error'); }
          enable(btn);
        } }, 'Send test'),
        h('button', { class: 'icon-btn', 'aria-label': `Edit ${c.name}`, onclick: async () => { if (await channelForm(types, c)) draw(); } }, icon('edit', 16)),
        h('button', { class: 'icon-btn', 'aria-label': `Remove ${c.name}`, onclick: async () => {
          if (await confirmDialog({ title: `Remove ${c.name}?`, confirm: 'Remove', danger: true })) { await api.del(`/api/channels/${c.id}`); draw(); }
        } }, icon('trash', 16))))) : h('p', { class: 'muted small' }, 'No channels yet.'),
      h('div', { class: 'chip-row' }, Object.entries(types).map(([k, t]) => h('button', { class: 'chip', onclick: async () => { if (await channelForm(types, { type: k, config: {}, enabled: true })) draw(); } }, icon('plus', 14), t.label)))));
  };
  await draw();
  return wrap;
}

/** When reminders go out, what new subscriptions start with, and the budget alert. */
function reminderDefaults(ctx) {
  const u = ctx.user;
  const hours = [['', 'As soon as they’re due'], ...Array.from({ length: 24 }, (_, n) => [n, new Date(2024, 0, 1, n).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })])];
  const form = h('form', { class: 'form', novalidate: true },
    h('div', { class: 'grid-2' },
      field('Send at', select('remind_hour', hours, u.remind_hour), 'In the server’s time zone.'),
      field('Days before', h('input', { name: 'default_reminder_days', value: u.default_reminder_days.join(', ') }), 'For new subscriptions. Separate several with commas: 7, 1')),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'default_notify', checked: u.default_notify }),
      h('span', h('strong', 'Remind me about new subscriptions'), h('small', 'Turns “Remind me” on when you add one. Trials and planned cancellations turn it on either way.'))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'budget_alert', checked: u.budget_alert }),
      h('span', h('strong', 'Tell me when I go over my budget'), h('small', u.budget ? `Sent once when the monthly total passes ${money(u.budget, u.main_currency)}.` : 'Set a monthly budget under General first.'))),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const { user } = await api.put('/api/settings', {
        remind_hour: fd.get('remind_hour'), default_reminder_days: fd.get('default_reminder_days'), default_notify: fd.has('default_notify'), budget_alert: fd.has('budget_alert'),
      });
      ctx.setUser(user);
      toast('Saved');
    } catch (err) {
      if (err.field === 'Reminder days') err.field = 'default_reminder_days';
      showFormError(form, err);
    }
  });
  return card('When to remind', null, form);
}

// ---------- this browser's notifications ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(b64url) {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

async function drawBrowser(ctx, el) {
  const { public_key, devices } = await api.get('/api/push');
  const redraw = () => drawBrowser(ctx, el);
  let current = null;
  if (pushSupported()) {
    const reg = await navigator.serviceWorker.getRegistration();
    current = await reg?.pushManager.getSubscription();
  }
  const here = current && devices.find((d) => d.endpoint === current.endpoint);
  // A browser holds one notification registration. If it isn't this account's, it
  // belongs to another account signed in here before.
  const taken = !!current && !here;

  const turnOn = async (e) => {
    const btn = e.currentTarget;
    if (taken && !await confirmDialog({
      title: 'Move notifications to this account?',
      text: 'This browser already gets notifications for another Tally account. Turning them on here stops that account’s notifications in this browser.',
      confirm: 'Move them here',
    })) return;
    btn.disabled = true;
    try {
      if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.');
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && !here) { await sub.unsubscribe(); sub = null; }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(public_key) });
      await api.post('/api/push/subscribe', { ...sub.toJSON(), label: deviceLabel() });
      toast('Notifications on for this browser');
      redraw();
    } catch (err) {
      toast(err.message, 'error');
      enable(btn);
    }
  };
  const turnOff = async () => {
    await api.post('/api/push/unsubscribe', { endpoint: current.endpoint });
    await current.unsubscribe().catch(() => {});
    toast('Notifications off for this browser');
    redraw();
  };

  let status;
  if (!pushSupported()) {
    status = h('p', { class: 'muted small' }, isSecureContext
      ? 'This browser can’t show notifications from websites. On iPhone and iPad, add Tally to your Home Screen first (Share → Add to Home Screen), then open it from there.'
      : 'Notifications need a secure connection. Open Tally over https (or on localhost) to turn them on.');
  } else if (Notification.permission === 'denied') {
    status = h('p', { class: 'muted small' }, 'Notifications are blocked for this site. Allow them in the browser’s site settings, then reload.');
  }

  mount(el, card('Notifications on this device', 'Get reminders as notifications from this browser, even when Tally isn’t open. Turn it on in each browser or phone you use.',
    status || h('div', { class: 'form-actions start' },
      here
        ? [h('span', { class: 'badge badge-saved' }, icon('check', 12), 'On for this browser'),
          h('button', { class: 'btn btn-ghost', onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try { await api.post('/api/push/test', { endpoint: current.endpoint }); toast('Sent; it should appear in a moment'); } catch (err) { toast(err.message, 'error'); } finally { enable(btn); }
          } }, 'Send test'),
          h('button', { class: 'btn btn-ghost', onclick: turnOff }, 'Turn off')]
        : [taken ? h('p', { class: 'muted small' }, 'This browser gets notifications for another account signed in here before.') : null,
          h('button', { class: 'btn btn-primary', onclick: turnOn }, icon('bell', 16), 'Turn on notifications')]),
    devices.filter((d) => d !== here).length ? h('ul', { class: 'edit-list' }, devices.filter((d) => d !== here).map((d) => h('li',
      icon('bell', 16),
      h('span', { class: 'grow' }, d.label || 'Another browser', h('small', { class: 'muted' }, ` · since ${fmtDate(d.created_at.slice(0, 10))}`)),
      h('button', { class: 'icon-btn', 'aria-label': `Remove ${d.label || 'device'}`, onclick: async () => { await api.post('/api/push/unsubscribe', { id: d.id }); redraw(); } }, icon('trash', 16))))) : null));
}

function channelForm(types, c) {
  const def = types[c.type];
  return openDialog((close) => {
    const form = h('form', { class: 'dialog-body form' },
      h('header', { class: 'dialog-head' }, h('h2', c.id ? `Edit ${c.name}` : `New ${def.label} channel`), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
      field('Name', h('input', { name: 'name', value: c.name || def.label, maxlength: 60 })),
      def.fields.map((f) => f.type === 'checkbox'
        ? h('label', { class: 'check' }, h('input', { type: 'checkbox', name: `config.${f.key}`, checked: !!c.config[f.key] }), h('span', f.label))
        : field(f.label, h('input', { name: `config.${f.key}`, value: c.config[f.key] ?? '', placeholder: f.placeholder || '', required: f.required && !(f.secret && c.id), type: f.secret ? 'password' : 'text', autocomplete: 'off' }),
          f.secret && c.id ? 'Leave as is to keep the saved value.' : null)),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'enabled', checked: c.enabled !== false }), h('span', 'Active')),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn btn-primary' }, 'Save')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const body = { type: c.type, name: fd.get('name'), enabled: fd.has('enabled'), config: {} };
      for (const f of def.fields) body.config[f.key] = f.type === 'checkbox' ? fd.has(`config.${f.key}`) : fd.get(`config.${f.key}`);
      try {
        if (c.id) await api.put(`/api/channels/${c.id}`, body); else await api.post('/api/channels', body);
        toast('Saved');
        close(true);
      } catch (err) {
        if (err.field) err.field = `config.${def.fields.find((f) => f.label === err.field)?.key ?? err.field}`;
        showFormError(form, err);
      }
    });
    return form;
  });
}

// ---------- calendar feed & API ----------
async function integrations(ctx) {
  const wrap = h('div', { class: 'stack' });
  const keyButtons = (path, flag, what) => h('div', { class: 'form-actions' },
    ctx.user[flag] ? h('button', { class: 'btn btn-ghost danger-text', onclick: async () => { await api.del(`/api/settings/${path}`); ctx.setUser({ ...ctx.user, [flag]: false }); draw(); } }, `Revoke ${what}`) : null,
    h('button', { class: 'btn btn-ghost', onclick: async () => {
      let key;
      try { key = (await api.post(`/api/settings/${path}`)).api_key; } catch (err) { toast(err.message, 'error'); return; }
      ctx.setUser({ ...ctx.user, [flag]: true });
      await openDialog((close) => h('div', { class: 'dialog-body dialog-small' }, h('h2', what === 'key' ? 'Your API key' : 'Your read-only key'), h('p', { class: 'muted' }, 'Copy it now; it won’t be shown again.'),
        h('div', { class: 'copy-row' }, h('input', { readonly: true, value: key, 'aria-label': 'API key' }), h('button', { class: 'btn btn-ghost', onclick: () => navigator.clipboard.writeText(key).then(() => toast('Copied')) }, 'Copy')),
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn btn-primary', onclick: () => close() }, 'Done'))));
      draw();
    } }, `${ctx.user[flag] ? 'Replace' : 'Create'} ${what}`));
  const draw = async () => {
    const { token } = await api.get('/api/settings/calendar-feed');
    const feedUrl = token ? `${location.origin}/calendar/${token}.ics` : null;
    mount(wrap,
      card('Calendar feed', 'Subscribe from Apple Calendar, Google Calendar, Outlook or any app that takes an iCal link. Payments for the next 12 months show up as all-day events.',
        feedUrl ? h('div', { class: 'copy-row' }, h('input', { readonly: true, value: feedUrl, 'aria-label': 'Calendar feed address', onfocus: (e) => e.target.select() }),
          h('button', { class: 'btn btn-ghost', onclick: () => navigator.clipboard.writeText(feedUrl).then(() => toast('Copied')) }, 'Copy')) : null,
        h('div', { class: 'form-actions' },
          feedUrl ? h('button', { class: 'btn btn-ghost danger-text', onclick: async () => { await api.del('/api/settings/calendar-feed'); draw(); } }, 'Turn off') : null,
          h('button', { class: 'btn btn-ghost', onclick: async () => { await api.post('/api/settings/calendar-feed'); toast(feedUrl ? 'New link made; the old one stops working' : 'Feed on'); draw(); } }, feedUrl ? 'Make a new link' : 'Turn on')),
        h('p', { class: 'muted small' }, 'Anyone with the link can see your subscription names and prices, so keep it private.')),
      card('Read-only key', 'For widgets and dashboards, such as Home Assistant. It can see your subscriptions and totals, and can’t change anything, export your data or open your settings.',
        keyButtons('read-key', 'has_read_key', 'read-only key')),
      card('API key', 'For scripts that add or change subscriptions. It can do almost everything you can, so prefer the read-only key where that’s enough. Send either as “Authorization: Bearer <key>”.',
        keyButtons('api-key', 'has_api_key', 'key')));
  };
  await draw();
  return wrap;
}

// ---------- import / export ----------
async function data(ctx) {
  const pick = (accept, onFile) => {
    const input = h('input', { type: 'file', accept, hidden: true, onchange: () => { if (input.files[0]) onFile(input.files[0]); input.value = ''; } });
    document.body.append(input);
    input.click();
    setTimeout(() => input.remove(), 60000);
  };
  const done = (r) => { toast(`Imported ${r.imported} subscription${r.imported === 1 ? '' : 's'}`); ctx.reloadLists(); location.hash = '#/subscriptions'; };
  const fail = (err) => toast(err.message, 'error');

  const wallosUser = h('input', { placeholder: 'Wallos username (optional)', 'aria-label': 'Wallos username' });
  return h('div', { class: 'stack' },
    card('Move over from Wallos', 'Upload the wallos.db file from your Wallos data folder (or from a Wallos backup). Subscriptions, prices, cycles, categories, payment methods, household members, currencies and reminder settings come across. Logos don’t; add them again if you want them.',
      h('div', { class: 'inline-add' }, wallosUser,
        h('button', { class: 'btn btn-primary', onclick: () => pick('.db,.sqlite,application/octet-stream', async (f) => {
          try { done(await api.upload(`/api/import/wallos${wallosUser.value ? `?user=${encodeURIComponent(wallosUser.value)}` : ''}`, f)); } catch (err) { fail(err); }
        }) }, icon('upload', 16), 'Choose wallos.db')),
      h('p', { class: 'muted small' }, 'If your Wallos had several accounts, type the one to bring over. Otherwise the first account is used.')),
    card('Find subscriptions in a bank statement', 'Download your transactions from your bank as a CSV file and choose it here; a year works best. Tally looks for payments that repeat and shows them for you to pick from. The statement itself isn’t kept.',
      h('div', { class: 'form-actions start' },
        h('button', { class: 'btn btn-ghost', disabled: ctx.user.demo, onclick: () => pick('.csv,.txt,text/csv,text/plain', async (f) => {
          try {
            const added = await reviewStatement(ctx, f, await api.upload('/api/statement', f));
            if (!added) return;
            toast(`Added ${added} subscription${added === 1 ? '' : 's'}`);
            ctx.reloadLists();
            location.hash = '#/subscriptions';
          } catch (err) { fail(err); }
        }) }, icon('search', 16), 'Choose a statement (CSV)'))),
    card('Backup', 'A full copy of your subscriptions, payment history, price changes and lists.',
      h('div', { class: 'form-actions start' },
        h('a', { class: 'btn btn-ghost', href: '/api/export', download: true }, icon('download', 16), 'Download backup (JSON)'),
        h('button', { class: 'btn btn-ghost', onclick: () => pick('.json,application/json', async (f) => {
          try { done(await api.post('/api/import/tally', JSON.parse(await f.text()))); } catch (err) { fail(err instanceof SyntaxError ? new Error('That file isn’t valid JSON') : err); }
        }) }, icon('upload', 16), 'Restore from backup'))),
    card('Spreadsheet', 'Open your list in Excel, Numbers or Google Sheets, or bring one in. A CSV needs at least name and price columns; next_payment (YYYY-MM-DD), currency, interval_unit (month, year, week, day), interval_count and category are used when present.',
      h('div', { class: 'form-actions start' },
        h('a', { class: 'btn btn-ghost', href: '/api/export.csv', download: true }, icon('download', 16), 'Download CSV'),
        h('button', { class: 'btn btn-ghost', onclick: () => pick('.csv,text/csv', async (f) => { try { done(await api.upload('/api/import/csv', f)); } catch (err) { fail(err); } }) }, icon('upload', 16), 'Import CSV'))));
}

// ---------- account ----------
async function account(ctx) {
  const form = h('form', { class: 'form' },
    field('Current password', h('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })),
    field('New password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }), 'At least 8 characters.'),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary' }, 'Change password')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.post('/api/settings/password', Object.fromEntries(new FormData(form))); form.reset(); toast('Password changed'); } catch (err) { showFormError(form, err); }
  });
  const twoFactor = h('div');
  const loadTwoFactor = () => drawTwoFactor(ctx, twoFactor).catch((err) => {
    if (err.status === 401) throw err;
    mount(twoFactor, card('Two-factor sign-in', null, h('p', { class: 'muted' }, `Couldn’t load: ${err.message}`),
      h('div', { class: 'form-actions start' }, h('button', { class: 'btn btn-ghost', onclick: loadTwoFactor }, 'Retry'))));
  });
  await loadTwoFactor();
  return h('div', { class: 'stack' },
    card('Account', `Signed in as ${ctx.user.username}${ctx.user.is_admin ? ' (admin)' : ''}.`, form),
    twoFactor,
    card('Sign out', null, h('button', { class: 'btn btn-ghost', onclick: () => ctx.signOut() }, icon('logout', 16), 'Sign out')));
}

// ---------- two-factor sign-in ----------
async function drawTwoFactor(ctx, el) {
  const st = await api.get('/api/settings/2fa');
  const redraw = () => drawTwoFactor(ctx, el);
  if (!st.enabled) {
    mount(el, card('Two-factor sign-in', 'Ask for a code from an authenticator app (like 1Password, Google Authenticator, Authy or Microsoft Authenticator) as well as your password.',
      h('div', { class: 'form-actions start' }, h('button', { class: 'btn btn-primary', onclick: async () => { if (await setupTwoFactor()) { ctx.setUser({ ...ctx.user, two_factor: true }); redraw(); } } }, 'Set up two-factor sign-in'))));
    return;
  }
  mount(el, card('Two-factor sign-in', null,
    h('p', h('span', { class: 'badge badge-saved' }, icon('check', 12), 'On'), ' ', h('span', { class: 'muted' }, `${st.recovery_left} recovery code${st.recovery_left === 1 ? '' : 's'} left.`)),
    h('div', { class: 'form-actions start' },
      h('button', { class: 'btn btn-ghost', onclick: async () => {
        const pw = await askPassword('Make new recovery codes', 'Your old recovery codes stop working.');
        if (!pw) return;
        try { await showRecovery((await api.post('/api/settings/2fa/recovery', { password: pw })).recovery_codes); redraw(); } catch (err) { toast(err.message, 'error'); }
      } }, 'New recovery codes'),
      h('button', { class: 'btn btn-ghost danger-text', onclick: async () => { if (await disableTwoFactor()) { ctx.setUser({ ...ctx.user, two_factor: false }); redraw(); } } }, 'Turn off'))));
}

function askPassword(title, text) {
  return openDialog((close) => {
    const form = h('form', { class: 'dialog-body dialog-small form' }, h('h2', title), text && h('p', { class: 'muted' }, text),
      field('Your password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, autofocus: true })),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn btn-primary' }, 'Continue')));
    form.addEventListener('submit', (e) => { e.preventDefault(); close(form.password.value); });
    return form;
  });
}

async function setupTwoFactor() {
  const password = await askPassword('Set up two-factor sign-in', 'Confirm it’s you first.');
  if (!password) return false;
  let setup;
  try { setup = await api.post('/api/settings/2fa/setup', { password }); } catch (err) { toast(err.message, 'error'); return false; }
  // While "Turn on" is in flight the dialog can't be dismissed, so the one-time
  // recovery codes in the answer always reach the next step.
  let pending = false;
  const codes = await openDialog((close) => {
    const code = h('input', { name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 7, required: true, class: 'code-input', autofocus: true });
    const form = h('form', { class: 'dialog-body form' },
      h('header', { class: 'dialog-head' }, h('h2', 'Scan with your authenticator app'), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
      h('div', { class: 'qr-row' },
        setup.qr ? h('img', { src: setup.qr, alt: 'QR code for your authenticator app', class: 'qr', width: 196, height: 196 }) : null,
        h('div', { class: 'stack-sm' },
          h('p', { class: 'muted small' }, 'Can’t scan? Enter this key in the app instead:'),
          h('code', { class: 'secret' }, setup.secret.match(/.{1,4}/g).join(' ')),
          h('a', { href: setup.otpauth, class: 'small' }, 'Open in an authenticator app on this device'))),
      field('Then enter the 6-digit code it shows', code),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn btn-primary' }, 'Turn on')));
    const buttons = () => form.querySelectorAll('button');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (pending) return;
      pending = true;
      buttons().forEach((b) => (b.disabled = true));
      try {
        const res = await api.post('/api/settings/2fa/enable', { code: code.value });
        pending = false;
        close(res.recovery_codes);
      } catch (err) {
        pending = false;
        buttons().forEach((b) => enable(b));
        showFormError(form, err);
      }
    });
    return form;
  }, { label: 'Set up two-factor sign-in', canDismiss: () => !pending });
  if (!codes) return false;
  await showRecovery(codes);
  toast('Two-factor sign-in is on');
  return true;
}

function showRecovery(codes) {
  const text = `Tally recovery codes\n\n${codes.join('\n')}\n\nEach code works once.`;
  return openDialog((close) => h('div', { class: 'dialog-body form' },
    h('h2', 'Save your recovery codes'),
    h('p', { class: 'muted' }, 'If you lose your phone, each of these lets you sign in once. Keep them somewhere safe, like your password manager. They won’t be shown again.'),
    h('ol', { class: 'codes' }, codes.map((c) => h('li', h('code', c)))),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn btn-ghost', onclick: () => navigator.clipboard.writeText(text).then(() => toast('Copied')) }, 'Copy'),
      h('a', { class: 'btn btn-ghost', download: 'tally-recovery-codes.txt', href: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}` }, icon('download', 16), 'Download'),
      h('button', { class: 'btn btn-primary', onclick: () => close() }, 'I’ve saved them'))), { label: 'Recovery codes' });
}

function disableTwoFactor() {
  return openDialog((close) => {
    const form = h('form', { class: 'dialog-body dialog-small form' }, h('h2', 'Turn off two-factor sign-in?'),
      h('p', { class: 'muted' }, 'Your account will only be protected by your password.'),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, autofocus: true })),
      field('Code from your app (or a recovery code)', h('input', { name: 'code', autocomplete: 'one-time-code', required: true })),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => close(false) }, 'Cancel'), h('button', { class: 'btn btn-danger' }, 'Turn off')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.post('/api/settings/2fa/disable', Object.fromEntries(new FormData(form))); toast('Two-factor sign-in is off'); close(true); } catch (err) { showFormError(form, err); }
    });
    return form;
  });
}

// ---------- admin ----------
async function admin(ctx) {
  const wrap = h('div');
  const draw = async () => {
    const d = await api.get('/api/admin');
    const toggle = h('input', { type: 'checkbox', checked: d.allow_registration, onchange: async () => { await api.put('/api/admin/settings', { allow_registration: toggle.checked }); toast(toggle.checked ? 'Sign-ups open' : 'Sign-ups closed'); } });
    const add = h('form', { class: 'inline-add' },
      h('input', { name: 'username', placeholder: 'Username', required: true, autocomplete: 'off', 'aria-label': 'Username' }),
      h('input', { name: 'password', type: 'password', placeholder: 'Password (8+)', required: true, autocomplete: 'new-password', 'aria-label': 'Password' }),
      h('label', { class: 'check compact' }, h('input', { type: 'checkbox', name: 'is_admin' }), h('span', 'Admin')),
      h('button', { class: 'btn btn-ghost' }, icon('plus', 16), 'Add user'));
    add.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(add);
      try { await api.post('/api/admin/users', { username: fd.get('username'), password: fd.get('password'), is_admin: fd.has('is_admin') }); toast('User added'); draw(); } catch (err) { toast(err.message, 'error'); }
    });
    mount(wrap, card('Users', 'Each person has their own subscriptions and settings.',
      h('ul', { class: 'edit-list' }, d.users.map((u) => h('li',
        h('span', { class: 'grow' }, h('strong', u.username), h('small', { class: 'muted' }, `${u.is_admin ? ' · admin' : ''}${u.totp_enabled ? ' · 2FA on' : ''} · ${u.subscriptions} subscriptions · since ${fmtDate(u.created_at.slice(0, 10))}`)),
        u.totp_enabled && u.id !== ctx.user.id ? h('button', { class: 'btn btn-small btn-ghost', onclick: async () => {
          if (await confirmDialog({ title: `Turn off two-factor sign-in for ${u.username}?`, text: 'Do this only if they’ve lost their phone and recovery codes. They can set it up again afterwards.', confirm: 'Turn off', danger: true })) {
            await api.post(`/api/admin/users/${u.id}/reset-2fa`); toast('Two-factor sign-in turned off'); draw();
          }
        } }, 'Reset 2FA') : null,
        u.id !== ctx.user.id ? h('button', { class: 'icon-btn', 'aria-label': `Delete ${u.username}`, onclick: async () => {
          if (await confirmDialog({ title: `Delete ${u.username}?`, text: 'Their subscriptions and settings are deleted too.', confirm: 'Delete', danger: true })) { await api.del(`/api/admin/users/${u.id}`); draw(); }
        } }, icon('trash', 16)) : null))),
      add,
      h('label', { class: 'check' }, toggle, h('span', h('strong', 'Let people sign up'), h('small', 'Anyone who can reach this server can create an account.')))));
  };
  await draw();
  return wrap;
}

