// Splitting a subscription's cost between people. What's stored are weights: everyone counts once in
// an equal split, and by their amount otherwise. Amounts are worked out from the price each time, so
// they always add up to it. A null member is the account holder ("Me").

/** Decimal places a currency uses, or more if the amount itself has them. */
function digitsFor(amount, currency) {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch { /* not a currency Intl knows */ }
  while (digits < 6 && Math.abs(amount * 10 ** digits - Math.round(amount * 10 ** digits)) > 1e-6) digits++;
  return digits;
}

/** Divide an amount by weight, giving the units lost to rounding to those who lost the most. */
export function divide(amount, weights, currency) {
  const unit = 10 ** digitsFor(amount, currency);
  const total = Math.round(amount * unit);
  const sum = weights.reduce((a, w) => a + w, 0);
  const exact = weights.map((w) => (sum > 0 ? (total * w) / sum : total / weights.length));
  const units = exact.map((x) => Math.floor(x + 1e-9));
  let left = total - units.reduce((a, u) => a + u, 0);
  const order = exact.map((x, i) => [x - units[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    units[i]++;
    left--;
  }
  return units.map((u) => u / unit);
}

/** Each subscription's shares, for a user: a map from its id to [{ member_id, name, weight }]. */
export function loadShares(db, userId) {
  const map = new Map();
  for (const r of db.prepare(`SELECT h.subscription_id, h.member_id, h.weight, m.name FROM subscription_shares h
    JOIN subscriptions s ON s.id = h.subscription_id LEFT JOIN members m ON m.id = h.member_id
    WHERE s.user_id = ? ORDER BY h.id`).all(userId)) {
    const list = map.get(r.subscription_id) ?? [];
    // When someone is removed from the household their share becomes yours, like "Paid by" does.
    const same = list.find((x) => x.member_id === r.member_id);
    if (same) same.weight += r.weight;
    else list.push({ member_id: r.member_id, name: r.name, weight: r.weight });
    map.set(r.subscription_id, list);
  }
  return map;
}

/** Replace a subscription's shares. Call it inside a transaction. */
export function saveShares(db, subId, shares) {
  db.prepare('DELETE FROM subscription_shares WHERE subscription_id = ?').run(subId);
  const insert = db.prepare('INSERT INTO subscription_shares (subscription_id, member_id, weight) VALUES (?, ?, ?)');
  for (const s of shares) insert.run(subId, s.member_id, s.weight);
}

/** After someone is removed: a split with one person left is just a subscription that person pays. */
export function settleShares(db, userId) {
  for (const [id, people] of loadShares(db, userId)) {
    if (people.length > 1) continue;
    saveShares(db, id, []);
    db.prepare('UPDATE subscriptions SET split = NULL, member_id = ? WHERE id = ?').run(people[0].member_id, id);
  }
}
