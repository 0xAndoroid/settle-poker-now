import { describe, expect, it } from 'vitest';
import { centsFromDollarsString, formatDollars } from './money';

describe('money', () => {
  it('rounds dollars-string to integer cents (no float drift)', () => {
    expect(centsFromDollarsString('1.23')).toBe(123);
    expect(centsFromDollarsString('$1,234.56')).toBe(123456);
    expect(centsFromDollarsString(' 0 ')).toBe(0);
    expect(centsFromDollarsString('')).toBe(0);
  });

  it('reads a comma before one or two last digits as the decimal point', () => {
    expect(centsFromDollarsString('16,35')).toBe(1635);
    expect(centsFromDollarsString('$1234,5')).toBe(123450);
    expect(centsFromDollarsString('1,234')).toBe(123400);
    for (const unclear of ['1.234,56', '1,2,34', '1234,567', '0,500']) {
      expect(() => centsFromDollarsString(unclear)).toThrow('Enter an amount in dollars');
    }
  });

  it('throws on garbage input', () => {
    expect(() => centsFromDollarsString('abc')).toThrow('Enter an amount in dollars');
  });

  it('formats positive and negative cents', () => {
    expect(formatDollars(12345)).toBe('$123.45');
    expect(formatDollars(-12345)).toBe('−$123.45');
    expect(formatDollars(123456, { symbol: false })).toBe('1,234.56');
    expect(formatDollars(120000)).toBe('$1,200');
    expect(formatDollars(120050)).toBe('$1,200.50');
    expect(formatDollars(0, { signed: true })).toBe('$0');
    expect(formatDollars(50, { signed: true })).toBe('+$0.50');
    expect(formatDollars(-50, { signed: true })).toBe('−$0.50');
  });
});
