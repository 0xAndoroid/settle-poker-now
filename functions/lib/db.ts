/**
 * D1 access layer for persistent games.
 *
 * Schema lives in `migrations/0001_initial.sql`. Every public function in
 * this module wraps prepared statements + binds parameters to keep the API
 * straightforward at the call site. All money lives in integer cents.
 *
 * Concurrency notes:
 *   - D1 is SQLite under the hood; multi-statement transactions go through
 *     `db.batch([...])` which executes atomically.
 */

import {
  canonicalPayments,
  roundAdjustmentAmountsToDollars,
  prepareImportedLedger,
  computePlan,
} from '../../src/lib/settle';
import { DEFAULT_LEDGER_BALANCING, parseLedgerBalancing } from '../../src/lib/ledgerBalancing';
import { projectSettlementPlan } from '../../src/lib/persistedProjection';
import { buildCanonicalMap, canonicalize } from '../../src/lib/aliases';
import type {
  AuditAction,
  LedgerRow,
  LedgerUnit,
  LedgerBalancing,
  PaymentPreference,
  PersistedAdjustment,
  PersistedAlias,
  PersistedAuditEntry,
  PersistedGame,
  PersistedGameSnapshot,
  PersistedIsolation,
  PersistedPayment,
  PersistedPaymentMethod,
  PersistedPlayer,
  SourceKind,
  SettlementTxn,
  UnitProvenance,
} from '../../src/lib/types';


export type DbGame = PersistedGame & { sourceKind: SourceKind };
export type DbPlayer = PersistedPlayer;
export type DbPayment = PersistedPayment;
export type DbAdjustment = PersistedAdjustment;
export type DbIsolation = PersistedIsolation;
export type DbAlias = PersistedAlias;
export type DbPaymentMethod = PersistedPaymentMethod;
export type DbAuditEntry = PersistedAuditEntry;
export type DbGameSnapshot = Omit<PersistedGameSnapshot, 'game'> & { game: DbGame };


const NOTE_MAX_LENGTH = 80;

/**
 * Trim, cap to 80 chars, and collapse to null when empty. Matches the
 * Venmo `note=` query-param size budget — Venmo silently truncates very
 * long notes; we cap here so audit payloads + UI displays stay tidy.
 */
function normalizeNote(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, NOTE_MAX_LENGTH);
}


const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * Cryptographically random 8-character base32 slug. Collision probability
 * for one game is ≈ 1 / 32^8 = 1 / 1.1×10^12 — fine for the lifetime of
 * this app. Caller may retry on UNIQUE conflict (insert is the boundary).
 */
export function newGameSlug(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}

export function newId(prefix = ''): string {
  return `${prefix}${crypto.randomUUID()}`;
}


