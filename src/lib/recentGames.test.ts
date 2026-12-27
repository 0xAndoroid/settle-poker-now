import { describe, expect, it } from 'vitest';
import {
  buildLiveRecentGameEntry,
  markRecentGameMissing,
  readRecentGames,
  removeRecentGame,
  splitGameLabel,
  upsertRecentGame,
  type RecentGameEntry,
} from './recentGames';
import type { LiveGameSnapshot } from './types';

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const baseEntry = {
  kind: 'ledger',
  id: 'abc123',
  path: '/#ledger',
  label: 'Jun 11 · 6 players · $1,200 buy-in',
  status: 'inactive',
} satisfies Omit<RecentGameEntry, 'lastVisitedAt'>;

describe('recentGames storage', () => {
  it('returns an empty list for corrupted localStorage data', () => {
    const storage = new MemoryStorage();
    storage.setItem('settle-poker-now:recent-games:v1', '{not json');

    expect(readRecentGames(storage)).toEqual([]);
  });

  it('deduplicates by kind/id and keeps most recent visits first', () => {
    const storage = new MemoryStorage();

    upsertRecentGame(storage, { ...baseEntry, lastVisitedAt: 100 });
    upsertRecentGame(storage, {
      kind: 'live',
      id: 'live123',
      path: '/live/live123',
      label: 'Jun 12 · 3 players · $300 in play',
      status: 'active',
      lastVisitedAt: 200,
    });
    upsertRecentGame(storage, {
      ...baseEntry,
      label: 'Jun 11 · 7 players · $1,400 buy-in',
      status: 'finalized',
      lastVisitedAt: 300,
    });

    expect(readRecentGames(storage)).toEqual([
      {
        kind: 'ledger',
        id: 'abc123',
        path: '/#ledger',
        label: 'Jun 11 · 7 players · $1,400 buy-in',
        status: 'finalized',
        lastVisitedAt: 300,
      },
      {
        kind: 'live',
        id: 'live123',
        path: '/live/live123',
        label: 'Jun 12 · 3 players · $300 in play',
        status: 'active',
        lastVisitedAt: 200,
      },
    ]);
  });

  it('caps history to 50 entries and evicts the oldest visit', () => {
    const storage = new MemoryStorage();

    for (let i = 0; i < 52; i++) {
      upsertRecentGame(storage, {
        kind: 'game',
        id: `game${i}`,
        path: `/g/game${i}`,
        label: `Game ${i}`,
        status: 'finalized',
        lastVisitedAt: i,
      });
    }

    const entries = readRecentGames(storage);
    expect(entries).toHaveLength(50);
    expect(entries[0]?.id).toBe('game51');
    expect(entries.at(-1)?.id).toBe('game2');
    expect(entries.some((entry) => entry.id === 'game0')).toBe(false);
    expect(entries.some((entry) => entry.id === 'game1')).toBe(false);
  });

  it('removes one entry without touching other kinds that share the id', () => {
    const storage = new MemoryStorage();
    upsertRecentGame(storage, { ...baseEntry, lastVisitedAt: 100 });
    upsertRecentGame(storage, {
      kind: 'live',
      id: 'abc123',
      path: '/live/abc123',
      label: 'Live table',
      status: 'active',
      lastVisitedAt: 200,
    });

    removeRecentGame(storage, 'ledger', 'abc123');

    expect(readRecentGames(storage)).toEqual([
      {
        kind: 'live',
        id: 'abc123',
        path: '/live/abc123',
        label: 'Live table',
        status: 'active',
        lastVisitedAt: 200,
      },
    ]);
  });

  it('splits the label it stores into a title and a second line', () => {
    expect(splitGameLabel(baseEntry.label)).toEqual({ title: 'Jun 11', detail: '6 players, $1,200' });
    expect(splitGameLabel('cards · at Bo · 1 player · $12.50 in play')).toEqual({
      title: 'cards · at Bo',
      detail: '1 player, $12.50',
    });
    expect(splitGameLabel('Apr 19 · 7 players · $2,150.00 buy-in').detail).toBe(
      '7 players, $2,150'
    );
    expect(splitGameLabel('Live table')).toEqual({ title: 'Live table', detail: null });
  });

  it('marks an existing entry missing without changing its status', () => {
    const storage = new MemoryStorage();
    upsertRecentGame(storage, { ...baseEntry, lastVisitedAt: 100 });

    markRecentGameMissing(storage, 'ledger', 'abc123', 500);

    expect(readRecentGames(storage)).toEqual([
      {
        ...baseEntry,
        lastVisitedAt: 100,
        missingAt: 500,
      },
    ]);
  });
});

it('counts only players still at a live table in its recent label', () => {
  const player = (playerId: string, status: 'active' | 'removed') =>
    ({ playerId, name: playerId, sortOrder: 0, status });
  const snapshot = {
    game: { id: 'live1', status: 'active', title: 'Friday', createdAt: Date.UTC(2026, 5, 12, 12) },
    players: [player('a', 'active'), player('b', 'active'), player('c', 'removed')],
    playerSummaries: [],
    bankSummary: { chipsInPlayCents: 0 },
  } as unknown as LiveGameSnapshot;
  expect(buildLiveRecentGameEntry({ snapshot, visitedAt: 1 }).label).toContain('2 players');
});
