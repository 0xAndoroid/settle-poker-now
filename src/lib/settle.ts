import { compareIds } from './id';
import {
  type AliasRule,
  buildCanonicalMap,
  canonicalOf,
  collapseAdjustments,
  collapseIsolations,
  collapseRows,
} from './aliases';
import { balanceFinalLedgerRows } from './ledgerBalancing';
import type {
  Adjustment,
  ConfirmedPayment,
  PersistedPayment,
  LedgerBalancing,
  EffectiveBalance,
  IsolationRule,
  LedgerRow,
  PaymentPreference,
  SettlementPlan,
  SettlementTxn,
} from './types';

export function canonicalPayments(
  payments: ReadonlyArray<SettlementTxn | PersistedPayment>
): ConfirmedPayment[] {
  return payments.map<ConfirmedPayment>((p) => [
    'fromId' in p ? p.fromId : p.fromPlayerId,
    'toId' in p ? p.toId : p.toPlayerId,
    p.amountCents,
    p.forced === true,
  ]).sort((a, b) =>
    compareIds(a[0], b[0]) || compareIds(a[1], b[1]) || a[2] - b[2] || Number(a[3]) - Number(b[3])
  );
}

function emptyPaymentPreferenceStatus(): SettlementPlan['paymentPreferenceStatus'] {
  return {
    applied: false,
    reason: 'none',
    venmoPlayerIds: [],
    zellePlayerIds: [],
  };
}

/**
 * Round to the ledger's whole-dollar total, or the total already assigned to an alias group.
 *
 * Each row's `netCents` is rounded to the nearest 100 (half away from
 * zero). Because independent rounding can shift the sum, the accumulated
 * remainder — always a whole number of dollars, since target and rounded
 * sums are both multiples of 100 — is folded into the row with the
 * largest |net| first, without crossing zero (ties by playerId). A balanced ledger
 * therefore stays balanced and every value is a whole dollar amount, so
 * every downstream settlement payment is a whole dollar amount too.
 *
 * `buyInCents` / `buyOutCents` are left untouched — they are raw reported
 * figures, not settlement inputs.
 */
export function roundLedgerRowsToDollars(
  rows: ReadonlyArray<LedgerRow>,
  targetSum = roundToHundred(rows.reduce((sum, row) => sum + row.netCents, 0))
): LedgerRow[] {
  const out = rows.map((row) => ({
    ...row,
    netCents: roundToHundred(row.netCents),
  }));
  if (out.length === 0) return out;

  const roundedSum = out.reduce((acc, row) => acc + row.netCents, 0);
  let residual = targetSum - roundedSum;
  if (residual !== 0) {
    const order = rows.map((_, i) => i).sort((a, b) =>
      Math.abs(rows[b]!.netCents) - Math.abs(rows[a]!.netCents) ||
      compareIds(rows[a]!.playerId, rows[b]!.playerId)
    );
    for (const i of order) {
      const rounded = out[i]!;
      const crossesZero = Math.sign(rows[i]!.netCents) * (rounded.netCents + residual) < 0;
      const amount = crossesZero ? -rounded.netCents : residual;
      rounded.netCents += amount;
      residual -= amount;
      if (residual === 0) break;
    }
  }
  return out;
}

/**
 * Round adjustment (prior-payment) amounts to whole dollars for
 * whole-dollar settlement mode. An adjustment is a symmetric transfer
 * (payer +X, recipient −X), so rounding X keeps the ledger sum intact —
 * no remainder redistribution needed. Without this, cent-valued prior
 * payments leak cents back into an otherwise whole-dollar payment list.
 */
export function roundAdjustmentAmountsToDollars<T extends { amountCents: number }>(
  adjustments: ReadonlyArray<T>
): T[] {
  return adjustments
    .map((adjustment) => ({ ...adjustment, amountCents: roundToHundred(adjustment.amountCents) }))
    .filter((adjustment) => adjustment.amountCents !== 0);
}

