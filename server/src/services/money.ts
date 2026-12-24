/** Fixed-point money arithmetic.
 *
 * mysql2 returns DECIMAL columns as exact strings (see db/pool.ts for why
 * `decimalNumbers` is off). Any JS-side arithmetic on them -- multiplying a
 * line's quantity by its unit price, summing line amounts into an invoice
 * total -- must not round-trip through ordinary floating-point numbers,
 * because IEEE 754 binary floats can't represent most decimal fractions
 * exactly (0.1 + 0.2 === 0.30000000000000004). These helpers convert to
 * integer minor units (cents/fils -- i.e. x100) first, do the arithmetic in
 * integers, and convert back, which is exact for any amount that fits in a
 * normal invoice (safe up to about 90 trillion minor units before hitting
 * Number.MAX_SAFE_INTEGER).
 *
 * This only matters for JS-side math. SQL-side SUM()/multiplication on
 * DECIMAL columns is already exact -- MySQL does fixed-point decimal
 * arithmetic natively -- so dashboard/list queries that compute totals in
 * SQL don't need this; it's for the PDF renderer and anywhere else that
 * receives decimal strings and has to combine them in application code. */

function toMinorUnits(value: string | number): number {
  const str = typeof value === 'number' ? value.toFixed(2) : value;
  const negative = str.trim().startsWith('-');
  const unsigned = negative ? str.trim().slice(1) : str.trim();
  const [whole, frac = ''] = unsigned.split('.');
  const fracPadded = (frac + '00').slice(0, 2);
  const minor = Number(whole || '0') * 100 + Number(fracPadded || '0');
  return negative ? -minor : minor;
}

function fromMinorUnits(minor: number): string {
  const negative = minor < 0;
  const abs = Math.round(Math.abs(minor));
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  return `${negative ? '-' : ''}${whole}.${String(cents).padStart(2, '0')}`;
}

/** quantity * unitPrice, exact to 2 decimal places. Quantity may itself have
 * up to 2 fractional places (e.g. "2.50" hours), so it's scaled the same
 * way as a money amount before multiplying, then the extra factor of 100
 * introduced by scaling both operands is divided back out. */
export function multiplyMoney(quantity: string | number, unitPrice: string | number): string {
  const qtyMinor = toMinorUnits(quantity);
  const priceMinor = toMinorUnits(unitPrice);
  return fromMinorUnits((qtyMinor * priceMinor) / 100);
}

/** Sums a list of decimal-string amounts exactly. */
export function sumMoney(amounts: Array<string | number>): string {
  const totalMinor = amounts.reduce((sum: number, a) => sum + toMinorUnits(a), 0);
  return fromMinorUnits(totalMinor);
}

export const __internal = { toMinorUnits, fromMinorUnits };
