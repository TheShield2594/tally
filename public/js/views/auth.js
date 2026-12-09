import { h, icon, logo, field, showFormError, toast } from '../ui.js';
import { api } from '../api.js';

export function authScreen(status, onDone) {
  let mode = status.needs_setup ? 'setup' : 'login';
  let ticket = null;
  const root = h('main', { class: 'auth' });

  const signIn = async (body) => {
    const res = await api.post('/api/auth/login', body);
    if (res.two_factor) {
      ticket = res.ticket;
      mode = 'code';
      draw();
      return;
    }
    onDone(res.user);
  };

  const draw = () => {
    if (mode === 'code') return drawCode();
    const setup = mode === 'setup';
    const register = mode === 'register';
    const demo = status.demo;
    const form = h('form', { class: 'auth-card form' },
      h('div', { class: 'auth-brand' }, logo(44), h('span', { class: 'wordmark' }, 'Tally')),
      h('h1', setup ? 'Welcome to Tally' : register ? 'Create an account' : 'Sign in'),
      h('p', { class: 'muted' }, setup ? 'Create the first account. It will be the admin.' : register ? 'Track your own subscriptions on this server.' : 'Every subscription, in one place.'),
      demo ? h('div', { class: 'demo-box' },
        h('div', h('strong', 'This is a demo'), h('p', { class: 'small' }, `Sign in with `, h('code', demo.username), ' and ', h('code', demo.password), '. Sample data resets every hour, and anything that sends messages or uploads files is turned off.')),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try { await signIn({ username: demo.username, password: demo.password }); } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
        } }, 'Try the demo', icon('right', 18))) : null,
      field('Username', h('input', { name: 'username', autocomplete: 'username', required: true, autofocus: !demo, autocapitalize: 'none', spellcheck: 'false' })),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: setup || register ? 'new-password' : 'current-password', required: true, minlength: setup || register ? 8 : null }),
        setup || register ? 'At least 8 characters.' : null),
      setup || register ? field('Main currency', h('input', { name: 'main_currency', value: guessCurrency(), maxlength: 3, required: true, class: 'upper' }), 'Three letters, like USD or EUR. You can change it later.') : null,
      h('button', { class: ['btn', 'btn-block', demo ? 'btn-ghost' : 'btn-primary'], type: 'submit' }, setup ? 'Create account' : register ? 'Sign up' : 'Sign in'),
      !setup && status.registration_open
        ? h('p', { class: 'auth-switch' }, register ? 'Have an account? ' : 'New here? ',
          h('button', { type: 'button', class: 'link-btn', onclick: () => { mode = register ? 'login' : 'register'; draw(); } }, register ? 'Sign in' : 'Create an account'))
        : null);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        if (setup || register) onDone((await api.post('/api/auth/register', body)).user);
        else await signIn(body);
      } catch (err) {
        showFormError(form, err);
        btn.disabled = false;
      }
    });
    root.replaceChildren(form);
    form.querySelector('[autofocus]')?.focus();
  };

  const drawCode = () => {
    let recovery = false;
    const input = h('input', { name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', pattern: '[0-9 ]*', maxlength: 7, required: true, autofocus: true, class: 'code-input', 'aria-label': 'Code' });
    const label = h('label', { for: 'f-code' }, 'Code from your authenticator app');
    input.id = 'f-code';
    const toggle = h('button', { type: 'button', class: 'link-btn', onclick: () => {
      recovery = !recovery;
      label.textContent = recovery ? 'Recovery code' : 'Code from your authenticator app';
      Object.assign(input, { inputMode: recovery ? 'text' : 'numeric', maxLength: 12, value: '' });
      input.removeAttribute('pattern');
      input.classList.toggle('code-input', !recovery);
      if (!recovery) input.setAttribute('pattern', '[0-9 ]*');
      toggle.textContent = recovery ? 'Use the app instead' : 'Use a recovery code';
      input.focus();
    } }, 'Use a recovery code');
    const form = h('form', { class: 'auth-card form' },
      h('div', { class: 'auth-brand' }, logo(44), h('span', { class: 'wordmark' }, 'Tally')),
      h('h1', 'Two-factor sign-in'),
      h('p', { class: 'muted' }, 'Open your authenticator app and enter the 6-digit code for Tally.'),
      h('div', { class: 'field' }, label, input),
      h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Verify'),
      h('p', { class: 'auth-switch' }, toggle, ' · ', h('button', { type: 'button', class: 'link-btn', onclick: () => { mode = 'login'; draw(); } }, 'Start over')));
    let busy = false; // one verification at a time, or auto-submit could reuse a spent ticket
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const res = await api.post('/api/auth/login/2fa', { ticket, code: input.value });
        if (res.recovery_used) toast(`Recovery code used. ${res.recovery_left} left; make new ones in Settings → Account.`);
        onDone(res.user);
      } catch (err) {
        if (err.status === 401 || err.status === 429) { toast(err.message, 'error'); mode = 'login'; draw(); return; }
        showFormError(form, err);
        input.select();
        btn.disabled = false;
        busy = false;
      }
    });
    // Submit as soon as six digits are in.
    input.addEventListener('input', () => { if (!recovery && /^\d{6}$/.test(input.value.replace(/\s/g, ''))) form.requestSubmit(); });
    root.replaceChildren(form);
    input.focus();
  };

  draw();
  return root;
}

function guessCurrency() {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    const map = { US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', JP: 'JPY', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', IN: 'INR', BR: 'BRL', MX: 'MXN', PL: 'PLN', ZA: 'ZAR', SG: 'SGD', HK: 'HKD', KR: 'KRW', CN: 'CNY' };
    const euro = ['DE', 'FR', 'ES', 'IT', 'NL', 'BE', 'AT', 'PT', 'IE', 'FI', 'GR', 'SK', 'SI', 'LT', 'LV', 'EE', 'LU', 'MT', 'CY', 'HR'];
    return map[region] || (euro.includes(region) ? 'EUR' : 'USD');
  } catch {
    return 'USD';
  }
}
