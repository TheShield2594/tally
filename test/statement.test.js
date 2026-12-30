import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStatement, readDate, readAmount, findService } from '../server/lib/statement.js';
import { startServer } from './helpers.js';

const read = (text, opts = {}) => readStatement(Buffer.from(text), { today: '2026-06-15', currency: 'USD', subs: [], ...opts });
const brief = (r) => r.suggestions.map((s) => [s.name, s.price, s.interval_unit, s.interval_count, s.next_payment]);

const US = `Date,Description,Amount
06/12/2026,PAYROLL ACME INC,2500.00
06/03/2026,NETFLIX.COM 866-579-7172 CA,-17.99
06/02/2026,CORNER GROCERY #221,-43.10
05/25/2026,PLANET GYM 00412 DES:DUES,-24.99
05/12/2026,PAYROLL ACME INC,2500.00
05/09/2026,CORNER GROCERY #221,-12.75
05/04/2026,NETFLIX.COM 866-579-7172 CA,-15.49
04/27/2026,PLANET GYM 00398 DES:DUES,-24.99
04/12/2026,PAYROLL ACME INC,2500.00
04/03/2026,NETFLIX.COM 866-579-7172 CA,-15.49
03/25/2026,PLANET GYM 00377 DES:DUES,-24.99
03/20/2026,CORNER GROCERY #221,-88.02
`;

test('finds repeating payments, and leaves shopping and income alone', () => {
  const r = read(US);
  assert.deepEqual(brief(r), [['Netflix', 17.99, 'month', 1, '2026-07-03'], ['Planet Gym', 24.99, 'month', 1, '2026-06-25']]);
  assert.equal(r.suggestions[0].service, 'netflix');
  assert.deepEqual(r.mapping, { date: 0, description: 1, amount: 2, date_order: 'mdy', decimal: '.', spending: 'negative', signed: true });
});

test('semicolons, decimal commas, account details on top and an older encoding', () => {
  const text = `Konto;DE00 1234
Zeitraum;01.01.2026 - 15.06.2026

Buchungstag;Empfänger;Verwendungszweck;Betrag;Währung
03.04.2026;Spotify AB;Spotify P1A2B3 Lastschrift;-10,99;EUR
05.04.2026;Stadtwerke Köln;Abschlag Strom 4711;-1.085,00;EUR
03.05.2026;Spotify AB;Spotify P9Z8Y7 Lastschrift;-10,99;EUR
05.05.2026;Stadtwerke Köln;Abschlag Strom 4712;-1.085,00;EUR
03.06.2026;Spotify AB;Spotify PAAAAA Lastschrift;-10,99;EUR
05.06.2026;Stadtwerke Köln;Abschlag Strom 4713;-1.085,00;EUR
`;
  const r = readStatement(Buffer.from(text, 'latin1'), { today: '2026-06-15', currency: 'EUR', subs: [] });
  assert.equal(r.mapping.decimal, ',');
  assert.deepEqual(r.columns, ['Buchungstag', 'Empfänger', 'Verwendungszweck', 'Betrag', 'Währung']);
  assert.deepEqual(r.suggestions.map((s) => [s.service, s.price, s.currency]), [[null, 1085, 'EUR'], ['spotify', 10.99, 'EUR']]);
});

test('separate debit and credit columns, and a debit/credit marker', () => {
  const split = read(`Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-04-10,2026-04-11,1234,HULU 877-8244858,Entertainment,18.99,
2026-05-01,2026-05-01,1234,CAPITAL AUTOPAY PYMT,Payment,,300.00
2026-05-10,2026-05-11,1234,HULU 877-8244858,Entertainment,18.99,
2026-06-01,2026-06-01,1234,CAPITAL AUTOPAY PYMT,Payment,,300.00
2026-06-10,2026-06-11,1234,HULU 877-8244858,Entertainment,18.99,
`);
  assert.deepEqual(brief(split), [['Hulu', 18.99, 'month', 1, '2026-07-10']]);
  assert.equal(split.skipped, 0);
  const marked = read(`Datum,Naam,Af Bij,Bedrag
20260401,Huur Flat,Af,900.00
20260402,Salaris Werk,Bij,2000.00
20260501,Huur Flat,Af,900.00
20260502,Salaris Werk,Bij,2000.00
20260601,Huur Flat,Af,900.00
20260602,Salaris Werk,Bij,2000.00
`);
  assert.deepEqual(brief(marked), [['Huur Flat', 900, 'month', 1, '2026-07-01']]);
});

test('credit cards that show spending as positive, and corrections by hand', () => {
  const text = `Date,Description,Amount\n04/05/2026,STREAMCO,9.00\n05/05/2026,STREAMCO,9.00\n05/20/2026,REFUND,-4.00\n06/05/2026,STREAMCO,9.00\n`;
  assert.equal(read(text).mapping.spending, 'positive');
  assert.equal(brief(read(text)).length, 1);
  assert.equal(brief(read(text, { choice: { spending: 'negative' } })).length, 0);
  assert.throws(() => read(text, { choice: { date: '9' } }), /Unknown column/);
});