export function prepareImportedLedger(
  rows: ReadonlyArray<LedgerRow>,
  canonical: ReadonlyMap<string, string>,
  balancing: LedgerBalancing,
  roundToDollars: boolean
) {
  const merged = collapseRows(rows, canonical);
  const choice = balancing.method === 'player'
    ? { ...balancing, playerId: canonicalOf(balancing.playerId, canonical) }
    : balancing;
  const balanced = balanceFinalLedgerRows(merged, choice);
  const resolved = balanced.rows.reduce((sum, row) => sum + row.netCents, 0) === 0;
  const round = roundToDollars && resolved;
  const settled = round ? roundLedgerRowsToDollars(balanced.rows) : balanced.rows;
  const result = { rows: settled, proportionalAdjustments: balanced.proportionalAdjustments, merged, balancing: choice };
  if (canonical.size === 0) return result;

  const groups = new Map<string, LedgerRow[]>();
  for (const row of rows) {
    const id = canonicalOf(row.playerId, canonical);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  // Unfolding reads the individual nets. Allocate both stages to the same group totals.
  const allocated = settled.flatMap((row, i) => {
    const sources = groups.get(row.playerId)!;
    if (sources.length === 1) return [row];
    const corrected = balanceFinalLedgerRows(sources, choice, balanced.rows[i]!.netCents).rows;
    return round ? roundLedgerRowsToDollars(corrected, row.netCents) : corrected;
  });
  return { ...result, rows: allocated };
}

function roundToHundred(cents: number): number {
  // Math.round rounds -50 toward zero; use sign-symmetric rounding so wins
  // and losses round identically. Guard against IEEE -0.
  const magnitude = Math.round(Math.abs(cents) / 100) * 100;
  return magnitude === 0 ? 0 : cents < 0 ? -magnitude : magnitude;
}

/**
 * Apply already-paid adjustments to the ledger nets. Each adjustment is
 * symmetric: `from` paid `to`, so `from`'s net rises by X (less owed) and
 * `to`'s net drops by X (less owed back). Sum is preserved.
 */
export function applyAdjustments(
  rows: ReadonlyArray<LedgerRow>,
  adjustments: ReadonlyArray<Adjustment>
): EffectiveBalance[] {
  const byId = new Map<string, EffectiveBalance>();
  for (const row of rows) {
    byId.set(row.playerId, {
      playerId: row.playerId,
      nickname: row.nickname,
      originalNetCents: row.netCents,
      effectiveNetCents: row.netCents,
    });
  }

  for (const adj of adjustments) {
    const from = byId.get(adj.fromId);
    const to = byId.get(adj.toId);
    if (!from || !to) continue; // UI is responsible for stale references
    from.effectiveNetCents += adj.amountCents;
    to.effectiveNetCents -= adj.amountCents;
  }

  return Array.from(byId.values());
}

interface ChainResult {
  chain: string[];
  cycle: boolean;
}

function walkChain(start: string, parent: Map<string, string>): ChainResult {
  const visited = new Set<string>();
  const chain: string[] = [];
  let current: string | undefined = start;
  while (current !== undefined) {
    if (visited.has(current)) {
      const cycleStart = chain.indexOf(current);
      return { chain: chain.slice(cycleStart), cycle: true };
    }
    visited.add(current);
    chain.push(current);
    current = parent.get(current);
  }
  return { chain, cycle: false };
}

function findCyclePlayerIds(
  rules: IsolationRule[],
  validPlayerIds: ReadonlySet<string>
): Set<string> {
  const parent = new Map<string, string>();
  for (const rule of rules) {
    if (!validPlayerIds.has(rule.playerId) || !validPlayerIds.has(rule.counterpartId)) {
      continue;
    }
    parent.set(rule.playerId, rule.counterpartId);
  }

  const cycles = new Set<string>();
  for (const start of parent.keys()) {
    if (cycles.has(start)) continue;
    const { chain, cycle } = walkChain(start, parent);
    if (cycle) {
      for (const id of chain) cycles.add(id);
    }
  }
  return cycles;
}

interface IsolationResolution {
  forcedTxns: SettlementTxn[];
  remaining: EffectiveBalance[];
  cyclePlayerIds: string[];
  appliedIsolations: IsolationRule[];
}

function resolveIsolations(
  balances: EffectiveBalance[],
  rules: IsolationRule[]
): IsolationResolution {
  const validPlayerIds = new Set(balances.map((b) => b.playerId));
  const cycleIds = findCyclePlayerIds(rules, validPlayerIds);

  const parent = new Map<string, string>();
  const applied: IsolationRule[] = [];
  for (const rule of rules) {
    if (!validPlayerIds.has(rule.playerId)) continue;
    if (!validPlayerIds.has(rule.counterpartId)) continue;
    if (cycleIds.has(rule.playerId)) continue;
    if (rule.playerId === rule.counterpartId) continue;
    parent.set(rule.playerId, rule.counterpartId);
    applied.push(rule);
  }

  const balanceMap = new Map<string, EffectiveBalance>(balances.map((b) => [b.playerId, { ...b }]));

  const inDegree = new Map<string, number>();
  for (const id of validPlayerIds) inDegree.set(id, 0);
  for (const par of parent.values()) {
    inDegree.set(par, inDegree.get(par)! + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0 && parent.has(id)) queue.push(id);
  }
  queue.sort(compareIds);

  const forcedTxns: SettlementTxn[] = [];
  const removed = new Set<string>();

  while (queue.length > 0) {
    const childId = queue.shift()!;
    const parentId = parent.get(childId)!;
    const child = balanceMap.get(childId)!;
    const par = balanceMap.get(parentId)!;

    if (child.effectiveNetCents !== 0) {
      if (child.effectiveNetCents < 0) {
        forcedTxns.push({
          fromId: child.playerId,
          toId: par.playerId,
          amountCents: -child.effectiveNetCents,
          forced: true,
        });
      } else {
        forcedTxns.push({
          fromId: par.playerId,
          toId: child.playerId,
          amountCents: child.effectiveNetCents,
          forced: true,
        });
      }
    }

    par.effectiveNetCents += child.effectiveNetCents;
    removed.add(childId);

    const parentRemainingChildren = (inDegree.get(parentId) ?? 0) - 1;
    inDegree.set(parentId, parentRemainingChildren);
    if (parentRemainingChildren === 0 && parent.has(parentId)) {
      queue.push(parentId);
      queue.sort(compareIds);
    }
  }

  const remaining: EffectiveBalance[] = [];
  for (const [id, balance] of balanceMap) {
    if (removed.has(id)) continue;
    if (cycleIds.has(id)) continue;
    remaining.push(balance);
  }

  return {
    forcedTxns,
    remaining,
    cyclePlayerIds: Array.from(cycleIds).sort(compareIds),
    appliedIsolations: applied,
  };
}

/**
 * Maximum table size (after isolation collapse) for which we run the
 * provably-optimal subset-sum partition. 2^15 = 32k masks; the inner
 * subset-enumeration is bounded by the same so worst-case work is O(3^15)
 * ≈ 14M ops — well under 100 ms in JS. Above this we fall back to greedy.
 */
export const OPTIMAL_PARTITION_LIMIT = 15;

interface OptimalPartitionResult {
  partition: EffectiveBalance[][];
  kind: 'optimal' | 'greedy-fallback';
}

/**
 * Optimal min-transactions partitioning via bitmask DP.
 *
 * Restated: minimum number of transactions to clear a set of N players
 * with zero-sum balances equals N − k, where k is the maximum number of
 * disjoint non-empty zero-sum subsets the players can be partitioned
 * into. Each k-player zero-sum subset is in turn settleable in k − 1
 * transactions (e.g. via greedy internally — order doesn't matter inside
 * a zero-sum subset).
 *
 * DP:
 *   f[mask] = max disjoint zero-sum subsets within `mask`,
 *             or −∞ if `mask` cannot be partitioned (sum ≠ 0).
 *   f[0]    = 0
 *   For each mask with sum=0, anchor on its lowest bit `i` (forces a
 *   canonical traversal order), and for each subset S of `mask` that
 *   contains `i` and has sum 0:
 *       f[mask] = max(f[mask], f[mask \ S] + 1).
 *
 * Determinism: input `balances` are sorted by `playerId` before bit
 * assignment, so the same logical pool always maps to the same bit
 * indices.
 *
 * Returns `{partition, kind: 'optimal'}` when the pool was zero-sum and
 * within the size limit; otherwise the greedy fallback wraps the whole
 * pool as one subset and returns `{partition: [pool], kind: 'greedy-fallback'}`.
 */
function partitionOptimally(balances: EffectiveBalance[]): OptimalPartitionResult {
  // Drop zero-net players from the partitioning — they're already settled.
  // They contribute trivially as size-1 zero-sum subsets (no transactions).
  const zeroNet = balances.filter((b) => b.effectiveNetCents === 0);
  const nonZero = balances.filter((b) => b.effectiveNetCents !== 0);

  if (nonZero.length === 0) {
    return {
      partition: zeroNet.map((b) => [b]),
      kind: 'optimal',
    };
  }
  if (nonZero.length > OPTIMAL_PARTITION_LIMIT) {
    return {
      partition: [balances],
      kind: 'greedy-fallback',
    };
  }

  // Total of the pool — required to be zero for partitioning to work.
  // (Imbalanced pools fall through to greedy which still produces a
  // sensible best-effort plan.)
  const total = nonZero.reduce((acc, b) => acc + b.effectiveNetCents, 0);
  if (total !== 0) {
    return { partition: [balances], kind: 'greedy-fallback' };
  }

  // Sort by playerId for determinism — bit i corresponds to the i-th id
  // in lexicographic order.
  const sorted = nonZero.sort((a, b) => compareIds(a.playerId, b.playerId));
  const N = sorted.length;
  const FULL = (1 << N) - 1;
  const nets = sorted.map((b) => b.effectiveNetCents);

  const sumOf = Array.from({ length: 1 << N }, () => 0);
  for (let mask = 1; mask <= FULL; mask++) {
    const low = mask & -mask;
    const i = 31 - Math.clz32(low);
    sumOf[mask] = sumOf[mask ^ low]! + nets[i]!;
  }

  // f[mask]    = max disjoint zero-sum subsets in `mask`, or -1.
  // choice[mask] = the subset S we picked first (anchor-containing) that
  //                achieved f[mask]. 0 means uninitialized.
  const f = new Int32Array(1 << N);
  f.fill(-1);
  f[0] = 0;
  const choice = new Int32Array(1 << N);

  for (let mask = 1; mask <= FULL; mask++) {
    if (sumOf[mask] !== 0) continue;
    const lowBit = mask & -mask;
    const baseMask = mask ^ lowBit;

    // Enumerate every subset of baseMask. For each one, prepend lowBit
    // to form S — the candidate anchor-containing subset of `mask`.
    // Standard trick: `sub = (sub - 1) & baseMask` walks all subsets
    // of `baseMask` (in descending order, including 0).
    let sub = baseMask;
    while (true) {
      const S = sub | lowBit;
      if (sumOf[S] === 0) {
        const rest = mask ^ S;
        const fRest = f[rest]!;
        if (fRest >= 0 && fRest + 1 > f[mask]!) {
          f[mask] = fRest + 1;
          choice[mask] = S;
        }
      }
      if (sub === 0) break;
      sub = (sub - 1) & baseMask;
    }
  }

  if (f[FULL]! <= 0) {
    // Shouldn't happen — total=0 guarantees the trivial partition (whole
    // set as one subset) gives f=1. Defensive fallback.
    return { partition: [balances], kind: 'greedy-fallback' };
  }

  const subsetMasks: number[] = [];
  let cursor = FULL;
  while (cursor !== 0) {
    const S = choice[cursor]!;
    if (S === 0) {
      return { partition: [balances], kind: 'greedy-fallback' };
    }
    subsetMasks.push(S);
    cursor ^= S;
  }
  subsetMasks.sort((a, b) => a - b);

  const partition: EffectiveBalance[][] = subsetMasks.map((S) => {
    const out: EffectiveBalance[] = [];
    let m = S;
    while (m !== 0) {
      const low = m & -m;
      const i = 31 - Math.clz32(low);
      out.push(sorted[i]!);
      m ^= low;
    }
    return out;
  });

  for (const b of zeroNet) partition.push([b]);

  return { partition, kind: 'optimal' };
}

function greedySettle(balances: EffectiveBalance[]): SettlementTxn[] {
  const debtors: { playerId: string; amount: number }[] = [];
  const creditors: { playerId: string; amount: number }[] = [];

  for (const b of balances) {
    if (b.effectiveNetCents < 0) {
      debtors.push({ playerId: b.playerId, amount: -b.effectiveNetCents });
    } else if (b.effectiveNetCents > 0) {
      creditors.push({ playerId: b.playerId, amount: b.effectiveNetCents });
    }
  }

  const txns: SettlementTxn[] = [];

  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort((a, b) => b.amount - a.amount || compareIds(a.playerId, b.playerId));
    creditors.sort((a, b) => b.amount - a.amount || compareIds(a.playerId, b.playerId));

    const debtor = debtors[0]!;
    const creditor = creditors[0]!;
    const transfer = Math.min(debtor.amount, creditor.amount);

    txns.push({
      fromId: debtor.playerId,
      toId: creditor.playerId,
      amountCents: transfer,
    });

    debtor.amount -= transfer;
    creditor.amount -= transfer;

    if (debtor.amount === 0) debtors.shift();
    if (creditor.amount === 0) creditors.shift();
  }

  return txns;
}

