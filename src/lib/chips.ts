import { formatDollars } from './money';
import type { LiveBankSummary } from './types';

export interface InPlayDescription {
  /** Non-negative magnitude in cents. */
  amountCents: number;
  /** True when more has been cashed out than was bought in. */
  overdrawn: boolean;
  /** Short words for the hero figure. */
  short: string;
  /** Full phrase: `$150 still in play` or `$50 more cashed out than bought in`. */
  line: string;
  /** Short phrase for the page title: `$150 in play` or `$50 more cashed out than bought in`. */
  shortLine: string;
}

/**
 * The money that is still on the table, or what is wrong when more has been
 * cashed out than was ever bought in. `short` is for the large figure.
 */
export function describeInPlay(cents: number): InPlayDescription {
  const overdrawn = cents < 0;
  const amountCents = overdrawn ? -cents : cents;
  const amount = formatDollars(amountCents);
  if (!overdrawn) {
    return {
      amountCents,
      overdrawn: false,
      short: 'in play',
      line: `${amount} still in play`,
      shortLine: `${amount} in play`,
    };
  }
  const words = 'more cashed out than bought in';
  const line = `${amount} ${words}`;
  return { amountCents, overdrawn: true, short: words, line, shortLine: line };
}

export interface BankIssue {
  kind: 'overdrawn' | 'over_total';
  heading: string;
  detail: string;
}

/** A current bookkeeping problem that prevents a pile from having a valid expected chip count. */
export function describeBankIssue(bank: LiveBankSummary): BankIssue | null {
  if (bank.chipsInPlayCents < 0) {
    return {
      kind: 'overdrawn',
      heading: describeInPlay(bank.chipsInPlayCents).line,
      detail:
        'A cash-out was likely typed wrong, or a buy-in is missing. Undo the wrong cash-out in the log, or add the missing buy-in at the table.',
    };
  }
  if (bank.expectedBankOnHandCents !== null && bank.expectedBankOnHandCents < 0) {
    return {
      kind: 'over_total',
      heading: `${formatDollars(-bank.expectedBankOnHandCents)} more in play than all chips`,
      detail: 'Update “All chips” below, or check the buy-ins at the table.',
    };
  }
  return null;
}

function validBoxExpected(expected: number, total: number | null): boolean {
  return expected >= 0 && (total === null || expected <= total);
}

/** What the last counts say, one sentence per pile that is off; null before any count. */
export function chipVerdict(bank: LiveBankSummary): { off: string[] } | null {
  const {
    chipsInPlayCents,
    totalChipBankCents,
    expectedBankOnHandCents,
    latestTableDeltaCents: table,
    latestTableExpectedCents: tableExpected,
    latestBankDeltaCents: box,
    latestBankExpectedCents: boxExpected,
  } = bank;
  if (table === null && box === null) return null;
  if (chipsInPlayCents < 0) {
    return { off: [describeInPlay(chipsInPlayCents).line] };
  }
  const say = (where: string, delta: number | null, valid: boolean) => {
    if (delta === null) return [];
    if (!valid) return [`Count the ${where} again`];
    if (delta === 0) return [];
    const amount = formatDollars(Math.abs(delta));
    return [delta < 0 ? `The ${where} is ${amount} short` : `The ${where} has ${amount} too much`];
  };
  const tableOff = say('table', table, tableExpected === null || tableExpected >= 0);
  const boxOff =
    expectedBankOnHandCents !== null && expectedBankOnHandCents < 0
      ? [`${formatDollars(-expectedBankOnHandCents)} more in play than all chips`]
      : say('box', box, boxExpected === null || validBoxExpected(boxExpected, totalChipBankCents));
  return { off: [...tableOff, ...boxOff] };
}

/** Caption under a pile when the table is not overdrawn; never prints a negative expected amount. */
export function describeExpected(
  where: 'table' | 'box',
  expected: number,
  totalChipBankCents: number | null,
  counted: boolean
): string {
  if (where === 'table') {
    return expected >= 0 ? `${formatDollars(expected)} expected` : 'Count again to check';
  }
  if (expected < 0) return 'Update “All chips” to check';
  if (totalChipBankCents !== null && expected > totalChipBankCents) {
    return counted ? 'Count again to check' : 'Update “All chips” to check';
  }
  return `${formatDollars(expected)} expected`;
}
