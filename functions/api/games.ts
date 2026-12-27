/**
 * POST /api/games
 *
 * Creates a finalized persistent game in one D1 batch (`body.finalize === true`):
 * re-fetches the PokerNow ledger server-side, seeds modifications, computes the
 * final settlement plan, and writes `finalized_at` at insert time.
 */

import type { LedgerUnit, UnitProvenance } from '../../src/lib/types';
import { LedgerParseError, parseLedgerCsv } from '../../src/lib/csv';
import { extractGameId } from '../../src/lib/pokernow';
import { parseLedgerBalancing } from '../../src/lib/ledgerBalancing';
import { createGameFinalized } from '../lib/db';
import { detectCentsMode, fetchLedgerCsv } from '../lib/ledger-fetch';
import {
  CORS_HEADERS,
  OPTIONS_NO_CONTENT,
  errorResponse,
  jsonResponse,
  mapMutationError,
  readJsonBody,
} from '../lib/responses';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

interface AdjustmentBody {
  fromPlayerId: string;
  toPlayerId: string;
  amountCents: number;
}

interface IsolationBody {
  playerId: string;
  counterpartId: string;
}

interface AliasBody {
  playerId: string;
  aliasToPlayerId: string;
}

interface PaymentPreferenceBody {
  playerId: string;
  rail: 'venmo' | 'zelle';
}

interface CreateBody {
  pokernowUrl?: string;
  actorLabel?: string;
  finalize?: boolean;
  confirmedPayments?: unknown;
  unitOverride?: LedgerUnit | null;
  unitProvenance?: UnitProvenance;
  adjustments?: AdjustmentBody[];
  isolations?: IsolationBody[];
  aliases?: AliasBody[];
  paymentPreferences?: PaymentPreferenceBody[];
  /** Round persisted nets + payments to whole dollars (defaults on). */
  roundToDollars?: boolean;
  ledgerBalancing?: unknown;
  /**
   * Free-text per-game note (Venmo deep-link `note=` param). Optional —
   * the UI falls back to "dinner" when null/empty.
   */
  note?: string | null;
}

function isValidAdjustment(x: unknown): x is AdjustmentBody {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.fromPlayerId === 'string' &&
    typeof o.toPlayerId === 'string' &&
    typeof o.amountCents === 'number' &&
    Number.isFinite(o.amountCents)
  );
}

function isValidIsolation(x: unknown): x is IsolationBody {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.playerId === 'string' && typeof o.counterpartId === 'string';
}

function isValidAlias(x: unknown): x is AliasBody {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.playerId === 'string' && typeof o.aliasToPlayerId === 'string';
}

function isValidPaymentPreference(x: unknown): x is PaymentPreferenceBody {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.playerId === 'string' && (o.rail === 'venmo' || o.rail === 'zelle');
}

export const onRequestOptions: PagesFunction<Env> = async () => OPTIONS_NO_CONTENT;

