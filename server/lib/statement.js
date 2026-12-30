// Finds subscriptions in a bank statement (CSV). Everything here works on the text it's given and
// returns suggestions; nothing is stored.
import * as D from './dates.js';
import { bad } from './http.js';
import { parseCsv } from './transfer.js';
import { SERVICES, getService } from '../../public/js/services.js';

const MAX_ROWS = 50_000;
const MAX_COLUMNS = 100;
const tooWide = (rows) => rows.some((r) => r.length > MAX_COLUMNS);

// ---------- reading the file ----------
/** Banks still export in older encodings; fall back when it isn't valid UTF-8. */
export function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

const mostCommon = (list) => {
  const counts = new Map();
  for (const x of list) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0] ?? [undefined, 0];
};

/** The separator that splits the first lines into the most columns, most consistently. */
function splitRows(text) {
  const head = text.split(/\r?\n/).slice(0, 40).join('\n');
  let best = [',', 0, false];
  for (const sep of [',', ';', '\t', '|']) {
    const rows = parseCsv(head, sep);
    if (tooWide(rows)) continue;
    const widths = rows.map((r) => r.length);
    const [width, count] = mostCommon(widths.filter((w) => w > 1));
    const score = width ? (count / widths.length) * (width - 1) : 0;
    // The right one splits the header like the lines under it. Commas inside descriptions don't.
    const first = rows.findIndex(looksLikeData);
    const fits = first > 0 && rows[first - 1].length > 1 && Math.abs(rows[first - 1].length - rows[first].length) <= 1;
    if (score > 0 && (fits === best[2] ? score > best[1] : fits)) best = [sep, score, fits];
  }
  return parseCsv(text, best[0]);
}

// ---------- values ----------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const fullYear = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
const iso = (y, m, d) => {
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return D.isIsoDate(s) ? s : null;
};

/** Read a date. `order` ('dmy' or 'mdy') settles ones like 03/04/2026. */
export function readDate(value, order = 'dmy') {
  const s = String(value ?? '').trim().toLowerCase();
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s))) return iso(m[1], m[2], m[3]);
  if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return iso(m[1], m[2], m[3]);
  if ((m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?!\d)/.exec(s))) return order === 'mdy' ? iso(fullYear(m[3]), m[1], m[2]) : iso(fullYear(m[3]), m[2], m[1]);
  if ((m = /^(\d{1,2})[-/. ]+([a-z]{3})[a-z]*\.?[-/, ]+(\d{4}|\d{2})(?!\d)/.exec(s))) return iso(fullYear(m[3]), MONTHS.indexOf(m[2]) + 1, m[1]);
  if ((m = /^([a-z]{3})[a-z]*\.? +(\d{1,2}),? +(\d{4}|\d{2})(?!\d)/.exec(s))) return iso(fullYear(m[3]), MONTHS.indexOf(m[1]) + 1, m[2]);
  return null;
}

/** Whether days or months come first in a column of dates. `fallback` is used when nothing tells. */
function dateOrder(values, fallback) {
  let dots = 0;
  for (const v of values) {
    const m = /^\s*(\d{1,2})([-/. ])(\d{1,2})[-/. ]\d{2,4}/.exec(v);
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    if (Number(m[3]) > 12) return 'mdy';
    if (m[2] === '.') dots++;
  }
  if (dots) return 'dmy';
  // Statements run in date order, so the right reading is the one that jumps about less.
  const jumps = (order) => {
    const dates = values.map((v) => readDate(v, order)).filter(Boolean);
    let ups = 0;
    let downs = 0;
    for (let i = 1; i < dates.length; i++) { if (dates[i] > dates[i - 1]) ups++; else if (dates[i] < dates[i - 1]) downs++; }
    return Math.min(ups, downs);
  };
  const [dmy, mdy] = [jumps('dmy'), jumps('mdy')];
  return dmy === mdy ? fallback : dmy < mdy ? 'dmy' : 'mdy';
}

