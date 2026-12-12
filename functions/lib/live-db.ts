import {
  deriveLiveBankSummary,
  deriveLivePlayerSummaries,
  latestBuyInId,
  normalizeLiveIsolations,
  validateLiveFinalization,
} from '../../src/lib/liveProjection';
import { hasLivePlayerNameConflict, matchesLossOffer } from '../../src/lib/livePlayers';
import { applyAdjustments, buildSettlementPlan } from '../../src/lib/settle';
import { parseLedgerBalancing } from '../../src/lib/ledgerBalancing';
import type {
  Adjustment,
  IsolationRule,
  LedgerRow,
  LiveAuditAction,
  LiveAuditEntry,
  LiveChipCheckpoint,
  LiveChipCheckpointType,
  LiveEntry,
  LiveEntryInput,
  LiveEntryType,
  LiveGame,
  LiveGameSnapshot,
  LivePaymentMethod,
  LivePlayer,
  LivePlayerStatus,
} from '../../src/lib/types';
import {
  type DbGameSnapshot,
  checkConfirmedPayments,
  type WriteCondition,
  CreateFinalizedValidationError,
  LockedError,
  ConflictError,
  insertFinalizedGameSnapshot,
  loadGame,
  newGameSlug,
  newId,
} from './db';

export class LiveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveValidationError';
  }
}

export class LiveNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveNotFoundError';
  }
}

interface CreateLiveGameInput {
  hostName?: string | null;
  totalChipBankCents?: number | null;
  title?: string | null;
  note?: string | null;
  actorLabel?: string | null;
  clientEventId?: string | null;
}

interface LiveMutationBase {
  gameId: string;
  clientEventId: string;
  actorLabel: string | null;
}

const PLAYER_NAME_MAX = 80;
const NOTE_MAX = 160;
const PAYMENT_METHODS = new Set<LivePaymentMethod>(['cash', 'venmo', 'zelle', 'other']);

function cleanText(raw: string | null | undefined, max = NOTE_MAX): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, max) : null;
}

function cleanName(raw: string): string {
  const trimmed = raw.trim().slice(0, PLAYER_NAME_MAX);
  if (!trimmed) throw new LiveValidationError('Player name is required.');
  return trimmed;
}

function assertUniqueLivePlayerName(
  snapshot: LiveGameSnapshot,
  name: string,
  excludePlayerId?: string
): void {
  if (hasLivePlayerNameConflict(snapshot, name, excludePlayerId)) {
    throw new LiveValidationError(`Player "${name}" already exists in this live game.`);
  }
}

function assertCents(value: number, label: string, allowZero = false): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new LiveValidationError(`${label} must be an integer cent amount.`);
  }
  if (allowZero ? value < 0 : value <= 0) {
    throw new LiveValidationError(
      allowZero ? `${label} cannot be negative.` : `${label} must be positive.`
    );
  }
  return value;
}