interface ResidualSettlementResult {
  txns: SettlementTxn[];
  algorithm: SettlementPlan['algorithm'];
  subsetCount: number;
}

function settleResidualGroups(groups: EffectiveBalance[][]): ResidualSettlementResult {
  const residualTxns: SettlementTxn[] = [];
  let algorithm: SettlementPlan['algorithm'] = 'optimal';
  let subsetCount = 0;

  for (const group of groups) {
    if (group.length === 0) continue;
    const partitionResult = partitionOptimally(group);
    for (const subset of partitionResult.partition) {
      for (const t of greedySettle(subset)) residualTxns.push(t);
    }

    if (partitionResult.kind === 'optimal') {
      subsetCount += partitionResult.partition.length;
      continue;
    }

    subsetCount += 1;
    const groupAlgorithm =
      group.filter((b) => b.effectiveNetCents !== 0).length > OPTIMAL_PARTITION_LIMIT
        ? 'greedy-fallback'
        : 'greedy';
    if (groupAlgorithm === 'greedy-fallback') {
      algorithm = 'greedy-fallback';
    } else if (algorithm === 'optimal') {
      algorithm = 'greedy';
    }
  }

  return { txns: residualTxns, algorithm, subsetCount };
}

interface PaymentPreferenceSettlement {
  settlement: ResidualSettlementResult | null;
  status: SettlementPlan['paymentPreferenceStatus'];
}

