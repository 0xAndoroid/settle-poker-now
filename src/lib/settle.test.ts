import { describe, expect, it } from 'vitest';
import {
  OPTIMAL_PARTITION_LIMIT,
  buildSettlementPlan,
  canonicalPayments,
  computePlan,
  prepareImportedLedger,
  roundAdjustmentAmountsToDollars,
  roundLedgerRowsToDollars,
} from './settle';
import type {
  Adjustment,
  EffectiveBalance,
  IsolationRule,
  LedgerRow,
  SettlementTxn,
} from './types';

const row = (playerId: string, nickname: string, netCents: number): LedgerRow => ({
  playerId,
  nickname,
  netCents,
  buyInCents: 0,
  buyOutCents: 0,
});

const balance = (playerId: string, nickname: string, netCents: number): EffectiveBalance => ({
  playerId,
  nickname,
  originalNetCents: netCents,
  effectiveNetCents: netCents,
});

function expectBalanced(txns: SettlementTxn[], balances: EffectiveBalance[]) {
  const delta = new Map<string, number>(balances.map((b) => [b.playerId, 0]));
  for (const t of txns) {
    delta.set(t.fromId, (delta.get(t.fromId) ?? 0) - t.amountCents);
    delta.set(t.toId, (delta.get(t.toId) ?? 0) + t.amountCents);
  }
  for (const b of balances) {
    expect(delta.get(b.playerId), `player ${b.playerId} cashflow mismatch`).toBe(
      b.effectiveNetCents
    );
  }
}

describe('buildSettlementPlan — no isolation rules', () => {
  it('returns no transactions for an all-zero pool', () => {
    const balances = [balance('a', 'A', 0), balance('b', 'B', 0)];
    const plan = buildSettlementPlan(balances, []);
    expect(plan.txns).toEqual([]);
    expect(plan.isFullyBalanced).toBe(true);
  });
});