function rowToGame(row: Record<string, unknown>): DbGame {
  return {
    id: row.id as string,
    pokernowGameId: row.pokernow_game_id as string,
    sourceKind: (row.source_kind as SourceKind | undefined) ?? 'pokernow',
    sourceUnit: row.source_unit as LedgerUnit,
    unitProvenance: row.unit_provenance as UnitProvenance,
    startedAt: (row.started_at as number | null) ?? null,
    endedAt: (row.ended_at as number | null) ?? null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    finalizedAt: (row.finalized_at as number | null) ?? null,
    finalizedBy: (row.finalized_by as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    ledgerBalancing: typeof row.ledger_balancing === 'string'
      ? parseLedgerBalancing(JSON.parse(row.ledger_balancing))
      : null,
  };
}

function rowToPlayer(row: Record<string, unknown>): DbPlayer {
  return {
    playerId: row.player_id as string,
    nickname: row.nickname as string,
    netCents: row.net_cents as number,
    buyInCents: (row.buy_in_cents as number | null | undefined) ?? null,
    buyOutCents: (row.buy_out_cents as number | null | undefined) ?? null,
  };
}

function rowToPayment(row: Record<string, unknown>): DbPayment {
  return {
    id: row.id as string,
    fromPlayerId: row.from_player_id as string,
    toPlayerId: row.to_player_id as string,
    amountCents: row.amount_cents as number,
    forced: (row.forced as number) === 1,
    position: row.position as number,
    completedAt: (row.completed_at as number | null) ?? null,
    completedBy: (row.completed_by as string | null) ?? null,
  };
}

function rowToAdjustment(row: Record<string, unknown>): DbAdjustment {
  return {
    id: row.id as string,
    fromPlayerId: row.from_player_id as string,
    toPlayerId: row.to_player_id as string,
    amountCents: row.amount_cents as number,
    createdAt: row.created_at as number,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function rowToIsolation(row: Record<string, unknown>): DbIsolation {
  return {
    playerId: row.player_id as string,
    counterpartId: row.counterpart_id as string,
    createdAt: row.created_at as number,
  };
}

function rowToAlias(row: Record<string, unknown>): DbAlias {
  return {
    playerId: row.player_id as string,
    aliasToPlayerId: row.alias_to_player_id as string,
    createdAt: row.created_at as number,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function rowToPaymentMethod(row: Record<string, unknown>): DbPaymentMethod {
  return {
    playerId: row.player_id as string,
    venmoUsername: (row.venmo_username as string | null) ?? null,
    zelleHandle: (row.zelle_handle as string | null) ?? null,
    updatedAt: row.updated_at as number,
    updatedBy: (row.updated_by as string | null) ?? null,
  };
}

function rowToAudit(row: Record<string, unknown>): DbAuditEntry {
  let parsed: unknown = {};
  try {
    parsed = JSON.parse((row.payload as string) ?? '{}');
  } catch {
    parsed = {};
  }
  return {
    id: row.id as string,
    action: row.action as AuditAction,
    actorLabel: (row.actor_label as string | null) ?? null,
    payload: parsed,
    createdAt: row.created_at as number,
  };
}


export async function loadGame(db: D1Database, id: string): Promise<DbGameSnapshot | null> {
  const [gameRes, playersRes, paymentsRes, adjustmentsRes, isolationsRes, aliasesRes, paymentMethodsRes, auditRes] =
    await db.batch<Record<string, unknown>>([
      db.prepare('SELECT * FROM games WHERE id = ?').bind(id),
      db.prepare('SELECT * FROM players WHERE game_id = ?').bind(id),
      db.prepare('SELECT * FROM payments WHERE game_id = ? ORDER BY position ASC').bind(id),
      db.prepare('SELECT * FROM adjustments WHERE game_id = ? ORDER BY created_at ASC').bind(id),
      db.prepare('SELECT * FROM isolation_rules WHERE game_id = ? ORDER BY created_at ASC, rowid').bind(id),
      db.prepare('SELECT * FROM player_aliases WHERE game_id = ? ORDER BY created_at ASC').bind(id),
      db.prepare('SELECT * FROM player_payment_methods WHERE game_id = ?').bind(id),
      db.prepare('SELECT * FROM audit_log WHERE game_id = ? ORDER BY created_at DESC LIMIT 50').bind(id),
    ]);
  const game = gameRes.results[0];
  if (!game) return null;

  return {
    game: rowToGame(game),
    players: (playersRes.results ?? []).map(rowToPlayer),
    payments: (paymentsRes.results ?? []).map(rowToPayment),
    adjustments: (adjustmentsRes.results ?? []).map(rowToAdjustment),
    isolations: (isolationsRes.results ?? []).map(rowToIsolation),
    aliases: (aliasesRes.results ?? []).map(rowToAlias),
    paymentMethods: (paymentMethodsRes.results ?? []).map(rowToPaymentMethod),
    audit: (auditRes.results ?? []).map(rowToAudit),
  };
}

export async function loadGameRow(db: D1Database, id: string): Promise<DbGame | null> {
  const row = await db
    .prepare('SELECT * FROM games WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  return row ? rowToGame(row) : null;
}


/**
 * Atomic create-with-modifications-and-finalize.
 *
 * Snapshot-mints a finalized D1 game from an ephemeral edit session. All
 * the work happens in one D1 batch:
 *   1. Allocate slug
 *   2. Insert games (with `finalized_at` set), players, adjustments,
 *      isolations, aliases (canonicalized), payments (final plan), audit.
 *
 * Uses the preview calculation on the freshly fetched ledger. Validation:
 *   - all adjustment / isolation / alias playerIds must exist in `rows`
 *   - aliases canonicalize-on-write (no chains, no cycles)
 *   - amounts > 0
 *
 * Returns the full snapshot (including the freshly-set `finalizedAt`).
 */
export class CreateFinalizedValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CreateFinalizedValidationError';
  }
}

export function checkConfirmedPayments(
  payments: ReadonlyArray<SettlementTxn | PersistedPayment>,
  confirmed: unknown
): void {
  if (confirmed === undefined) return;
  if (!Array.isArray(confirmed) || !confirmed.every((row) =>
    Array.isArray(row) && row.length === 4 &&
    typeof row[0] === 'string' && typeof row[1] === 'string' &&
    Number.isSafeInteger(row[2]) && row[2] > 0 && typeof row[3] === 'boolean'
  )) {
    throw new CreateFinalizedValidationError('Invalid confirmed payment list.');
  }
  const actual = canonicalPayments(payments);
  if (actual.length !== confirmed.length ||
      actual.some((row, i) => row.some((value, j) => value !== confirmed[i][j]))) {
    throw new ConflictError('The payments have changed. Reload the page and check them first.');
  }
}

export interface InsertFinalizedGameSnapshotInput {
  confirmedPayments?: unknown;
  id?: string;
  roundToDollars?: boolean;
  sourceKind: SourceKind;
  sourceRef: string;
  sourceUnit: LedgerUnit;
  unitProvenance: UnitProvenance;
  startedAt: number | null;
  endedAt: number | null;
  rows: ReadonlyArray<LedgerRow>;
  adjustments: ReadonlyArray<{
    fromPlayerId: string;
    toPlayerId: string;
    amountCents: number;
  }>;
  isolations: ReadonlyArray<{ playerId: string; counterpartId: string }>;
  aliases: ReadonlyArray<{ playerId: string; aliasToPlayerId: string }>;
  paymentPreferences?: ReadonlyArray<PaymentPreference>;
  actorLabel: string | null;
  note?: string | null;
  ledgerBalancing?: LedgerBalancing;
}

export async function createGameFinalized(
  db: D1Database,
  input: {
    pokernowGameId: string;
    confirmedPayments?: unknown;
    sourceUnit: LedgerUnit;
    unitProvenance: UnitProvenance;
    startedAt: number | null;
    endedAt: number | null;
    rows: LedgerRow[];
    adjustments: ReadonlyArray<{
      fromPlayerId: string;
      toPlayerId: string;
      amountCents: number;
    }>;
    isolations: ReadonlyArray<{ playerId: string; counterpartId: string }>;
    aliases: ReadonlyArray<{ playerId: string; aliasToPlayerId: string }>;
    paymentPreferences?: ReadonlyArray<PaymentPreference>;
    roundToDollars?: boolean;
    ledgerBalancing?: LedgerBalancing;
    actorLabel: string | null;
    note?: string | null;
  }
): Promise<DbGameSnapshot> {
  const ledgerBalancing = input.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING;
  if (ledgerBalancing.method === 'player' && !input.rows.some(
    (row) => row.playerId === ledgerBalancing.playerId
  )) {
    throw new CreateFinalizedValidationError('Choose a player in this game to take the difference.');
  }
  const balanced = prepareImportedLedger(
    input.rows,
    buildCanonicalMap(input.aliases),
    ledgerBalancing,
    input.roundToDollars === true
  );
  if (balanced.rows.reduce((sum, row) => sum + row.netCents, 0) !== 0) {
    throw new CreateFinalizedValidationError('Nobody can take the difference that way. Choose another way.');
  }
  return insertFinalizedGameSnapshot(db, {
    sourceKind: 'pokernow',
    sourceRef: input.pokernowGameId,
    confirmedPayments: input.confirmedPayments,
    sourceUnit: input.sourceUnit,
    unitProvenance: input.unitProvenance,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    rows: balanced.rows,
    ledgerBalancing: balanced.balancing,
    adjustments: input.adjustments,
    roundToDollars: input.roundToDollars,
    isolations: input.isolations,
    aliases: input.aliases,
    paymentPreferences: input.paymentPreferences,
    actorLabel: input.actorLabel,
    note: input.note,
  });
}

export async function insertFinalizedGameSnapshot(
  db: D1Database,
  input: InsertFinalizedGameSnapshotInput,
  live?: {
    when: WriteCondition;
    finish: (id: string) => D1PreparedStatement[];
  }
): Promise<DbGameSnapshot> {
  const when = live?.when ?? { sql: '1', values: [] };
  const rows = input.rows;
  const playerIds = new Set(rows.map((r) => r.playerId));
  for (const a of input.adjustments) {
    if (!playerIds.has(a.fromPlayerId) || !playerIds.has(a.toPlayerId)) {
      throw new CreateFinalizedValidationError(
        `Adjustment references unknown player.`
      );
    }
    if (a.fromPlayerId === a.toPlayerId) {
      throw new CreateFinalizedValidationError(
        'Adjustment from and to must differ.'
      );
    }
    if (!Number.isInteger(a.amountCents) || a.amountCents <= 0) {
      throw new CreateFinalizedValidationError(
        'Adjustment amount must be a positive integer.'
      );
    }
  }
  const adjustments = input.roundToDollars
    ? roundAdjustmentAmountsToDollars(input.adjustments)
    : input.adjustments;
  const byPlayer = new Map<string, string>();
  for (const r of input.isolations) {
    if (!playerIds.has(r.playerId) || !playerIds.has(r.counterpartId)) {
      throw new CreateFinalizedValidationError(
        'A “Settles only with” rule names someone who is not in this game.'
      );
    }
    if (r.playerId === r.counterpartId) {
      throw new CreateFinalizedValidationError(
        'A player cannot settle only with themselves.'
      );
    }
    if (!byPlayer.has(r.playerId)) byPlayer.set(r.playerId, r.counterpartId);
  }
  const isolations = Array.from(byPlayer, ([playerId, counterpartId]) => ({ playerId, counterpartId }));
  const paymentPreferences = input.paymentPreferences ?? [];
  const seenPaymentPreferencePlayers = new Set<string>();
  for (const preference of paymentPreferences) {
    if (!playerIds.has(preference.playerId)) {
      throw new CreateFinalizedValidationError(
        'A “Pays with” choice names someone who is not in this game.'
      );
    }
    if (preference.rail !== 'venmo' && preference.rail !== 'zelle') {
      throw new CreateFinalizedValidationError(
        'Payment preference rail must be venmo or zelle.'
      );
    }
    if (seenPaymentPreferencePlayers.has(preference.playerId)) {
      throw new CreateFinalizedValidationError(
        'Each player can have only one payment preference.'
      );
    }
    seenPaymentPreferencePlayers.add(preference.playerId);
  }
  const proposed = new Map<string, string>();
  for (const a of input.aliases) {
    if (!playerIds.has(a.playerId) || !playerIds.has(a.aliasToPlayerId)) {
      throw new CreateFinalizedValidationError(
        'A “Same person as” choice names someone who is not in this game.'
      );
    }
    if (a.playerId === a.aliasToPlayerId) {
      throw new CreateFinalizedValidationError(
        'A player cannot be the same person as themselves.'
      );
    }
    proposed.set(a.playerId, a.aliasToPlayerId);
  }
  const canonAliases: { playerId: string; aliasToPlayerId: string }[] = [];
  for (const [src] of proposed) {
    const target = canonicalize(proposed.get(src)!, proposed);
    if (target === null) {
      throw new CreateFinalizedValidationError(
        'The “Same person as” choices go in a circle.'
      );
    }
    if (target === src) {
      throw new CreateFinalizedValidationError(
        'The “Same person as” choices go in a circle.'
      );
    }
    canonAliases.push({ playerId: src, aliasToPlayerId: target });
  }

  const { plan } = computePlan(
    [...rows],
    adjustments.map((a, i) => ({
      id: `seed_${i}`,
      fromId: a.fromPlayerId,
      toId: a.toPlayerId,
      amountCents: a.amountCents,
    })),
    isolations,
    canonAliases,
    paymentPreferences
  );

  if (plan.cyclePlayerIds.length) {
    throw new CreateFinalizedValidationError('Two “Settles only with” rules contradict each other.');
  }
  const now = Date.now();
  checkConfirmedPayments(plan.txns, input.confirmedPayments);
  const maxAttempts = input.id ? 5 : 4;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const id = attempt === 0 && input.id ? input.id : newGameSlug();
    const stmts: D1PreparedStatement[] = [];

    stmts.push(
      db
        .prepare(
          `INSERT INTO games
            (id, pokernow_game_id, source_kind, source_unit, unit_provenance, started_at, ended_at, created_at, updated_at, finalized_at, finalized_by, note, ledger_balancing)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
        )
        .bind(
          id,
          input.sourceRef,
          input.sourceKind,
          input.sourceUnit,
          input.unitProvenance,
          input.startedAt,
          input.endedAt,
          now,
          now,
          now,
          input.actorLabel,
          normalizeNote(input.note ?? null),
          input.ledgerBalancing ? JSON.stringify(input.ledgerBalancing) : null,
          ...when.values
        )
    );

    for (const row of rows) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO players (game_id, player_id, nickname, net_cents, buy_in_cents, buy_out_cents)
             SELECT ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
          )
          .bind(
            id,
            row.playerId,
            row.nickname,
            row.netCents,
            row.buyInCents,
            row.buyOutCents,
            ...when.values
          )
      );
    }

    for (const a of adjustments) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO adjustments (id, game_id, from_player_id, to_player_id, amount_cents, created_at, created_by)
             SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
          )
          .bind(
            newId('a_'),
            id,
            a.fromPlayerId,
            a.toPlayerId,
            a.amountCents,
            now,
            input.actorLabel,
            ...when.values
          )
      );
    }

    for (const r of isolations) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO isolation_rules (game_id, player_id, counterpart_id, created_at)
             SELECT ?, ?, ?, ? WHERE ${when.sql}`
          )
          .bind(id, r.playerId, r.counterpartId, now, ...when.values)
      );
    }

    for (const a of canonAliases) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO player_aliases (game_id, player_id, alias_to_player_id, created_at, created_by)
             SELECT ?, ?, ?, ?, ? WHERE ${when.sql}`
          )
          .bind(id, a.playerId, a.aliasToPlayerId, now, input.actorLabel, ...when.values)
      );
    }

    let position = 0;
    for (const txn of plan.txns) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO payments
              (id, game_id, from_player_id, to_player_id, amount_cents, forced, position, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
          )
          .bind(
            newId('p_'),
            id,
            txn.fromId,
            txn.toId,
            txn.amountCents,
            txn.forced ? 1 : 0,
            position++,
            now,
            ...when.values
          )
      );
    }

    stmts.push(
      auditStmt(db, {
        gameId: id,
        action: 'create_game',
        actorLabel: input.actorLabel,
        payload: {
          sourceKind: input.sourceKind,
          sourceRef: input.sourceRef,
          sourceUnit: input.sourceUnit,
          unitProvenance: input.unitProvenance,
          playerCount: rows.length,
          adjustmentCount: adjustments.length,
          isolationCount: isolations.length,
          aliasCount: canonAliases.length,
          paymentPreferenceCount: paymentPreferences.length,
          paymentCount: plan.txns.length,
          finalizedAtCreate: true,
        },
        createdAt: now,
      }, when)
    );
    stmts.push(
      auditStmt(db, {
        gameId: id,
        action: 'finalize',
        actorLabel: input.actorLabel,
        payload: { atCreate: true },
        createdAt: now,
      }, when)
    );

    if (live) stmts.push(...live.finish(id));
    try {
      const [created] = await db.batch(stmts);
      if (!created.meta.changes) throw new ConflictError('The table has changed. Check the payments and try again.');
    } catch (err) {
      const message = (err as Error).message ?? '';
      if (/UNIQUE.*games\.id/i.test(message) || /UNIQUE.*PRIMARY/i.test(message)) {
        continue;
      }
      throw err;
    }

    const snapshot = await loadGame(db, id);
    if (!snapshot) {
      throw new Error('Game inserted but vanished — broken D1?');
    }
    return snapshot;
  }
  throw new Error('Could not allocate a unique slug after 4 attempts');
}


/**
 * Toggle a payment's completion state. Records an audit entry. Bumps
 * `games.updated_at` for cache busting. Returns the full updated game
 * snapshot so the caller can hand it to the client authoritatively
 * (avoiding a race where polling fetches stale state between the PATCH
 * commit and a follow-up GET).
 *
 * Returns `null` only when no row matched the (gameId, paymentId) pair
 * — i.e. the payment doesn't exist for that game.
 */
export async function setPaymentCompleted(
  db: D1Database,
  args: {
    gameId: string;
    paymentId: string;
    completed: boolean;
    actorLabel: string | null;
  }
): Promise<DbGameSnapshot | null> {
  const now = Date.now();
  const [update] = await db.batch([
    db.prepare(
      'UPDATE payments SET completed_at = ?, completed_by = ? WHERE id = ? AND game_id = ?'
    ).bind(
      args.completed ? now : null,
      args.completed ? args.actorLabel : null,
      args.paymentId,
      args.gameId
    ),
    auditStmt(db, {
      gameId: args.gameId,
      action: args.completed ? 'complete_payment' : 'reopen_payment',
      actorLabel: args.actorLabel,
      payload: { paymentId: args.paymentId },
      createdAt: now,
    }, { sql: 'EXISTS (SELECT 1 FROM payments WHERE id = ? AND game_id = ?)', values: [args.paymentId, args.gameId] }),
    db.prepare(
      `UPDATE games SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?
       AND EXISTS (SELECT 1 FROM payments WHERE id = ? AND game_id = ?)`
    ).bind(now, args.gameId, args.paymentId, args.gameId),
  ]);
  if (!update.meta.changes) return null;

  const refreshed = await loadGame(db, args.gameId);
  if (!refreshed) {
    throw new Error(`Game ${args.gameId} vanished during payment toggle`);
  }
  return refreshed;
}

export class LockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockedError';
  }
}

function unchanged(game: DbGame): WriteCondition {
  return {
    sql: 'EXISTS (SELECT 1 FROM games WHERE id = ? AND updated_at = ? AND finalized_at IS ?)',
    values: [game.id, game.updatedAt, game.finalizedAt],
  };
}

interface LockArgs {
  gameId: string;
  actorLabel: string | null;
  expectedUpdatedAt?: number;
  confirmedPayments?: unknown;
}

export async function finalizeGame(
  db: D1Database,
  args: LockArgs
): Promise<DbGameSnapshot> {
  const current = await loadGame(db, args.gameId);
  if (!current) throw new LockedError('There is no game at this link.');
  const { game } = current;
  checkConfirmedPayments(current.payments, args.confirmedPayments);
  if (game.finalizedAt !== null) return current;
  if (args.expectedUpdatedAt !== undefined && game.updatedAt !== args.expectedUpdatedAt) {
    throw new ConflictError('The game has changed. Check the payments and try again.');
  }
  if (!projectSettlementPlan(current).isFullyBalanced) {
    throw new ConflictError('The plan is not complete, so it cannot be locked.');
  }
  const when = unchanged(game);
  const now = Date.now();
  const [, update] = await db.batch([
    auditStmt(db, {
      gameId: args.gameId,
      action: 'finalize',
      actorLabel: args.actorLabel,
      payload: {},
      createdAt: now,
    }, when),
    db.prepare(
      `UPDATE games SET finalized_at = ?, finalized_by = ?, updated_at = MAX(updated_at + 1, ?)
       WHERE id = ? AND ${when.sql}`
    ).bind(now, args.actorLabel, now, args.gameId, ...when.values),
  ]);
  if (!update.meta.changes) throw new ConflictError('The game has changed. Check the payments and try again.');
  const saved = await loadGame(db, args.gameId);
  if (!saved) throw new Error('Game vanished during lock change');
  return saved;
}

export class PaymentMethodValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentMethodValidationError';
  }
}

/**
 * Upsert per-player Venmo / Zelle handles. Either side can be omitted
 * to leave it cleared. Allowed even after the game is finalized — these
 * are per-user UX settings, not game state.
 */
export async function setPaymentMethods(
  db: D1Database,
  args: {
    gameId: string;
    playerId: string;
    venmoUsername: string | null;
    zelleHandle: string | null;
    actorLabel: string | null;
  }
): Promise<DbGameSnapshot> {
  const game = await loadGameRow(db, args.gameId);
  if (!game) {
    throw new PaymentMethodValidationError(
      'There is no game at this link.'
    );
  }

  const playerRow = await db
    .prepare('SELECT 1 FROM players WHERE game_id = ? AND player_id = ?')
    .bind(args.gameId, args.playerId)
    .first();
  if (!playerRow) {
    throw new PaymentMethodValidationError(
      `Player "${args.playerId}" is not in this game.`
    );
  }

  const venmoUsername = args.venmoUsername?.trim().replace(/^@/, '') ?? null;
  const zelleHandle = args.zelleHandle?.trim() ?? null;
  const venmoFinal =
    venmoUsername && venmoUsername.length > 0 ? venmoUsername : null;
  const zelleFinal =
    zelleHandle && zelleHandle.length > 0 ? zelleHandle : null;

  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO player_payment_methods
          (game_id, player_id, venmo_username, zelle_handle, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(game_id, player_id) DO UPDATE SET
           venmo_username = excluded.venmo_username,
           zelle_handle   = excluded.zelle_handle,
           updated_at     = excluded.updated_at,
           updated_by     = excluded.updated_by`
      )
      .bind(
        args.gameId,
        args.playerId,
        venmoFinal,
        zelleFinal,
        now,
        args.actorLabel
      ),
    db
      .prepare('UPDATE games SET updated_at = MAX(updated_at + 1, ?) WHERE id = ?')
      .bind(now, args.gameId),
    auditStmt(db, {
      gameId: args.gameId,
      action: 'set_payment_methods',
      actorLabel: args.actorLabel,
      payload: {
        playerId: args.playerId,
        hasVenmo: venmoFinal !== null,
        hasZelle: zelleFinal !== null,
      },
      createdAt: now,
    }),
  ]);
  const snap = await loadGame(db, args.gameId);
  if (!snap) throw new Error('Game vanished mid-payment-method-update');
  return snap;
}


