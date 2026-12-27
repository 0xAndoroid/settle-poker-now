import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createGameFinalized, finalizeGame, loadGame } from './db';
import { addLiveEntry, addLivePlayer, createLiveGame, deleteLiveGame, finalizeLiveGame, loadLiveGame,
  setLiveLedgerBalancing, updateLivePlayer, voidLiveEntry } from './live-db';

let sql: DatabaseSync;
beforeEach(() => {
  sql = new DatabaseSync(':memory:');
  for (const name of readdirSync('migrations').filter((file) => file.endsWith('.sql')).sort()) {
    sql.exec(readFileSync('migrations/' + name, 'utf8'));
  }
});
afterEach(() => sql.close());

function prepare(query: string) {
  let args: SQLInputValue[] = [];
  return {
    query,
    bind(...values: SQLInputValue[]) { args = values; return this; },
    first() { return sql.prepare(query).get(...args) ?? null; },
    all() {
      const results = sql.prepare(query).all(...args);
      return { results, meta: sql.prepare('SELECT changes() AS changes').get() };
    },
    run() { return this.all(); },
  };
}

const db = {
  prepare,
  batch(statements: ReturnType<typeof prepare>[]) {
    sql.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.all());
      sql.exec('COMMIT');
      return results;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  },
} as unknown as D1Database;

function beforeWrite(competing: () => Promise<unknown>): D1Database {
  return {
    ...db,
    async batch(statements: (D1PreparedStatement & { query: string })[]) {
      if (statements.some((s) => !s.query.trim().startsWith('SELECT'))) await competing();
      return db.batch(statements);
    },
  } as unknown as D1Database;
}

const row = (playerId: string, netCents: number) => ({
  playerId, nickname: playerId, netCents, buyInCents: 20_000, buyOutCents: 20_000 + netCents,
});
const ledger = {
  pokernowGameId: 'fixture', sourceUnit: 'cents' as const, unitProvenance: 'header' as const,
  startedAt: 1, endedAt: 2, rows: [row('a', -10_000), row('b', 10_000)],
};
const alias = { playerId: 'x', aliasToPlayerId: 'a' };

it('stores and returns a normalized game note', async () => {
  const saved = await createGameFinalized(db, {
    ...ledger,
    aliases: [],
    isolations: [],
    adjustments: [],
    actorLabel: null,
    note: '  poker game 4/27  ',
  });
  expect(saved.game.note).toBe('poker game 4/27');
  expect(sql.prepare('SELECT note FROM games WHERE id = ?').get(saved.game.id)?.note).toBe('poker game 4/27');
});

it('rejects a changed or malformed confirmation without writing an import', async () => {
  const input = {
    ...ledger, actorLabel: null, aliases: [], isolations: [], adjustments: [],
    confirmedPayments: [['a', 'b', 10_000, false]],
  };
  await expect(createGameFinalized(db, {
    ...input, rows: [row('a', -11_000), row('b', 11_000)],
  })).rejects.toMatchObject({ name: 'ConflictError' });
  await expect(createGameFinalized(db, { ...input, confirmedPayments: null }))
    .rejects.toMatchObject({ name: 'CreateFinalizedValidationError' });
  await expect(createGameFinalized(db, {
    ...input, confirmedPayments: [['a', 'b', '10000', false]],
  })).rejects.toMatchObject({ name: 'CreateFinalizedValidationError' });
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
  const saved = await createGameFinalized(db, input);
  expect(saved.payments).toMatchObject([{ fromPlayerId: 'a', toPlayerId: 'b', amountCents: 10_000 }]);
});

it('balances winnings after merging, leaving an even player out of the plan', async () => {
  const game = await createGameFinalized(db, {
    ...ledger, rows: [row('x', 10_000), row('a', -10_000), row('b', 10_000), row('c', -5_000)],
    aliases: [alias], isolations: [], adjustments: [], actorLabel: null,
  });
  expect(game.payments).toMatchObject([{ fromPlayerId: 'c', toPlayerId: 'b', amountCents: 5_000 }]);
});