test('dates', () => {
  for (const s of ['2026-06-03', '2026/06/03', '20260603', '03.06.2026', '3/6/26', '03 Jun 2026', '3-Jun-26', 'June 3, 2026', '2026-06-03T10:00:00Z', '03/06/2026 14:22']) assert.equal(readDate(s, 'dmy'), '2026-06-03', s);
  assert.equal(readDate('06/03/2026', 'mdy'), '2026-06-03');
  for (const s of ['', '17.99', '31/02/2026', '123456789', 'Foo 3, 2026']) assert.equal(readDate(s), null, s);
  // Neither reading is impossible, but only one keeps the statement in order.
  const days = ['01/04/2026', '02/04/2026', '01/05/2026', '03/05/2026', '01/06/2026', '02/06/2026'];
  assert.equal(read(`Date,Description,Amount\n${days.map((d) => `${d},Rent Flat,-5.00`).join('\n')}\n`).mapping.date_order, 'dmy');
});

test('amounts', () => {
  for (const [s, mark, n] of [['1,234.56', '.', 1234.56], ['1.234,56', ',', 1234.56], ['1 234,56 €', ',', 1234.56], ['-$15.49', '.', -15.49], ['$-15.49', '.', -15.49], ['(15.49)', '.', -15.49], ['15.49-', '.', -15.49],
    ['−15.49', '.', -15.49], ['15.49 DR', '.', -15.49], ['15.49 CR', '.', 15.49], ['USD 9', '.', 9], ["1'000.00", '.', 1000]]) assert.equal(readAmount(s, mark), n, s);
  for (const s of ['', 'abc', 'Card 1234 fee', '12 Main St']) assert.equal(readAmount(s), null, s);
});

test('services are recognised in what banks print, and everyday words aren’t', () => {
  const id = (s) => findService(s)?.id ?? null;
  assert.equal(id('PAYPAL *DISNEYPLUS'), 'disney-plus');
  assert.equal(id('GOOGLE *YouTubePremium g.co/helppay'), 'youtube-premium');
  assert.equal(id('OPENAI *CHATGPT SUBSCR'), 'chatgpt');
  assert.equal(id('Spotify P2F4A1B Stockholm'), 'spotify');
  assert.equal(id('GITHUB, INC. COPILOT'), 'github');
  assert.equal(id('DROPBOX*7QKX2'), 'dropbox');
  assert.equal(id('NOTION LABS, INC.'), 'notion');
  assert.equal(id('CLAUDE.AI SUBSCRIPTION'), 'claude');
  assert.equal(id('TRANSFER CLAUDE DUPONT'), null);
  assert.equal(id('ORANGE COUNTY WATER'), null);
  assert.equal(id('BOX OFFICE TICKETS'), null);
  assert.equal(id('ZOOM.COM 888-799'), 'zoom');
});

test('two plans from one shop, a missed month, yearly payments and ones that stopped', () => {
  const rows = [];
  for (const m of ['02', '03', '04', '05', '06']) rows.push(`2026-${m}-02,APPLE.COM/BILL,-0.99`, `2026-${m}-09,APPLE.COM/BILL,-10.99`);
  for (const m of ['01', '02', '04', '05', '06']) rows.push(`2026-${m}-07,WATER CO,-20.00`);
  for (const m of ['01', '02', '03']) rows.push(`2026-${m}-04,OLD CLUB,-7.00`);
  rows.push('2025-03-01,DOMAIN SHOP,-12.00', '2026-03-01,DOMAIN SHOP,-12.00', '2026-05-01,ONE OFF,-12.00');
  const r = read(`Date,Description,Amount\n${rows.join('\n')}\n`);
  assert.deepEqual(r.suggestions.map((s) => [s.name, s.price, s.interval_unit, s.stopped]), [
    ['Apple', 0.99, 'month', false], ['Apple', 10.99, 'month', false], ['Domain Shop', 12, 'year', false], ['Water Co', 20, 'month', false], ['Old Club', 7, 'month', true]]);
});