function paymentPreferenceMap(
  balances: ReadonlyArray<EffectiveBalance>,
  preferences: ReadonlyArray<PaymentPreference>
): Map<string, PaymentPreference['rail']> {
  const validIds = new Set(balances.map((b) => b.playerId));
  const preferenceByPlayer = new Map<string, PaymentPreference['rail']>();
  for (const preference of preferences) {
    if (!validIds.has(preference.playerId)) continue;
    if (preferenceByPlayer.has(preference.playerId)) continue;
    preferenceByPlayer.set(preference.playerId, preference.rail);
  }
  return preferenceByPlayer;
}

function greedySettleWithRailProxy(
  balances: EffectiveBalance[],
  preferenceByPlayer: ReadonlyMap<string, PaymentPreference['rail']>,
  proxyPlayerId: string
): SettlementTxn[] {
  const txns: SettlementTxn[] = [];
  const add = (txn: SettlementTxn) => {
    const existing = txns.find((t) => t.fromId === txn.fromId && t.toId === txn.toId);
    if (existing) existing.amountCents += txn.amountCents;
    else txns.push(txn);
  };
  for (const payment of greedySettle(balances)) {
    const fromRail = preferenceByPlayer.get(payment.fromId);
    const toRail = preferenceByPlayer.get(payment.toId);
    if (fromRail && toRail && fromRail !== toRail) {
      add({ ...payment, toId: proxyPlayerId });
      add({ ...payment, fromId: proxyPlayerId });
    } else {
      add(payment);
    }
  }
  return txns;
}

