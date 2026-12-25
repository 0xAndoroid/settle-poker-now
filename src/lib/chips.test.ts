import { describe, expect, it } from 'vitest';
import { chipVerdict, describeBankIssue, describeExpected, describeInPlay } from './chips';
import type { LiveBankSummary } from './types';

function bank(overrides: Partial<LiveBankSummary> = {}): LiveBankSummary {
  return {
    totalChipBankCents: null,
    chipsInPlayCents: 10_000,
    expectedBankOnHandCents: null,
    latestTableCountCents: null,
    latestTableExpectedCents: null,
    latestTableDeltaCents: null,
    latestBankCountCents: null,
    latestBankExpectedCents: null,
    latestBankDeltaCents: null,
    ...overrides,
  };
}

describe('describeInPlay', () => {
  it('formats money in play and overdrawn amounts from one source', () => {
    expect(describeInPlay(15_000)).toEqual({
      amountCents: 15_000,
      overdrawn: false,
      short: 'in play',
      line: '$150 still in play',
      shortLine: '$150 in play',
    });
    expect(describeInPlay(-5_040)).toEqual({
      amountCents: 5_040,
      overdrawn: true,
      short: 'more cashed out than bought in',
      line: '$50.40 more cashed out than bought in',
      shortLine: '$50.40 more cashed out than bought in',
    });
  });
});

describe('describeBankIssue', () => {
  it('describes overdrawn tables and tables exceeding all chips', () => {
    expect(describeBankIssue(bank({ chipsInPlayCents: -5_040 }))).toEqual({
      kind: 'overdrawn',
      heading: '$50.40 more cashed out than bought in',
      detail:
        'A cash-out was likely typed wrong, or a buy-in is missing. Undo the wrong cash-out in the log, or add the missing buy-in at the table.',
    });
    expect(
      describeBankIssue(
        bank({
          totalChipBankCents: 15_000,
          chipsInPlayCents: 20_000,
          expectedBankOnHandCents: -5_000,
        })
      )
    ).toEqual({
      kind: 'over_total',
      heading: '$50 more in play than all chips',
      detail: 'Update “All chips” below, or check the buy-ins at the table.',
    });
    expect(describeBankIssue(bank())).toBeNull();
  });
});

describe('chipVerdict', () => {
  it('names the overdrawn table instead of claiming too many chips on the table', () => {
    expect(
      chipVerdict(
        bank({
          totalChipBankCents: 50_000,
          chipsInPlayCents: -5_040,
          expectedBankOnHandCents: 55_040,
          latestTableCountCents: 10_000,
          latestTableExpectedCents: -5_040,
          latestTableDeltaCents: 15_040,
          latestBankCountCents: 40_000,
          latestBankExpectedCents: 55_040,
          latestBankDeltaCents: -15_040,
        })
      )
    ).toEqual({ off: ['$50.40 more cashed out than bought in'] });
  });

  it('points to all chips instead of asking to recount when more is in play than all chips', () => {
    expect(
      chipVerdict(
        bank({
          totalChipBankCents: 15_000,
          chipsInPlayCents: 20_000,
          expectedBankOnHandCents: -5_000,
          latestBankCountCents: 1_000,
          latestBankExpectedCents: -5_000,
          latestBankDeltaCents: 6_000,
        })
      )
    ).toEqual({ off: ['$50 more in play than all chips'] });
  });

  it('asks to recount when a stale count was taken against a negative expected stack', () => {
    expect(
      chipVerdict(
        bank({
          totalChipBankCents: 50_000,
          chipsInPlayCents: 24_960,
          expectedBankOnHandCents: 25_040,
          latestTableCountCents: 10_000,
          latestTableExpectedCents: -5_040,
          latestTableDeltaCents: 15_040,
          latestBankCountCents: 40_000,
          latestBankExpectedCents: 55_040,
          latestBankDeltaCents: -15_040,
        })
      )
    ).toEqual({ off: ['Count the table again', 'Count the box again'] });
  });

  it('reports normal table and box deltas', () => {
    expect(
      chipVerdict(
        bank({
          totalChipBankCents: 50_000,
          chipsInPlayCents: 10_000,
          expectedBankOnHandCents: 40_000,
          latestTableCountCents: 9_500,
          latestTableExpectedCents: 10_000,
          latestTableDeltaCents: -500,
          latestBankCountCents: 40_500,
          latestBankExpectedCents: 40_000,
          latestBankDeltaCents: 500,
        })
      )
    ).toEqual({ off: ['The table is $5 short', 'The box has $5 too much'] });
  });
});

describe('describeExpected', () => {
  it('never formats a negative or impossible expected chip count', () => {
    expect(describeExpected('table', 10_000, null, true)).toBe('$100 expected');
    expect(describeExpected('table', -5_000, null, true)).toBe('Count again to check');
    expect(describeExpected('box', 40_000, 50_000, true)).toBe('$400 expected');
    expect(describeExpected('box', -5_000, 15_000, true)).toBe('Update “All chips” to check');
    expect(describeExpected('box', -5_000, 15_000, false)).toBe('Update “All chips” to check');
    expect(describeExpected('box', 55_000, 50_000, true)).toBe('Count again to check');
    expect(describeExpected('box', 55_000, 50_000, false)).toBe('Update “All chips” to check');
  });
});
