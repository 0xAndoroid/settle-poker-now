// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { projectPersistedSnapshot } from '@/lib/persistedProjection';
import type { PersistedGameSnapshot, PersistedPayment } from '@/lib/types';
import { SharedHero } from './SharedHero';

function snapshot(
  nets: Record<string, number>,
  payments: [from: string, to: string, cents: number, paid?: boolean][],
  rest: Partial<PersistedGameSnapshot> = {}
): PersistedGameSnapshot {
  return {
    game: {
      id: 'fixture1', pokernowGameId: 'fixture', sourceUnit: 'cents', unitProvenance: 'header',
      startedAt: 1, endedAt: 1, createdAt: 1, updatedAt: 1, finalizedAt: 1, finalizedBy: null,
      note: null,
    },
    players: Object.entries(nets).map(([playerId, netCents]) => ({
      playerId, nickname: playerId, netCents,
    })),
    payments: payments.map(([fromPlayerId, toPlayerId, amountCents, paid], position): PersistedPayment => ({
      id: `p${position}`, fromPlayerId, toPlayerId, amountCents, position, forced: false,
      completedAt: paid ? 1 : null, completedBy: null,
    })),
    adjustments: [], isolations: [], aliases: [], paymentMethods: [], audit: [],
    ...rest,
  };
}

function hero(game: PersistedGameSnapshot, reader: string | null): string {
  const view = document.createElement('div');
  view.innerHTML = renderToStaticMarkup(
    <SharedHero
      snapshot={game}
      plan={projectPersistedSnapshot(game).plan}
      reader={reader ? { nickname: reader, playerId: reader } : null}
      shareUrl="https://settle.example/g/fixture1"
      stale={false}
      onPickReader={() => undefined}
      onOpenPaymentDetails={() => undefined}
      pushToast={() => undefined}
    />
  );
  return view.textContent!;
}

describe('SharedHero', () => {
  it('leads with what this reader owes or gets, and with what is left for anyone else', () => {
    const game = snapshot({ a: -30_000, b: 10_000, c: 20_000, d: 0 }, [
      ['a', 'b', 10_000],
      ['a', 'c', 20_000],
    ]);
    expect(hero(game, null)).toContain('$300 left to pay');
    expect(hero(game, null)).toContain('Which one are you?');
    expect(hero(game, 'a')).toContain('You pay $300You are a. Change who you areIn 2 payments.');
    expect(hero(game, 'a')).toContain('Everyone: $0 of $300 paid');
    expect(hero(game, null)).not.toContain('Everyone');
    expect(hero(game, 'c')).toContain('You get $200');
    expect(hero(game, 'd')).toContain('You are even');
  });

  it('counts a merged player once, and only people who pay or get money', () => {
    const text = hero(
      snapshot({ a: -500, x: -500, b: 1000, d: 0 }, [['a', 'b', 500, true], ['x', 'b', 500, true]], {
        aliases: [{ playerId: 'x', aliasToPlayerId: 'a', createdAt: 0, createdBy: null }],
      }),
      null
    );
    expect(text).toContain('3 players');
    expect(text).toContain('$10 moved between 2 players');
  });

  it('closes the game when the last payment is ticked', () => {
    const text = hero(snapshot({ a: -500, b: 500 }, [['a', 'b', 500, true]]), null);
    expect(text).toContain('All settled$5 moved between 2 players');
    expect(text).not.toContain('Which one are you?');
  });

  it('keeps members of contradicting rules open even with a ticked incoming payment', () => {
    const game = snapshot(
      { a: -6000, b: 11_000, c: -4000, d: -1000, e: 0 },
      [['d', 'b', 1000, true]],
      {
        aliases: [{ playerId: 'c', aliasToPlayerId: 'a', createdAt: 0, createdBy: null }],
        isolations: [
          { playerId: 'a', counterpartId: 'b', createdAt: 0 },
          { playerId: 'b', counterpartId: 'c', createdAt: 0 },
          { playerId: 'd', counterpartId: 'b', createdAt: 0 },
        ],
      }
    );
    expect(hero(game, 'a')).toContain('Still open');
    expect(hero(game, 'b')).toContain('Still open');
    expect(hero(game, 'd')).toContain('You are done');
    expect(hero(game, 'e')).toContain('You are even');
  });
});
