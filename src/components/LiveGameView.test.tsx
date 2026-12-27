// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as liveApi from '@/lib/liveApiClient';
import * as storage from '@/lib/liveStorage';
import { deriveLiveBankSummary, deriveLivePlayerSummaries } from '@/lib/liveProjection';
import type { LiveEntry, LiveGameSnapshot, LivePlayer } from '@/lib/types';
import { LiveGameView } from './LiveGameView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = 1_700_000_000_000;

function makeSnapshot(overrides: {
  status?: LiveGameSnapshot['game']['status'];
  finalizedGameId?: string | null;
  players?: LivePlayer[];
  entries?: LiveEntry[];
} = {}): LiveGameSnapshot {
  const players: LivePlayer[] = overrides.players ?? [
    {
      gameId: 'live123',
      playerId: 'p1',
      name: 'Alex',
      isHost: true,
      status: 'active',
      sortOrder: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      gameId: 'live123',
      playerId: 'p2',
      name: 'Bea',
      isHost: false,
      status: 'active',
      sortOrder: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
  const entries = overrides.entries ?? [];
  const game: LiveGameSnapshot['game'] = {
    id: 'live123',
    status: overrides.status ?? 'active',
    hostPlayerId: 'p1',
    title: null,
    note: null,
    totalChipBankCents: null,
    version: 2,
    createdAt: NOW,
    updatedAt: NOW,
    finalizedAt: overrides.status === 'finalized' ? NOW : null,
    finalizedGameId: overrides.finalizedGameId ?? null,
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

function stubMatchMedia() {
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      media: '',
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }))
  );
}

function stubMemoryStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  stubMemoryStorage();
  stubMatchMedia();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('counts only players still at the table in the title, hero and tab', async () => {
  const [alex, bea] = makeSnapshot().players;
  const snap = makeSnapshot({
    players: [alex!, bea!, { ...bea!, playerId: 'p3', name: 'Cal', status: 'removed', sortOrder: 2 }],
  });
  vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
  vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
  vi.spyOn(storage, 'listLiveOutboxItems').mockResolvedValue([]);
  vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(snap);
  vi.mocked(window.matchMedia).mockImplementation((query) =>
    ({ matches: query !== '(min-width: 1000px)', addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);

  await act(async () => {
    root.render(
      <LiveGameView
        gameId="live123"
        onFinished={() => undefined}
        pushToast={() => undefined}
        confirm={async () => false}
      />
    );
  });

  expect(document.title).toMatch(/^Live · 2 players · /);
  expect(container.textContent).toContain('2 players, Alex hosts');
  expect(container.querySelector('#tab-table')?.textContent).toBe('Table2');
});

describe('LiveGameView failure visibility', () => {
  it('keeps unsaved and failed local outbox changes visible above See who pays whom when finalized', async () => {
    const finalizedSnap = makeSnapshot({ status: 'finalized', finalizedGameId: 'fin12345' });
    const rows: storage.LiveOutboxItem[] = [
      {
        clientEventId: 'addSam',
        gameId: 'live123',
        request: { kind: 'add_player', body: { name: 'Sam' } },
        createdAt: NOW,
        attempts: 1,
        status: 'failed',
        lastError: 'Live game is finalized.',
      },
      {
        clientEventId: 'buySam',
        gameId: 'live123',
        request: {
          kind: 'add_entry',
          body: { playerId: 'pending_addSam', entryType: 'buy_in', amountCents: 4_000 },
        },
        createdAt: NOW + 1,
        attempts: 0,
        status: 'pending',
        lastError: null,
      },
    ];

    vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
    vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
    vi.spyOn(storage, 'listLiveOutboxItems').mockImplementation(async () => rows.map((r) => ({ ...r })));
    vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(finalizedSnap);

    await act(async () => {
      root.render(
        <LiveGameView
          gameId="live123"
          onFinished={() => undefined}
          pushToast={() => undefined}
          confirm={async () => false}
        />
      );
    });

    const text = container.textContent ?? '';
    expect(text).toContain(
      'This game was finished before 2 changes from this device were saved. Review what was not included before opening the final payments.'
    );
    expect(text).toContain('Sam joined');
    expect(text).toContain('Sam bought in for $40');
    expect(text).not.toContain('pending_addSam');

    const failedHeading = container.querySelector('#failed-heading')!;
    const seePayments = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'See who pays whom'
    )!;
    expect(
      Boolean(failedHeading.compareDocumentPosition(seePayments) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
  });

  it('shows blocked newer changes in LiveHero badge and FailedChangesPanel on first-attempt 423', async () => {
    const activeSnap = makeSnapshot();
    const rows: storage.LiveOutboxItem[] = [
      {
        clientEventId: 'first1',
        gameId: 'live123',
        request: {
          kind: 'add_entry',
          body: { playerId: 'p1', entryType: 'buy_in', amountCents: 5_000 },
        },
        createdAt: NOW,
        attempts: 1,
        status: 'failed',
        lastError: 'Live game is locked.',
      },
      {
        clientEventId: 'second2',
        gameId: 'live123',
        request: {
          kind: 'add_entry',
          body: { playerId: 'p2', entryType: 'buy_in', amountCents: 2_500 },
        },
        createdAt: NOW + 1,
        attempts: 0,
        status: 'pending',
        lastError: null,
      },
    ];

    vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
    vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
    vi.spyOn(storage, 'listLiveOutboxItems').mockImplementation(async () => rows.map((r) => ({ ...r })));
    vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(activeSnap);

    await act(async () => {
      root.render(
        <LiveGameView
          gameId="live123"
          onFinished={() => undefined}
          pushToast={() => undefined}
          confirm={async () => false}
        />
      );
    });

    const badge = container.querySelector('[role="status"]');
    expect(badge?.textContent).toBe('Not saved: 1 change failed, 1 waiting');
    expect(badge?.getAttribute('data-tone')).toBe('red');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Not saved: 1 change failed and 1 newer change is waiting behind it. Retry or discard the failed change to resume syncing.'
    );
  });

  it('surfaces storage error toast when Make host or Record full loss hits IndexedDB failure', async () => {
    const activeSnap = makeSnapshot({
      players: [
        {
          gameId: 'live123',
          playerId: 'p1',
          name: 'Alex',
          isHost: true,
          status: 'active',
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          gameId: 'live123',
          playerId: 'p2',
          name: 'Bea',
          isHost: false,
          status: 'busted',
          sortOrder: 1,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      entries: [
        {
          id: 'e0',
          gameId: 'live123',
          playerId: 'p1',
          entryType: 'buy_in',
          amountCents: 5_000,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: false,
          note: null,
          clientEventId: 'e0',
          createdAt: NOW - 1,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
        {
          id: 'e1',
          gameId: 'live123',
          playerId: 'p2',
          entryType: 'buy_in',
          amountCents: 5_000,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: false,
          note: null,
          clientEventId: 'e1',
          createdAt: NOW,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
        {
          id: 'e2',
          gameId: 'live123',
          playerId: 'p2',
          entryType: 'cash_out',
          amountCents: 0,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: true,
          note: null,
          clientEventId: 'e2',
          createdAt: NOW + 1,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
      ],
    });
    const toasts: Array<{ message: string; variant?: string }> = [];
    vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
    vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
    vi.spyOn(storage, 'listLiveOutboxItems').mockResolvedValue([]);
    vi.spyOn(storage, 'putLiveOutboxItem').mockRejectedValue(new storage.LiveStorageError());
    vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(activeSnap);

    await act(async () => {
      root.render(
        <LiveGameView
          gameId="live123"
          onFinished={() => undefined}
          pushToast={(message, variant) => toasts.push({ message, variant })}
          confirm={async () => true}
        />
      );
    });

    const recordBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Record $50')
    )!;
    await act(async () => {
      recordBtn.click();
    });

    expect(toasts).toContainEqual({
      message: storage.STORAGE_UNAVAILABLE_MESSAGE,
      variant: 'error',
    });
    expect(container.textContent).toContain(storage.STORAGE_UNAVAILABLE_MESSAGE);
  });

  it('persists Settles only with rules and Whole dollars toggle across remount with device-only note', async () => {
    const activeSnap = makeSnapshot({
      entries: [
        {
          id: 'b1',
          gameId: 'live123',
          playerId: 'p1',
          entryType: 'buy_in',
          amountCents: 5_000,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: false,
          note: null,
          clientEventId: 'b1',
          createdAt: NOW,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
        {
          id: 'c1',
          gameId: 'live123',
          playerId: 'p1',
          entryType: 'cash_out',
          amountCents: 6_050,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: true,
          note: null,
          clientEventId: 'c1',
          createdAt: NOW + 1,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
        {
          id: 'b2',
          gameId: 'live123',
          playerId: 'p2',
          entryType: 'buy_in',
          amountCents: 5_000,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: false,
          note: null,
          clientEventId: 'b2',
          createdAt: NOW + 2,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
        {
          id: 'c2',
          gameId: 'live123',
          playerId: 'p2',
          entryType: 'cash_out',
          amountCents: 3_950,
          toPlayerId: null,
          paymentMethod: null,
          isFinal: true,
          note: null,
          clientEventId: 'c2',
          createdAt: NOW + 3,
          createdBy: null,
          voidedAt: null,
          voidedBy: null,
          voidReason: null,
        },
      ],
    });
    vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
    vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
    vi.spyOn(storage, 'listLiveOutboxItems').mockResolvedValue([]);
    vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(activeSnap);

    const renderView = () =>
      act(async () => {
        root.render(
          <LiveGameView
            gameId="live123"
            onFinished={() => undefined}
            pushToast={() => undefined}
            confirm={async () => false}
          />
        );
      });

    await renderView();

    const rulesSection = container.querySelector('#live-rules')!;
    expect(rulesSection.textContent).toContain(
      'Saved on this device only. These rules apply when you finish the game from here.'
    );

    const playerSelect = container.querySelector<HTMLSelectElement>('#live-rule-player')!;
    const counterpartSelect = container.querySelector<HTMLSelectElement>('#live-rule-counterpart')!;
    await act(async () => {
      playerSelect.value = 'p2';
      playerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      counterpartSelect.value = 'p1';
      counterpartSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      rulesSection.querySelector('form')!.requestSubmit();
    });
    expect(rulesSection.textContent).toContain('Bea settles only with Alex');

    const roundingSwitch = container.querySelector<HTMLInputElement>('input.switch')!;
    expect(roundingSwitch.checked).toBe(true);
    await act(async () => {
      roundingSwitch.click();
    });
    expect(roundingSwitch.checked).toBe(false);

    // Unmount and remount to simulate tab reload.
    act(() => root.unmount());
    root = createRoot(container);
    await renderView();

    expect(container.querySelector('#live-rules')?.textContent).toContain(
      'Bea settles only with Alex'
    );
    expect(container.querySelector<HTMLInputElement>('input.switch')?.checked).toBe(false);
  });

  it('navigates home and reports table deleted even if local IndexedDB cleanup fails after server delete', async () => {
    const activeSnap = makeSnapshot();
    const toasts: Array<{ message: string; variant?: string }> = [];
    window.history.replaceState(null, '', '/live/live123');
    vi.spyOn(storage, 'getCachedLiveSnapshot').mockResolvedValue(null);
    vi.spyOn(storage, 'putCachedLiveSnapshot').mockResolvedValue(undefined);
    vi.spyOn(storage, 'listLiveOutboxItems').mockResolvedValue([]);
    vi.spyOn(storage, 'clearLiveGameLocalState').mockRejectedValue(new storage.LiveStorageError());
    vi.spyOn(liveApi, 'fetchLiveGameRemote').mockResolvedValue(activeSnap);
    vi.spyOn(liveApi, 'deleteLiveGameRemote').mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <LiveGameView
          gameId="live123"
          onFinished={() => undefined}
          pushToast={(message, variant) => toasts.push({ message, variant })}
          confirm={async () => true}
        />
      );
    });

    const deleteBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Delete table'
    )!;
    await act(async () => {
      deleteBtn.click();
    });

    expect(window.location.pathname).toBe('/');
    expect(toasts).toContainEqual({
      message: 'Table deleted. Local cached data on this device could not be cleared.',
      variant: 'error',
    });
    expect(toasts.some((t) => t.message.includes('not deleted'))).toBe(false);
  });
});
