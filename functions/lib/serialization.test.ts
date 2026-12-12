import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  addAdjustment, addAlias, clearIsolation, createGame, createGameFinalized, finalizeGame,
  loadGame, removeAdjustment, removeAlias, setIsolation, setPaymentCompleted, unfinalizeGame,
} from './db';
import { addBustedPaidHost, addLiveEntry, addLivePlayer, createLiveGame, deleteLiveGame, finalizeLiveGame, loadLiveGame,
  setLiveLedgerBalancing, voidLiveEntry } from './live-db';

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
const ledger: Parameters<typeof createGame>[1] = {
  pokernowGameId: 'fixture', sourceUnit: 'cents', unitProvenance: 'header',
  startedAt: 1, endedAt: 2, rows: [row('a', -10_000), row('b', 10_000)],
};
const alias = { playerId: 'x', aliasToPlayerId: 'a' };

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

it('keeps the source winnings after removing an alias from a corrected or rounded plan', async () => {
  for (const [a, x, b, total] of [[200, 9800, -5000, 5000], [2, 120, -122, 100]]) {
    const input = {
      ...ledger, rows: [row('a', a), row('x', x), row('b', b)], roundToDollars: true,
      adjustments: [], isolations: [], aliases: [], actorLabel: null,
    };
    const folded = await createGameFinalized(db, { ...input, aliases: [alias] });
    expect(folded.payments).toMatchObject([{ fromPlayerId: 'b', toPlayerId: 'a', amountCents: total }]);
    const args = { gameId: folded.game.id, actorLabel: null };
    await unfinalizeGame(db, args);
    const unfolded = await removeAlias(db, { ...args, playerId: 'x' });
    const fresh = await createGameFinalized(db, input);
    expect(unfolded.players).toEqual(expect.arrayContaining(fresh.players));
    expect(unfolded.payments).toMatchObject(fresh.payments.map(({ fromPlayerId, toPlayerId, amountCents }) =>
      ({ fromPlayerId, toPlayerId, amountCents })
    ));
  }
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

it('keeps the consolidated payment when the opposite alias loses a race and retries', async () => {
  const { game } = await createGame(db, cycleLedger);
  const args = { gameId: game.id, actorLabel: 'fixture' };
  const reverse = { ...args, playerId: 'a', aliasToPlayerId: 'x' };
  const race = beforeWrite(async () => {
    const merged = await addAlias(db, { ...args, ...alias });
    await setPaymentCompleted(db, { ...args, paymentId: merged.payments[0].id, completed: true });
  });
  await expect(addAlias(race, reverse)).rejects.toMatchObject({ name: 'ConflictError' });
  const paid = await loadGame(db, game.id);
  expect(paid?.aliases).toMatchObject([alias]);
  expect(paid?.payments).toMatchObject([{ amountCents: 10_000, completedBy: 'fixture' }]);
  await expect(addAlias(db, reverse)).rejects.toThrow(/cycle/i);
  expect(await loadGame(db, game.id)).toEqual(paid);
});

it('rejects a cyclic import even when the confirmation matches its empty plan', async () => {
  await expect(createGameFinalized(db, {
    ...cycleLedger, aliases: [alias], isolations: cycleRules, adjustments: [],
    confirmedPayments: [], actorLabel: null,
  })).rejects.toThrow(/cycle/i);
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
});

it('rejects whichever edit closes a private rule cycle, including a retry after a conflict', async () => {
  const { game } = await createGame(db, cycleLedger);
  const args = { gameId: game.id, actorLabel: 'fixture' };
  await setIsolation(db, { ...args, ...cycleRules[0] });
  const racing = beforeWrite(() => addAlias(db, { ...args, ...alias }));
  await expect(setIsolation(racing, { ...args, ...cycleRules[1] }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  const merged = await loadGame(db, game.id);
  const paid = await setPaymentCompleted(db, { ...args, paymentId: merged!.payments[0].id, completed: true });
  await expect(setIsolation(db, { ...args, ...cycleRules[1] })).rejects.toThrow(/cycle/i);
  expect(await loadGame(db, game.id)).toEqual(paid);

  await removeAlias(db, { ...args, playerId: 'x' });
  const chain = await setIsolation(db, { ...args, ...cycleRules[1] });
  await expect(addAlias(db, { ...args, ...alias })).rejects.toThrow(/cycle/i);
  expect(await loadGame(db, game.id)).toEqual(chain);
});

it('refuses to lock a legacy cycle and credits paid legs when its rules are cleared', async () => {
  const { game } = await createGame(db, {
    ...ledger, rows: [row('a', 6000), row('b', -1000), row('c', -5000), row('d', 1000), row('e', -1000)],
  });
  const args = { gameId: game.id, actorLabel: 'fixture' };
  sql.prepare('DELETE FROM payments WHERE game_id = ?').run(game.id);
  sql.prepare("INSERT INTO isolation_rules VALUES (?, 'a', 'b', 1), (?, 'b', 'a', 2)").run(game.id, game.id);
  sql.prepare(`INSERT INTO payments
    (id, game_id, from_player_id, to_player_id, amount_cents, position, completed_at, completed_by, created_at)
    VALUES ('paid', ?, 'c', 'd', 1000, 0, 2, 'd', 1)`).run(game.id);
  const old = await loadGame(db, game.id);
  await expect(finalizeGame(db, args)).rejects.toThrow(/incomplete/i);
  expect(await loadGame(db, game.id)).toEqual(old);
  const repaired = await clearIsolation(db, { ...args, playerId: 'a' });
  expect(repaired.players).toEqual(old!.players);
  expect(repaired.payments).toEqual(expect.arrayContaining([
    old!.payments[0],
    expect.objectContaining({ fromPlayerId: 'b', toPlayerId: 'a', amountCents: 1000, completedAt: null }),
    expect.objectContaining({ fromPlayerId: 'c', toPlayerId: 'a', amountCents: 4000, completedAt: null }),
    expect.objectContaining({ fromPlayerId: 'e', toPlayerId: 'a', amountCents: 1000, completedAt: null }),
  ]));
  expect(repaired.payments).toHaveLength(4);
  const cleared = await clearIsolation(db, { ...args, playerId: 'b' });
  expect(cleared.payments).toContainEqual(old!.payments[0]);
  expect(cleared.payments.filter((p) => p.fromPlayerId === 'c' && p.completedAt === null))
    .toMatchObject([{ toPlayerId: 'a', amountCents: 4000 }]);
  expect((await finalizeGame(db, args)).game.finalizedAt).not.toBeNull();
});

it('keeps a consolidated credit through a full alias clear without paying the recipient twice', async () => {
  const { game } = await createGame(db, cycleLedger);
  const args = { gameId: game.id, actorLabel: 'fixture' };
  const merged = await addAlias(db, { ...args, ...alias });
  const paid = await setPaymentCompleted(db, { ...args, paymentId: merged.payments[0].id, completed: true });
  sql.prepare("INSERT INTO player_aliases VALUES (?, 'a', 'x', 1, NULL)").run(game.id);
  await removeAlias(db, { ...args, playerId: 'a' });
  const cleared = await removeAlias(db, { ...args, playerId: 'x' });
  expect(cleared.payments).toMatchObject([
    paid!.payments[0],
    { fromPlayerId: 'x', toPlayerId: 'a', amountCents: 4000, completedAt: null },
  ]);
  expect((await finalizeGame(db, args)).game.finalizedAt).not.toBeNull();
});

it('reroutes a retained credit when only its zero-net alias changes target', async () => {
  const { game } = await createGame(db, {
    ...ledger, rows: [row('a', 0), row('x', -10_000), row('b', 10_000), row('c', 0)],
  });
  const args = { gameId: game.id, actorLabel: 'fixture' };
  const merged = await addAlias(db, { ...args, ...alias });
  const paid = await setPaymentCompleted(db, { ...args, paymentId: merged.payments[0].id, completed: true });
  sql.prepare("INSERT INTO player_aliases VALUES (?, 'a', 'x', 1, NULL)").run(game.id);
  await removeAlias(db, { ...args, playerId: 'x' });
  const shifted = await addAlias(db, { ...args, playerId: 'a', aliasToPlayerId: 'c' });
  expect(shifted.payments).toMatchObject([
    paid!.payments[0],
    { fromPlayerId: 'x', toPlayerId: 'c', amountCents: 10_000, completedAt: null },
  ]);
  expect((await finalizeGame(db, args)).game.finalizedAt).not.toBeNull();
});

it('stores raw edits without reopening paid routes when the canonical inputs are unchanged', async () => {
  const isolation = { playerId: 'd', counterpartId: 'a' };
  const game = await createGameFinalized(db, {
    ...ledger, rows: [row('x', -4_000), row('a', -6_000), row('b', 10_000), row('c', 0), row('d', 0)],
    aliases: [alias], isolations: [isolation], actorLabel: null,
    adjustments: [{ fromPlayerId: 'x', toPlayerId: 'a', amountCents: 1_000 }],
    paymentPreferences: [{ playerId: 'x', rail: 'venmo' }, { playerId: 'b', rail: 'zelle' }],
  });
  const args = { gameId: game.game.id, actorLabel: null };
  await unfinalizeGame(db, args);
  for (const payment of game.payments) {
    await setPaymentCompleted(db, { ...args, paymentId: payment.id, completed: true });
  }
  const paid = await loadGame(db, args.gameId);
  expect(paid?.payments).toHaveLength(2);
  expect(paid?.payments.every((payment) => payment.completedAt !== null)).toBe(true);
  await addAlias(db, { ...args, ...alias });
  await setIsolation(db, { ...args, ...isolation });
  await clearIsolation(db, { ...args, playerId: 'b' });
  await removeAlias(db, { ...args, playerId: 'b' });
  const replay = await removeAdjustment(db, { ...args, adjustmentId: 'missing' });
  expect(replay.payments).toEqual(paid?.payments);
  const removed = await removeAdjustment(db, { ...args, adjustmentId: game.adjustments[0].id });
  expect(removed.adjustments).toHaveLength(0);
  expect(removed.payments).toEqual(paid?.payments);
  const redirected = await setIsolation(db, { ...args, playerId: 'd', counterpartId: 'x' });
  expect(redirected.isolations).toMatchObject([{ playerId: 'd', counterpartId: 'x' }]);
  expect(redirected.audit).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'remove_adjustment', payload: { adjustmentId: game.adjustments[0].id } }),
    expect.objectContaining({ action: 'set_isolation', payload: { playerId: 'd', counterpartId: 'x' } }),
  ]));
  expect(redirected.payments).toEqual(paid?.payments);
});