function rowToLiveGame(row: Record<string, unknown>): LiveGame {
  return {
    id: row.id as string,
    status: row.status as LiveGame['status'],
    hostPlayerId: (row.host_player_id as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    totalChipBankCents: (row.total_chip_bank_cents as number | null | undefined) ?? null,
    ledgerBalancing: parseLedgerBalancing(
      typeof row.ledger_balancing === 'string' ? JSON.parse(row.ledger_balancing) : undefined
    ),
    version: row.version as number,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    finalizedAt: (row.finalized_at as number | null) ?? null,
    finalizedGameId: (row.finalized_game_id as string | null) ?? null,
  };
}

function rowToLivePlayer(row: Record<string, unknown>): LivePlayer {
  return {
    gameId: row.game_id as string,
    playerId: row.player_id as string,
    clientEventId: (row.client_event_id as string | null) ?? null,
    name: row.name as string,
    isHost: (row.is_host as number) === 1,
    status: row.status as LivePlayerStatus,
    sortOrder: row.sort_order as number,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
}

function rowToLiveEntry(row: Record<string, unknown>): LiveEntry {
  return {
    id: row.id as string,
    gameId: row.game_id as string,
    playerId: row.player_id as string,
    entryType: row.entry_type as LiveEntryType,
    amountCents: row.amount_cents as number,
    toPlayerId: (row.to_player_id as string | null) ?? null,
    paymentMethod: (row.payment_method as LivePaymentMethod | null) ?? null,
    isFinal: (row.is_final as number) === 1,
    note: (row.note as string | null) ?? null,
    clientEventId: row.client_event_id as string,
    createdAt: row.created_at as number,
    createdBy: (row.created_by as string | null) ?? null,
    voidedAt: (row.voided_at as number | null) ?? null,
    voidedBy: (row.voided_by as string | null) ?? null,
    voidReason: (row.void_reason as string | null) ?? null,
  };
}

function rowToLiveCheckpoint(row: Record<string, unknown>): LiveChipCheckpoint {
  return {
    id: row.id as string,
    gameId: row.game_id as string,
    checkpointType: row.checkpoint_type as LiveChipCheckpointType,
    amountCents: row.amount_cents as number,
    expectedCents: (row.expected_cents as number | null) ?? null,
    deltaCents: (row.delta_cents as number | null) ?? null,
    note: (row.note as string | null) ?? null,
    clientEventId: row.client_event_id as string,
    createdAt: row.created_at as number,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function rowToLiveAudit(row: Record<string, unknown>): LiveAuditEntry {
  let payload: unknown = {};
  try {
    payload = JSON.parse((row.payload as string | null) ?? '{}');
  } catch {
    payload = {};
  }
  return {
    id: row.id as string,
    action: row.action as LiveAuditAction,
    actorLabel: (row.actor_label as string | null) ?? null,
    payload,
    clientEventId: (row.client_event_id as string | null) ?? null,
    createdAt: row.created_at as number,
  };
}

function projectSnapshot(parts: {
  game: LiveGame;
  players: LivePlayer[];
  entries: LiveEntry[];
  chipCheckpoints: LiveChipCheckpoint[];
  audit: LiveAuditEntry[];
}): LiveGameSnapshot {
  return {
    ...parts,
    playerSummaries: deriveLivePlayerSummaries(parts.players, parts.entries),
    bankSummary: deriveLiveBankSummary(parts.game, parts.entries, parts.chipCheckpoints),
  };
}

export async function loadLiveGame(db: D1Database, id: string): Promise<LiveGameSnapshot | null> {
  const [gameRes, playersRes, entriesRes, checkpointsRes, auditRes] =
    await db.batch<Record<string, unknown>>([
      db.prepare('SELECT * FROM live_games WHERE id = ?').bind(id),
      db.prepare(
        `SELECT p.*, a.client_event_id FROM live_players p
         LEFT JOIN live_audit_log a ON a.game_id = p.game_id
           AND (a.action = 'add_player' OR (a.action = 'set_host' AND json_type(a.payload, '$.status') IS NULL))
           AND json_extract(a.payload, '$.playerId') = p.player_id
         WHERE p.game_id = ? ORDER BY p.sort_order ASC`
      ).bind(id),
      db.prepare('SELECT * FROM live_entries WHERE game_id = ? ORDER BY created_at ASC, rowid').bind(id),
      db.prepare('SELECT * FROM live_chip_checkpoints WHERE game_id = ? ORDER BY created_at ASC').bind(id),
      db.prepare('SELECT * FROM live_audit_log WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100').bind(id),
    ]);
  const gameRow = gameRes.results[0];
  if (!gameRow) return null;

  return projectSnapshot({
    game: rowToLiveGame(gameRow),
    players: (playersRes.results ?? []).map(rowToLivePlayer),
    entries: (entriesRes.results ?? []).map(rowToLiveEntry),
    chipCheckpoints: (checkpointsRes.results ?? []).map(rowToLiveCheckpoint),
    audit: (auditRes.results ?? []).map(rowToLiveAudit),
  });
}

export async function deleteLiveGame(db: D1Database, id: string): Promise<void> {
  const row = await db
    .prepare('SELECT * FROM live_games WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) throw new LiveNotFoundError(`No live game with id "${id}".`);
  const game = rowToLiveGame(row);
  if (game.status !== 'active' && game.status !== 'abandoned') {
    throw new LockedError(`Live game is ${game.status}.`);
  }

  const [deleted] = await db.batch([
    db.prepare('DELETE FROM live_games WHERE id = ? AND status = ? AND version = ?')
      .bind(id, game.status, game.version),
  ]);
  if (!deleted.meta.changes) throw new ConflictError('Live game changed. Review before deleting.');
}

export async function createLiveGame(
  db: D1Database,
  input: CreateLiveGameInput
): Promise<LiveGameSnapshot> {
  const now = Date.now();
  const hostName = cleanText(input.hostName ?? null, PLAYER_NAME_MAX);
  const totalChipBankCents =
    input.totalChipBankCents === null || input.totalChipBankCents === undefined
      ? null
      : assertCents(input.totalChipBankCents, 'totalChipBankCents', true);

  for (let attempt = 0; attempt < 4; attempt++) {
    const id = newGameSlug();
    const hostPlayerId = hostName ? newId('lp_') : null;
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO live_games
            (id, status, host_player_id, title, note, total_chip_bank_cents, version, created_at, updated_at)
           VALUES (?, 'active', ?, ?, ?, ?, 0, ?, ?)`
        )
        .bind(
          id,
          hostPlayerId,
          cleanText(input.title ?? null),
          cleanText(input.note ?? null),
          totalChipBankCents,
          now,
          now
        ),
      liveAuditStmt(db, {
        gameId: id,
        action: 'create_live_game',
        actorLabel: input.actorLabel ?? hostName,
        payload: {
          hasHost: hostPlayerId !== null,
          hasChipBank: totalChipBankCents !== null,
        },
        clientEventId: input.clientEventId ?? null,
        createdAt: now,
      }),
    ];

    if (hostName && hostPlayerId) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO live_players
              (game_id, player_id, name, is_host, status, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, 1, 'active', 0, ?, ?)`
          )
          .bind(id, hostPlayerId, hostName, now, now)
      );
    }

    if (totalChipBankCents !== null) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO live_chip_checkpoints
              (id, game_id, checkpoint_type, amount_cents, expected_cents, delta_cents, note, client_event_id, created_at, created_by)
             VALUES (?, ?, 'set_bank_total', ?, ?, 0, ?, ?, ?, ?)`
          )
          .bind(
            newId('lcc_'),
            id,
            totalChipBankCents,
            totalChipBankCents,
            null,
            input.clientEventId ? `${input.clientEventId}:bank` : newId('ce_'),
            now,
            input.actorLabel ?? hostName
          )
      );
    }

    try {
      await db.batch(stmts);
    } catch (err) {
      const message = (err as Error).message ?? '';
      if (/UNIQUE.*live_games\.id/i.test(message) || /UNIQUE.*PRIMARY/i.test(message)) {
        continue;
      }
      throw err;
    }

    const snapshot = await loadLiveGame(db, id);
    if (!snapshot) throw new Error('Live game inserted but vanished.');
    return snapshot;
  }
  throw new Error('Could not allocate a unique live slug after 4 attempts');
}

function activeRevision(game: LiveGame): WriteCondition {
  if (game.status !== 'active') throw new LockedError(`Live game is ${game.status}.`);
  return {
    sql: "EXISTS (SELECT 1 FROM live_games WHERE id = ? AND status = 'active' AND version = ?)",
    values: [game.id, game.version],
  };
}

async function auditEventExists(
  db: D1Database,
  gameId: string,
  clientEventId: string
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 FROM live_audit_log WHERE game_id = ? AND client_event_id = ? LIMIT 1')
    .bind(gameId, clientEventId)
    .first();
  return !!row;
}

async function checkpointEventExists(
  db: D1Database,
  gameId: string,
  clientEventId: string
): Promise<boolean> {
  const row = await db
    .prepare(
      'SELECT 1 FROM live_chip_checkpoints WHERE game_id = ? AND client_event_id = ? LIMIT 1'
    )
    .bind(gameId, clientEventId)
    .first();
  return !!row;
}

async function loadRequiredSnapshot(db: D1Database, gameId: string): Promise<LiveGameSnapshot> {
  const snapshot = await loadLiveGame(db, gameId);
  if (!snapshot) throw new LiveNotFoundError(`No live game with id "${gameId}".`);
  return snapshot;
}

async function commitCreation(
  db: D1Database,
  gameId: string,
  stmts: D1PreparedStatement[],
  applied: (snapshot: LiveGameSnapshot) => boolean
): Promise<LiveGameSnapshot> {
  try {
    await batchIdempotent(db, stmts);
  } catch (err) {
    if (!(err instanceof ConflictError)) throw err;
    const current = await loadRequiredSnapshot(db, gameId);
    if (!applied(current)) throw err;
    return current;
  }
  return loadRequiredSnapshot(db, gameId);
}

export async function addLivePlayer(
  db: D1Database,
  args: LiveMutationBase & { name: string; isHost?: boolean }
): Promise<LiveGameSnapshot> {
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const applied = (current: LiveGameSnapshot) =>
    current.players.some((p) => p.clientEventId === args.clientEventId);
  if (applied(snapshot)) return snapshot;
  const when = activeRevision(snapshot.game);
  const name = cleanName(args.name);
  assertUniqueLivePlayerName(snapshot, name);
  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  const playerId = newId('lp_');
  const sortOrder = (snapshot.players.at(-1)?.sortOrder ?? -1) + 1;
  const stmts: D1PreparedStatement[] = [];

  if (args.isHost === true) {
    stmts.push(
      db.prepare(`UPDATE live_players SET is_host = 0 WHERE game_id = ? AND ${when.sql}`).bind(args.gameId, ...when.values)
    );
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO live_players
          (game_id, player_id, name, is_host, status, sort_order, created_at, updated_at)
         SELECT ?, ?, ?, ?, 'active', ?, ?, ? WHERE ${when.sql}`
      )
      .bind(args.gameId, playerId, name, args.isHost === true ? 1 : 0, sortOrder, now, now, ...when.values)
  );
  stmts.push(
    liveAuditStmt(db, {
      gameId: args.gameId,
      action: args.isHost === true ? 'set_host' : 'add_player',
      actorLabel: args.actorLabel,
      payload: { playerId, name, isHost: args.isHost === true },
      clientEventId: args.clientEventId,
      createdAt: now,
    }, when)
  );

  stmts.push(
    db
      .prepare(
        `UPDATE live_games
         SET host_player_id = CASE WHEN ? = 1 THEN ? ELSE host_player_id END,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND ${when.sql}`
      )
      .bind(args.isHost === true ? 1 : 0, playerId, now, args.gameId, ...when.values)
  );
  return commitCreation(db, args.gameId, stmts, applied);
}

export async function updateLivePlayer(
  db: D1Database,
  args: LiveMutationBase & {
    playerId: string;
    name?: string;
    status?: LivePlayerStatus;
    isHost?: boolean;
  }
): Promise<LiveGameSnapshot> {
  if (await auditEventExists(db, args.gameId, args.clientEventId)) {
    return loadRequiredSnapshot(db, args.gameId);
  }
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const when = activeRevision(snapshot.game);
  const player = snapshot.players.find((p) => p.playerId === args.playerId);
  if (!player) {
    throw new LiveValidationError(`Player "${args.playerId}" is not in this live game.`);
  }
  if (args.status && !['active', 'cashed_out', 'busted', 'removed'].includes(args.status)) {
    throw new LiveValidationError('Invalid player status.');
  }
  if (args.status === 'removed') {
    const hasEntries = snapshot.entries.some(
      (entry) => entry.playerId === args.playerId && entry.voidedAt === null
    );
    if (hasEntries) {
      throw new LiveValidationError("Void this player's entries before removing them.");
    }
  }

  const nextName = args.name === undefined ? player.name : cleanName(args.name);
  if (args.name !== undefined) {
    assertUniqueLivePlayerName(snapshot, nextName, args.playerId);
  }
  const nextStatus = args.status ?? player.status;
  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  const stmts: D1PreparedStatement[] = [];
  if (args.isHost === true) {
    stmts.push(
      db.prepare(`UPDATE live_players SET is_host = 0 WHERE game_id = ? AND ${when.sql}`).bind(args.gameId, ...when.values)
    );
  } else if (args.isHost === false && player.isHost) {
    stmts.push(
      db.prepare(`UPDATE live_games SET host_player_id = NULL WHERE id = ? AND ${when.sql}`).bind(args.gameId, ...when.values)
    );
  }
  stmts.push(
    db
      .prepare(
        `UPDATE live_players
         SET name = ?, status = ?, is_host = CASE WHEN ? = 1 THEN 1 WHEN ? = 1 THEN 0 ELSE is_host END, updated_at = ?
         WHERE game_id = ? AND player_id = ? AND ${when.sql}`
      )
      .bind(
        nextName,
        nextStatus,
        args.isHost === true ? 1 : 0,
        args.isHost === false ? 1 : 0,
        now,
        args.gameId,
        args.playerId,
        ...when.values
      )
  );
  stmts.push(
    liveAuditStmt(db, {
      gameId: args.gameId,
      action: args.isHost === true ? 'set_host' : 'update_player',
      actorLabel: args.actorLabel,
      payload: {
        playerId: args.playerId,
        name: nextName,
        status: nextStatus,
        isHost: args.isHost,
      },
      clientEventId: args.clientEventId,
      createdAt: now,
    }, when)
  );

  stmts.push(
    db
      .prepare(
        `UPDATE live_games
         SET host_player_id = CASE WHEN ? = 1 THEN ? ELSE host_player_id END,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND ${when.sql}`
      )
      .bind(args.isHost === true ? 1 : 0, args.playerId, now, args.gameId, ...when.values)
  );
  await batchIdempotent(db, stmts);
  return loadRequiredSnapshot(db, args.gameId);
}

export async function addLiveEntry(
  db: D1Database,
  args: LiveMutationBase & LiveEntryInput
): Promise<LiveGameSnapshot> {
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const applied = (current: LiveGameSnapshot) =>
    current.entries.some((e) => e.clientEventId === args.clientEventId);
  if (applied(snapshot)) return snapshot;
  const when = activeRevision(snapshot.game);
  if (args.lossOffer !== undefined && !matchesLossOffer(snapshot, args)) {
    throw new ConflictError('The table changed. Review the remaining loss before recording a payment.');
  }
  validateEntryInput(snapshot, args);

  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO live_entries
          (id, game_id, player_id, entry_type, amount_cents, to_player_id, payment_method, is_final, note, client_event_id, created_at, created_by)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
      )
      .bind(
        newId('le_'),
        args.gameId,
        args.playerId,
        args.entryType,
        args.amountCents,
        args.toPlayerId ?? null,
        args.paymentMethod ?? null,
        args.isFinal === true ? 1 : 0,
        cleanText(args.note ?? null),
        args.clientEventId,
        now,
        args.actorLabel,
        ...when.values
      ),
  ];
  if (args.entryType === 'buy_in' || (args.entryType === 'cash_out' && args.isFinal)) {
    stmts.push(recalcPlayerStatusStmt(db, args.gameId, args.playerId, now, when));
  }
  stmts.push(bumpLiveGameStmt(db, args.gameId, now, when));

  return commitCreation(db, args.gameId, stmts, applied);
}

