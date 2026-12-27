/**
 * Encode/decode local UI state into the URL hash so that links are shareable
 * and refresh-safe. State persisted:
 *   - gameId
 *   - adjustments (already-paid transfers)
 *   - isolations (per-player "settle only with X" rules)
 *   - aliases (fold one player_id into another — "andrew2 → andrew")
 *   - paymentPreferences (players who only want Venmo or only want Zelle)
 *   - unitOverride (cents/dollars override)
 *   - ledgerBalancing (how to absorb a discrepancy)
 *
 * The encoded payload is a base64url-encoded JSON blob (no compression — the
 * payload is small for typical 2–10-player games).
 */

import type {
  Adjustment,
  IsolationRule,
  LedgerUnit,
  LedgerBalancing,
  PaymentPreference,
} from './types';
import type { AliasRule } from './aliases';
import { DEFAULT_LEDGER_BALANCING, parseLedgerBalancing } from './ledgerBalancing';

export interface HashState {
  gameId: string | null;
  adjustments: Adjustment[];
  isolations: IsolationRule[];
  aliases: AliasRule[];
  paymentPreferences: PaymentPreference[];
  /** User-specified unit override. `null` = no override (use worker hint / heuristic). */
  unitOverride: LedgerUnit | null;
  ledgerBalancing?: LedgerBalancing;
  roundToDollars?: boolean;
}

const EMPTY: HashState = {
  gameId: null,
  adjustments: [],
  isolations: [],
  aliases: [],
  paymentPreferences: [],
  unitOverride: null,
  ledgerBalancing: DEFAULT_LEDGER_BALANCING,
};

function toBase64Url(input: string): string {
  // btoa requires latin-1; encode UTF-8 first.
  const utf8 = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of utf8) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string {
  const padded = input.replaceAll('-', '+').replaceAll('_', '/');
  const padding = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  const binary = atob(padded + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeHash(state: HashState): string {
  if (
    !state.gameId &&
    state.adjustments.length === 0 &&
    state.isolations.length === 0 &&
    state.aliases.length === 0 &&
    state.paymentPreferences.length === 0 &&
    state.unitOverride === null &&
    (state.ledgerBalancing?.method ?? 'winnings') === 'winnings'
  ) {
    return '';
  }
  const payload = {
    g: state.gameId ?? null,
    a: state.adjustments.map((a) => ({
      i: a.id,
      f: a.fromId,
      t: a.toId,
      c: a.amountCents,
    })),
    iso: state.isolations.map((r) => ({ p: r.playerId, c: r.counterpartId })),
    al: state.aliases.map((r) => ({ p: r.playerId, t: r.aliasToPlayerId })),
    pp: state.paymentPreferences.map((p) => ({ p: p.playerId, r: p.rail })),
    u: state.unitOverride ?? null,
    r: state.roundToDollars === false ? false : undefined,
    lb: state.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING,
  };
  return toBase64Url(JSON.stringify(payload));
}

export interface HashDecodeResult {
  state: HashState;
  corrupted: boolean;
}

export function decodeHashResult(hash: string): HashDecodeResult {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) return { state: { ...EMPTY }, corrupted: false };

  try {
    const json = fromBase64Url(raw);
    const parsedUnknown: unknown = JSON.parse(json);
    if (typeof parsedUnknown !== 'object' || parsedUnknown === null || Array.isArray(parsedUnknown)) {
      return { state: { ...EMPTY }, corrupted: true };
    }
    const parsed = parsedUnknown as {
      g?: string | null;
      a?: { i: string; f: string; t: string; c: number }[];
      iso?: { p: string; c: string }[];
      al?: { p: string; t: string }[];
      pp?: { p: string; r: string }[];
      u?: LedgerUnit | null;
      lb?: unknown;
      r?: unknown;
    };

    const adjustments: Adjustment[] = (Array.isArray(parsed.a) ? parsed.a : [])
      .filter(
        (row) =>
          typeof row.i === 'string' &&
          typeof row.f === 'string' &&
          typeof row.t === 'string' &&
          Number.isFinite(row.c)
      )
      .map((row) => ({
        id: row.i,
        fromId: row.f,
        toId: row.t,
        amountCents: Math.trunc(row.c),
      }));

    const isolations: IsolationRule[] = (Array.isArray(parsed.iso) ? parsed.iso : [])
      .filter((row) => typeof row.p === 'string' && typeof row.c === 'string')
      .map((row) => ({ playerId: row.p, counterpartId: row.c }));

    const aliases: AliasRule[] = (Array.isArray(parsed.al) ? parsed.al : [])
      .filter(
        (row) =>
          typeof row.p === 'string' &&
          typeof row.t === 'string' &&
          row.p !== row.t
      )
      .map((row) => ({ playerId: row.p, aliasToPlayerId: row.t }));

    const paymentPreferences: PaymentPreference[] = (Array.isArray(parsed.pp) ? parsed.pp : [])
      .filter(
        (row) =>
          typeof row.p === 'string' &&
          (row.r === 'venmo' || row.r === 'zelle')
      )
      .map((row) => ({ playerId: row.p, rail: row.r as PaymentPreference['rail'] }));

    const unitOverride: LedgerUnit | null =
      parsed.u === 'cents' || parsed.u === 'dollars' ? parsed.u : null;

    let ledgerBalancing: LedgerBalancing;
    try {
      ledgerBalancing = parseLedgerBalancing(parsed.lb);
    } catch {
      ledgerBalancing = DEFAULT_LEDGER_BALANCING;
    }

    return {
      state: {
        gameId: typeof parsed.g === 'string' ? parsed.g : null,
        adjustments,
        isolations,
        aliases,
        paymentPreferences,
        unitOverride,
        ledgerBalancing,
        ...(parsed.r === false ? { roundToDollars: false } : {}),
      },
      corrupted: false,
    };
  } catch {
    return { state: { ...EMPTY }, corrupted: true };
  }
}

export function decodeHash(hash: string): HashState {
  return decodeHashResult(hash).state;
}

export function readHashResultFromLocation(): HashDecodeResult {
  if (typeof window === 'undefined') return { state: { ...EMPTY }, corrupted: false };
  return decodeHashResult(window.location.hash);
}

export function readHashFromLocation(): HashState {
  return readHashResultFromLocation().state;
}

export function writeHashToLocation(state: HashState): void {
  if (typeof window === 'undefined') return;
  const encoded = encodeHash(state);
  const next = encoded ? `#${encoded}` : '';
  const target = `${window.location.pathname}${window.location.search}${next}`;
  window.history.replaceState(null, '', target);
}