it('rebuilds the plan when a rule or merged roster really changes', async () => {
  const game = await createGame(db, {
    ...ledger, rows: [...ledger.rows, row('c', 0), row('x', 0)],
  });
  const args = { gameId: game.game.id, actorLabel: null };
  const isolated = await setIsolation(db, { ...args, playerId: 'a', counterpartId: 'c' });
  expect(isolated.payments).toMatchObject([
    { fromPlayerId: 'a', toPlayerId: 'c', forced: true },
    { fromPlayerId: 'c', toPlayerId: 'b' },
  ]);
  const merged = await addAlias(db, { ...args, playerId: 'c', aliasToPlayerId: 'b' });
  expect(merged.payments).toMatchObject([{ fromPlayerId: 'a', toPlayerId: 'b', forced: true }]);
});

it('reserves an unchanged payment before a colliding alias, whether open or paid', async () => {
  for (const payer of ['b', 'c']) {
    const rows = Object.entries({ a: -300, b: -300, c: -300, d: 200, e: 500, f: 200 })
      .map(([id, net]) => ({ ...row(id, net * 100), buyInCents: 40_000, buyOutCents: 40_000 + net * 100 }));
    const game = await createGame(db, { ...ledger, rows });
    const args = { gameId: game.game.id, actorLabel: 'fixture' };
    const candidates = game.payments.filter((p) => p.toPlayerId === 'f');
    expect(candidates.map((p) => [p.fromPlayerId, p.amountCents])).toEqual([['b', 10_000], ['c', 10_000]]);
    const paymentId = candidates.find((p) => p.fromPlayerId === payer)!.id;
    const before = await setPaymentCompleted(db, { ...args, paymentId, completed: true });
    const exact = before!.payments.find((p) => p.id === candidates[1].id)!;
    const result = await addAlias(db, { ...args, playerId: 'b', aliasToPlayerId: 'c' });
    expect(result.payments.find((p) => p.id === exact.id)).toMatchObject({
      fromPlayerId: 'c', toPlayerId: 'f', amountCents: 10_000,
      completedAt: exact.completedAt, completedBy: exact.completedBy,
    });
    const other = result.payments.filter((p) => p.id !== exact.id);
    expect(other).toHaveLength(3);
    expect(other.every((p) => !game.payments.some((old) => old.id === p.id) && p.completedAt === null)).toBe(true);
  }
});