it('stores the same isolation it uses for a repeated payer', async () => {
  const game = await createGameFinalized(db, {
    ...ledger, rows: [...ledger.rows, row('c', 0)],
    aliases: [], adjustments: [], actorLabel: null,
    isolations: [{ playerId: 'a', counterpartId: 'b' }, { playerId: 'a', counterpartId: 'c' }],
  });
  expect(game.isolations).toMatchObject([{ playerId: 'a', counterpartId: 'b' }]);
  expect(game.payments).toMatchObject([{ fromPlayerId: 'a', toPlayerId: 'b', forced: true }]);
});

const cycleRules = [{ playerId: 'a', counterpartId: 'b' }, { playerId: 'b', counterpartId: 'x' }];
const cycleLedger = { ...ledger, rows: [row('a', -6000), row('x', -4000), row('b', 10_000)] };

it('rejects a cyclic import even when the confirmation matches its empty plan', async () => {
  await expect(createGameFinalized(db, {
    ...cycleLedger, aliases: [alias], isolations: cycleRules, adjustments: [],
    confirmedPayments: [], actorLabel: null,
  })).rejects.toThrow(/contradict/);
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
});

it('refuses to retroactively finalize an incomplete legacy game or a stale revision', async () => {
  sql.prepare(
    `INSERT INTO games (id, pokernow_game_id, source_kind, source_unit, unit_provenance, started_at, ended_at, created_at, updated_at)
     VALUES ('legacy1', 'fixture', 'pokernow', 'cents', 'header', 1, 2, 10, 10)`
  ).run();
  sql.prepare(
    `INSERT INTO players (game_id, player_id, nickname, net_cents, buy_in_cents, buy_out_cents)
     VALUES ('legacy1', 'a', 'a', -10000, 20000, 10000), ('legacy1', 'b', 'b', 10000, 20000, 30000)`
  ).run();
  sql.prepare(
    `INSERT INTO isolation_rules (game_id, player_id, counterpart_id, created_at)
     VALUES ('legacy1', 'a', 'b', 10), ('legacy1', 'b', 'a', 10)`
  ).run();
  await expect(finalizeGame(db, { gameId: 'legacy1', actorLabel: 'fixture', expectedUpdatedAt: 10 }))
    .rejects.toThrow(/not complete/);

  sql.prepare("DELETE FROM isolation_rules WHERE game_id = 'legacy1'").run();
  sql.prepare(
    `INSERT INTO payments (id, game_id, from_player_id, to_player_id, amount_cents, forced, position, created_at)
     VALUES ('p1', 'legacy1', 'a', 'b', 10000, 0, 0, 10)`
  ).run();
  await expect(finalizeGame(db, { gameId: 'legacy1', actorLabel: 'fixture', expectedUpdatedAt: 9 }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  const locked = await finalizeGame(db, { gameId: 'legacy1', actorLabel: 'fixture', expectedUpdatedAt: 10 });
  expect(locked.game.finalizedAt).not.toBeNull();
  expect((await loadGame(db, 'legacy1'))?.game.finalizedAt).toBe(locked.game.finalizedAt);
});

async function table() {
  const game = await createLiveGame(db, { hostName: 'Host' });
  const gameId = game.game.id;
  const event = () => ({ gameId, actorLabel: null, clientEventId: crypto.randomUUID() });
  const { players: [host, guest] } = await addLivePlayer(db, { ...event(), name: 'Guest' });
  const add = (playerId: string, entryType: 'buy_in' | 'cash_out', amountCents: number) =>
    addLiveEntry(db, { ...event(), playerId, entryType, amountCents, isFinal: entryType === 'cash_out' });
  await add(host.playerId, 'buy_in', 10_000);
  await add(guest.playerId, 'buy_in', 10_000);
  await add(host.playerId, 'cash_out', 20_000);
  return { gameId, event, add, guest: guest.playerId, host: host.playerId };
}

it('checks the live payment endpoints even when the version and total match', async () => {
  const { gameId, event, add, guest, host } = await table();
  const preview = await add(guest, 'cash_out', 0);
  const args = { ...event(), expectedVersion: preview.game.version };
  await expect(finalizeLiveGame(db, {
    ...args, confirmedPayments: [[host, guest, 10_000, false]],
  })).rejects.toMatchObject({ name: 'ConflictError' });
  expect((await loadLiveGame(db, gameId))?.game.status).toBe('active');
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
  const result = await finalizeLiveGame(db, {
    ...args, confirmedPayments: [[guest, host, 10_000, false]],
  });
  expect(result.game.payments).toMatchObject([{ fromPlayerId: guest, toPlayerId: host }]);
});

it('records a full-loss shortcut only for the offered mode, host and balance, once', async () => {
  const { gameId, event, add, guest, host } = await table();
  const preview = await add(guest, 'cash_out', 25);
  const lossOffer = { gameId, expectedVersion: preview.game.version, roundToDollars: true };
  const payment = {
    ...event(), playerId: guest, entryType: 'prior_payment' as const, toPlayerId: host,
    amountCents: 10_000, lossOffer,
  };
  await expect(addLiveEntry(db, { ...payment, lossOffer: { ...lossOffer, roundToDollars: false } }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  await expect(addLiveEntry(db, { ...payment, toPlayerId: 'previous-host' }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  const concurrent = beforeWrite(() => addLiveEntry(db, payment));
  const accepted = await addLiveEntry(concurrent, payment);
  const replay = await addLiveEntry(db, payment);
  expect(replay.entries).toEqual(accepted.entries);
  await expect(addLiveEntry(db, {
    ...payment, ...event(), lossOffer: { ...lossOffer, expectedVersion: accepted.game.version },
  })).rejects.toMatchObject({ name: 'ConflictError' });
  expect(replay.entries.filter((e) => e.entryType === 'prior_payment')).toHaveLength(1);
});

it('rejects a full-loss credit at either race boundary without restricting manual payments', async () => {
  const { gameId, event, add, guest, host } = await table();
  const snap = await add(guest, 'cash_out', 0);
  const manual = {
    ...event(), playerId: guest, toPlayerId: host, amountCents: 10_000,
    entryType: 'prior_payment' as const, note: 'full loss sent to host',
  };
  const offered = {
    ...manual, ...event(), lossOffer: { gameId, expectedVersion: snap.game.version, roundToDollars: true },
  };
  const racing = beforeWrite(() => addLiveEntry(db, manual));
  await expect(addLiveEntry(racing, offered)).rejects.toMatchObject({ name: 'ConflictError' });
  await expect(addLiveEntry(db, offered)).rejects.toMatchObject({ name: 'ConflictError' });
  const saved = await loadLiveGame(db, gameId);
  expect(saved?.entries.filter((e) => e.entryType === 'prior_payment')).toMatchObject([
    { clientEventId: manual.clientEventId, amountCents: 10_000 },
  ]);
  const extra = await addLiveEntry(db, { ...manual, ...event(), amountCents: 25 });
  expect(extra.entries.at(-1)?.amountCents).toBe(25);
});

it('creates only one set of obligations for concurrent live finalizations', async () => {
  const { gameId, event, add, guest } = await table();
  await add(guest, 'cash_out', 0);
  const results = await Promise.allSettled([finalizeLiveGame(db, event()), finalizeLiveGame(db, event())]);
  const saved = await loadLiveGame(db, gameId);
  expect(saved?.game.status).toBe('finalized');
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({
      status: 'fulfilled',
      value: expect.objectContaining({ redirectPath: '/g/' + saved?.game.finalizedGameId }),
    }),
    expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ name: 'ConflictError' }),
    }),
  ]));
  expect(sql.prepare('SELECT id FROM games').all()).toEqual([{ id: saved?.game.finalizedGameId }]);
});

