// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { projectPersistedSnapshot } from '@/lib/persistedProjection';
import { LedgerAdjustmentNotice } from './LedgerAdjustmentNotice';
import type { LedgerBalancing } from '@/lib/types';

describe('LedgerAdjustmentNotice', () => {
  it.each([undefined, { method: 'winnings' } as const])(
    'describes rounding-only changes without a discrepancy or balancing method (%#)',
    (balancing) => {
      const html = renderToStaticMarkup(
        <LedgerAdjustmentNotice
          adjustments={[
            { playerId: 'a', amountCents: 30 },
            { playerId: 'b', amountCents: -30 },
          ]}
          rows={[
            { playerId: 'a', nickname: 'Alice', netCents: 2370, buyInCents: 1000, buyOutCents: 3370 },
            { playerId: 'b', nickname: 'Bob', netCents: -370, buyInCents: 1000, buyOutCents: 630 },
          ]}
          balancing={balancing}
        />
      );
      expect(html).toContain('Rounded to whole dollars');
      expect(html).toContain('+$0.30');
      expect(html).toContain('−$0.30');
      expect(html).not.toMatch(/left over|missing|split|in proportion/);
    }
  );

  it.each<{ balancing: LedgerBalancing; description: string }>([
    {
      balancing: { method: 'winnings' },
      description: 'in proportion to what they won',
    },
    { balancing: { method: 'cashout' }, description: 'in proportion to each cash-out' },
    { balancing: { method: 'player', playerId: 'a' }, description: 'Alice takes all of it' },
  ])(
    'displays the recorded $balancing.method method and stored corrections',
    ({ balancing, description }) => {
      const html = renderToStaticMarkup(
        <LedgerAdjustmentNotice
          adjustments={[{ playerId: 'a', amountCents: -3000 }]}
          rows={[{ playerId: 'a', nickname: 'Alice', netCents: 30_000, buyInCents: 10_000, buyOutCents: 40_000 }]}
          balancing={balancing}
        />
      );
      expect(html).toContain(description);
      expect(html).toContain('$30 was missing');
      expect(html).toContain('−$30');
    }
  );

  it('lists only those who take part, by the name a merged player goes under', () => {
    const player = (playerId: string, buyInCents: number, buyOutCents: number, netCents: number) => ({
      playerId, nickname: playerId, buyInCents, buyOutCents, netCents,
    });
    const { countedRows, proportionalAdjustments, balancing } = projectPersistedSnapshot({
      game: {
        id: 'fixture1', pokernowGameId: 'fixture', sourceUnit: 'cents', unitProvenance: 'header',
        startedAt: 1, endedAt: 1, createdAt: 1, updatedAt: 1, finalizedAt: 1, finalizedBy: null,
        note: null, ledgerBalancing: { method: 'player', playerId: 'x' },
      },
      players: [player('w', 1000, 4030, 3000), player('a', 2000, 0, -2000), player('x', 2030, 0, -1000)],
      aliases: [{ playerId: 'x', aliasToPlayerId: 'a', createdAt: 0, createdBy: null }],
      adjustments: [], isolations: [], payments: [], paymentMethods: [], audit: [],
    });
    const view = document.createElement('div');
    view.innerHTML = renderToStaticMarkup(
      <LedgerAdjustmentNotice
        adjustments={proportionalAdjustments}
        rows={countedRows}
        balancing={balancing}
      />
    );
    expect(Array.from(view.querySelectorAll('li'), (row) => row.textContent)).toEqual(['a+$10.30']);
    expect(view.textContent).toContain('a takes all of it.');
    expect(view.textContent).toContain('Whole dollars move the other results by less than $1.');
  });

  it('does not infer a method for a legacy finalized game', () => {
    const html = renderToStaticMarkup(
      <LedgerAdjustmentNotice
        adjustments={[{ playerId: 'a', amountCents: 3000 }]}
        rows={[{ playerId: 'a', nickname: 'Alice', netCents: -30_000, buyInCents: 40_000, buyOutCents: 10_000 }]}
      />
    );
    expect(html).toContain('How it was split was not recorded');
    expect(html).toContain('$30 was left over');
    expect(html).not.toContain('in proportion');
  });
});
