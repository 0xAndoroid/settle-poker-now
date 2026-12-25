import { formatDollars } from './money';
import type { LiveBankSummary } from './types';

/** What the last counts say, one sentence per pile that is off; null before any count. */
export function chipVerdict(bank: LiveBankSummary): { off: string[] } | null {
  const { latestTableDeltaCents: table, latestBankDeltaCents: box } = bank;
  if (table === null && box === null) return null;
  const say = (where: string, delta: number | null) => {
    if (!delta) return [];
    const amount = formatDollars(Math.abs(delta));
    return [delta < 0 ? `The ${where} is ${amount} short` : `The ${where} has ${amount} too much`];
  };
  return { off: [...say('table', table), ...say('box', box)] };
}

/**
 * The money that is still on the table, or what is wrong when more has been
 * cashed out than was ever bought in. `short` is for the large figure.
 */
export function describeInPlay(cents: number): {
  amountCents: number;
  words: string;
  short: string;
} {
  if (cents >= 0) return { amountCents: cents, words: 'still in play', short: 'in play' };
  const words = 'more cashed out than bought in';
  return { amountCents: -cents, words, short: words };
}