function settleWithPaymentPreferences(
  balances: EffectiveBalance[],
  preferences: ReadonlyArray<PaymentPreference>
): PaymentPreferenceSettlement {
  const preferenceByPlayer = paymentPreferenceMap(balances, preferences);
  if (preferenceByPlayer.size === 0) {
    return { settlement: null, status: emptyPaymentPreferenceStatus() };
  }

  const venmoOnly: EffectiveBalance[] = [];
  const zelleOnly: EffectiveBalance[] = [];
  const both: EffectiveBalance[] = [];
  for (const balance of balances) {
    const preference = preferenceByPlayer.get(balance.playerId);
    if (preference === 'venmo') venmoOnly.push(balance);
    else if (preference === 'zelle') zelleOnly.push(balance);
    else both.push(balance);
  }

  const venmoPlayerIds = venmoOnly.map((b) => b.playerId).sort(compareIds);
  const zellePlayerIds = zelleOnly.map((b) => b.playerId).sort(compareIds);

  if (both.length > 0) {
    const proxyPlayerId = both.sort((a, b) => compareIds(a.playerId, b.playerId))[0]!
      .playerId;
    return {
      settlement: {
        txns: greedySettleWithRailProxy(balances, preferenceByPlayer, proxyPlayerId),
        algorithm: 'greedy',
        subsetCount: 1,
      },
      status: {
        applied: true,
        reason: 'applied',
        venmoPlayerIds,
        zellePlayerIds,
      },
    };
  }

  const venmoSum = venmoOnly.reduce((acc, b) => acc + b.effectiveNetCents, 0);
  const zelleSum = zelleOnly.reduce((acc, b) => acc + b.effectiveNetCents, 0);

  if (venmoSum !== 0 || zelleSum !== 0) {
    return {
      settlement: null,
      status: {
        applied: false,
        reason: 'unbalanced',
        venmoPlayerIds,
        zellePlayerIds,
      },
    };
  }

  return {
    settlement: settleResidualGroups([venmoOnly, zelleOnly]),
    status: {
      applied: true,
      reason: 'applied',
      venmoPlayerIds,
      zellePlayerIds,
    },
  };
}

