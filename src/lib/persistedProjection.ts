import { OPTIMAL_PARTITION_LIMIT } from './settle';
import { buildCanonicalMap, canonicalOf, collapseIsolations } from './aliases';
import type {
  EffectiveBalance,
  IsolationRule,
  LedgerRow,
  PersistedGameSnapshot,
  PersistedPlayer,
  SettlementAlgorithm,
  SettlementPlan,
  SettlementTxn,
} from './types';

export interface PersistedLedgerAdjustment {
  playerId: string;
  amountCents: number;
}

export interface PersistedSnapshotProjection {
  /** Ledger rows shown in the finalized view. Live games may carry adjusted nets. */
  originalRows: LedgerRow[];
  /**
   * Same player set as `originalRows` but in EffectiveBalance shape. For live
   * games, originalNet can be the raw cashout net while effectiveNet is the
   * proportional settlement net persisted at finalization.
   */
  originalBalances: EffectiveBalance[];
  /**
   * Post-modification balances used by payment rows for nickname lookup after
   * aliases collapse the roster.
   */
  balances: EffectiveBalance[];
  proportionalAdjustments: PersistedLedgerAdjustment[];
  plan: SettlementPlan;
}

/**
 * Detect cycles in the player → counterpart graph. A cycle is any chain
 * that revisits a node, including self-loops (player → themselves) and
 * longer rings (A → B → C → A).
 */
export function findIsolationCycles(rules: ReadonlyArray<IsolationRule>): string[] {
  const parent = new Map<string, string>();
  for (const r of rules) parent.set(r.playerId, r.counterpartId);
  const cycles = new Set<string>();
  for (const start of parent.keys()) {
    if (cycles.has(start)) continue;
    const visited = new Set<string>();
    const chain: string[] = [];
    let current: string | undefined = start;
    while (current !== undefined) {
      if (visited.has(current)) {
        const idx = chain.indexOf(current);
        for (const id of chain.slice(idx)) cycles.add(id);
        break;
      }
      visited.add(current);
      chain.push(current);
      current = parent.get(current);
    }
  }
  return Array.from(cycles).sort();
}

export function projectPersistedSnapshot(snap: PersistedGameSnapshot): PersistedSnapshotProjection {
  const originalRows: LedgerRow[] = snap.players.map((p) => ({
    playerId: p.playerId,
    nickname: p.nickname,
    netCents: p.netCents,
    buyInCents: p.buyInCents ?? 0,
    buyOutCents: p.buyOutCents ?? 0,
  }));
  const originalBalances: EffectiveBalance[] = snap.players.map((p) => ({
    playerId: p.playerId,
    nickname: p.nickname,
    originalNetCents: originalNetCents(p),
    effectiveNetCents: p.netCents,
  }));

  const canonical = buildCanonicalMap(snap.aliases);
  const balances: EffectiveBalance[] = snap.players
    .filter((p) => canonicalOf(p.playerId, canonical) === p.playerId)
    .map((p) => ({
      playerId: p.playerId,
      nickname: p.nickname,
      originalNetCents: originalNetCents(p),
      effectiveNetCents: p.netCents,
    }));

  for (const source of snap.players) {
    const targetId = canonicalOf(source.playerId, canonical);
    if (targetId === source.playerId) continue;
    const target = balances.find((b) => b.playerId === targetId);
    if (!target) continue;
    target.originalNetCents += originalNetCents(source);
    target.effectiveNetCents += source.netCents;
  }

  for (const adj of snap.adjustments) {
    const fromId = canonicalOf(adj.fromPlayerId, canonical);
    const toId = canonicalOf(adj.toPlayerId, canonical);
    if (fromId === toId) continue;
    const from = balances.find((b) => b.playerId === fromId);
    const to = balances.find((b) => b.playerId === toId);
    if (!from || !to) continue;
    from.effectiveNetCents += adj.amountCents;
    to.effectiveNetCents -= adj.amountCents;
  }

  const proportionalAdjustments = snap.players
    .map((p) => ({
      playerId: p.playerId,
      amountCents: p.netCents - originalNetCents(p),
    }))
    .filter((adj) => adj.amountCents !== 0);

  return {
    originalRows,
    originalBalances,
    balances,
    proportionalAdjustments,
    plan: projectSettlementPlan(snap),
  };
}

export function projectSettlementPlan(snap: PersistedGameSnapshot): SettlementPlan {
  const txns: SettlementTxn[] = snap.payments.map((p) => ({
    fromId: p.fromPlayerId,
    toId: p.toPlayerId,
    amountCents: p.amountCents,
    forced: p.forced,
  }));

  const { rules } = collapseIsolations(snap.isolations, buildCanonicalMap(snap.aliases));
  const cyclePlayerIds = findIsolationCycles(rules);

  const nonZeroPlayers = snap.players.filter((p) => p.netCents !== 0).length;
  const algorithm: SettlementAlgorithm =
    nonZeroPlayers > OPTIMAL_PARTITION_LIMIT ? 'greedy-fallback' : 'optimal';

  return {
    txns,
    isFullyBalanced: cyclePlayerIds.length === 0,
    residueCents: 0,
    cyclePlayerIds,
    appliedIsolations: rules,
    algorithm,
    subsetCount: 1,
    paymentPreferenceStatus: {
      applied: false,
      reason: 'none',
      venmoPlayerIds: [],
      zellePlayerIds: [],
    },
  };
}

function originalNetCents(player: PersistedPlayer): number {
  if (player.buyInCents !== null && player.buyInCents !== undefined) {
    const buyOutCents = player.buyOutCents ?? 0;
    return buyOutCents - player.buyInCents;
  }
  return player.netCents;
}
