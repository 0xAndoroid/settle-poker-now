const cents = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const dollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function centsFromDollarsString(input: string): number {
  const text = input.replace(/[$\s]/g, '');
  if (!text) return 0;
  const isGrouped = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(text);
  // A decimal keyboard has a comma and no point where the phone's region writes 16,35.
  const num = Number(isGrouped ? text.replaceAll(',', '') : text.replace(/,(\d{0,2})$/, '.$1'));
  if (!Number.isFinite(num)) {
    throw new Error('Enter an amount in dollars, like 40 or 12.50.');
  }
  return Math.round(num * 100);
}

export interface FormatOptions {
  /** Show explicit + sign for positive values. Default false. */
  signed?: boolean;
  /** Show the "$" prefix. Default true. */
  symbol?: boolean;
}

/** Whole amounts have no cents: `$1,234`, `$1,234.50`. */
export function formatDollars(amountCents: number, opts: FormatOptions = {}): string {
  const { signed = false, symbol = true } = opts;
  const sign = amountCents < 0 ? '−' : signed && amountCents > 0 ? '+' : '';
  const abs = Math.abs(amountCents);
  const digits = (abs % 100 === 0 ? dollars : cents).format(abs / 100);
  return `${sign}${symbol ? '$' : ''}${digits}`;
}

/** Counted things with their noun: `1 player`, `6 payments`. */
export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? noun : plural}`;
}
