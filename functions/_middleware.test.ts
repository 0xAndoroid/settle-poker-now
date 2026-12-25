import { describe, expect, it } from 'vitest';
import type { DbGameSnapshot } from './lib/db';
import { buildMeta } from './_middleware';

function finishedGame(amountCents: number, settled: boolean): DbGameSnapshot {
  const now = 1_700_000_000_000;
  return {
    game: {
      id: 'game01',
      pokernowGameId: 'game01',
      sourceKind: 'live',
      sourceUnit: 'cents',
      unitProvenance: 'user',
      startedAt: now,
      endedAt: now,
      createdAt: now,
      updatedAt: now,
      finalizedAt: now,
      finalizedBy: 'Alex',
      note: null,
      ledgerBalancing: null,
    },
    players: [
      { playerId: 'a', nickname: 'Alex', netCents: -amountCents, buyInCents: 10_000, buyOutCents: 10_000 - amountCents },
      { playerId: 'b', nickname: 'Bea', netCents: amountCents, buyInCents: 10_000, buyOutCents: 10_000 + amountCents },
    ],
    payments: [
      {
        id: 'p1',
        fromPlayerId: 'a',
        toPlayerId: 'b',
        amountCents,
        forced: false,
        position: 0,
        completedAt: settled ? now : null,
        completedBy: settled ? 'Alex' : null,
      },
    ],
    adjustments: [],
    isolations: [],
    aliases: [],
    paymentMethods: [],
    audit: [],
  };
}

describe('buildMeta', () => {
  it('keeps cents in finished-game share text while omitting .00 on whole dollars', () => {
    const withCentsSettled = buildMeta('game01', finishedGame(5_040, true), 'https://settle.andrew.ee');
    expect(withCentsSettled.title).toBe('Settled · 2 players · $50.40 moved');
    expect(withCentsSettled.description).toBe('All settled. $50.40 moved between 2 players. settle.andrew.ee');

    const withCentsOpen = buildMeta('game01', finishedGame(5_040, false), 'https://settle.andrew.ee');
    expect(withCentsOpen.title).toBe('Settlement · 2 players · 1 payment');
    expect(withCentsOpen.description).toBe('0/1 payments settled · $50.40 moved · settle.andrew.ee');

    const wholeSettled = buildMeta('game01', finishedGame(5_000, true), 'https://settle.andrew.ee');
    expect(wholeSettled.title).toBe('Settled · 2 players · $50 moved');
    expect(wholeSettled.description).toBe('All settled. $50 moved between 2 players. settle.andrew.ee');

    const wholeOpen = buildMeta('game01', finishedGame(5_000, false), 'https://settle.andrew.ee');
    expect(wholeOpen.title).toBe('Settlement · 2 players · 1 payment');
    expect(wholeOpen.description).toBe('0/1 payments settled · $50 moved · settle.andrew.ee');
  });
});
