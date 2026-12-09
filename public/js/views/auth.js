import { h, logo, field, showFormError } from '../ui.js';
import { api } from '../api.js';

export function authScreen(status, onDone) {
  let mode = status.needs_setup ? 'setup' : 'login';
  const root = h('main', { class: 'auth' });

  const draw = () => {
    const setup = mode === 'setup';
    const register = mode === 'register';
    const form = h('form', { class: 'auth-card form' },
      h('div', { class: 'auth-brand' }, logo(44), h('span', { class: 'wordmark' }, 'Tally')),
      h('h1', setup ? 'Welcome to Tally' : register ? 'Create an account' : 'Sign in'),
      h('p', { class: 'muted' }, setup ? 'Create the first account. It will be the admin.' : register ? 'Track your own subscriptions on this server.' : 'Every subscription, in one place.'),
      field('Username', h('input', { name: 'username', autocomplete: 'username', required: true, autofocus: true, autocapitalize: 'none', spellcheck: 'false' })),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: setup || register ? 'new-password' : 'current-password', required: true, minlength: setup || register ? 8 : null }),
        setup || register ? 'At least 8 characters.' : null),
      setup || register ? field('Main currency', h('input', { name: 'main_currency', value: guessCurrency(), maxlength: 3, required: true, class: 'upper' }), 'Three letters, like USD or EUR. You can change it later.') : null,
      h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, setup ? 'Create account' : register ? 'Sign up' : 'Sign in'),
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
        const { user } = await api.post(setup || register ? '/api/auth/register' : '/api/auth/login', body);
        onDone(user);
      } catch (err) {
        showFormError(form, err);
        btn.disabled = false;
      }
    });
    root.replaceChildren(form);
    form.querySelector('[autofocus]')?.focus();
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
