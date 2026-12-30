import { bad } from './http.js';
import { isIsoDate, UNITS } from './dates.js';
import { COLORS } from './domain.js';

export const str = (v, field, { min = 0, max = 200, required = false } = {}) => {
  if (v == null || v === '') {
    if (required) throw bad(`${field} is required`, { field });
    return null;
  }
  if (typeof v !== 'string') throw bad(`${field} must be text`, { field });
  const s = v.trim();
  if (s.length < min) throw bad(`${field} is required`, { field });
  if (s.length > max) throw bad(`${field} is too long (max ${max})`, { field });
  return s || null;
};

export const num = (v, field, { min = -Infinity, max = Infinity, required = false, integer = false } = {}) => {
  if (v == null || v === '') {
    if (required) throw bad(`${field} is required`, { field });
    return null;
  }
  if (typeof v === 'string' ? !v.trim() : typeof v !== 'number') throw bad(`${field} must be a number`, { field });
  const n = typeof v === 'number' ? v : Number(v.replace(',', '.'));
  if (!Number.isFinite(n)) throw bad(`${field} must be a number`, { field });
  if (integer && !Number.isInteger(n)) throw bad(`${field} must be a whole number`, { field });
  if (n < min || n > max) throw bad(`${field} must be between ${min} and ${max}`, { field });
  return n;
};

export const date = (v, field, { required = false } = {}) => {
  if (v == null || v === '') {
    if (required) throw bad(`${field} is required`, { field });
    return null;
  }
  if (!isIsoDate(v)) throw bad(`${field} must be a date (YYYY-MM-DD)`, { field });
  return v;
};

export const bool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

export const currencyCode = (v, field = 'Currency') => {
  const s = str(v, field, { required: true, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(s)) throw bad(`${field} must be a three-letter code like USD`, { field });
  return s;
};

export const url = (v, field = 'Website') => {
  const s = str(v, field, { max: 500 });
  if (!s) return null;
  let u;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw bad(`${field} is not a valid address`, { field });
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw bad(`${field} must start with http or https`, { field });
  return u.toString();
};

export const unit = (v) => {
  const s = v || 'month';
  if (!UNITS.includes(s)) throw bad('Billing cycle is not valid', { field: 'interval_unit' });
  return s;
};

/** Days before a payment to send reminders: [7, 1], "7, 1" or a single number. Largest first, no repeats. */
export const reminderDays = (v, field = 'Reminder days') => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,;]+/).filter(Boolean) : v == null ? [] : [v];
  if (!list.length) throw bad(`${field} is required`, { field });
  const days = [...new Set(list.map((x) => num(x, field, { required: true, min: 0, max: 60, integer: true })))].sort((a, b) => b - a);
  if (days.length > 5) throw bad(`${field} can list up to 5 reminders`, { field });
  return days;
};

export const color = (v) => (COLORS.includes(v) ? v : 'blue');