describe('buildSettlementPlan — single isolation rule', () => {
  it('isolates one player to a hub: forced txn + folded net', () => {
    const balances = [
      balance('andrew', 'Andrew', -50000),
      balance('kevin', 'Kevin', 40000),
      balance('kedar', 'Kedar', -30000),
      balance('pranav', 'Pranav', 40000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    const forced = plan.txns.filter((t) => t.forced);
    expect(forced).toEqual([
      { fromId: 'andrew', toId: 'kevin', amountCents: 50000, forced: true },
    ]);

    const openTxns = plan.txns.filter((t) => !t.forced);
    for (const t of openTxns) {
      expect(t.fromId).not.toBe('andrew');
      expect(t.toId).not.toBe('andrew');
    }

    expect(plan.isFullyBalanced).toBe(true);
    expect(plan.cyclePlayerIds).toEqual([]);
    expectBalanced(plan.txns, balances);
  });

  it('isolated player who WON pays the counterpart', () => {
    const balances = [
      balance('andrew', 'Andrew', 20000),
      balance('kevin', 'Kevin', -20000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    expect(plan.txns).toEqual([
      { fromId: 'kevin', toId: 'andrew', amountCents: 20000, forced: true },
    ]);
    expect(plan.isFullyBalanced).toBe(true);
  });
});

describe('buildSettlementPlan — multiple isolated to same hub', () => {
  it('two losers isolated to one winner: two forced txns, hub absorbs both', () => {
    const balances = [
      balance('andrew', 'Andrew', -20000),
      balance('sam', 'Sam', -15000),
      balance('kevin', 'Kevin', 45000),
      balance('kedar', 'Kedar', -10000),
      balance('pranav', 'Pranav', 0),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
      { playerId: 'sam', counterpartId: 'kevin' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    const forced = plan.txns.filter((t) => t.forced);
    expect(forced).toContainEqual({
      fromId: 'andrew',
      toId: 'kevin',
      amountCents: 20000,
      forced: true,
    });
    expect(forced).toContainEqual({
      fromId: 'sam',
      toId: 'kevin',
      amountCents: 15000,
      forced: true,
    });

    const openTxns = plan.txns.filter((t) => !t.forced);
    expect(openTxns).toEqual([
      { fromId: 'kedar', toId: 'kevin', amountCents: 10000 },
    ]);

    expect(plan.isFullyBalanced).toBe(true);
    expectBalanced(plan.txns, balances);
  });
});

describe('buildSettlementPlan — transitive isolation chains', () => {
  it('A → B → C: A folds into B first, then B folds into C', () => {
    const balances = [
      balance('andrew', 'Andrew', -10000),
      balance('kevin', 'Kevin', -5000),
      balance('charlie', 'Charlie', 15000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
      { playerId: 'kevin', counterpartId: 'charlie' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    const forced = plan.txns.filter((t) => t.forced);
    expect(forced).toEqual([
      { fromId: 'andrew', toId: 'kevin', amountCents: 10000, forced: true },
      { fromId: 'kevin', toId: 'charlie', amountCents: 15000, forced: true },
    ]);

    expect(plan.isFullyBalanced).toBe(true);
    expectBalanced(plan.txns, balances);
  });
});

describe('buildSettlementPlan — cycle rejection', () => {
  it('rejects A → B, B → A (two-cycle) and surfaces both ids', () => {
    const balances = [
      balance('a', 'A', -5000),
      balance('b', 'B', 5000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'a', counterpartId: 'b' },
      { playerId: 'b', counterpartId: 'a' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    expect(plan.cyclePlayerIds.sort()).toEqual(['a', 'b']);
    expect(plan.isFullyBalanced).toBe(false);
    expect(plan.txns).toEqual([]);
    expect(plan.appliedIsolations).toEqual([]);
  });

  it('rejects a longer cycle A → B → C → A and isolates uninvolved players', () => {
    const balances = [
      balance('a', 'A', -3000),
      balance('b', 'B', -2000),
      balance('c', 'C', 5000),
      balance('d', 'D', -1000),
      balance('e', 'E', 1000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'a', counterpartId: 'b' },
      { playerId: 'b', counterpartId: 'c' },
      { playerId: 'c', counterpartId: 'a' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    expect(plan.cyclePlayerIds.sort()).toEqual(['a', 'b', 'c']);
    expect(plan.txns).toEqual([
      { fromId: 'd', toId: 'e', amountCents: 1000 },
    ]);
    expect(plan.isFullyBalanced).toBe(false);
    for (const id of plan.cyclePlayerIds) {
      const b = balances.find((x) => x.playerId === id)!;
      expect(b.effectiveNetCents).not.toBe(0);
    }
  });
});

describe('buildSettlementPlan — isolation + adjustments interaction', () => {
  it('adjustments rebalance nets BEFORE isolation resolves', () => {
    const rows = [
      row('andrew', 'Andrew', -50000),
      row('kevin', 'Kevin', 40000),
      row('pranav', 'Pranav', 10000),
    ];
    const adjustments: Adjustment[] = [
      { id: 'adj1', fromId: 'andrew', toId: 'kevin', amountCents: 20000 },
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
    ];

    const { plan } = computePlan(rows, adjustments, isolations);

    const forced = plan.txns.filter((t) => t.forced);
    expect(forced).toEqual([
      { fromId: 'andrew', toId: 'kevin', amountCents: 30000, forced: true },
    ]);
    expect(plan.isFullyBalanced).toBe(true);
  });
});

describe('buildSettlementPlan — edge cases', () => {
  it('isolated player with zero net produces no forced txn', () => {
    const balances = [
      balance('andrew', 'Andrew', 0),
      balance('kevin', 'Kevin', 5000),
      balance('sam', 'Sam', -5000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
    ];
    const plan = buildSettlementPlan(balances, isolations);

    const forced = plan.txns.filter((t) => t.forced);
    expect(forced).toEqual([]);
    expect(plan.txns).toEqual([
      { fromId: 'sam', toId: 'kevin', amountCents: 5000 },
    ]);
    expect(plan.isFullyBalanced).toBe(true);
  });

  it('rule referencing missing player is silently ignored', () => {
    const balances = [
      balance('a', 'A', -5000),
      balance('b', 'B', 5000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'ghost', counterpartId: 'b' },
      { playerId: 'a', counterpartId: 'phantom' },
    ];
    const plan = buildSettlementPlan(balances, isolations);
    expect(plan.appliedIsolations).toEqual([]);
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'b', amountCents: 5000 },
    ]);
  });

  it('self-isolation is treated as a cycle', () => {
    const balances = [
      balance('a', 'A', -5000),
      balance('b', 'B', 5000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'a', counterpartId: 'a' },
    ];
    const plan = buildSettlementPlan(balances, isolations);
    expect(plan.cyclePlayerIds).toContain('a');
  });
});


function greedyTxnCount(balances: EffectiveBalance[]): number {
  const debtors: number[] = [];
  const creditors: number[] = [];
  for (const b of balances) {
    if (b.effectiveNetCents < 0) debtors.push(-b.effectiveNetCents);
    else if (b.effectiveNetCents > 0) creditors.push(b.effectiveNetCents);
  }
  let count = 0;
  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort((a, b) => b - a);
    creditors.sort((a, b) => b - a);
    const transfer = Math.min(debtors[0]!, creditors[0]!);
    debtors[0]! -= transfer;
    creditors[0]! -= transfer;
    if (debtors[0]! === 0) debtors.shift();
    if (creditors[0]! === 0) creditors.shift();
    count++;
  }
  return count;
}

describe('optimal subset-sum partition — counterexamples vs greedy', () => {
  it('the canonical {+5,+5,−3,−3,−2,−2} partitions into 2 zero-sum triples', () => {
    const balances = [
      balance('a', 'A', 500),
      balance('b', 'B', 500),
      balance('c', 'C', -300),
      balance('d', 'D', -300),
      balance('e', 'E', -200),
      balance('f', 'F', -200),
    ];

    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('optimal');
    expect(plan.subsetCount).toBe(2);
    expect(plan.txns.length).toBe(4);
    expect(plan.txns.length).toBeLessThanOrEqual(greedyTxnCount(balances));
    expectBalanced(plan.txns, balances);
  });

  it('the strict counterexample where naive greedy makes too many trades', () => {
    const balances = [
      balance('a', 'A', 700),
      balance('b', 'B', 300),
      balance('c', 'C', -400),
      balance('d', 'D', -600),
      balance('e', 'E', 800),
      balance('f', 'F', 200),
      balance('g', 'G', -500),
      balance('h', 'H', -500),
    ];
    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('optimal');
    expect(plan.subsetCount).toBeGreaterThanOrEqual(2);
    expect(plan.txns.length).toBeLessThanOrEqual(greedyTxnCount(balances));
    expectBalanced(plan.txns, balances);
  });

  it('two independent +X / −X pairs settle in 2 txns (subsetCount=2)', () => {
    const balances = [
      balance('a', 'A', 1000),
      balance('b', 'B', -1000),
      balance('c', 'C', 500),
      balance('d', 'D', -500),
    ];
    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('optimal');
    expect(plan.subsetCount).toBe(2);
    expect(plan.txns.length).toBe(2);
    expectBalanced(plan.txns, balances);
  });

  it('one big creditor + many debtors degenerates to N−1 txns', () => {
    const balances = [
      balance('a', 'A', 700),
      balance('b', 'B', -100),
      balance('c', 'C', -200),
      balance('d', 'D', -150),
      balance('e', 'E', -250),
    ];
    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('optimal');
    expect(plan.subsetCount).toBe(1);
    expect(plan.txns.length).toBe(4);
    expectBalanced(plan.txns, balances);
  });
});

describe('optimal subset-sum partition — fuzz (50 random games at 6/10/14 players)', () => {
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randInt(rng: () => number, min: number, max: number): number {
    return Math.floor(rng() * (max - min + 1)) + min;
  }

  function randomBalanced(rng: () => number, n: number): EffectiveBalance[] {
    const nets: number[] = [];
    let runningSum = 0;
    for (let i = 0; i < n - 1; i++) {
      const v = randInt(rng, -500, 500);
      nets.push(v);
      runningSum += v;
    }
    nets.push(runningSum === 0 ? 0 : -runningSum);
    return nets.map((net, i) =>
      balance(`p${String(i).padStart(2, '0')}`, `P${i}`, net)
    );
  }

  it.each([6, 10, 14])('optimal ≤ greedy for %s-player games (×50 each)', (n) => {
    const rng = mulberry32(0x5e771e00 + n);
    for (let i = 0; i < 50; i++) {
      const bs = randomBalanced(rng, n);
      const plan = buildSettlementPlan(bs, []);
      const greedyCount = greedyTxnCount(bs);
      expect(
        plan.txns.length,
        `optimal=${plan.txns.length} > greedy=${greedyCount} for ${JSON.stringify(bs.map((b) => b.effectiveNetCents))}`
      ).toBeLessThanOrEqual(greedyCount);
      expectBalanced(plan.txns, bs);
    }
  });
});

describe('optimal subset-sum partition — determinism', () => {
  it('is invariant under input row reordering', () => {
    const original = [
      balance('a', 'A', 500),
      balance('b', 'B', 500),
      balance('c', 'C', -300),
      balance('d', 'D', -300),
      balance('e', 'E', -200),
      balance('f', 'F', -200),
    ];
    const shuffled = [...original].reverse();
    const a = buildSettlementPlan(original, []);
    const b = buildSettlementPlan(shuffled, []);
    expect(a.txns).toEqual(b.txns);
  });
});

describe('optimal subset-sum partition — size threshold', () => {
  it('uses optimal partitioning for 15 players', () => {
    const head = [
      300, 200, 400, 100, 250,
      -150, -180, -220, -270, -90,
      -50, 50, 100, -200,
    ];
    const last = -head.reduce((a, b) => a + b, 0);
    const nets = [...head, last];
    const balances = nets.map((n, i) =>
      balance(`p${String(i).padStart(2, '0')}`, `P${i}`, n)
    );
    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('optimal');
    expectBalanced(plan.txns, balances);
  });

  it('falls back to greedy when N exceeds the optimal threshold', () => {
    const N = OPTIMAL_PARTITION_LIMIT + 3;
    const nets = Array.from({ length: N }, (_, i) =>
      i % 2 === 0 ? 100 : -100
    );
    const balances = nets.map((n, i) =>
      balance(`p${String(i).padStart(2, '0')}`, `P${i}`, n)
    );
    const plan = buildSettlementPlan(balances, []);
    expect(plan.algorithm).toBe('greedy-fallback');
    expectBalanced(plan.txns, balances);
  });
});

describe('optimal subset-sum partition — interaction with isolation rules', () => {
  it('residual pool of one + zero-net player needs no extra txns', () => {
    const balances = [
      balance('andrew', 'Andrew', -10000),
      balance('kevin', 'Kevin', 10000),
    ];
    const isolations: IsolationRule[] = [
      { playerId: 'andrew', counterpartId: 'kevin' },
    ];
    const plan = buildSettlementPlan(balances, isolations);
    expect(plan.txns).toHaveLength(1);
    expect(plan.txns[0]).toEqual({
      fromId: 'andrew',
      toId: 'kevin',
      amountCents: 10000,
      forced: true,
    });
  });
});

describe('payment preferences — rail-safe routing', () => {
  it('orders opaque proxy IDs and confirmed legs by code unit rather than language', () => {
    const plan = buildSettlementPlan(
      [balance('x', 'X', -100), balance('y', 'Y', 100), balance('a', 'A', 0), balance('Z', 'Z', 0)],
      [],
      [{ playerId: 'x', rail: 'venmo' }, { playerId: 'y', rail: 'zelle' }]
    );
    expect(canonicalPayments(plan.txns)).toEqual([['Z', 'y', 100, false], ['x', 'Z', 100, false]]);
  });

  it('combines a proxy payment with the amount owed to that proxy', () => {
    const plan = buildSettlementPlan(
      [balance('a', 'A', -20_000), balance('b', 'B', 12_000), balance('c', 'C', 8_000)],
      [],
      [{ playerId: 'a', rail: 'venmo' }, { playerId: 'b', rail: 'zelle' }]
    );
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'c', amountCents: 20_000 },
      { fromId: 'c', toId: 'b', amountCents: 12_000 },
    ]);
  });

  it('reports an incompatible private leg independently of a missing proxy', () => {
    const plan = buildSettlementPlan(
      [balance('a', 'A', -100), balance('b', 'B', 100), balance('c', 'C', -100), balance('d', 'D', 100)],
      [{ playerId: 'a', counterpartId: 'b' }],
      [
        { playerId: 'a', rail: 'venmo' }, { playerId: 'b', rail: 'zelle' },
        { playerId: 'c', rail: 'venmo' }, { playerId: 'd', rail: 'zelle' },
      ]
    );
    expect(plan.paymentPreferenceStatus).toMatchObject({
      applied: false, isolationConflict: true, reason: 'unbalanced',
    });
  });

  it('does not label an incompatible forced payment as rail safe', () => {
    const plan = buildSettlementPlan(
      [balance('a', 'A', -10_000), balance('b', 'B', 6_000), balance('c', 'C', 4_000)],
      [{ playerId: 'a', counterpartId: 'b' }],
      [{ playerId: 'a', rail: 'venmo' }, { playerId: 'b', rail: 'zelle' }]
    );
    expect(plan.paymentPreferenceStatus.applied).toBe(false);
  });

  it('routes Venmo-only ↔ Zelle-only payments through a both-capable proxy', () => {
    const balances = [
      balance('a', 'Andrew', -10000),
      balance('b', 'Bridge', 0),
      balance('d', 'Dev', 10000),
    ];

    const plan = buildSettlementPlan(balances, [], [
      { playerId: 'a', rail: 'venmo' },
      { playerId: 'd', rail: 'zelle' },
    ]);

    expect(plan.paymentPreferenceStatus).toEqual({
      applied: true,
      reason: 'applied',
      venmoPlayerIds: ['a'],
      zellePlayerIds: ['d'],
    });
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'b', amountCents: 10000 },
      { fromId: 'b', toId: 'd', amountCents: 10000 },
    ]);
    expectBalanced(plan.txns, balances);
  });

  it('uses direct payments for compatible pairs even when preferences are set', () => {
    const balances = [
      balance('a', 'Andrew', -10000),
      balance('b', 'Ben', 10000),
      balance('c', 'Cody', -5000),
      balance('d', 'Dev', 5000),
    ];

    const plan = buildSettlementPlan(balances, [], [
      { playerId: 'a', rail: 'venmo' },
      { playerId: 'd', rail: 'zelle' },
    ]);

    expect(plan.paymentPreferenceStatus).toEqual({
      applied: true,
      reason: 'applied',
      venmoPlayerIds: ['a'],
      zellePlayerIds: ['d'],
    });
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'b', amountCents: 10000 },
      { fromId: 'c', toId: 'd', amountCents: 5000 },
    ]);
    expectBalanced(plan.txns, balances);
  });

  it('falls back to normal settlement when incompatible rails have no proxy', () => {
    const balances = [
      balance('a', 'Andrew', -10000),
      balance('b', 'Ben', 10000),
    ];

    const plan = buildSettlementPlan(balances, [], [
      { playerId: 'a', rail: 'venmo' },
      { playerId: 'b', rail: 'zelle' },
    ]);

    expect(plan.paymentPreferenceStatus).toEqual({
      applied: false,
      reason: 'unbalanced',
      venmoPlayerIds: ['a'],
      zellePlayerIds: ['b'],
    });
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'b', amountCents: 10000 },
    ]);
    expectBalanced(plan.txns, balances);
  });

  it('collapses payment preferences through aliases before routing', () => {
    const rows = [
      row('a2', 'Andrew 2', -5000),
      row('a', 'Andrew', -5000),
      row('b', 'Ben', 10000),
    ];

    const { plan } = computePlan(
      rows,
      [],
      [],
      [{ playerId: 'a2', aliasToPlayerId: 'a' }],
      [{ playerId: 'a2', rail: 'venmo' }]
    );

    expect(plan.paymentPreferenceStatus).toEqual({
      applied: true,
      reason: 'applied',
      venmoPlayerIds: ['a'],
      zellePlayerIds: [],
    });
    expect(plan.txns).toEqual([
      { fromId: 'a', toId: 'b', amountCents: 10000 },
    ]);
  });
});