export function collapsePaymentPreferences(
  preferences: ReadonlyArray<PaymentPreference>,
  canonical: ReadonlyMap<string, string>
): PaymentPreference[] {
  const byPlayer = new Map<string, PaymentPreference>();
  for (const preference of preferences) {
    const playerId = canonicalOf(preference.playerId, canonical);
    if (!byPlayer.has(playerId) || playerId === preference.playerId) {
      byPlayer.set(playerId, { playerId, rail: preference.rail });
    }
  }
  return Array.from(byPlayer.values());
}

/**
 * End-to-end: apply adjustments → resolve isolation → optimal-or-greedy
 * settle the residual pool.
 *
 * For pools of ≤ {@link OPTIMAL_PARTITION_LIMIT} non-zero-net players
 * with sum-to-zero, the residual is partitioned into the maximum number
 * of disjoint zero-sum subsets via bitmask DP, and each subset is
 * greedy-settled internally. The result is provably minimum-transactions.
 *
 * For larger pools (or imbalanced pools), we fall back to running
 * greedy on the entire residual.
 */
export function buildSettlementPlan(
  balances: EffectiveBalance[],
  isolations: IsolationRule[],
  paymentPreferences: ReadonlyArray<PaymentPreference> = []
): SettlementPlan {
  const resolution = resolveIsolations(balances, isolations);

  const preferenceSettlement = settleWithPaymentPreferences(
    resolution.remaining,
    paymentPreferences
  );
  const residualSettlement =
    preferenceSettlement.settlement ?? settleResidualGroups([resolution.remaining]);

  const allTxns = [...resolution.forcedTxns, ...residualSettlement.txns];
  const rails = paymentPreferenceMap(balances, paymentPreferences);
  const forcedConflict = resolution.forcedTxns.some(({ fromId, toId }) =>
    rails.has(fromId) && rails.has(toId) && rails.get(fromId) !== rails.get(toId)
  );

  // Residue = sum across players still in cycles + the open-pool residue
  // (which should be zero for a balanced ledger).
  let cycleResidue = 0;
  const cycleSet = new Set(resolution.cyclePlayerIds);
  for (const b of balances) {
    if (cycleSet.has(b.playerId)) {
      cycleResidue += b.effectiveNetCents;
    }
  }
  let openPoolResidue = 0;
  for (const b of resolution.remaining) {
    openPoolResidue += b.effectiveNetCents;
  }
  const residueCents = Math.abs(cycleResidue) + Math.abs(openPoolResidue);

  return {
    txns: allTxns,
    isFullyBalanced: residueCents === 0 && resolution.cyclePlayerIds.length === 0,
    residueCents,
    cyclePlayerIds: resolution.cyclePlayerIds,
    appliedIsolations: resolution.appliedIsolations,
    algorithm: residualSettlement.algorithm,
    subsetCount: residualSettlement.subsetCount,
    paymentPreferenceStatus: forcedConflict
      ? { ...preferenceSettlement.status, applied: false, isolationConflict: true }
      : preferenceSettlement.status,
  };
}

