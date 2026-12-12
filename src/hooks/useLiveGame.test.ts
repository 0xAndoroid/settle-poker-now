import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useLiveGame } from './useLiveGame';
import { projectPending, useLiveOutbox } from './useLiveOutbox';
import * as storage from '@/lib/liveStorage';
import { deriveLiveBankSummary, deriveLivePlayerSummaries } from '@/lib/liveProjection';
import { resolvedIds, resolveOutboxRequest, type LiveOutboxItem } from '@/lib/liveStorage';
import type { LiveEntry, LiveGameSnapshot } from '@/lib/types';

const now = 1_700_000_000_000;

function entry(id: string, playerId: string, amountCents: number): LiveEntry {
  return {
    id,
    gameId: 'live1',
    playerId,
    entryType: 'buy_in',
    amountCents,
    toPlayerId: null,
    paymentMethod: null,
    isFinal: false,
    note: null,
    clientEventId: id,
    createdAt: now,
    createdBy: null,
    voidedAt: null,
    voidedBy: null,
    voidReason: null,
  };
}

function snapshot(entries: LiveEntry[]): LiveGameSnapshot {
  const players: LiveGameSnapshot['players'] = [
    {
      gameId: 'live1',
      playerId: 'kevin',
      name: 'Kevin',
      isHost: true,
      status: 'active',
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];
  const game: LiveGameSnapshot['game'] = {
    id: 'live1',
    status: 'active',
    hostPlayerId: 'kevin',
    title: null,
    note: null,
    totalChipBankCents: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    finalizedAt: null,
    finalizedGameId: null,
  };
  return {
    game,
    players,
    entries,
    chipCheckpoints: [],
    audit: [],
    playerSummaries: deriveLivePlayerSummaries(players, entries),
    bankSummary: deriveLiveBankSummary(game, entries, []),
  };
}

function outboxItem(clientEventId: string, amountCents: number): LiveOutboxItem {
  return {
    clientEventId,
    gameId: 'live1',
    request: {
      kind: 'add_entry',
      body: { playerId: 'kevin', entryType: 'buy_in', amountCents },
    },
    createdAt: now,
    attempts: 1,
    status: 'error',
    lastError: 'network',
  };
}

it('keeps a buy-in confirmed by another tab when an older poll finishes', async () => {
  const view = document.createElement('div');
  const root = createRoot(view);
  let refresh!: () => Promise<void>;
  function Game() {
    const live = useLiveGame('live1');
    refresh = live.refresh;
    return live.state.game?.playerSummaries[0]?.buyInCents;
  }

  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { finish = resolve; });
  const channel = { onmessage: null as ((event: MessageEvent) => void) | null, close() {} };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('BroadcastChannel', function () { return channel; });
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ game: snapshot([]) }))
    .mockReturnValueOnce(delayed));
  try {
    await act(async () => root.render(createElement(Game)));
    expect(view.textContent).toBe('0');
    const poll = refresh();
    const latest = snapshot([entry('buy', 'kevin', 5_000)]);
    latest.game.version = 2;
    act(() => channel.onmessage!(new MessageEvent('message', {
      data: { type: 'snapshot', gameId: 'live1', snapshot: latest },
    })));
    expect(view.textContent).toBe('5000');
    await act(async () => {
      finish(Response.json({ game: snapshot([]) }));
      await poll;
    });
    expect(view.textContent).toBe('5000');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('queues an offline final against a buy-in saved before React rerenders', async () => {
  const root = createRoot(document.createElement('div'));
  const rows: LiveOutboxItem[] = [];
  const original = snapshot([entry('original', 'kevin', 10_000)]);
  let queue!: ReturnType<typeof useLiveOutbox>['queue'];
  function Game() {
    queue = useLiveOutbox('live1', { snapshot: original, actorLabel: null, onSnapshot: () => undefined }).queue;
    return null;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.spyOn(storage, 'listLiveOutboxItems').mockImplementation(async () => [...rows]);
  vi.spyOn(storage, 'putLiveOutboxItem').mockImplementation(async (item) => { rows.push(item); });
  try {
    await act(async () => root.render(createElement(Game)));
    await act(async () => {
      const enqueue = queue;
      await enqueue({ kind: 'add_entry', body: { playerId: 'kevin', entryType: 'buy_in', amountCents: 5000 } });
      await enqueue({
        kind: 'add_entry',
        body: { playerId: 'kevin', entryType: 'cash_out', isFinal: true, amountCents: 8000 },
      });
    });
    expect(rows[1]?.request).toMatchObject({ body: { finalBuyInId: `pending_${rows[0]!.clientEventId}` } });
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe('projectPending', () => {
  it('binds a queued final to its own buy-in across acknowledgement, rejection and rebuy', () => {
    const buy = outboxItem('buy', 10_000);
    const final = outboxItem('final', 8_000);
    final.request = {
      kind: 'add_entry',
      body: {
        playerId: 'kevin', entryType: 'cash_out', amountCents: 8_000, isFinal: true,
        finalBuyInId: 'pending_buy',
      },
    };
    expect(resolveOutboxRequest(final.request, resolvedIds([buy])).state).toBe('pending');
    const saved = { ...entry('real', 'kevin', 10_000), clientEventId: 'buy' };
    const ids = resolvedIds([buy], snapshot([saved]));
    expect(resolveOutboxRequest(final.request, ids)).toMatchObject({
      state: 'ready', request: { body: { finalBuyInId: 'real' } },
    });
    expect(projectPending(snapshot([saved]), [final]).playerSummaries[0]?.hasFinalCashout).toBe(true);
    const after = projectPending(snapshot([saved, entry('rebuy', 'kevin', 5_000)]), [final]);
    expect(after.playerSummaries[0]).toMatchObject({ hasFinalCashout: false, cashOutCents: 0 });
    buy.status = 'rejected';
    expect(resolveOutboxRequest(final.request, resolvedIds([buy])).state).toBe('rejected');
  });

  it('applies a buy-in, bust and payment undo in dependency order when timestamps tie', () => {
    const buy = outboxItem('z', 5000);
    const bust: LiveOutboxItem = {
      ...outboxItem('m', 5000),
      request: { kind: 'busted_paid_host', body: {
        playerId: 'kevin', toPlayerId: 'host', amountCents: 5000, finalBuyInId: 'pending_z',
      } },
    };
    const undo: LiveOutboxItem = {
      ...outboxItem('a', 0),
      request: { kind: 'void_entry', entryId: 'pending_m:payment', body: {} },
    };
    const table = snapshot([]);
    table.game.hostPlayerId = 'host';
    table.players[0]!.isHost = false;
    table.players.push({ ...table.players[0]!, playerId: 'host', name: 'Host', isHost: true, sortOrder: 1 });
    const projected = projectPending(table, [undo, bust, buy]);
    expect(projected.entries).toMatchObject([
      { entryType: 'buy_in' },
      { entryType: 'cash_out', isFinal: true },
      { entryType: 'prior_payment', voidedAt: now },
    ]);
  });

  it('distinguishes an unresolved undo from a rejected or acknowledged final', () => {
    const final = outboxItem('final', 5_000);
    final.request = {
      kind: 'add_entry', body: { playerId: 'kevin', entryType: 'cash_out', amountCents: 5_000, isFinal: true },
    };
    const undo = { kind: 'void_entry' as const, entryId: 'pending_final', body: {} };
    expect(resolveOutboxRequest(undo, resolvedIds([final])).state).toBe('pending');
    final.status = 'rejected';
    expect(resolveOutboxRequest(undo, resolvedIds([final])).state).toBe('rejected');
    const compound: LiveOutboxItem = {
      ...final, request: { kind: 'busted_paid_host', body: { playerId: 'kevin', amountCents: 5_000 } },
    };
    expect(resolveOutboxRequest({ ...undo, entryId: 'pending_final:payment' }, resolvedIds([compound])).state)
      .toBe('rejected');
    final.status = 'synced';
    final.resolvedId = 'saved';
    expect(resolveOutboxRequest(undo, resolvedIds([final]))).toMatchObject({
      state: 'ready', request: { entryId: 'saved' },
    });
  });

  it('recovers a queued buy-in from a player acknowledgement missing in local storage', () => {
    const snap = snapshot([]);
    snap.audit.push({
      id: 'a', action: 'add_player', actorLabel: null, clientEventId: 'add',
      payload: { playerId: 'kevin' }, createdAt: now,
    });
    const buy = outboxItem('buy', 10_000);
    buy.request = {
      kind: 'add_entry', body: { playerId: 'pending_add', entryType: 'buy_in', amountCents: 10_000 },
    };
    const projected = projectPending(snap, [buy]);
    expect(projected.playerSummaries).toMatchObject([{ playerId: 'kevin', buyInCents: 10_000 }]);
  });

  it('applies a queued void to the permanent id after a buy-in syncs', () => {
    const saved = { ...entry('real', 'kevin', 2_000), clientEventId: 'buy' };
    const buy: LiveOutboxItem = {
      ...outboxItem('buy', 2_000),
      status: 'synced',
      resolvedId: saved.id,
    };
    const undo: LiveOutboxItem = {
      ...outboxItem('undo', 0),
      request: { kind: 'void_entry', entryId: 'pending_buy', body: {} },
    };
    const projected = projectPending(snapshot([saved]), [buy, undo]);
    expect(projected.playerSummaries[0]?.buyInCents).toBe(0);
  });

  it('does not include rejected buy-ins in the projected ledger', () => {
    const projected = projectPending(snapshot([]), [
      { ...outboxItem('invalid', 2_000), status: 'rejected' },
      outboxItem('retry', 1_000),
    ]);
    expect(projected.playerSummaries[0]?.buyInCents).toBe(1_000);
  });

  it('projects a queued method and does not replay an acknowledged older choice', () => {
    const snap = snapshot([]);
    const item: LiveOutboxItem = {
      ...outboxItem('method1', 0),
      request: { kind: 'set_ledger_balancing', body: { ledgerBalancing: { method: 'cashout' } } },
    };
    expect(projectPending(snap, [item]).game.ledgerBalancing).toEqual({ method: 'cashout' });
    snap.game.ledgerBalancing = { method: 'player', playerId: 'kevin' };
    snap.audit = [{ id: 'audit1', action: 'set_ledger_balancing', actorLabel: null,
      clientEventId: 'method1', payload: { method: 'cashout' }, createdAt: now }];
    expect(projectPending(snap, [item]).game.ledgerBalancing).toEqual({ method: 'player', playerId: 'kevin' });
  });

  it('replays pending entries the server has not seen', () => {
    const projected = projectPending(snapshot([]), [outboxItem('evt1', 5_000)]);
    const kevin = projected.playerSummaries.find((s) => s.playerId === 'kevin');
    expect(kevin?.buyInCents).toBe(5_000);
  });

  it('does not double-count a pending entry the server already applied', () => {
    // The POST reached the server but the response was lost; a poll snapshot
    // already contains the entry (same clientEventId) while the outbox item
    // still awaits its retry.
    const projected = projectPending(snapshot([entry('evt1', 'kevin', 5_000)]), [
      outboxItem('evt1', 5_000),
    ]);
    const kevin = projected.playerSummaries.find((s) => s.playerId === 'kevin');
    expect(kevin?.buyInCents).toBe(5_000);
    expect(projected.entries).toHaveLength(1);
  });

  it('does not replay a busted_paid_host op the server persisted under suffixed ids', () => {
    // The server splits busted_paid_host into two entries with
    // `<clientEventId>:cashout` / `<clientEventId>:payment` event ids.
    const cashout = {
      ...entry('evt2:cashout', 'kevin', 0),
      entryType: 'cash_out' as const,
      isFinal: true,
      clientEventId: 'evt2:cashout',
    };
    const payment = {
      ...entry('evt2:payment', 'kevin', 5_000),
      entryType: 'prior_payment' as const,
      toPlayerId: 'kevin2',
      clientEventId: 'evt2:payment',
    };
    const item: LiveOutboxItem = {
      clientEventId: 'evt2',
      gameId: 'live1',
      request: {
        kind: 'busted_paid_host',
        body: { playerId: 'kevin', amountCents: 5_000, toPlayerId: 'kevin2' },
      },
      createdAt: now,
      attempts: 1,
      status: 'error',
      lastError: 'network',
    };

    const projected = projectPending(snapshot([cashout, payment]), [item]);
    expect(projected.entries).toHaveLength(2);
    const kevin = projected.playerSummaries.find((s) => s.playerId === 'kevin');
    expect(kevin?.priorPaymentCents).toBe(5_000);
  });
});