// Digits and separators, with whatever sign, currency or DR/CR mark the bank puts around them.
const AMOUNT = /^[-+−(]?\s*(?:[A-Z]{3}|\p{Sc}|[A-Z]{1,2}\p{Sc})?\s*[-+−]?\s*(\d[\d.,'’\s]*)\s*(?:[A-Z]{3}|\p{Sc})?\s*\)?\s*([-−]|CR|DR)?$/iu;

/** The parts of an amount, or null. Spaces are collapsed and long text is ruled out first: the pattern is slow on both. */
function matchAmount(value) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  const m = s.length <= 40 ? AMOUNT.exec(s) : null;
  return m && { s, digits: m[1].trim(), mark: m[2] ?? '' };
}

/** Read an amount, given the column's decimal mark. Null when it isn't one. */
export function readAmount(value, decimal = '.') {
  const m = matchAmount(value);
  if (!m) return null;
  const { s, mark } = m;
  const digits = m.digits.replace(decimal === ',' ? /[.'’\s]/g : /[,'’\s]/g, '').replace(',', '.');
  const n = Number(digits);
  if (!Number.isFinite(n)) return null;
  const negative = /^[-−(]|^\D*[-−]\s*\d/.test(s) || /[-−)]$/.test(s) || /dr$/i.test(mark);
  return negative ? -n : n;
}

function decimalMark(values) {
  let comma = 0;
  let dot = 0;
  for (const v of values) {
    const digits = matchAmount(v)?.digits;
    const last = digits && /([.,])(\d+)$/.exec(digits);
    if (!last) continue;
    const both = digits.includes('.') && digits.includes(',');
    if (!both && last[2].length === 3) continue; // 1.234 could be either
    if (last[1] === ',') comma++; else dot++;
  }
  return comma > dot ? ',' : '.';
}

// ---------- which column is which ----------
const HEADERS = {
  date: /\b(date|datum|fecha|data|buchungstag|valuta|posted)\b|date$/i,
  description: /\b(description|details?|merchant|payee|name|narrative|memo|reference|particulars|text|verwendungszweck|beguenstigter|begünstigter|empfänger|libell[ée]|concepto|descrizione|omschrijving|naam|beskrivning|transaction)\b/i,
  amount: /\b(amount|value|betrag|montant|importe|importo|bedrag|belopp|sum)\b/i,
  debit: /\b(debit|withdrawals?|paid out|money out|soll|d[ée]bit|cargo|addebiti?|af|charges?)\b/i,
  credit: /\b(credit|deposits?|paid in|money in|haben|cr[ée]dit|abono|accrediti?|bij)\b/i,
  currency: /\b(currency|währung|waehrung|devise|moneda|valuta|munt)\b/i,
};
const DIRECTION = /^(debit|credit|dr|cr|d|c|db|out|in|af|bij|soll|haben|s|h)$/i;
const OUTGOING = /^(debit|dr|d|db|out|af|soll|s)$/i;

function guessColumns(header, rows) {
  const width = Math.max(header.length, ...rows.map((r) => r.length));
  const sample = rows.slice(0, 200);
  const cols = Array.from({ length: width }, (_, i) => {
    const filled = sample.map((r) => (r[i] ?? '').trim()).filter(Boolean);
    const share = (test) => (filled.length ? filled.filter(test).length / filled.length : 0);
    return {
      i, title: header[i] ?? '', filled: filled.length,
      dates: share((x) => readDate(x, 'dmy') || readDate(x, 'mdy')),
      amounts: share((x) => readAmount(x) !== null && !readDate(x)),
      directions: share((x) => DIRECTION.test(x)),
      words: filled.reduce((a, x) => a + x.replace(/[^\p{L}]/gu, '').length, 0) / (filled.length || 1),
      codes: share((x) => /^[A-Z]{3}$/.test(x)),
    };
  });
  const named = (key, ok) => cols.find((c) => HEADERS[key].test(c.title) && ok(c));
  const isAmount = (c) => c.amounts > 0.9;
  const isEmptyOrAmount = (c) => isAmount(c) || !c.filled;
  const index = (c) => c?.i ?? null;

  const date = named('date', (c) => c.dates > 0.8) ?? cols.find((c) => c.dates > 0.8);
  const direction = cols.find((c) => c.directions > 0.95);
  const debit = named('debit', (c) => isAmount(c) && c !== direction);
  const credit = debit && named('credit', (c) => isEmptyOrAmount(c) && c !== debit);
  const amount = debit && credit ? null : named('amount', isAmount) ?? debit ?? cols.find((c) => isAmount(c) && c !== date);
  const taken = [date, debit, credit, amount, direction];
  const text = cols.filter((c) => !taken.includes(c) && c.words >= 3 && c.codes < 0.9);
  // "Name" beats "Reference" when both fit; a column of long text beats a short code.
  const description = text.filter((c) => HEADERS.description.test(c.title)).sort((a, b) => b.words - a.words)[0] ?? text.sort((a, b) => b.words - a.words)[0];
  const currency = named('currency', (c) => c.codes > 0.9) ?? cols.find((c) => c.codes > 0.95);
  return {
    date: index(date), description: index(description),
    amount: index(amount), debit: amount ? null : index(debit), direction: amount ? index(direction) : null, currency: index(currency),
  };
}

/** Whether a row has a date and an amount. */
function looksLikeData(r) {
  return r.some((c) => readDate(c, 'dmy') || readDate(c, 'mdy')) && r.some((c) => readAmount(c) !== null && !readDate(c));
}

/** The header row and the transactions under it. Some banks put account details above the header. */
function findTable(all) {
  const first = all.findIndex((r) => r.length > 1 && looksLikeData(r));
  if (first < 0) throw bad('No transactions found in that file. It needs columns for the date, description and amount.');
  const above = all[first - 1];
  const header = above && above.length > 1 && above.length >= all[first].length - 1 && !above.some((c) => readDate(c)) ? above : [];
  return { header: header.map((c) => c.trim()), rows: all.slice(first) };
}

// ---------- descriptions ----------
const norm = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\+/g, ' plus ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Words banks and card processors add, which say nothing about who was paid.
const NOISE = new Set(`pos card purchase payment recurring debit credit direct visa mastercard mc maestro checkcard online web www http https com net org io ai so app labs inc llc ltd limited gmbh ag sa bv ab
  paypal pp sq sqc tst sp stripe klarna sumup dd ddr des dues indn ppd ach sepa lastschrift kartenzahlung transaction ref reference id mandate autopay bill billing subscription subscr membership monthly annual yearly
  help support usa us uk gb de fr es nl ie ca au lu eu europe international intl the of at to for on by from and`.split(/\s+/));
const isNoise = (w) => NOISE.has(w) || /\d/.test(w);

// Names that are also everyday words: they only count when nothing else is in the description.
const COMMON = new Set(['box', 'ring', 'sky', 'orange', 'render', 'linear', 'medium', 'kick', 'ghost', 'hey', 'o2', 'sketch', 'slack', 'notion', 'cursor', 'proton', 'zoom', 'peacock',
  'mega', 'nebula', 'railway', 'pandora', 'tidal', 'claude', 'costco', 'bumble', 'suno', 'wix']);
// What statements call a service when it isn't its name.
const ALIASES = [['openai', 'chatgpt'], ['primevideo', 'amazon-prime'], ['amznprime', 'amazon-prime'], ['nytimes', 'the-new-york-times'], ['nytdigital', 'the-new-york-times'],
  ['microsoft365', 'microsoft-365'], ['msoffice', 'microsoft-365'], ['playstationnetwork', 'playstation-plus'], ['uberone', 'uber-one'], ['googleyoutube', 'youtube-premium'], ['disneyplus', 'disney-plus']];
const squash = (s) => norm(s).replaceAll(' ', '');
const KNOWN = [...SERVICES.map((s) => [squash(s.name), s.id]), ...ALIASES].sort((a, b) => b[0].length - a[0].length);

/** The known service a description is about, or null when it isn't clear. */
export function findService(description) {
  const words = norm(description).split(' ').filter(Boolean);
  const runs = new Set();
  for (let i = 0; i < words.length; i++) for (let n = 1; n <= 5 && i + n <= words.length; n++) runs.add(words.slice(i, i + n).join(''));
  for (const [name, id] of KNOWN) {
    if (COMMON.has(id)) {
      const rest = words.filter((w) => !isNoise(w) || w === name);
      if (rest.length && rest.join('') === name) return getService(id);
    } else if (runs.has(name) || (name.length >= 6 && words.some((w) => w.startsWith(name) && /^\w{0,2}\d/.test(w.slice(name.length))))) {
      return getService(id); // "spotifyp1a2b3" is Spotify with a reference stuck to it
    }
  }
  return null;
}

/** Who was paid, without dates, card numbers and references. */
function merchantKey(description) {
  const words = norm(description).split(' ');
  const useful = words.filter((w) => w.length > 1 && !isNoise(w));
  return (useful.length ? useful : words).slice(0, 3).join(' ');
}
const titleCase = (s) => s.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());

// ---------- repeating payments ----------
// Days between payments, how far off they can be (weekends, short months), and how many it takes to be sure.
const CYCLES = [
  { unit: 'week', count: 1, days: 7, slack: 1, min: 4 },
  { unit: 'week', count: 2, days: 14, slack: 2, min: 4 },
  { unit: 'week', count: 4, days: 28, slack: 0, min: 4 },
  { unit: 'month', count: 1, days: 30.4, slack: 4.5, min: 3 },
  { unit: 'month', count: 3, days: 91, slack: 6, min: 3 },
  { unit: 'month', count: 6, days: 182, slack: 8, min: 3 },
  { unit: 'year', count: 1, days: 365, slack: 10, min: 2 },
];

function findCycle(dates, known) {
  const gaps = dates.slice(1).map((d, i) => D.diffDays(dates[i], d));
  if (!gaps.length) return null;
  return CYCLES.find((c) => {
    if (dates.length < (known ? Math.min(c.min, c.unit === 'week' ? 3 : 2) : c.min)) return false;
    const steady = gaps.filter((g) => Math.abs(g - c.days) <= c.slack).length;
    // One payment missing from the file (or paid another way) leaves a double gap.
    const doubled = gaps.filter((g) => Math.abs(g - 2 * c.days) <= c.slack + 1).length;
    return steady > 0 && steady + Math.min(doubled, 1) >= gaps.length * 0.8 && steady >= doubled;
  }) ?? null;
}

/** Split one merchant's payments into runs of similar amounts: two plans from the same shop are two subscriptions. */
function byAmount(payments) {
  const runs = [];
  for (const p of payments) {
    // Compare with the latest amount, so a price that creeps up stays in one run.
    const near = runs.filter((r) => Math.abs(p.amount - r.at(-1).amount) <= Math.max(r.at(-1).amount * 0.25, 0.5))
      .sort((a, b) => Math.abs(a.at(-1).amount - p.amount) - Math.abs(b.at(-1).amount - p.amount))[0];
    if (near) near.push(p); else runs.push([p]);
  }
  return runs;
}

/** An existing subscription this looks like, and whether it's the same plan or only the same company. */
function findTracked(suggestion, key, subs) {
  const has = (a, b) => a.length > 2 && ` ${b} `.includes(` ${a} `);
  const same = subs.filter((s) => (suggestion.service && s.service === suggestion.service) || has(norm(s.name), norm(suggestion.name)) || has(norm(suggestion.name), norm(s.name)) || has(norm(s.name), key));
  const samePlan = (s) => s.currency === suggestion.currency && s.interval_unit === suggestion.interval_unit && s.interval_count === suggestion.interval_count
    && Math.abs(s.price - suggestion.price) <= Math.max(s.price * 0.25, 0.5);
  const plan = same.filter(samePlan).sort((a, b) => Math.abs(a.price - suggestion.price) - Math.abs(b.price - suggestion.price))[0];
  const found = plan ?? same[0];
  return found ? { id: found.id, name: found.name, status: found.status, same_plan: !!plan } : null;
}

export function findSubscriptions(payments, { today, subs = [] }) {
  const groups = new Map();
  for (const p of payments) {
    const service = findService(p.description);
    const key = service ? `service:${service.id}` : merchantKey(p.description);
    if (!key) continue;
    const group = `${key}|${p.currency}`;
    if (!groups.has(group)) groups.set(group, { key, service, payments: [] });
    groups.get(group).payments.push(p);
  }
  const lastSeen = payments.reduce((a, p) => (p.date > a ? p.date : a), '');
  const out = [];
  for (const { key, service, payments: list } of groups.values()) {
    for (const run of byAmount(list.sort((a, b) => a.date.localeCompare(b.date)))) {
      const cycle = findCycle(run.map((p) => p.date), !!service);
      if (!cycle) continue;
      const last = run.at(-1);
      // Payments slip past weekends, so the usual day says more than the latest one.
      const [day] = cycle.unit === 'week' ? [null] : mostCommon(run.map((p) => Number(p.date.slice(8, 10))));
      const next = D.firstAfter(cycle.unit === 'week' ? last.date : D.addMonths(last.date, 0, day), D.addDays(today, -1) > last.date ? D.addDays(today, -1) : last.date, cycle.unit, cycle.count, day);
      const s = {
        name: service?.name ?? titleCase(key), service: service?.id ?? null, description: last.description,
        price: last.amount, currency: last.currency, interval_unit: cycle.unit, interval_count: cycle.count, next_payment: next, billing_day: day,
        times: run.length, first_seen: run[0].date, last_seen: last.date,
        // The next one should already be in the file, and isn't.
        stopped: D.diffDays(last.date, lastSeen) > cycle.days + cycle.slack + 5,
      };
      s.tracked = findTracked(s, key, subs);
      out.push(s);
    }
  }
  return out.sort((a, b) => !!a.tracked - !!b.tracked || a.stopped - b.stopped || a.name.localeCompare(b.name));
}

// ---------- the whole thing ----------
/**
 * Read a statement and suggest subscriptions. `choice` holds what the person picked; anything
 * left out is guessed. Returns the guesses too, so they can be corrected.
 */
export function readStatement(buf, { choice = {}, today, currency, subs }) {
  const all = splitRows(decode(buf));
  // Before anything looks at every cell.
  if (tooWide(all)) throw bad(`That file has more than ${MAX_COLUMNS} columns, so it doesn’t look like a statement.`);
  if (all.length > MAX_ROWS) throw bad(`That file has more than ${MAX_ROWS.toLocaleString('en')} rows. Export a shorter period; a year is plenty.`);
  const { header, rows } = findTable(all);
  const guess = guessColumns(header, rows);
  const width = Math.max(header.length, ...rows.slice(0, 200).map((r) => r.length));
  const column = (key) => {
    if (choice[key] === undefined || choice[key] === null) return guess[key];
    if (choice[key] === '') return null;
    const n = Number(choice[key]);
    if (!Number.isInteger(n) || n < 0 || n >= width) throw bad('Unknown column');
    return n;
  };
  const map = { date: column('date'), description: column('description'), amount: column('amount'), currency: guess.currency, direction: guess.direction };
  // A "money out" column of its own holds spending, and refunds with the opposite sign; choosing an amount column by hand replaces it.
  const separate = map.amount === null || map.amount === guess.debit;
  if (map.amount === null) map.amount = guess.debit;
  const columns = Array.from({ length: width }, (_, i) => header[i] || `Column ${i + 1}`);
  const cell = (r, i) => (i === null ? '' : (r[i] ?? '').trim());

  const dates = rows.map((r) => cell(r, map.date));
  const raw = rows.map((r) => cell(r, map.amount));
  map.date_order = ['dmy', 'mdy'].includes(choice.date_order) ? choice.date_order : dateOrder(dates, currency === 'USD' ? 'mdy' : 'dmy');
  map.decimal = ['.', ','].includes(choice.decimal) ? choice.decimal : decimalMark(raw);
  const amounts = raw.map((x) => readAmount(x, map.decimal));
  const directions = map.direction === null || separate ? null : rows.map((r) => cell(r, map.direction));
  // Current accounts show spending as negative, many credit cards as positive. Most rows are spending.
  const below = amounts.filter((a) => a < 0).length;
  const above = amounts.filter((a) => a > 0).length;
  map.spending = ['negative', 'positive'].includes(choice.spending) ? choice.spending : below > above || (below === above && below > 0 && !separate) ? 'negative' : 'positive';

  const payments = [];
  let skipped = 0;
  rows.forEach((r, i) => {
    const date = readDate(dates[i], map.date_order);
    const amount = amounts[i];
    const description = cell(r, map.description).slice(0, 200);
    if (separate && raw[i] === '') return; // money in
    if (!date || amount === null || !description) { skipped++; return; }
    const out = directions ? OUTGOING.test(directions[i]) : map.spending === 'negative' ? amount < 0 : amount > 0;
    if (!out) return;
    const code = cell(r, map.currency).toUpperCase();
    payments.push({ date, description, amount: Math.abs(amount), currency: /^[A-Z]{3}$/.test(code) ? code : currency });
  });
  return {
    columns, sample: rows.slice(0, 3).map((r) => columns.map((_, i) => (r[i] ?? '').trim().slice(0, 80))),
    mapping: { date: map.date, description: map.description, amount: map.amount, date_order: map.date_order, decimal: map.decimal, spending: map.spending, signed: !directions && (!separate || (below > 0 && above > 0)) },
    rows: rows.length, payments: payments.length, skipped,
    suggestions: map.date === null || map.description === null || map.amount === null ? [] : findSubscriptions(payments, { today, subs }),
  };
}
