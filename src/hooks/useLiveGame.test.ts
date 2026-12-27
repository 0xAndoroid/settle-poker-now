// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useLiveGame } from './useLiveGame';
import { projectPending, useLiveOutbox } from './useLiveOutbox';
import { REQUEST_TIMEOUT_MS } from '@/lib/apiClient';
import * as storage from '@/lib/liveStorage';
import { deriveLiveBankSummary, deriveLivePlayerSummaries } from '@/lib/liveProjection';
import {
  STORAGE_UNAVAILABLE_MESSAGE,
  resolvedIds,
  resolveOutboxRequest,
  type LiveOutboxItem,
} from '@/lib/liveStorage';
import { countBlockedPending, describeLiveSync } from '@/lib/liveSync';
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

  it('applies a buy-in, cashout and undo in dependency order when timestamps tie', () => {
    const buy = outboxItem('z', 5000);
    const cashout: LiveOutboxItem = {
      ...outboxItem('m', 0),
      request: { kind: 'add_entry', body: {
        playerId: 'kevin', entryType: 'cash_out', amountCents: 0, isFinal: true, finalBuyInId: 'pending_z',
      } },
    };
    const undo: LiveOutboxItem = {
      ...outboxItem('a', 0),
      request: { kind: 'void_entry', entryId: 'pending_m', body: {} },
    };
    const projected = projectPending(snapshot([]), [undo, cashout, buy]);
    expect(projected.entries).toMatchObject([
      { entryType: 'buy_in' },
      { entryType: 'cash_out', isFinal: true, voidedAt: now },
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

  it('recomputes a player status when a queued undo voids a final cashout or a rebuy', () => {
    const final = (id: string, amountCents: number): LiveEntry =>
      ({ ...entry(id, 'kevin', amountCents), entryType: 'cash_out', isFinal: true });
    const undo = (entryId: string): LiveOutboxItem =>
      ({ ...outboxItem(`undo_${entryId}`, 0), request: { kind: 'void_entry', entryId, body: {} } });
    const busted = snapshot([entry('buy', 'kevin', 5_000), final('bust', 0)]);
    busted.players[0]!.status = 'busted';
    expect(projectPending(busted, [undo('bust')]).players[0]?.status).toBe('active');
    const rebought = snapshot([entry('buy', 'kevin', 5_000), final('out', 4_000), entry('rebuy', 'kevin', 1_000)]);
    expect(projectPending(rebought, [undo('rebuy')]).players[0]?.status).toBe('cashed_out');
  });

  it('clears the host when a queued change demotes them', () => {
    const demote: LiveOutboxItem = {
      ...outboxItem('demote', 0),
      request: { kind: 'patch_player', playerId: 'kevin', body: { isHost: false } },
    };
    const projected = projectPending(snapshot([]), [demote]);
    expect(projected.game.hostPlayerId).toBeNull();
    expect(projected.players[0]?.isHost).toBe(false);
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

});

it('allows a bank count after an offline bank total is queued', async () => {
  const root = createRoot(document.createElement('div'));
  const rows: LiveOutboxItem[] = [];
  let live!: ReturnType<typeof useLiveGame>;
  function Game() {
    live = useLiveGame('live1');
    return null;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ game: snapshot([]) })));
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.spyOn(storage, 'listLiveOutboxItems').mockImplementation(async () => [...rows]);
  vi.spyOn(storage, 'putLiveOutboxItem').mockImplementation(async (item) => { rows.push(item); });
  try {
    await act(async () => root.render(createElement(Game)));
    await act(async () => live.addChipCheckpoint({ checkpointType: 'set_bank_total', amountCents: 50_000 }));
    expect(live.state.game?.bankSummary.totalChipBankCents).toBe(50_000);
    await act(async () => live.addChipCheckpoint({ checkpointType: 'verify_bank_count', amountCents: 50_000 }));
    expect(rows.map((row) => row.request.kind)).toEqual(['chip_checkpoint', 'chip_checkpoint']);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('stops polling after the live table is not found', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ error: 'No live game with id "live1".' }, { status: 404 })
  );
  const root = createRoot(document.createElement('div'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  const listSpy = vi.spyOn(storage, 'listLiveOutboxItems').mockResolvedValue([]);
  function Game() {
    useLiveGame('live1');
    return null;
  }
  try {
    await act(async () => root.render(createElement(Game)));
    const listCallsAfterLoad = listSpy.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listSpy).toHaveBeenCalledTimes(listCallsAfterLoad);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe('useLiveOutbox bounded retries and backoff', () => {
  function setupOutboxHarness(initialRows: LiveOutboxItem[], onError?: (msg: string) => void) {
    const rows = initialRows.map((r) => ({ ...r }));
    const root = createRoot(document.createElement('div'));
    let outbox!: ReturnType<typeof useLiveOutbox>;
    const original = snapshot([]);
    function Host() {
      outbox = useLiveOutbox('live1', {
        snapshot: original,
        actorLabel: null,
        onSnapshot: () => undefined,
        onError,
      });
      return null;
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(storage, 'listLiveOutboxItems').mockImplementation(async () => rows.map((r) => ({ ...r })));
    vi.spyOn(storage, 'putLiveOutboxItem').mockImplementation(async (item) => {
      rows.push({ ...item });
    });
    vi.spyOn(storage, 'updateLiveOutboxItem').mockImplementation(async (id, patch) => {
      const idx = rows.findIndex((r) => r.clientEventId === id);
      if (idx !== -1) rows[idx] = { ...rows[idx]!, ...patch };
    });
    vi.spyOn(storage, 'deleteLiveOutboxItemsByIds').mockImplementation(async (ids) => {
      const set = new Set(ids);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (set.has(rows[i]!.clientEventId)) rows.splice(i, 1);
      }
    });
    return {
      rows,
      render: () => act(async () => root.render(createElement(Host))),
      getOutbox: () => outbox,
      cleanup: () => {
        act(() => root.unmount());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      },
    };
  }

  it('enforces backoff, pauses exhausted items as failed, deduplicates background toasts, and supports retry/discard', async () => {
    const errors: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Temporary outage' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const harness = setupOutboxHarness([
      {
        ...outboxItem('evt1', 5_000),
        attempts: 0,
        status: 'pending',
        lastError: null,
        nextRetryAt: null,
      },
    ], (msg) => errors.push(msg));
    try {
      await harness.render();
      // Initial effect flushed attempt 1 and set backoff; immediate background poll skips due to backoff.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(harness.rows[0]?.status).toBe('error');
      expect(harness.rows[0]?.nextRetryAt).toBeGreaterThan(Date.now() - 100);
      expect(errors).toEqual(['Temporary outage']);

      await act(async () => {
        await harness.getOutbox().flush({ background: true });
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Simulate remaining background retries after backoff elapses up to MAX_OUTBOX_ATTEMPTS.
      for (let i = 1; i < storage.MAX_OUTBOX_ATTEMPTS; i++) {
        harness.rows[0]!.nextRetryAt = Date.now() - 1;
        await act(async () => {
          await harness.getOutbox().flush({ background: true });
        });
      }
      expect(fetchMock).toHaveBeenCalledTimes(storage.MAX_OUTBOX_ATTEMPTS);
      expect(harness.rows[0]?.status).toBe('failed');
      expect(harness.getOutbox().failedItems).toHaveLength(1);
      // Identical error on background poll retries did not re-fire the toast.
      expect(errors).toEqual(['Temporary outage']);

      // Further background flushes do not auto-retry failed items.
      await act(async () => {
        await harness.getOutbox().flush({ background: true });
      });
      expect(fetchMock).toHaveBeenCalledTimes(storage.MAX_OUTBOX_ATTEMPTS);

      // Explicit retry resets attempts and sends again.
      fetchMock.mockResolvedValueOnce(Response.json({ game: snapshot([entry('evt1', 'kevin', 5_000)]) }));
      await act(async () => {
        await harness.getOutbox().retryItem('evt1');
      });
      expect(harness.rows[0]?.status).toBe('synced');
      expect(harness.getOutbox().failedItems).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  it('moves terminal 423 lock conflicts directly to failed and discards dependent items', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Live game is finalized.' }), {
        status: 423,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const buy: LiveOutboxItem = {
      ...outboxItem('buy1', 5_000),
      attempts: 0,
      status: 'pending',
      lastError: null,
    };
    const undo: LiveOutboxItem = {
      ...outboxItem('undo1', 0),
      request: { kind: 'void_entry', entryId: 'pending_buy1', body: {} },
      attempts: 0,
      status: 'pending',
      lastError: null,
    };
    const harness = setupOutboxHarness([buy, undo]);
    try {
      await harness.render();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(harness.rows[0]?.status).toBe('failed');
      expect(harness.rows[1]?.status).toBe('pending');

      await act(async () => {
        await harness.getOutbox().discardItem('buy1');
      });
      expect(harness.rows).toHaveLength(0);
      expect(harness.getOutbox().failedItems).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  it('preserves FIFO order by pausing later items while an earlier item is in backoff or failed', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Temporary outage' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const first: LiveOutboxItem = {
      ...outboxItem('first', 5_000),
      createdAt: now,
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const second: LiveOutboxItem = {
      ...outboxItem('second', 2_000),
      createdAt: now + 1,
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([first, second]);
    try {
      await harness.render();
      // First item failed and entered backoff; second item must not be sent out of order.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(harness.rows[0]?.status).toBe('error');
      expect(harness.rows[1]?.status).toBe('pending');

      await act(async () => {
        await harness.getOutbox().flush({ background: true });
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(harness.rows[1]?.status).toBe('pending');

      // Exhaust first item into failed state; second item still must not jump ahead.
      for (let i = 1; i < storage.MAX_OUTBOX_ATTEMPTS; i++) {
        harness.rows[0]!.nextRetryAt = Date.now() - 1;
        await act(async () => {
          await harness.getOutbox().flush({ background: true });
        });
      }
      expect(harness.rows[0]?.status).toBe('failed');
      expect(harness.rows[1]?.status).toBe('pending');
      expect(fetchMock).toHaveBeenCalledTimes(storage.MAX_OUTBOX_ATTEMPTS);

      await act(async () => {
        await harness.getOutbox().flush({ background: true });
      });
      expect(fetchMock).toHaveBeenCalledTimes(storage.MAX_OUTBOX_ATTEMPTS);
      expect(harness.rows[1]?.status).toBe('pending');
    } finally {
      harness.cleanup();
    }
  });

  it('promotes pre-existing exhausted error rows to failed so they surface with retry/discard controls', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const legacy: LiveOutboxItem = {
      ...outboxItem('legacy1', 5_000),
      attempts: storage.MAX_OUTBOX_ATTEMPTS,
      status: 'error',
      lastError: 'Old failure',
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([legacy]);
    try {
      await harness.render();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(harness.rows[0]?.status).toBe('failed');
      expect(harness.getOutbox().failedItems).toHaveLength(1);
      expect(harness.getOutbox().failedItems[0]?.clientEventId).toBe('legacy1');
    } finally {
      harness.cleanup();
    }
  });

  it('does not surface an in-flight syncing item on its final attempt as failed', async () => {
    let finish!: (response: Response) => void;
    const inflight = new Promise<Response>((resolve) => { finish = resolve; });
    const fetchMock = vi.fn<typeof fetch>().mockReturnValueOnce(inflight);
    vi.stubGlobal('fetch', fetchMock);
    const item: LiveOutboxItem = {
      ...outboxItem('finalAttempt', 5_000),
      attempts: storage.MAX_OUTBOX_ATTEMPTS - 1,
      status: 'error',
      lastError: 'Temporary outage',
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([item]);
    try {
      await harness.render();
      expect(harness.rows[0]?.status).toBe('syncing');
      expect(harness.rows[0]?.attempts).toBe(storage.MAX_OUTBOX_ATTEMPTS);
      expect(harness.getOutbox().failedItems).toHaveLength(0);

      await act(async () => {
        finish(Response.json({ game: snapshot([entry('finalAttempt', 'kevin', 5_000)]) }));
        await inflight;
      });
      expect(harness.rows[0]?.status).toBe('synced');
      expect(harness.getOutbox().failedItems).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  it('surfaces rejected add_player and dependent add_entry in failedItems and notifies onError', async () => {
    const errors: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Someone at the table has that name already.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const addPlayer: LiveOutboxItem = {
      clientEventId: 'add1',
      gameId: 'live1',
      request: { kind: 'add_player', body: { name: 'Sam' } },
      createdAt: now,
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const buyIn: LiveOutboxItem = {
      clientEventId: 'buy1',
      gameId: 'live1',
      request: {
        kind: 'add_entry',
        body: { playerId: 'pending_add1', entryType: 'buy_in', amountCents: 5_000 },
      },
      createdAt: now + 1,
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([addPlayer, buyIn], (msg) => errors.push(msg));
    try {
      await harness.render();
      expect(harness.rows[0]?.status).toBe('rejected');
      expect(harness.rows[1]?.status).toBe('rejected');
      expect(harness.getOutbox().failedItems.map((item) => item.clientEventId)).toEqual([
        'add1',
        'buy1',
      ]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('1 dependent change');
      expect(harness.rows[1]?.lastError).toContain('Depends on a change that was not saved');
    } finally {
      harness.cleanup();
    }
  });

  it('reports blocked queue in describeLiveSync on first-attempt terminal 423 followed by newer change', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Live game is finalized.' }), {
        status: 423,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const first: LiveOutboxItem = {
      ...outboxItem('first423', 5_000),
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([first]);
    try {
      await harness.render();
      expect(harness.rows[0]?.status).toBe('failed');
      expect(harness.rows[0]?.attempts).toBe(1);
      await act(async () => {
        await harness.getOutbox().queue({
          kind: 'add_entry',
          body: { playerId: 'kevin', entryType: 'buy_in', amountCents: 2_000 },
        });
      });
      const outbox = harness.getOutbox();
      expect(countBlockedPending(outbox.items)).toBe(1);
      expect(
        describeLiveSync({
          syncState: outbox.syncState,
          pendingCount: outbox.pendingCount,
          outboxItems: outbox.items,
          stateError: null,
          storageError: outbox.storageError,
        })
      ).toEqual({
        label: 'Not saved: 1 change failed, 1 waiting',
        tone: 'red',
      });
    } finally {
      harness.cleanup();
    }
  });

  it('aborts hung outbox and poll requests on timeout and releases flushingRef and abortRef', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending: LiveOutboxItem = {
      ...outboxItem('stalled1', 5_000),
      attempts: 0,
      status: 'pending',
      lastError: null,
      nextRetryAt: null,
    };
    const harness = setupOutboxHarness([pending], (msg) => errors.push(msg));
    try {
      await harness.render();
      expect(harness.rows[0]?.status).toBe('syncing');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      });
      expect(harness.rows[0]?.status).toBe('error');
      expect(harness.rows[0]?.lastError).toContain('The server took too long to respond.');
      expect(errors[0]).toContain('Your change is saved on this device');

      // flushingRef must be released so an explicit retry immediately fires a new fetch.
      fetchMock.mockResolvedValueOnce(
        Response.json({ game: snapshot([entry('stalled1', 'kevin', 5_000)]) })
      );
      await act(async () => {
        await harness.getOutbox().retryItem('stalled1');
      });
      expect(harness.rows[0]?.status).toBe('synced');
    } finally {
      vi.useRealTimers();
      harness.cleanup();
    }
  });

  it('surfaces a clear error via onError when IndexedDB rejects with QuotaExceededError', async () => {
    const errors: string[] = [];
    const root = createRoot(document.createElement('div'));
    let live!: ReturnType<typeof useLiveGame>;
    function Host() {
      live = useLiveGame('live1', { onError: (msg) => errors.push(msg) });
      return null;
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ game: snapshot([]) })));
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req: Partial<IDBOpenDBRequest> = {};
        queueMicrotask(() => {
          Object.defineProperty(req, 'error', {
            value: new DOMException('Quota exceeded', 'QuotaExceededError'),
          });
          req.onerror?.call(req as IDBOpenDBRequest, new Event('error'));
        });
        return req as IDBOpenDBRequest;
      },
    });
    try {
      await act(async () => root.render(createElement(Host)));
      let caught: unknown;
      await act(async () => {
        try {
          await live.voidEntry('e1', 'undo');
        } catch (err) {
          caught = err;
        }
      });
      expect(caught).toBeInstanceOf(storage.LiveStorageError);
      expect(errors).toContain(STORAGE_UNAVAILABLE_MESSAGE);
      expect(live.storageError).toBe(STORAGE_UNAVAILABLE_MESSAGE);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
