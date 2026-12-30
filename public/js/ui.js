// DOM helpers, formatting and shared widgets. Text is always set with
// textContent, never innerHTML, so names typed by users can't inject markup.

import { getService } from './services.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'rect', 'g', 'line', 'text', 'circle', 'defs', 'pattern', 'title', 'polyline']);

export function h(tag, attrs, ...children) {
  const isSvg = SVG_TAGS.has(tag);
  const el = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' && !isSvg) el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Replace what's in `el`. If focus was inside, it moves to the matching new control. */
export function mount(el, ...children) {
  const key = focusKey(el);
  el.replaceChildren();
  append(el, children);
  restoreFocus(el, key);
  return el;
}

// ---------- keeping keyboard focus across redraws ----------
const FOCUSABLE = 'a[href], button, input, select, textarea, summary';
// Browsers drop focus when a control is disabled or removed, so remember where it was.
let lastFocused = null;
document.addEventListener('focusin', (e) => { lastFocused = e.target; });

const focusLost = () => !document.activeElement || document.activeElement === document.body;
const focusId = (el) => `${el.tagName}|${el.dataset.focus || el.getAttribute('aria-label') || el.getAttribute('name') || el.textContent}`;

/** Describes the focused control inside `el`, so its replacement can be found. Null if focus is elsewhere. */
export function focusKey(el) {
  const held = focusLost() ? lastFocused : document.activeElement;
  if (!held || held === el || !el.isConnected || !el.contains(held)) return null;
  const id = focusId(held);
  return { id, nth: [...el.querySelectorAll(FOCUSABLE)].filter((e) => focusId(e) === id).indexOf(held) };
}

/** Focus the control `key` describes or, if it's gone, the nearest heading. */
export function restoreFocus(el, key) {
  if (!key || !el.isConnected) return;
  const same = [...el.querySelectorAll(FOCUSABLE)].filter((e) => focusId(e) === key.id && !e.disabled);
  let target = same[key.nth] || same[0];
  if (!target) {
    target = el.querySelector('h1, h2') || el.closest('main, dialog');
    if (target && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  }
  target?.focus({ preventScroll: true });
}

/** Turn a button back on after its work is done, giving back the focus it lost while disabled. */
export function enable(btn) {
  btn.disabled = false;
  if (focusLost() && lastFocused === btn) btn.focus({ preventScroll: true });
}

// ---------- icons (simple strokes, drawn for this app) ----------
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  calendar: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 2v4M16 2v4',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7',
  pause: 'M9 5v14M15 5v14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  up: 'M12 19V5M6 11l6-6 6 6',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
};

export function icon(name, size = 20) {
  return h('svg', { class: 'icon', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    h('path', { d: ICONS[name] || '' }));
}

export function logo(size = 32) {
  return h('img', { src: '/assets/logo.svg', width: size, height: size, alt: '', class: 'brand-mark' });
}

// ---------- formatting ----------
export function money(amount, currency, opts = {}) {
  if (amount == null || Number.isNaN(amount)) return '–';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, ...opts }).format(amount);
  } catch {
    return `${Number(amount).toFixed(2)} ${currency}`;
  }
}

export function moneyShort(amount, currency) {
  return money(amount, currency, Math.abs(amount) >= 1000 ? { maximumFractionDigits: 0 } : {});
}

export function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function fmtDate(s, opts = { month: 'short', day: 'numeric' }) {
  if (!s) return '–';
  const d = parseDate(s);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, sameYear || opts.year ? opts : { ...opts, year: 'numeric' });
}

export function relDays(days) {
  if (days == null) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days < 0) return `${-days} days ago`;
  if (days < 14) return `in ${days} days`;
  if (days < 60) return `in ${Math.round(days / 7)} weeks`;
  return `in ${Math.round(days / 30)} months`;
}

const UNIT_LABEL = { day: ['day', 'days', 'Daily'], week: ['week', 'weeks', 'Weekly'], month: ['month', 'months', 'Monthly'], year: ['year', 'years', 'Yearly'] };
export function cycleLabel(unit, count = 1) {
  if (unit === 'once') return 'One-time';
  const [one, many, adj] = UNIT_LABEL[unit] || UNIT_LABEL.month;
  return count === 1 ? adj : `Every ${count} ${many}`;
}
export function perUnit(unit, count = 1) {
  if (unit === 'once') return '';
  const [one, many] = UNIT_LABEL[unit] || UNIT_LABEL.month;
  return count === 1 ? `/${one === 'month' ? 'mo' : one === 'year' ? 'yr' : one === 'week' ? 'wk' : 'day'}` : ` / ${count} ${many}`;
}

// ---------- pieces ----------
/** A subscription's picture: its own logo, else the known service's, else its first letter. */
export function avatar(sub, size = 'md') {
  const letter = (sub.name || '?').trim().charAt(0).toUpperCase();
  const src = sub.logo ? `/logos/${sub.logo}` : getService(sub.service)?.logo ? `/services/${sub.service}.svg` : null;
  return h('span', { class: ['avatar', `avatar-${size}`, `tint-${sub.color || 'blue'}`], 'aria-hidden': 'true' },
    src ? h('img', { src, alt: '', loading: 'lazy', onerror: (e) => e.currentTarget.replaceWith(letter) }) : letter);
}

export function badge(text, kind = 'neutral', iconName) {
  return h('span', { class: ['badge', `badge-${kind}`] }, iconName && icon(iconName, 12), text);
}