it('keeps the paid direct transfer whether a matching proxy leg came first or last', async () => {
  for (const direct of ['z', 'a']) {
    const game = await createGameFinalized(db, {
      ...ledger, rows: [row('c', -10_000), row(direct, -10_000), row('b', 20_000), row('x', 0)],
      actorLabel: null, adjustments: [], aliases: [], isolations: [],
      paymentPreferences: [
        { playerId: 'c', rail: 'venmo' }, { playerId: 'b', rail: 'zelle' }, { playerId: direct, rail: 'zelle' },
      ],
    });
    const args = { gameId: game.game.id, actorLabel: 'fixture' };
    await unfinalizeGame(db, args);
    const incoming = game.payments.filter((p) => p.toPlayerId === 'b');
    expect(incoming.map((p) => p.fromPlayerId)).toEqual(direct === 'z' ? ['x', 'z'] : ['a', 'x']);
    const paymentId = incoming.find((p) => p.fromPlayerId === direct)!.id;
    await setPaymentCompleted(db, { ...args, paymentId, completed: true });
    const after = await addAlias(db, { ...args, playerId: 'x', aliasToPlayerId: direct });
    expect(after.payments.filter((p) => p.completedAt !== null)).toMatchObject([
      { id: paymentId, fromPlayerId: direct, toPlayerId: 'b', amountCents: 10_000, completedBy: 'fixture' },
    ]);
  }
});