/**
 * Update the per-game note (Venmo deep-link `note=` param). Survives
 * finalize by design — purely a UX setting, not game state. Pass an
 * empty string or null to clear.
 *
 * Returns the full snapshot so the client can replace local state
 * authoritatively without a follow-up GET.
 */
export async function setGameNote(
  db: D1Database,
  args: { gameId: string; note: string | null; actorLabel: string | null }
): Promise<DbGameSnapshot> {
  const game = await loadGameRow(db, args.gameId);
  if (!game) {
    throw new Error('There is no game at this link.');
  }
  const next = normalizeNote(args.note);
  const now = Date.now();
  await db.batch([
    db
      .prepare('UPDATE games SET note = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ?')
      .bind(next, now, args.gameId),
    auditStmt(db, {
      gameId: args.gameId,
      action: 'set_note',
      actorLabel: args.actorLabel,
      payload: {
        previous: game.note,
        next,
      },
      createdAt: now,
    }),
  ]);
  const snap = await loadGame(db, args.gameId);
  if (!snap) throw new Error('Game vanished mid-note-update');
  return snap;
}


export class ConflictError extends Error {
  override name = 'ConflictError';
}

export interface WriteCondition {
  sql: string;
  values: (string | number | null)[];
}

function auditStmt(
  db: D1Database,
  args: {
    gameId: string;
    action: AuditAction;
    actorLabel: string | null;
    payload: unknown;
    createdAt: number;
  },
  when: WriteCondition = { sql: '1', values: [] }
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (id, game_id, action, actor_label, payload, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
    )
    .bind(
      newId('al_'),
      args.gameId,
      args.action,
      args.actorLabel,
      JSON.stringify(args.payload ?? {}),
      args.createdAt,
      ...when.values
    );
}
