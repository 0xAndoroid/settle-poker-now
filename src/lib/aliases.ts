/**
 * Player alias collapse — fold a duplicate `player_id` into another so
 * the active roster shrinks by one. Multiple players can alias to the
 * same target (hub-and-spoke). Aliases form a forest because we
 * canonicalize on write (X → Y → Z is stored as X → Z directly).
 *
 * Pure helpers; both the server (functions/lib/db.ts) and client view
 * model (src/lib/persistedProjection.ts) call into these so the same
 * collapse logic backs both ledgers.
 */

import type {
  Adjustment,
  IsolationRule,
  LedgerRow,
} from './types';

export interface AliasRule {
  playerId: string;
  aliasToPlayerId: string;
}

/**
 * Walk the alias graph from `start` and return the canonical target.
 * On a cycle (or self-loop) returns `null`. Pure function — does not
 * mutate. Used by `addAlias` to compress chains on write AND by the
 * server side's idempotent guard.
 */
export function canonicalize(
  start: string,
  aliases: Map<string, string>
): string | null {
  const visited = new Set<string>();
  let current = start;
  while (true) {
    if (visited.has(current)) return null;
    visited.add(current);
    const next = aliases.get(current);
    if (next === undefined) return current;
    if (next === current) return null;
    current = next;
  }
}

/**
 * Build the canonical resolver from a snapshot of stored aliases. The
 * resulting map sends every alias source to its (chain-compressed) hub.
 * Players not present in the map are their own canonical.
 */
export function buildCanonicalMap(
  aliases: ReadonlyArray<AliasRule>
): Map<string, string> {
  const direct = new Map<string, string>();
  for (const { playerId, aliasToPlayerId } of aliases) {
    if (playerId !== aliasToPlayerId) direct.set(playerId, aliasToPlayerId);
  }
  const compressed = new Map<string, string>();
  for (const [k] of direct) {
    const c = canonicalize(k, direct);
    if (c !== null && c !== k) compressed.set(k, c);
  }
  return compressed;
}

export function canonicalOf(
  playerId: string,
  canonical: ReadonlyMap<string, string>
): string {
  return canonical.get(playerId) ?? playerId;
}

/** How many people stand behind these ids, when two names can be one person. */
export function countPeople(ids: Iterable<string>, canonical: ReadonlyMap<string, string>): number {
  return new Set(Array.from(ids, (id) => canonicalOf(id, canonical))).size;
}


export function collapseRows(
  rows: ReadonlyArray<LedgerRow>,
  canonical: ReadonlyMap<string, string>
): LedgerRow[] {
  const byCanonical = new Map<string, LedgerRow>();
  for (const row of rows) {
    const canonId = canonicalOf(row.playerId, canonical);
    const existing = byCanonical.get(canonId);
    if (!existing) {
      byCanonical.set(canonId, {
        ...row,
        playerId: canonId,
      });
    } else {
      existing.netCents += row.netCents;
      existing.buyInCents += row.buyInCents;
      existing.buyOutCents += row.buyOutCents;
    }
  }
  for (const row of rows) {
    if (row.playerId === canonicalOf(row.playerId, canonical)) {
      const canonical = byCanonical.get(row.playerId);
      if (canonical) canonical.nickname = row.nickname;
    }
  }
  return Array.from(byCanonical.values());
}

/**
 * Rewrite each adjustment's `from` and `to` to their canonical IDs. Drop
 * adjustments where source and target collapse onto the same canonical
 * (they become net no-ops).
 */
export function collapseAdjustments(
  adjustments: ReadonlyArray<Adjustment>,
  canonical: ReadonlyMap<string, string>
): Adjustment[] {
  const out: Adjustment[] = [];
  for (const a of adjustments) {
    const fromId = canonicalOf(a.fromId, canonical);
    const toId = canonicalOf(a.toId, canonical);
    if (fromId === toId) continue;
    out.push({ ...a, fromId, toId });
  }
  return out;
}

/**
 * Rewrite isolation rules through the canonical map. If multiple
 * aliased players' rules collapse onto the same canonical playerId, we
 * prefer the rule that was written against the canonical itself (i.e.
 * `playerId === canonicalOf(playerId)`); otherwise the first one
 * surviving is kept. Self-loops (canonical of player == canonical of
 * counterpart) are dropped — they would have been cycles anyway.
 *
 * Returns `{ rules, dropped }`. `dropped` carries IDs of original
 * `playerId`s whose rule was discarded due to a collision so the UI
 * can surface a warning.
 */
export function collapseIsolations(
  rules: ReadonlyArray<IsolationRule>,
  canonical: ReadonlyMap<string, string>
): { rules: IsolationRule[]; dropped: string[] } {
  interface Candidate {
    rule: IsolationRule;
    originalPlayerId: string;
    isOwn: boolean;
  }
  const out = new Map<string, Candidate>();
  const dropped: string[] = [];
  for (const r of rules) {
    const playerId = canonicalOf(r.playerId, canonical);
    const counterpartId = canonicalOf(r.counterpartId, canonical);
    if (playerId === counterpartId) {
      dropped.push(r.playerId);
      continue;
    }
    const isOwn = r.playerId === playerId;
    const existing = out.get(playerId);
    if (!existing) {
      out.set(playerId, {
        rule: { playerId, counterpartId },
        originalPlayerId: r.playerId,
        isOwn,
      });
      continue;
    }
    if (isOwn && !existing.isOwn) {
      dropped.push(existing.originalPlayerId);
      out.set(playerId, {
        rule: { playerId, counterpartId },
        originalPlayerId: r.playerId,
        isOwn: true,
      });
    } else {
      dropped.push(r.playerId);
    }
  }
  return {
    rules: Array.from(out.values()).map((c) => c.rule),
    dropped,
  };
}
