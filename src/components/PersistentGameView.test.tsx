// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apiClient';
import type { PersistedGameSnapshot } from '@/lib/types';
import { PersistentGameView } from './PersistentGameView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SNAPSHOT: PersistedGameSnapshot = {
  game: {
    id: 'abc12345',
    pokernowGameId: 'pokernow-1',
    sourceUnit: 'cents',
    unitProvenance: 'header',
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_003_600_000,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_003_600_000,
    finalizedAt: 1_700_003_600_000,
    finalizedBy: 'Alex',
    note: null,
  },
  players: [
    { playerId: 'p1', nickname: 'Alex', netCents: 5_000 },
    { playerId: 'p2', nickname: 'Bea', netCents: -5_000 },
  ],
  payments: [
    {
      id: 'pay1',
      fromPlayerId: 'p2',
      toPlayerId: 'p1',
      amountCents: 5_000,
      forced: false,
      position: 0,
      completedAt: null,
      completedBy: null,
    },
  ],
  adjustments: [],
  isolations: [],
  aliases: [],
  paymentMethods: [],
  audit: [],
};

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
const origShowModal = HTMLDialogElement.prototype.showModal;
const origClose = HTMLDialogElement.prototype.close;

beforeEach(() => {
  stubMemoryStorage();
  window.localStorage.setItem(
    'spn-identity:abc12345',
    JSON.stringify({ playerId: 'p1', nickname: 'Alex' })
  );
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
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  HTMLDialogElement.prototype.showModal = origShowModal;
  HTMLDialogElement.prototype.close = origClose;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('PersistentGameView PaymentDetailsSheet failure handling', () => {
  it('keeps the sheet open with inline error and typed Venmo/Zelle handles preserved on failure', async () => {
    const toasts: Array<{ message: string; variant?: string }> = [];
    vi.spyOn(api, 'fetchPersistentGame').mockResolvedValue(SNAPSHOT);
    const saveSpy = vi
      .spyOn(api, 'setPaymentMethodsRemote')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        ...SNAPSHOT,
        game: { ...SNAPSHOT.game, updatedAt: SNAPSHOT.game.updatedAt + 1 },
        paymentMethods: [
          {
            playerId: 'p1',
            venmoUsername: 'alex-poker',
            zelleHandle: 'alex@example.com',
            updatedAt: SNAPSHOT.game.updatedAt + 1,
            updatedBy: 'Alex',
          },
        ],
      });

    await act(async () => {
      root.render(
        <PersistentGameView
          gameId="abc12345"
          initialGame={SNAPSHOT}
          pushToast={(message, variant) => toasts.push({ message, variant })}
          confirm={async () => false}
        />
      );
    });

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('How friends pay you')
    )!;
    await act(async () => {
      openBtn.click();
    });

    const venmoInput = container.querySelector<HTMLInputElement>('#pay-me-venmo')!;
    const zelleInput = container.querySelector<HTMLInputElement>('#pay-me-zelle')!;
    await act(async () => {
      setInput(venmoInput, '@alex-poker');
      setInput(zelleInput, 'alex@example.com');
    });

    const dialog = container.querySelector('dialog')!;
    await act(async () => {
      dialog.querySelector('form')!.requestSubmit();
    });

    // Sheet stays open with inline error and user draft intact.
    expect(dialog.getAttribute('data-open')).toBe('true');
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
      'Not saved. Check your connection and try again—your Venmo and Zelle details are still in the form.'
    );
    expect(container.querySelector<HTMLInputElement>('#pay-me-venmo')?.value).toBe('@alex-poker');
    expect(container.querySelector<HTMLInputElement>('#pay-me-zelle')?.value).toBe(
      'alex@example.com'
    );

    // Retry succeeds and closes the sheet cleanly.
    await act(async () => {
      dialog.querySelector('form')!.requestSubmit();
    });
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(toasts).toContainEqual({ message: 'Saved', variant: undefined });
    expect(container.querySelector('dialog[data-open="true"]')).toBeNull();
  });
});
