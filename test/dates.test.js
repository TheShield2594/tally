import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../server/lib/dates.js';

test('addMonths keeps the billing day through short months', () => {
  assert.equal(D.addMonths('2026-01-31', 1, 31), '2026-02-28');
  assert.equal(D.addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(D.addMonths('2028-01-31', 1, 31), '2028-02-29');
  assert.equal(D.addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(D.addMonths('2026-01-15', -1), '2025-12-15');
});

test('nextCycle and prevCycle are inverses for each unit', () => {
  for (const [unit, count] of [['day', 1], ['week', 2], ['month', 1], ['month', 3], ['year', 1]]) {
    const n = D.nextCycle('2026-03-10', unit, count, 10);
    assert.equal(D.prevCycle(n, unit, count, 10), '2026-03-10', unit);
  }
  assert.equal(D.nextCycle('2026-03-10', 'once'), null);
});

test('occurrences lists every billing date in a range', () => {
  assert.deepEqual(D.occurrences('2026-01-31', 'month', 1, 31, '2026-01-01', '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(D.occurrences('2026-01-01', 'week', 1, null, '2026-01-10', '2026-01-22'), ['2026-01-15', '2026-01-22']);
});

test('firstAfter finds the next billing date after a day, from either side', () => {
  assert.equal(D.firstAfter('2027-01-15', '2026-03-20', 'month', 1, 15), '2026-04-15');
  assert.equal(D.firstAfter('2025-01-15', '2026-03-20', 'month', 1, 15), '2026-04-15');
  assert.equal(D.firstAfter('2026-03-20', '2026-03-20', 'month', 1, 20), '2026-04-20');
});

test('isIsoDate rejects impossible dates', () => {
  assert.ok(D.isIsoDate('2028-02-29'));
  assert.ok(!D.isIsoDate('2026-02-29'));
  assert.ok(!D.isIsoDate('2026-13-01'));
  assert.ok(!D.isIsoDate('26-1-1'));
});

test('paymentsPerMonth normalises cycles', () => {
  assert.equal(D.paymentsPerMonth('month', 1), 1);
  assert.equal(D.paymentsPerMonth('year', 1), 1 / 12);
  assert.equal(D.paymentsPerMonth('month', 3), 1 / 3);
  assert.equal(D.paymentsPerMonth('once'), 0);
});