it('keeps the live history when finalization wins a race with deletion', async () => {
  const { gameId, event, add, guest } = await table();
  const active = await add(guest, 'cash_out', 0);
  const racing = beforeWrite(() => finalizeLiveGame(db, event()));
  await expect(deleteLiveGame(racing, gameId)).rejects.toMatchObject({ name: 'ConflictError' });
  const saved = await loadLiveGame(db, gameId);
  expect(saved?.game.status).toBe('finalized');
  expect(saved?.entries).toEqual(active.entries);
});

it('returns the original player identity on replay beyond the visible audit history', async () => {
  const { gameId, event } = await table();
  const args = { ...event(), name: 'Dealer', isHost: true };
  const concurrent = beforeWrite(() => addLivePlayer(db, args));
  const created = await addLivePlayer(concurrent, args);
  await expect(addLivePlayer(db, { ...args, ...event() }))
    .rejects.toMatchObject({ name: 'LiveValidationError' });
  const insert = sql.prepare(
    "INSERT INTO live_audit_log (id, game_id, action, created_at) VALUES (?, ?, 'update_player', ?)"
  );
  for (let i = 1; i <= 100; i++) insert.run(String(i), gameId, created.game.updatedAt + i);
  const replay = await addLivePlayer(db, args);
  expect(replay.audit.some((e) => e.clientEventId === args.clientEventId)).toBe(false);
  expect(replay.players.filter((p) => p.clientEventId === args.clientEventId))
    .toMatchObject([{ playerId: created.game.hostPlayerId }]);
});

