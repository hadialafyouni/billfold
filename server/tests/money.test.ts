import { describe, it, expect } from 'vitest';
import { multiplyMoney, sumMoney } from '../src/services/money.js';

describe('money (fixed-point arithmetic)', () => {
  it('sums amounts that are a classic floating-point trap without drifting', () => {
    // 0.1 + 0.2 === 0.30000000000000004 in plain JS float arithmetic.
    // These are DECIMAL-string amounts, exactly like what the DB returns.
    expect(sumMoney(['0.10', '0.20'])).toBe('0.30');
    expect(Number(sumMoney(['0.10', '0.20']))).toBe(0.3);
  });

  it('multiplies quantity by unit price exactly', () => {
    expect(multiplyMoney('1', '12500.00')).toBe('12500.00');
    expect(multiplyMoney('3', '20.00')).toBe('60.00');
    expect(multiplyMoney('2.50', '40.00')).toBe('100.00'); // fractional quantity (e.g. hours)
  });

  it('sums many small amounts without accumulating drift', () => {
    // 0.01 repeated 100 times in float arithmetic can land on 0.9999999999999999.
    const amounts = Array.from({ length: 100 }, () => '0.01');
    expect(sumMoney(amounts)).toBe('1.00');
  });

  it('handles a zero and an empty list', () => {
    expect(sumMoney([])).toBe('0.00');
    expect(multiplyMoney('0', '100.00')).toBe('0.00');
  });
});