export const onRequestPost: PagesFunction<Env> = async (ctx) => {
  const parsed = await readJsonBody<CreateBody>(ctx.request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const url = (body.pokernowUrl ?? '').trim();
  if (!url) return errorResponse(400, 'pokernowUrl is required.');

  const pokernowGameId = extractGameId(url);
  if (!pokernowGameId) {
    return errorResponse(400, 'Not a recognizable PokerNow game URL.');
  }

  if (body.finalize !== true) {
    return errorResponse(400, 'finalize must be true.');
  }
  const adjustments = body.adjustments ?? [];
  const isolations = body.isolations ?? [];
  const aliases = body.aliases ?? [];
  const paymentPreferences = body.paymentPreferences ?? [];

  if (!Array.isArray(adjustments) || !adjustments.every(isValidAdjustment)) {
    return errorResponse(
      400,
      'adjustments must be a list of {fromPlayerId,toPlayerId,amountCents}.'
    );
  }
  if (!Array.isArray(isolations) || !isolations.every(isValidIsolation)) {
    return errorResponse(400, 'isolations must be a list of {playerId,counterpartId}.');
  }
  if (!Array.isArray(aliases) || !aliases.every(isValidAlias)) {
    return errorResponse(400, 'aliases must be a list of {playerId,aliasToPlayerId}.');
  }
  if (!Array.isArray(paymentPreferences) || !paymentPreferences.every(isValidPaymentPreference)) {
    return errorResponse(400, 'paymentPreferences must be a list of {playerId,rail}.');
  }

  const unitOverride = body.unitOverride;
  if (unitOverride != null && unitOverride !== 'cents' && unitOverride !== 'dollars') {
    return errorResponse(400, 'unitOverride must be cents or dollars.');
  }
  const unitProvenance = body.unitProvenance ?? 'user';
  if (unitOverride && !['user', 'header', 'heuristic'].includes(unitProvenance)) {
    return errorResponse(400, 'Invalid unit provenance.');
  }
  const fetched = await fetchLedger(pokernowGameId, ctx, unitOverride, unitProvenance);
  if (!fetched.ok) return fetched.response;
  const { ledger, provenance } = fetched;

  if (ledger.rows.length === 0) {
    return errorResponse(422, 'This game has no players.');
  }

  const note = typeof body.note === 'string' ? body.note : null;

  try {
    const snapshot = await createGameFinalized(ctx.env.DB, {
      pokernowGameId,
      sourceUnit: ledger.unit,
      confirmedPayments: body.confirmedPayments,
      unitProvenance: provenance,
      startedAt: ledger.startedAt?.getTime() ?? null,
      endedAt: ledger.endedAt?.getTime() ?? null,
      rows: ledger.rows,
      adjustments,
      isolations,
      aliases,
      paymentPreferences,
      roundToDollars: body.roundToDollars !== false,
      ledgerBalancing: parseLedgerBalancing(body.ledgerBalancing),
      actorLabel: body.actorLabel ?? null,
      note,
    });
    return jsonResponse(
      { id: snapshot.game.id, game: snapshot },
      { status: 201, headers: { ...CORS_HEADERS, 'X-Game-Id': snapshot.game.id } }
    );
  } catch (err) {
    const mapped = mapMutationError(err);
    if (mapped) return mapped;
    throw err;
  }
};


interface FetchOk {
  ok: true;
  ledger: ReturnType<typeof parseLedgerCsv>;
  provenance: UnitProvenance;
}

interface FetchErr {
  ok: false;
  response: Response;
}

async function fetchLedger(
  pokernowGameId: string,
  ctx: { env: Env; request: Request },
  unitOverride: LedgerUnit | null | undefined,
  unitProvenance: UnitProvenance
): Promise<FetchOk | FetchErr> {
  if (pokernowGameId === 'demo') {
    const demoUrl = new URL('/demo-ledger.csv', ctx.request.url);
    const demo = await ctx.env.ASSETS.fetch(demoUrl);
    if (!demo.ok) {
      return {
        ok: false,
        response: errorResponse(500, 'Demo fixture missing.'),
      };
    }
    const demoCsv = await demo.text();
    return parseUpstreamLedger(demoCsv, { unit: unitOverride ?? 'cents' }, unitOverride ? unitProvenance : 'header');
  }

  const [csvResult, centsMode] = await Promise.all([
    fetchLedgerCsv(pokernowGameId),
    unitOverride ? null : detectCentsMode(pokernowGameId),
  ]);
  if (csvResult.status !== 200 || !csvResult.csv) {
    if (csvResult.status === 404) {
      return {
        ok: false,
        response: errorResponse(404, 'PokerNow does not have this game.'),
      };
    }
    if (csvResult.status === 504) {
      return {
        ok: false,
        response: errorResponse(
          504,
          'PokerNow took too long to respond. Your local edits are still here—try again in a minute.'
        ),
      };
    }
    const status = csvResult.status >= 500 ? csvResult.status : 502;
    return {
      ok: false,
      response: errorResponse(
        status,
        `Couldn’t reach PokerNow (HTTP ${csvResult.status}). Your local edits are still here—try again in a minute.`
      ),
    };
  }

  const unitFromHeader = centsMode === true ? 'cents' : centsMode === false ? 'dollars' : null;

  const unit = unitOverride ?? unitFromHeader;
  if (unit) {
    return parseUpstreamLedger(csvResult.csv, { unit }, unitOverride ? unitProvenance : 'header');
  }
  return parseUpstreamLedger(csvResult.csv, {}, 'heuristic');
}

function parseUpstreamLedger(
  csv: string,
  options: Parameters<typeof parseLedgerCsv>[1],
  provenance: UnitProvenance
): FetchOk | FetchErr {
  try {
    return {
      ok: true,
      ledger: parseLedgerCsv(csv, options),
      provenance,
    };
  } catch (err) {
    if (err instanceof LedgerParseError) {
      return {
        ok: false,
        response: errorResponse(
          502,
          'PokerNow sent a ledger we couldn’t read. Your local edits are still here—try again in a minute.'
        ),
      };
    }
    throw err;
  }
}
