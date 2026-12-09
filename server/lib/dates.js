// Calendar-date helpers. Dates are plain 'YYYY-MM-DD' strings so that
// billing never shifts because of time zones or daylight saving.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s) {
  if (typeof s !== 'string') return false;
  const m = ISO.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  // Years before 1000 aren't billing dates, and Date.UTC misreads years 0–99.
  return y >= 1000 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function parse(s) {
  const m = ISO.exec(s);
  if (!m) throw new Error(`Invalid date: ${s}`);
  return { y: +m[1], m: +m[2], d: +m[3] };
}

export function format({ y, m, d }) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Today's date in the server's local time zone (set TZ to change it). */
export function today(now = new Date()) {
  return format({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });
}

function toEpochDay(s) {
  const { y, m, d } = parse(s);
  return Date.UTC(y, m - 1, d) / 86400000;
}

function fromEpochDay(n) {
  const dt = new Date(n * 86400000);
  return format({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

export function addDays(s, n) {
  return fromEpochDay(toEpochDay(s) + n);
}

/** Whole days from a to b (positive when b is later). */
export function diffDays(a, b) {
  return toEpochDay(b) - toEpochDay(a);
}

/**
 * Add months, keeping the billing day where the month allows it.
 * anchorDay lets a subscription billed on the 31st come back to the 31st
 * after passing through a shorter month.
 */
export function addMonths(s, n, anchorDay) {
  const { y, m, d } = parse(s);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const want = anchorDay || d;
  return format({ y: ny, m: nm, d: Math.min(want, daysInMonth(ny, nm)) });
}

export const UNITS = ['day', 'week', 'month', 'year', 'once'];

/** The billing date one cycle after `s`. Returns null for one-time purchases. */
export function nextCycle(s, unit, count = 1, anchorDay) {
  count = Math.max(1, count | 0);
  let next;
  switch (unit) {
    case 'day': next = addDays(s, count); break;
    case 'week': next = addDays(s, 7 * count); break;
    case 'month': next = addMonths(s, count, anchorDay); break;
    case 'year': next = addMonths(s, 12 * count, anchorDay); break;
    case 'once': return null;
    default: throw new Error(`Unknown billing unit: ${unit}`);
  }
  // Dates stop at 9999-12-31; there is no next cycle past it.
  return next.length === 10 ? next : null;
}

/** The billing date one cycle before `s`. */
export function prevCycle(s, unit, count = 1, anchorDay) {
  count = Math.max(1, count | 0);
  switch (unit) {
    case 'day': return addDays(s, -count);
    case 'week': return addDays(s, -7 * count);
    case 'month': return addMonths(s, -count, anchorDay);
    case 'year': return addMonths(s, -12 * count, anchorDay);
    default: return null;
  }
}

/** The first billing date strictly after `after`, on the schedule that passes through `known`. */
export function firstAfter(known, after, unit, count, anchorDay) {
  if (unit === 'day' || unit === 'week') {
    // Fixed-length cycles: jump straight there, however far apart the dates are.
    const step = Math.max(1, count | 0) * (unit === 'week' ? 7 : 1);
    const k = Math.floor(diffDays(known, after) / step) + 1;
    return addDays(known, k * step);
  }
  let cur = known;
  let guard = 0;
  while (cur > after && guard++ < 50000) cur = prevCycle(cur, unit, count, anchorDay);
  while (cur <= after && guard++ < 100000) cur = nextCycle(cur, unit, count, anchorDay);
  return cur;
}

/** Average number of payments per month, for normalising costs. */
export function paymentsPerMonth(unit, count = 1) {
  count = Math.max(1, count | 0);
  switch (unit) {
    case 'day': return 365.25 / 12 / count;
    case 'week': return 365.25 / 12 / 7 / count;
    case 'month': return 1 / count;
    case 'year': return 1 / 12 / count;
    default: return 0;
  }
}

/**
 * Every billing date from `first` that falls within [from, to], inclusive.
 * `first` is a known billing date; dates before it are not produced.
 */
export function occurrences(first, unit, count, anchorDay, from, to, limit = 1000) {
  const out = [];
  if (!first) return out;
  let cur = first;
  let guard = 0;
  while (cur && cur <= to && guard++ < 100000) {
    if (cur >= from) {
      out.push(cur);
      if (out.length >= limit) break;
    }
    if (unit === 'once') break;
    cur = nextCycle(cur, unit, count, anchorDay);
  }
  return out;
}

export function startOfMonth(s) {
  const { y, m } = parse(s);
  return format({ y, m, d: 1 });
}

export function endOfMonth(s) {
  const { y, m } = parse(s);
  return format({ y, m, d: daysInMonth(y, m) });
}