export async function addBustedPaidHost(
  db: D1Database,
  args: LiveMutationBase & {
    playerId: string;
    finalBuyInId?: string | null;
    amountCents: number;
    toPlayerId?: string | null;
    paymentMethod?: LivePaymentMethod | null;
    note?: string | null;
  }
): Promise<LiveGameSnapshot> {
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const applied = (current: LiveGameSnapshot) =>
    current.entries.some((e) => e.clientEventId === `${args.clientEventId}:cashout`) &&
    current.entries.some((e) => e.clientEventId === `${args.clientEventId}:payment`);
  if (applied(snapshot)) return snapshot;
  const when = activeRevision(snapshot.game);
  const payer = snapshot.players.find((p) => p.playerId === args.playerId);
  if (!payer || payer.status === 'removed') {
    throw new LiveValidationError('Busted player must be on the active roster.');
  }
  const toPlayerId = args.toPlayerId ?? snapshot.game.hostPlayerId;
  if (!toPlayerId) {
    throw new LiveValidationError('Set a host player before recording a host payment.');
  }
  if (toPlayerId === args.playerId) {
    throw new LiveValidationError('Busted player and host must differ.');
  }
  const host = snapshot.players.find((p) => p.playerId === toPlayerId);
  if (!host || host.status === 'removed') {
    throw new LiveValidationError('Host player is not in this live game.');
  }
  assertCents(args.amountCents, 'amountCents');
  if (args.paymentMethod && !PAYMENT_METHODS.has(args.paymentMethod)) {
    throw new LiveValidationError('Invalid payment method.');
  }
  validateFinalCashout(snapshot, args.playerId, args.finalBuyInId);

  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO live_entries
          (id, game_id, player_id, entry_type, amount_cents, to_player_id, payment_method, is_final, note, client_event_id, created_at, created_by)
         SELECT ?, ?, ?, 'cash_out', 0, NULL, NULL, 1, ?, ?, ?, ? WHERE ${when.sql}`
      )
      .bind(
        newId('le_'),
        args.gameId,
        args.playerId,
        cleanText(args.note ?? null),
        `${args.clientEventId}:cashout`,
        now,
        args.actorLabel,
        ...when.values
      ),
    db
      .prepare(
        `INSERT INTO live_entries
          (id, game_id, player_id, entry_type, amount_cents, to_player_id, payment_method, is_final, note, client_event_id, created_at, created_by)
         SELECT ?, ?, ?, 'prior_payment', ?, ?, ?, 0, ?, ?, ?, ? WHERE ${when.sql}`
      )
      .bind(
        newId('le_'),
        args.gameId,
        args.playerId,
        args.amountCents,
        toPlayerId,
        args.paymentMethod ?? null,
        cleanText(args.note ?? null),
        `${args.clientEventId}:payment`,
        now,
        args.actorLabel,
        ...when.values
      ),
    db
      .prepare(
        `UPDATE live_players SET status = 'busted', updated_at = ? WHERE game_id = ? AND player_id = ? AND ${when.sql}`
      )
      .bind(now, args.gameId, args.playerId, ...when.values),
    liveAuditStmt(db, {
      gameId: args.gameId,
      action: 'busted_paid_host',
      actorLabel: args.actorLabel,
      payload: {
        playerId: args.playerId,
        toPlayerId,
        amountCents: args.amountCents,
        paymentMethod: args.paymentMethod ?? null,
      },
      clientEventId: args.clientEventId,
      createdAt: now,
    }, when),
    bumpLiveGameStmt(db, args.gameId, now, when),
  ];

  return commitCreation(db, args.gameId, stmts, applied);
}

export async function voidLiveEntry(
  db: D1Database,
  args: LiveMutationBase & { entryId: string; voidReason?: string | null }
): Promise<LiveGameSnapshot> {
  if (await auditEventExists(db, args.gameId, args.clientEventId)) {
    return loadRequiredSnapshot(db, args.gameId);
  }
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const when = activeRevision(snapshot.game);
  const entry = snapshot.entries.find((row) => row.id === args.entryId);
  if (!entry) throw new LiveValidationError(`No entry with id "${args.entryId}".`);
  if (entry.voidedAt !== null) return loadRequiredSnapshot(db, args.gameId);

  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  await batchIdempotent(db, [
    db
      .prepare(
        `UPDATE live_entries
         SET voided_at = ?, voided_by = ?, void_reason = ?
         WHERE game_id = ? AND id = ? AND ${when.sql}`
      )
      .bind(now, args.actorLabel, cleanText(args.voidReason ?? null), args.gameId, args.entryId, ...when.values),
    recalcPlayerStatusStmt(db, args.gameId, entry.playerId, now, when),
    liveAuditStmt(db, {
      gameId: args.gameId,
      action: 'void_entry',
      actorLabel: args.actorLabel,
      payload: { entryId: args.entryId, playerId: entry.playerId },
      clientEventId: args.clientEventId,
      createdAt: now,
    }, when),
    bumpLiveGameStmt(db, args.gameId, now, when),
  ]);
  return loadRequiredSnapshot(db, args.gameId);
}

export async function addChipCheckpoint(
  db: D1Database,
  args: LiveMutationBase & {
    checkpointType: LiveChipCheckpointType;
    amountCents: number;
    note?: string | null;
  }
): Promise<LiveGameSnapshot> {
  if (await checkpointEventExists(db, args.gameId, args.clientEventId)) {
    return loadRequiredSnapshot(db, args.gameId);
  }
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const when = activeRevision(snapshot.game);
  assertCents(args.amountCents, 'amountCents', true);
  if (
    !['set_bank_total', 'verify_table_count', 'verify_bank_count'].includes(args.checkpointType)
  ) {
    throw new LiveValidationError('Invalid checkpoint type.');
  }

  const bank = snapshot.bankSummary;
  const expected =
    args.checkpointType === 'set_bank_total'
      ? args.amountCents
      : args.checkpointType === 'verify_table_count'
        ? bank.chipsInPlayCents
        : bank.expectedBankOnHandCents;
  if (expected === null) {
    throw new LiveValidationError('Set a total chip bank before verifying bank count.');
  }
  const delta = args.amountCents - expected;
  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO live_chip_checkpoints
          (id, game_id, checkpoint_type, amount_cents, expected_cents, delta_cents, note, client_event_id, created_at, created_by)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
      )
      .bind(
        newId('lcc_'),
        args.gameId,
        args.checkpointType,
        args.amountCents,
        expected,
        delta,
        cleanText(args.note ?? null),
        args.clientEventId,
        now,
        args.actorLabel,
        ...when.values
      ),
    args.checkpointType === 'set_bank_total'
      ? db
          .prepare(
            `UPDATE live_games
             SET total_chip_bank_cents = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND ${when.sql}`
          )
          .bind(args.amountCents, now, args.gameId, ...when.values)
      : bumpLiveGameStmt(db, args.gameId, now, when),
  ];

  await batchIdempotent(db, stmts);
  return loadRequiredSnapshot(db, args.gameId);
}

export async function setLiveLedgerBalancing(
  db: D1Database,
  args: LiveMutationBase & { ledgerBalancing: unknown }
): Promise<LiveGameSnapshot> {
  if (await auditEventExists(db, args.gameId, args.clientEventId)) {
    return loadRequiredSnapshot(db, args.gameId);
  }
  const snapshot = await loadRequiredSnapshot(db, args.gameId);
  const when = activeRevision(snapshot.game);
  const ledgerBalancing = parseLedgerBalancing(args.ledgerBalancing);
  if (ledgerBalancing.method === 'player' && !snapshot.players.some(
    (player) => player.playerId === ledgerBalancing.playerId && player.status !== 'removed'
  )) {
    throw new LiveValidationError('Select a player in the live game to absorb the discrepancy.');
  }
  const now = Math.max(Date.now(), snapshot.game.updatedAt + 1);
  await batchIdempotent(db, [
    liveAuditStmt(db, {
      gameId: args.gameId,
      action: 'set_ledger_balancing',
      actorLabel: args.actorLabel,
      payload: ledgerBalancing,
      clientEventId: args.clientEventId,
      createdAt: now,
    }, when),
    db.prepare(
      `UPDATE live_games SET ledger_balancing = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND ${when.sql}`
    ).bind(JSON.stringify(ledgerBalancing), now, args.gameId, ...when.values),
  ]);
  return loadRequiredSnapshot(db, args.gameId);
}

export async function finalizeLiveGame(
  db: D1Database,
  args: {
    gameId: string;
    clientEventId: string;
    actorLabel: string | null;
    force?: boolean;
    expectedVersion?: number;
    confirmedPayments?: unknown;
    /** Round the final ledger to whole dollars (defaults on). */
    roundToDollars?: boolean;
    isolations?: ReadonlyArray<{ playerId: string; counterpartId: string }>;
  }
): Promise<{ game: DbGameSnapshot; redirectPath: string }> {
  const existing = await loadLiveGame(db, args.gameId);
  if (!existing) throw new LiveNotFoundError(`No live game with id "${args.gameId}".`);
  if (existing.game.status === 'finalized' && existing.game.finalizedGameId) {
    const game = await loadGame(db, existing.game.finalizedGameId);
    if (!game) throw new ConflictError('Live game points at a missing finalized game.');
    checkConfirmedPayments(game.payments, args.confirmedPayments);
    return { game, redirectPath: `/g/${game.game.id}` };
  }
  if (existing.game.status === 'finalizing') {
    throw new ConflictError('Live game is already finalizing.');
  }
  if (existing.game.status !== 'active') {
    throw new LockedError(`Live game is ${existing.game.status}.`);
  }

  if (args.expectedVersion !== undefined && args.expectedVersion !== existing.game.version) {
    throw new ConflictError('Live game changed. Review the latest settlement.');
  }
  const validation = validateLiveFinalization(existing, {
    pendingCount: 0,
    force: args.force === true,
    roundToDollars: args.roundToDollars !== false,
  });
  if (!validation.ok) {
    throw new CreateFinalizedValidationError(validation.errors.join(' '));
  }
  const isolations = validateLiveIsolationRules(
    validation.rows,
    validation.adjustments,
    args.isolations ?? []
  );

  const now = Date.now();
  const when = activeRevision(existing.game);
  const { rows } = validation;
  const adjustments = validation.adjustments.map((adj) => ({
    fromPlayerId: adj.fromId,
    toPlayerId: adj.toId,
    amountCents: adj.amountCents,
  }));
  const finalized = await insertFinalizedGameSnapshot(db, {
    id: args.gameId,
    sourceKind: 'live',
    confirmedPayments: args.confirmedPayments,
    sourceRef: args.gameId,
    sourceUnit: 'cents',
    unitProvenance: 'user',
    startedAt: existing.game.createdAt,
    endedAt: now,
    rows,
    adjustments,
    isolations,
    aliases: [],
    actorLabel: args.actorLabel,
    note: existing.game.note,
    ledgerBalancing: existing.game.ledgerBalancing,
  }, {
    when,
    finish: (id) => {
      const stmts: D1PreparedStatement[] = [];
      if (args.force) {
        stmts.push(liveAuditStmt(db, {
          gameId: args.gameId,
          action: 'force_finalize',
          actorLabel: args.actorLabel,
          payload: {
            tableDeltaCents: existing.bankSummary.latestTableDeltaCents,
            bankDeltaCents: existing.bankSummary.latestBankDeltaCents,
          },
          clientEventId: `${args.clientEventId}:force`,
          createdAt: now,
        }, when));
      }
      stmts.push(liveAuditStmt(db, {
        gameId: args.gameId,
        action: 'finalize_live_game',
        actorLabel: args.actorLabel,
        payload: {
          finalizedGameId: id,
          rowCount: rows.length,
          adjustmentCount: adjustments.length,
          isolationCount: isolations.length,
          proportionalAdjustmentCount: validation.proportionalAdjustments.length,
          rawLedgerDeltaCents: validation.rawRows.reduce((acc, row) => acc + row.netCents, 0),
        },
        clientEventId: args.clientEventId,
        createdAt: now,
      }, when));
      stmts.push(db.prepare(
        `UPDATE live_games SET status = 'finalized', finalized_at = ?, finalized_game_id = ?,
           version = version + 1, updated_at = ? WHERE id = ? AND ${when.sql}`
      ).bind(now, id, now, args.gameId, ...when.values));
      return stmts;
    },
  });
  return { game: finalized, redirectPath: `/g/${finalized.game.id}` };
}

export function validateLiveIsolationRules(
  rows: ReadonlyArray<LedgerRow>,
  adjustments: ReadonlyArray<Adjustment>,
  input: ReadonlyArray<{ playerId: string; counterpartId: string }>
): IsolationRule[] {
  const playerIds = new Set(rows.map((row) => row.playerId));
  for (const rule of input) {
    if (!playerIds.has(rule.playerId) || !playerIds.has(rule.counterpartId)) {
      throw new CreateFinalizedValidationError('Isolation rule references unknown player.');
    }
    if (rule.playerId === rule.counterpartId) {
      throw new CreateFinalizedValidationError('Player cannot be isolated to themselves.');
    }
  }
  const rules = normalizeLiveIsolations(input);
  const balances = applyAdjustments(rows, adjustments);
  const plan = buildSettlementPlan(balances, rules);
  if (plan.cyclePlayerIds.length > 0) {
    throw new CreateFinalizedValidationError('Isolation rules form a cycle.');
  }
  return rules;
}

function validateEntryInput(
  snapshot: LiveGameSnapshot,
  args: LiveEntryInput
): void {
  if (!['buy_in', 'cash_out', 'prior_payment'].includes(args.entryType)) {
    throw new LiveValidationError('Invalid entry type.');
  }
  assertCents(args.amountCents, 'amountCents', args.entryType === 'cash_out');
  const player = snapshot.players.find((p) => p.playerId === args.playerId);
  if (!player || player.status === 'removed') {
    throw new LiveValidationError('Player must exist and not be removed.');
  }
  if (args.paymentMethod && !PAYMENT_METHODS.has(args.paymentMethod)) {
    throw new LiveValidationError('Invalid payment method.');
  }
  if (args.entryType === 'prior_payment') {
    if (!args.toPlayerId) {
      throw new LiveValidationError('Prior payment requires toPlayerId.');
    }
    if (args.toPlayerId === args.playerId) {
      throw new LiveValidationError('Prior payment payer and recipient must differ.');
    }
    const target = snapshot.players.find((p) => p.playerId === args.toPlayerId);
    if (!target || target.status === 'removed') {
      throw new LiveValidationError('Prior payment recipient must be in this live game.');
    }
  }
  if (args.entryType !== 'prior_payment' && args.toPlayerId) {
    throw new LiveValidationError('Only prior payments may set toPlayerId.');
  }
  if (args.entryType === 'cash_out' && args.isFinal === true) {
    validateFinalCashout(snapshot, args.playerId, args.finalBuyInId);
  }
}

function validateFinalCashout(
  snapshot: LiveGameSnapshot,
  playerId: string,
  finalBuyInId?: string | null
): void {
  if (finalBuyInId !== undefined && finalBuyInId !== latestBuyInId(snapshot.entries, playerId)) {
    throw new LiveValidationError('Buy-in changed. Review the cashout before submitting it again.');
  }
  const alreadyFinal = snapshot.playerSummaries.find((p) => p.playerId === playerId)?.hasFinalCashout;
  if (alreadyFinal) {
    throw new LiveValidationError('Player already has a final cashout.');
  }
}

function recalcPlayerStatusStmt(
  db: D1Database,
  gameId: string,
  playerId: string,
  now: number,
  when: WriteCondition
): D1PreparedStatement {
  return db.prepare(
    `UPDATE live_players
     SET status = COALESCE(
       (SELECT CASE WHEN entry_type = 'buy_in' THEN 'active'
                    WHEN amount_cents = 0 THEN 'busted' ELSE 'cashed_out' END
        FROM live_entries
        WHERE game_id = ? AND player_id = ? AND voided_at IS NULL
          AND (entry_type = 'buy_in' OR (entry_type = 'cash_out' AND is_final = 1))
        ORDER BY created_at DESC, rowid DESC LIMIT 1),
       CASE WHEN status IN ('busted', 'cashed_out') THEN 'active' ELSE status END
     ), updated_at = ?
     WHERE game_id = ? AND player_id = ? AND ${when.sql}`
  ).bind(gameId, playerId, now, gameId, playerId, ...when.values);
}

function bumpLiveGameStmt(
  db: D1Database,
  gameId: string,
  now: number,
  when: WriteCondition
): D1PreparedStatement {
  return db.prepare(
    `UPDATE live_games SET version = version + 1, updated_at = ? WHERE id = ? AND ${when.sql}`
  ).bind(now, gameId, ...when.values);
}

function liveAuditStmt(
  db: D1Database,
  args: {
    gameId: string;
    action: LiveAuditAction;
    actorLabel: string | null;
    payload: unknown;
    clientEventId: string | null;
    createdAt: number;
  },
  when: WriteCondition = { sql: '1', values: [] }
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO live_audit_log
        (id, game_id, action, actor_label, payload, client_event_id, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
    )
    .bind(
      newId('lal_'),
      args.gameId,
      args.action,
      args.actorLabel,
      JSON.stringify(args.payload ?? {}),
      args.clientEventId,
      args.createdAt,
      ...when.values
    );
}

async function batchIdempotent(
  db: D1Database,
  stmts: D1PreparedStatement[]
): Promise<void> {
  try {
    const results = await db.batch(stmts);
    if (!results.at(-1)?.meta.changes) {
      throw new ConflictError('Live game changed. Sync the latest entries.');
    }
  } catch (err) {
    const message = (err as Error).message ?? '';
    if (/UNIQUE/i.test(message) && /client_event_id/i.test(message)) {
      return;
    }
    throw err;
  }
}