it('carries a canonical-only payment once and starts a changed amount unpaid', async () => {
  const game = await createGame(db, { ...ledger, rows: [row('x', -10_000), row('a', 0), row('b', 10_000)] });
  const args = { gameId: game.game.id, actorLabel: 'fixture' };
  const paymentId = game.payments[0].id;
  await setPaymentCompleted(db, { ...args, paymentId, completed: true });
  const merged = await addAlias(db, { ...args, ...alias });
  expect(merged.payments).toMatchObject([
    { id: paymentId, fromPlayerId: 'a', toPlayerId: 'b', amountCents: 10_000, completedAt: expect.any(Number) },
  ]);
  const changed = await addAdjustment(db, { ...args, fromPlayerId: 'a', toPlayerId: 'b', amountCents: 2000 });
  expect(changed.payments).toMatchObject([{ amountCents: 8000, completedAt: null, completedBy: null }]);
  expect(changed.payments[0].id).not.toBe(paymentId);
});

it('does not publish a stale plan or lose the matching completion during a rebuild', async () => {
  const game = await createGame(db, ledger);
  const args = { gameId: game.game.id, actorLabel: null };
  const paymentId = game.payments[0].id;
  const [edit, completion] = await Promise.allSettled([
    setIsolation(db, { ...args, playerId: 'a', counterpartId: 'b' }),
    setPaymentCompleted(db, { ...args, paymentId, completed: true }),
  ]);
  expect(completion.status).toBe('fulfilled');
  expect(edit).toMatchObject({ status: 'rejected', reason: { name: 'ConflictError' } });
  const saved = await loadGame(db, args.gameId);
  expect(saved?.payments).toMatchObject([{ id: paymentId, completedAt: expect.any(Number) }]);
});