it('requires a new confirmation after a balancing edit', async () => {
  const { event, add, guest } = await table();
  const preview = await add(guest, 'cash_out', 2_000);
  await setLiveLedgerBalancing(db, { ...event(), ledgerBalancing: { method: 'player', playerId: guest } });
  await expect(finalizeLiveGame(db, { ...event(), expectedVersion: preview.game.version }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
});

it('does not apply an old final to a rebuy, but acknowledges the accepted event', async () => {
  const { gameId, guest, event, add } = await table();
  const before = await loadLiveGame(db, gameId);
  const finalBuyInId = before!.entries.find((entry) => entry.playerId === guest)!.id;
  const final = {
    ...event(), playerId: guest, amountCents: 8000, entryType: 'cash_out' as const,
    isFinal: true, finalBuyInId,
  };
  const accepted = { ...final, ...event() };
  await expect(addLiveEntry(beforeWrite(() => addLiveEntry(db, accepted)), final))
    .rejects.toMatchObject({ name: 'ConflictError' });
  const rebuy = await add(guest, 'buy_in', 5000);
  await expect(addLiveEntry(db, final)).rejects.toMatchObject({ name: 'LiveValidationError' });
  const replay = await addLiveEntry(db, accepted);
  expect(replay.entries).toEqual(rebuy.entries);
  expect(replay.playerSummaries[1]).toMatchObject({ hasFinalCashout: false, cashOutCents: 8000 });
});

it('accepts only one concurrent final cashout for the same buy-in', async () => {
  const { add, guest } = await table();
  const final = () => add(guest, 'cash_out', 8_000);
  const results = await Promise.allSettled([final(), final()]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(sql.prepare("SELECT count(*) n FROM live_entries WHERE is_final = 1 AND player_id = ?").get(guest)?.n).toBe(1);
});

it('keeps a rebuy active when voiding a subsequent prior payment', async () => {
  const { gameId, event, add, guest, host } = await table();
  await add(guest, 'cash_out', 0);
  await add(guest, 'buy_in', 5_000);
  const payment = await addLiveEntry(db, {
    ...event(), playerId: guest, entryType: 'prior_payment', amountCents: 1_000, toPlayerId: host,
  });
  const saved = await voidLiveEntry(db, { ...event(), entryId: payment.entries.at(-1)!.id });
  expect(saved.players[1].status).toBe('active');
  await add(guest, 'cash_out', 5_000);
  expect((await loadLiveGame(db, gameId))?.playerSummaries[1].cashOutCents).toBe(5_000);
});

it('keeps a player who received a prior payment at the table', async () => {
  const { event, guest } = await table();
  const { players } = await addLivePlayer(db, { ...event(), name: 'Payee' });
  const payee = players.find((p) => p.name === 'Payee')!.playerId;
  await addLiveEntry(db, {
    ...event(), playerId: guest, entryType: 'prior_payment', amountCents: 1_000, toPlayerId: payee,
  });
  await expect(updateLivePlayer(db, { ...event(), playerId: payee, status: 'removed' }))
    .rejects.toMatchObject({ name: 'LiveValidationError' });
});

it('clears the host when the host leaves the table', async () => {
  const game = await createLiveGame(db, { hostName: 'Host' });
  const gameId = game.game.id;
  const host = game.game.hostPlayerId!;
  const saved = await updateLivePlayer(db, {
    gameId, actorLabel: null, clientEventId: crypto.randomUUID(), playerId: host, status: 'removed',
  });
  expect(saved.game.hostPlayerId).toBeNull();
  expect(saved.players.find((p) => p.playerId === host)).toMatchObject({ status: 'removed', isHost: false });
});