test('uploading suggests, marks what’s tracked, and keeps nothing', async () => {
  const srv = await startServer({ today: '2026-06-15' });
  try {
    const c = srv.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    await c.post('/api/subscriptions', { name: 'Planet Gym', price: 24.99, currency: 'USD', next_payment: '2026-06-25' });
    const dump = () => JSON.stringify(srv.app.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map(({ name }) => srv.app.db.prepare(`SELECT * FROM ${name}`).all()));
    const before = dump();
    const r = await c.post('/api/statement', US, { raw: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.suggestions.map((s) => [s.name, s.tracked?.name ?? null]), [['Netflix', null], ['Planet Gym', 'Planet Gym']]);
    assert.equal(dump(), before);
    assert.equal((await c.post('/api/statement', 'hello', { raw: true })).status, 400);
    assert.equal((await c.post('/api/statement', '', { raw: true })).status, 400);
  } finally { await srv.close(); }
});

test('long or oddly spaced text can’t stall the reader', () => {
  const started = performance.now();
  for (const s of [`1${' '.repeat(100_000)}!`, `1${' 1'.repeat(50_000)}!`, `1${'\u00a0'.repeat(5000)}x`]) assert.equal(readAmount(s), null);
  read(`Date,Description,Amount\n2026-06-03,1${' '.repeat(50_000)}!,-5.00\n`);
  assert.ok(performance.now() - started < 1000);
  assert.equal(readAmount('1  234,56\u00a0€', ','), 1234.56);
});

test('commas inside descriptions don’t hide the real separator', () => {
  const rows = ['04', '05', '06'].map((m) => `2026-${m}-03;Spotify, card, online, ref, Stockholm;-10,99`);
  assert.deepEqual(brief(read(`Date;Description;Amount\n${rows.join('\n')}\n`)), [['Spotify', 10.99, 'month', 1, '2026-07-03']]);
});

test('each currency has its own schedule', () => {
  const rows = ['04', '05', '06'].flatMap((m) => [`2026-${m}-01,SPOTIFY,-10.00,USD`, `2026-${m}-15,SPOTIFY,-10.00,EUR`]);
  const r = read(`Date,Description,Amount,Currency\n${rows.join('\n')}\n`);
  assert.deepEqual(r.suggestions.map((s) => [s.currency, s.interval_unit, s.interval_count]).sort(), [['EUR', 'month', 1], ['USD', 'month', 1]]);
});

test('refunds in a debit column aren’t spending', () => {
  const rows = ['04', '05', '06'].flatMap((m) => [`2026-${m}-01,GYM HALL,10.00,`, `2026-${m}-09,SHOE SHOP,-10.00,`]);
  const text = `Date,Description,Debit,Credit\n${rows.join('\n')}\n2026-06-10,PAY,,99.00\n`;
  const r = read(text);
  assert.deepEqual([r.mapping.signed, r.mapping.spending, brief(r).map((s) => s[0])], [true, 'positive', ['Gym Hall']]);
  assert.deepEqual(brief(read(text, { choice: { spending: 'negative' } })).map((s) => s[0]), ['Shoe Shop']);
});

test('tracking one plan doesn’t hide another from the same company', () => {
  const rows = ['04', '05', '06'].flatMap((m) => [`2026-${m}-02,APPLE.COM/BILL,-0.99`, `2026-${m}-09,APPLE.COM/BILL,-10.99`]);
  const subs = [{ id: 1, name: 'Apple', status: 'active', price: 0.99, currency: 'USD', interval_unit: 'month', interval_count: 1 }];
  const r = read(`Date,Description,Amount\n${rows.join('\n')}\n`, { subs });
  assert.deepEqual(r.suggestions.map((s) => [s.price, s.tracked.same_plan]), [[0.99, true], [10.99, false]]);
});

test('a payment on the 31st stays on the 31st', async () => {
  const text = 'Date,Description,Amount\n2026-01-31,GYM HALL,-10.00\n2026-02-28,GYM HALL,-10.00\n2026-03-31,GYM HALL,-10.00\n';
  const srv = await startServer({ today: '2026-04-01' });
  try {
    const c = srv.client();
    await c.post('/api/auth/register', { username: 'alex', password: 'password123' });
    const [s] = (await c.post('/api/statement', text, { raw: true })).data.suggestions;
    assert.deepEqual([s.next_payment, s.billing_day], ['2026-04-30', 31]);
    const body = { name: s.name, price: s.price, currency: s.currency, interval_unit: s.interval_unit, interval_count: s.interval_count, next_payment: s.next_payment };
    const { data } = await c.post('/api/subscriptions', { ...body, billing_day: s.billing_day });
    assert.equal((await c.post(`/api/subscriptions/${data.subscription.id}/pay`)).data.subscription.next_payment, '2026-05-31');
    // One that doesn't fit the date is ignored: it's what an API client sends back after changing only the date.
    for (const day of [12, 40, 'x']) assert.equal((await c.post('/api/subscriptions', { ...body, billing_day: day })).data.subscription.billing_day, 30);
    const moved = await c.put(`/api/subscriptions/${data.subscription.id}`, { ...body, next_payment: '2026-05-12', billing_day: 31 });
    assert.deepEqual([moved.status, moved.data.subscription.billing_day], [200, 12]);
  } finally { await srv.close(); }
});

test('a file with far too many columns is turned down', () => {
  const wide = 'a,'.repeat(20_000);
  assert.throws(() => read(`Date,Description,Amount,${wide}\n${`2026-06-03,GYM,-5.00,${wide}\n`.repeat(50)}`), /more than 100 columns/);
});