it('keeps the locked plan and the accepted adjustments in the same revision', async () => {
  const game = await createGame(db, ledger);
  const args = { gameId: game.game.id, actorLabel: null };
  const add = (amountCents: number) =>
    addAdjustment(db, { ...args, fromPlayerId: 'a', toPlayerId: 'b', amountCents });
  const results = await Promise.allSettled([add(2_000), add(3_000)]);
  await finalizeGame(db, args);
  const locked = await loadGame(db, args.gameId);
  await expect(add(500)).rejects.toMatchObject({ name: 'LockedError' });
  const accepted = [2_000, 3_000].filter((_, i) => results[i].status === 'fulfilled');
  expect(accepted.length).toBeGreaterThan(0);
  expect(locked?.adjustments.map((a) => a.amountCents)).toEqual(accepted);
  expect(locked?.payments[0].amountCents).toBe(10_000 - accepted.reduce((a, b) => a + b, 0));
});

it('does not lock or audit a plan if an intervening credit changed it', async () => {
  const game = await createGame(db, ledger);
  const args = { gameId: game.game.id, actorLabel: null };
  const racing = beforeWrite(() => addAdjustment(db, {
    ...args, fromPlayerId: 'a', toPlayerId: 'b', amountCents: 2_000,
  }));
  await expect(finalizeGame(racing, args)).rejects.toMatchObject({ name: 'ConflictError' });
  const saved = await loadGame(db, args.gameId);
  expect(saved?.payments[0].amountCents).toBe(8_000);
  expect(saved?.game.finalizedAt).toBeNull();
  expect(saved?.audit.some((e) => e.action === 'finalize')).toBe(false);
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

it('acknowledges both legs of a concurrent bust replay without accepting a second final', async () => {
  const { guest, event } = await table();
  const args = { ...event(), playerId: guest, amountCents: 10_000 };
  const concurrent = beforeWrite(() => addBustedPaidHost(db, args));
  const saved = await addBustedPaidHost(concurrent, args);
  expect(saved.entries.filter((e) => e.clientEventId.startsWith(args.clientEventId)))
    .toMatchObject([
      { clientEventId: `${args.clientEventId}:cashout`, amountCents: 0 },
      { clientEventId: `${args.clientEventId}:payment`, amountCents: 10_000 },
    ]);
  await expect(addBustedPaidHost(db, { ...args, ...event() }))
    .rejects.toMatchObject({ name: 'LiveValidationError' });
});

it('requires a new confirmation after a balancing edit', async () => {
  const { event, add, guest } = await table();
  const preview = await add(guest, 'cash_out', 2_000);
  await setLiveLedgerBalancing(db, { ...event(), ledgerBalancing: { method: 'player', playerId: guest } });
  await expect(finalizeLiveGame(db, { ...event(), expectedVersion: preview.game.version }))
    .rejects.toMatchObject({ name: 'ConflictError' });
  expect(sql.prepare('SELECT id FROM games').all()).toHaveLength(0);
});

it('does not apply an old final or bust to a rebuy, but acknowledges the accepted event', async () => {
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
  const bust = { ...event(), playerId: guest, amountCents: 5000, finalBuyInId };
  await expect(addBustedPaidHost(db, bust)).rejects.toMatchObject({ name: 'LiveValidationError' });
  const replay = await addLiveEntry(db, accepted);
  expect(replay.entries).toEqual(rebuy.entries);
  expect(replay.playerSummaries[1]).toMatchObject({ hasFinalCashout: false, cashOutCents: 8000 });
  const current = { ...bust, finalBuyInId: rebuy.entries.at(-1)!.id };
  const saved = await addBustedPaidHost(db, current);
  expect(saved.playerSummaries[1].hasFinalCashout).toBe(true);
  const next = await add(guest, 'buy_in', 2000);
  expect((await addBustedPaidHost(db, current)).entries).toEqual(next.entries);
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
