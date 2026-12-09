import { h, icon, money, fmtDate, field, select, colorPicker, toast, confirmDialog, openDialog, showFormError, mount, spinner } from '../ui.js';
import { api } from '../api.js';
import { pageHead } from './overview.js';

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
  const content = h('div', { class: 'settings-content' }, spinner());
  const view = { general, lists, currencies, reminders, integrations, data, account, admin }[section];
  view(ctx).then((el) => mount(content, el)).catch((err) => mount(content, h('p', { class: 'card-empty' }, err.message)));
  return h('div', { class: 'page' },
    pageHead('Settings'),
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
    h('fieldset', { class: 'field' }, h('legend', 'Appearance'),
      h('div', { class: 'seg' }, [['system', 'Match system'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) =>
        h('label', { class: 'seg-btn seg-radio' }, h('input', { type: 'radio', name: 'theme', value: v, checked: u.theme === v }), l)))),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save')));
  form.addEventListener('change', (e) => { if (e.target.name === 'theme') window.tally.applyTheme(e.target.value); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    try {
      const { user } = await api.put('/api/settings', fd);
      ctx.setUser(user);
      toast('Saved');
    } catch (err) { showFormError(form, err); }
  });
  return card('General', null, form);
}

// ---------- categories, payment methods, household ----------
async function lists(ctx) {
  return h('div', { class: 'stack' },
    await listEditor(ctx, '/api/categories', 'Categories', 'Group subscriptions and see spending by category.', true),
    await listEditor(ctx, '/api/payment-methods', 'Payment methods', 'Cards and accounts you pay with.'),
    await listEditor(ctx, '/api/members', 'Household', 'People who pay for subscriptions. Leave empty if it’s only you.'));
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
          if (await confirmDialog({ title: `Remove ${it.name}?`, text: it.used ? 'Subscriptions using it keep working; they just lose this label.' : null, confirm: 'Remove', danger: true })) {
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
          e.currentTarget.disabled = true;
          try {
            const r = await api.post('/api/currencies/refresh');
            toast(r.missing?.length ? `Updated ${r.updated}. No rate for ${r.missing.join(', ')}` : `Updated ${r.updated} rate${r.updated === 1 ? '' : 's'}`);
            draw();
          } catch (err) { toast(err.message, 'error'); e.currentTarget.disabled = false; }
        } }, icon('refresh', 16), 'Fetch today’s rates'))));
  };
  await draw();
  return wrap;
}

// ---------- reminders ----------
async function reminders() {
  const wrap = h('div');
  const draw = async () => {
    const { types, items } = await api.get('/api/channels');
    mount(wrap, card('Reminders', 'Where reminders go. Turn reminders on for each subscription in its edit form. Tally checks once an hour.',
      items.length ? h('ul', { class: 'edit-list' }, items.map((c) => h('li',
        icon('bell', 18),
        h('span', { class: 'grow' }, h('strong', c.name), h('small', { class: 'muted' }, ` · ${types[c.type]?.label}${c.enabled ? '' : ' · paused'}`)),
        h('button', { class: 'btn btn-small btn-ghost', onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await api.post(`/api/channels/${c.id}/test`); toast('Test sent'); } catch (err) { toast(err.message, 'error'); }
          e.currentTarget.disabled = false;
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
      card('API key', 'For scripts and home automation. Send it as “Authorization: Bearer <key>” to any /api address.',
        h('div', { class: 'form-actions' },
          ctx.user.has_api_key ? h('button', { class: 'btn btn-ghost danger-text', onclick: async () => { await api.del('/api/settings/api-key'); ctx.setUser({ ...ctx.user, has_api_key: false }); draw(); } }, 'Revoke key') : null,
          h('button', { class: 'btn btn-ghost', onclick: async () => {
            const { api_key } = await api.post('/api/settings/api-key');
            ctx.setUser({ ...ctx.user, has_api_key: true });
            await openDialog((close) => h('div', { class: 'dialog-body dialog-small' }, h('h2', 'Your API key'), h('p', { class: 'muted' }, 'Copy it now; it won’t be shown again.'),
              h('div', { class: 'copy-row' }, h('input', { readonly: true, value: api_key, 'aria-label': 'API key' }), h('button', { class: 'btn btn-ghost', onclick: () => navigator.clipboard.writeText(api_key).then(() => toast('Copied')) }, 'Copy')),
              h('div', { class: 'dialog-actions' }, h('button', { class: 'btn btn-primary', onclick: () => close() }, 'Done'))));
            draw();
          } }, ctx.user.has_api_key ? 'Replace key' : 'Create key'))));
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
  return h('div', { class: 'stack' },
    card('Account', `Signed in as ${ctx.user.username}${ctx.user.is_admin ? ' (admin)' : ''}.`, form),
    card('Sign out', null, h('button', { class: 'btn btn-ghost', onclick: () => ctx.signOut() }, icon('logout', 16), 'Sign out')));
}

// ---------- admin ----------
async function admin(ctx) {
  const wrap = h('div');
  const draw = async () => {
    const d = await api.get('/api/admin');
    const toggle = h('input', { type: 'checkbox', checked: d.allow_registration, onchange: async () => { await api.put('/api/admin/settings', { allow_registration: toggle.checked }); toast(toggle.checked ? 'Sign-ups open' : 'Sign-ups closed'); } });
    const add = h('form', { class: 'inline-add wrap' },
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
        h('span', { class: 'grow' }, h('strong', u.username), h('small', { class: 'muted' }, `${u.is_admin ? ' · admin' : ''} · ${u.subscriptions} subscriptions · since ${fmtDate(u.created_at.slice(0, 10))}`)),
        u.id !== ctx.user.id ? h('button', { class: 'icon-btn', 'aria-label': `Delete ${u.username}`, onclick: async () => {
          if (await confirmDialog({ title: `Delete ${u.username}?`, text: 'Their subscriptions and settings are deleted too.', confirm: 'Delete', danger: true })) { await api.del(`/api/admin/users/${u.id}`); draw(); }
        } }, icon('trash', 16)) : null))),
      add,
      h('label', { class: 'check' }, toggle, h('span', h('strong', 'Let people sign up'), h('small', 'Anyone who can reach this server can create an account.')))));
  };
  await draw();
  return wrap;
}

void money;