describe('roundLedgerRowsToDollars', () => {
  it('uses the largest original net when rounding creates a tie', () => {
    const rows = [51, 50, 50, -149, -2].map((net, i) => row(String(i), String(i), net));
    expect(roundLedgerRowsToDollars(rows).map((r) => r.netCents)).toEqual([100, 100, 100, -300, 0]);
  });

  it('does not make a winner pay when the residual exceeds their rounded win', () => {
    const rows = [-100, 101, 50, 50, -49, -49, -3].map((net, i) => row(String(i), String(i), net));
    const rounded = roundLedgerRowsToDollars(rows);
    expect(rounded[1]!.netCents).toBeGreaterThanOrEqual(0);
    expect(rounded.reduce((sum, r) => sum + r.netCents, 0)).toBe(0);
  });

  it('rounds two wins by one player together', () => {
    const aliases = [{ playerId: 'x', aliasToPlayerId: 'a' }];
    const ledger = prepareImportedLedger(
      [row('x', 'X', 49), row('a', 'A', 49), row('b', 'B', -98)],
      new Map([['x', 'a']]),
      { method: 'winnings' },
      true
    );
    expect(computePlan(ledger.rows, [], [], aliases).plan.txns).toEqual([
      { fromId: 'b', toId: 'a', amountCents: 100 },
    ]);
  });

  it('rounds every net to a whole dollar and preserves a balanced sum', () => {
    const rows = [
      row('a', 'A', 5_250),
      row('b', 'B', -5_249),
      row('c', 'C', -1),
    ];
    const rounded = roundLedgerRowsToDollars(rows);
    for (const r of rounded) expect(Math.abs(r.netCents % 100)).toBe(0);
    expect(rounded.reduce((acc, r) => acc + r.netCents, 0)).toBe(0);
  });

  it('folds the accumulated remainder into the largest balance', () => {
    const rows = [
      row('a', 'A', 10_050),
      row('b', 'B', -5_025),
      row('c', 'C', -5_025),
    ];
    const rounded = roundLedgerRowsToDollars(rows);
    expect(rounded.reduce((acc, r) => acc + r.netCents, 0)).toBe(0);
    expect(rounded.find((r) => r.playerId === 'a')?.netCents).toBe(10_000);
    expect(rounded.find((r) => r.playerId === 'b')?.netCents).toBe(-5_000);
    expect(rounded.find((r) => r.playerId === 'c')?.netCents).toBe(-5_000);
  });

  it('rounds symmetric wins and losses identically', () => {
    const rounded = roundLedgerRowsToDollars([row('a', 'A', 150), row('b', 'B', -150)]);
    expect(rounded.find((r) => r.playerId === 'a')?.netCents).toBe(200);
    expect(rounded.find((r) => r.playerId === 'b')?.netCents).toBe(-200);
  });

  it('keeps a deliberately unbalanced ledger at its rounded discrepancy', () => {
    const rows = [row('a', 'A', 10_020), row('b', 'B', -5_000)];
    const rounded = roundLedgerRowsToDollars(rows);
    expect(rounded.reduce((acc, r) => acc + r.netCents, 0)).toBe(5_000);
    for (const r of rounded) expect(Math.abs(r.netCents % 100)).toBe(0);
  });

  it('produces whole-dollar settlement payments end to end', () => {
    const rows = [
      row('a', 'A', 12_345),
      row('b', 'B', -6_170),
      row('c', 'C', -6_175),
    ];
    const { balances, plan } = computePlan(roundLedgerRowsToDollars(rows), [], []);
    for (const txn of plan.txns) expect(txn.amountCents % 100).toBe(0);
    expectBalanced(plan.txns, balances);
  });

  it('handles an empty ledger', () => {
    expect(roundLedgerRowsToDollars([])).toEqual([]);
  });

  it('omits prior payments that round to zero but keeps the half-dollar boundary', () => {
    expect(roundAdjustmentAmountsToDollars([{ amountCents: 49 }, { amountCents: 50 }])).toEqual([
      { amountCents: 100 },
    ]);
  });

  it('rounds adjustment amounts symmetrically so payments stay whole-dollar', () => {
    const rows = [row('a', 'A', 10_000), row('b', 'B', -10_000)];
    const adjustments: Adjustment[] = [
      { id: 'adj1', fromId: 'b', toId: 'a', amountCents: 4_233 },
    ];
    const { balances, plan } = computePlan(
      roundLedgerRowsToDollars(rows),
      roundAdjustmentAmountsToDollars(adjustments),
      []
    );
    for (const txn of plan.txns) expect(txn.amountCents % 100).toBe(0);
    expect(plan.txns).toEqual([{ fromId: 'b', toId: 'a', amountCents: 5_800 }]);
    expectBalanced(plan.txns, balances);
  });
});