export function settlementInputs(
  rows: ReadonlyArray<LedgerRow>,
  adjustments: ReadonlyArray<Adjustment>,
  isolations: ReadonlyArray<IsolationRule>,
  aliases: ReadonlyArray<AliasRule>
) {
  const canonical = buildCanonicalMap(aliases);
  const { rules } = collapseIsolations(isolations, canonical);
  const balances = canonical.size === 0
    ? applyAdjustments(rows, adjustments)
    : applyAdjustments(collapseRows(rows, canonical), collapseAdjustments(adjustments, canonical));
  return { canonical, rules, balances };
}

/**
 * End-to-end pipeline used by both the ephemeral and persistent views.
 *
 * Optional `aliases` collapse the player roster first: each `playerId →
 * aliasToPlayerId` rule folds the source player's net into the target
 * and rewrites adjustments + isolation rules to use canonical ids.
 */
export function computePlan(
  rows: LedgerRow[],
  adjustments: Adjustment[],
  isolations: IsolationRule[],
  aliases: ReadonlyArray<AliasRule> = [],
  paymentPreferences: ReadonlyArray<PaymentPreference> = []
): { balances: EffectiveBalance[]; plan: SettlementPlan } {
  const { canonical, rules, balances } = settlementInputs(rows, adjustments, isolations, aliases);
  const preferences = canonical.size === 0
    ? paymentPreferences
    : collapsePaymentPreferences(paymentPreferences, canonical);
  return { balances, plan: buildSettlementPlan(balances, rules, preferences) };
}
