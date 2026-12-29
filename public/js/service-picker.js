// The Name field of the subscription form, with suggestions of known services.
// Any other name can still be typed. Follows the ARIA combobox (list autocomplete) pattern.
import { h, avatar, field, mount } from './ui.js';
import { getService, searchServices } from './services.js';

export function servicePicker(sub, { onPick }) {
  let service = getService(sub.service);
  let logo = sub.logo;
  let color = sub.color || 'blue';
  let options = [];
  let active = -1;

  const list = h('ul', { class: 'suggest', role: 'listbox', id: 'service-options', 'aria-label': 'Services', hidden: true });
  const status = h('span', { class: 'sr-only', role: 'status' });
  const input = h('input', {
    name: 'name', required: true, maxlength: 120, value: sub.name || '', autofocus: true, autocomplete: 'off', placeholder: 'e.g. Netflix',
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id,
  });
  const preview = h('span', { class: 'picker-preview' });
  const el = field('Name', input);
  el.classList.add('picker');
  const box = h('div', { class: 'picker-box' }, preview);
  input.replaceWith(box);
  box.append(input, list);
  el.append(status);

  const draw = () => mount(preview, avatar({ name: input.value, color, logo, service: service?.id }, 'sm'));

  const highlight = (i) => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i < 0) return input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-activedescendant', list.children[i].id);
    list.children[i].scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    highlight(-1);
  };
  const open = () => {
    options = searchServices(input.value);
    if (!options.length) {
      status.textContent = '';
      return close();
    }
    mount(list, options.map((s, i) => h('li', { role: 'option', id: `service-option-${i}`, 'aria-selected': 'false',
      onclick: () => pick(s) }, avatar({ name: s.name, color: s.color, service: s.id }, 'sm'), h('span', s.name))));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    status.textContent = `${options.length} suggestion${options.length === 1 ? '' : 's'}`;
    highlight(-1);
  };
  const setService = (s) => {
    if (s === service) return;
    service = s;
    onPick(s);
  };
  const pick = (s) => {
    input.value = s.name;
    setService(s);
    status.textContent = '';
    close();
    draw();
  };

  // Keep focus in the field while the list is clicked or scrolled.
  list.addEventListener('mousedown', (e) => e.preventDefault());
  input.addEventListener('input', () => {
    // "Netflix (family)" is still Netflix; "Gym" isn't.
    if (service && !input.value.toLowerCase().includes(service.name.toLowerCase())) setService(null);
    draw();
    if (input.value.trim()) open(); else close();
  });
  input.addEventListener('click', () => { if (list.hidden && !input.value.trim()) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (list.hidden) open();
      if (list.hidden) return;
      // One stop past either end is the field itself, with nothing chosen.
      const stops = options.length + 1;
      highlight(((active + 1 + step + stops) % stops) - 1);
    } else if (e.key === 'Enter' && !list.hidden && active >= 0) {
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === 'Escape' && !list.hidden) {
      // Close the list, not the whole dialog.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  draw();
  return {
    el,
    value: () => service?.id ?? null,
    hasLogo: () => !!(logo || service?.logo),
    setColor: (c) => { color = c; draw(); },
    /** Go back to the first letter, leaving everything else that's filled in. */
    clear: () => { service = null; logo = null; draw(); },
  };
}
