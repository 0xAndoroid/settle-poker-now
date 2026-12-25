import { OPTIMAL_PARTITION_LIMIT } from './settle';
import { buildCanonicalMap, canonicalOf, collapseIsolations, collapseRows } from './aliases';
import type {
  EffectiveBalance,
  IsolationRule,
  LedgerBalancing,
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

export interface PersistedSettlementPlan extends SettlementPlan {
  canonical: ReadonlyMap<string, string>;
  unresolvedAliasIds: ReadonlySet<string>;
  ambiguousPaymentIds: ReadonlySet<string>;
  pendingPlayerIds: ReadonlySet<string>;
  settledCount: number;
  allSettled: boolean;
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
  balances: EffectiveBalance[];
  proportionalAdjustments: PersistedLedgerAdjustment[];
  /** Cash-out minus buy-in, one row per person: the results before anything moved them. */
  countedRows: LedgerRow[];
  /** Who took a difference, by the name that person goes under now. */
  balancing?: LedgerBalancing;
  plan: PersistedSettlementPlan;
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

  const projected = projectBalances(snap);
  const { canonical } = projected;
  const countedRows = collapseRows(
    originalRows.map((row, i) => ({ ...row, netCents: originalNetCents(snap.players[i]!) })),
    canonical
  );
  const savedRows = collapseRows(originalRows, canonical);
  const proportionalAdjustments = countedRows
    .map(({ playerId, netCents }, i) => ({
      playerId,
      amountCents: savedRows[i]!.netCents - netCents,
    }))
    .filter((adj) => adj.amountCents !== 0);
  const { ledgerBalancing } = snap.game;
  return {
    originalRows,
    originalBalances,
    balances: projected.balances,
    proportionalAdjustments,
    countedRows,
    balancing:
      ledgerBalancing?.method === 'player'
        ? { method: 'player', playerId: canonicalOf(ledgerBalancing.playerId, canonical) }
        : (ledgerBalancing ?? undefined),
    plan: projectSettlementPlan(snap, projected),
  };
}

function projectBalances(snap: PersistedGameSnapshot) {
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

  return { canonical, balances };
}

export function projectSettlementPlan(
  snap: PersistedGameSnapshot,
  { canonical, balances } = projectBalances(snap)
): PersistedSettlementPlan {
  const txns: SettlementTxn[] = snap.payments.map((p) => ({
    fromId: p.fromPlayerId,
    toId: p.toPlayerId,
    amountCents: p.amountCents,
    forced: p.forced,
  }));

  const { rules } = collapseIsolations(snap.isolations, canonical);
  const cyclePlayerIds = findIsolationCycles(rules);
  // buildCanonicalMap omits both cyclic aliases and sources that lead into a cycle.
  const unresolvedAliasIds = new Set(
    snap.aliases.map((a) => a.playerId).filter((id) => !canonical.has(id))
  );
  const ambiguousPaymentIds = new Set<string>();
  const pendingPlayerIds = new Set([...cyclePlayerIds, ...unresolvedAliasIds]);

  // Completed legs still allocate money. Opposite shortfalls cannot cancel across players.
  const remaining = new Map(balances.map((b) => [b.playerId, b.effectiveNetCents]));
  for (const txn of snap.payments) {
    const from = canonicalOf(txn.fromPlayerId, canonical);
    const to = canonicalOf(txn.toPlayerId, canonical);
    if (unresolvedAliasIds.has(from) || unresolvedAliasIds.has(to) ||
      (from === to && txn.completedAt === null)) {
      ambiguousPaymentIds.add(txn.id);
      pendingPlayerIds.add(from);
      pendingPlayerIds.add(to);
    }
    remaining.set(from, (remaining.get(from) ?? 0) + txn.amountCents);
    remaining.set(to, (remaining.get(to) ?? 0) - txn.amountCents);
  }
  let residueCents = 0;
  for (const [id, cents] of remaining) {
    if (cents !== 0) pendingPlayerIds.add(id);
    residueCents += Math.abs(cents);
  }
  const isFullyBalanced = pendingPlayerIds.size === 0;
  const settledCount = snap.payments.filter((p) => p.completedAt !== null).length;

  const nonZeroPlayers = snap.players.filter((p) => p.netCents !== 0).length;
  const algorithm: SettlementAlgorithm =
    nonZeroPlayers > OPTIMAL_PARTITION_LIMIT ? 'greedy-fallback' : 'optimal';

  return {
    txns,
    canonical,
    unresolvedAliasIds,
    ambiguousPaymentIds,
    pendingPlayerIds,
    settledCount,
    allSettled: isFullyBalanced && txns.length > 0 && settledCount === txns.length,
    isFullyBalanced,
    residueCents,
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