export function subBadges(s) {
  const out = [];
  if (s.flags.includes('overdue')) out.push(badge(`Overdue ${-s.days_until}d`, 'overdue'));
  else if (s.flags.includes('renewing')) out.push(badge(s.days_until === 0 ? 'Renews today' : `Renews ${relDays(s.days_until)}`, 'renewing'));
  if (s.flags.includes('price_up')) out.push(badge('Price went up', 'overdue', 'up'));
  if (s.flags.includes('trial')) out.push(badge(s.trial_days === 0 ? 'Trial ends today' : `Trial · ${s.trial_days}d left`, 'info'));
  if (s.flags.includes('cancelling')) out.push(badge(`Ends ${fmtDate(s.cancel_at)}`, 'neutral'));
  if (s.flags.includes('paused')) out.push(badge(s.resume_at ? `Paused until ${fmtDate(s.resume_at)}` : 'Paused', 'neutral', 'pause'));
  if (s.flags.includes('cancelled')) out.push(badge('Cancelled', 'neutral'));
  return out;
}

export function emptyState(title, text, action) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, logo(44)), h('h3', title), text && h('p', text), action);
}

export function spinner() {
  return h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spin' }), h('span', { class: 'sr-only' }, 'Loading'));
}

// ---------- toast ----------
// Screen readers only announce changes to a live region that's already on the page, and an open
// modal dialog hides everything outside it. So the page and each dialog have their own region.
const liveRegion = (cls) => h('div', { class: cls, role: 'status', 'aria-live': 'polite' });
const pageToasts = document.body.appendChild(liveRegion('toasts'));
const announcer = document.body.appendChild(liveRegion('sr-only'));
const toastHost = () => [...document.querySelectorAll('dialog[open] > .toasts')].pop() || pageToasts;

export function toast(message, kind = 'ok') {
  const t = h('div', { class: ['toast', `toast-${kind}`] }, message);
  toastHost().append(t);
  const shown = kind === 'error' ? 8000 : 4000;
  setTimeout(() => t.classList.add('out'), shown);
  setTimeout(() => t.remove(), shown + 400);
}

/** Tell screen readers about a change that sighted people can see. */
export function announce(message) {
  announcer.textContent = message;
}

// ---------- dialogs ----------
/** Opens a modal <dialog>. `build(close)` returns its content. Resolves with the close value. */
// `canDismiss` can hold the dialog open (against Escape and backdrop clicks) while work is in flight.
export function openDialog(build, { className = '', label, canDismiss = () => true } = {}) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: ['dialog', className], 'aria-label': label });
    const toasts = liveRegion('toasts');
    const opener = focusLost() ? lastFocused : document.activeElement;
    const openerKey = focusKey(document.getElementById('app'));
    let value;
    const close = (v) => { value = v; dlg.close(); };
    dlg.addEventListener('close', () => {
      dlg.remove();
      toastHost().append(...toasts.childNodes); // messages outlive the dialog they came from
      if (focusLost()) {
        lastFocused = opener;
        if (opener?.isConnected) opener.focus();
        else restoreFocus(document.getElementById('app'), openerKey);
      }
      resolve(value);
    });
    dlg.addEventListener('cancel', (e) => { if (!canDismiss()) e.preventDefault(); });
    // In Chromium, Escape in a date field cancels every open dialog, so close just this one ourselves.
    dlg.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      if (canDismiss()) close();
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg && canDismiss()) close(); });
    dlg.append(build(close), toasts);
    const heading = !label && dlg.querySelector('h2');
    if (heading) {
      heading.id = uid('dialog');
      dlg.setAttribute('aria-labelledby', heading.id);
    }
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector('[autofocus]')?.focus();
  });
}

export function confirmDialog({ title, text, confirm = 'Confirm', danger = false }) {
  return openDialog((close) => h('div', { class: 'dialog-body dialog-small' },
    h('h2', title),
    text && h('p', { class: 'muted' }, text),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => close(false) }, 'Cancel'),
      h('button', { class: ['btn', danger ? 'btn-danger' : 'btn-primary'], type: 'button', autofocus: true, onclick: () => close(true) }, confirm))));
}

const uid = (prefix) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

export function field(label, control, hint) {
  const id = control.id || (control.id = uid('f'));
  if (hint) control.setAttribute('aria-describedby', `${id}-hint`);
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('small', { class: 'hint', id: `${id}-hint` }, hint));
}

export function select(name, options, value, attrs = {}) {
  return h('select', { name, ...attrs }, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, label)));
}

/** Show a server validation error next to the matching field, or as a toast. */
export function showFormError(form, err) {
  form.querySelectorAll('.field-error').forEach((e) => e.remove());
  form.querySelectorAll('[aria-invalid]').forEach((e) => {
    e.removeAttribute('aria-invalid');
    const rest = (e.getAttribute('aria-describedby') || '').split(' ').filter((id) => id && !id.endsWith('-error'));
    if (rest.length) e.setAttribute('aria-describedby', rest.join(' ')); else e.removeAttribute('aria-describedby');
  });
  const input = err.field && form.querySelector(`[name="${err.field}"]`);
  const box = input?.closest('.field');
  if (box) {
    input.id ||= uid('f');
    const id = `${input.id}-error`;
    box.append(h('small', { class: 'field-error', id }, err.message));
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', [id, input.getAttribute('aria-describedby')].filter(Boolean).join(' '));
    // An error in "More options" can't take focus while that section is closed.
    const section = input.closest('details');
    if (section) section.open = true;
    input.focus();
  } else {
    toast(err.message, 'error');
  }
}

export const COLORS = ['blue', 'lavender', 'mint', 'gray', 'peach', 'rose'];

export function colorPicker(name, value) {
  return h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Color' },
    COLORS.map((c) => h('label', { class: ['swatch', `tint-${c}`], title: c },
      h('input', { type: 'radio', name, value: c, checked: (value || 'blue') === c }),
      h('span', { class: 'sr-only' }, c))));
}
