// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { LiveEntry, LiveEntryInput, LiveGameSnapshot } from '@/lib/types';
import { LivePlayersPanel, type OpenEntry } from './LivePlayersPanel';

function table() {
  const view = document.createElement('div');
  document.body.append(view);
  const root = createRoot(view);
  const save = vi.fn<(body: LiveEntryInput) => Promise<void>>(async () => undefined);
  const render = (entry: OpenEntry, entries: Partial<LiveEntry>[]) => {
    const snapshot = {
      game: { status: 'active' },
      entries,
      playerSummaries: [{ playerId: 'a', name: 'Alex', buyInCents: 0 }],
    } as LiveGameSnapshot;
    act(() =>
      root.render(
        <LivePlayersPanel
          snapshot={snapshot}
          roundToDollars
          entry={entry}
          onOpenEntry={() => undefined}
          onCloseEntry={() => undefined}
          onError={() => undefined}
          confirm={async () => false}
          onAddPlayer={async () => undefined}
          onUpdatePlayer={async () => undefined}
          onAddEntry={save}
          onVoidEntry={async () => undefined}
        />
      )
    );
  };
  return {
    view,
    render,
    save,
    close: () => {
      act(() => root.unmount());
      view.remove();
    },
  };
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('updates sorted buy-in shortcuts after corrections without overwriting the draft', () => {
  const { view, render, save, close } = table();
  const entry = { formId: 1, mode: 'buy_in', playerId: 'a' } as const;
  const amounts = () => Array.from(view.querySelectorAll('.chip'), (chip) => chip.textContent);
  const buy = { entryType: 'buy_in', amountCents: 123456, voidedAt: null } as const;
  try {
    render(entry, []);
    expect(amounts()).toEqual([]);
    render(entry, [
      buy,
      { ...buy, amountCents: 750 },
      buy,
      { entryType: 'cash_out', amountCents: 600, voidedAt: null },
      { entryType: 'prior_payment', amountCents: 800, voidedAt: null },
    ]);
    expect(amounts()).toEqual(['$7.50', '$1,234.56']);
    act(() => view.querySelectorAll<HTMLButtonElement>('.chip')[1]!.click());
    render(entry, [
      { ...buy, voidedAt: 1 },
      { ...buy, amountCents: 1250 },
    ]);
    expect(amounts()).toEqual(['$12.50']);
    expect(view.querySelector<HTMLInputElement>('[inputmode=decimal]')!.value).toBe('1,234.56');
    expect(save).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

it('Busted restores a final zero cash-out and waits for Save', async () => {
  const { view, render, save, close } = table();
  try {
    render({ formId: 1, mode: 'cash_out', playerId: 'a', finalBuyInId: 'buy' }, [
      { entryType: 'buy_in', amountCents: 2500, voidedAt: null },
    ]);
    const stops = view.querySelector<HTMLInputElement>('[type=checkbox]')!;
    act(() => stops.click());
    const chips = view.querySelectorAll<HTMLButtonElement>('.chip');
    expect(Array.from(chips, (chip) => chip.textContent)).toEqual(['Busted · $0']);
    act(() => chips[0]!.click());
    expect(stops.checked).toBe(true);
    expect(view.querySelector<HTMLInputElement>('[inputmode=decimal]')!.value).toBe('0');
    expect(save).not.toHaveBeenCalled();
    await act(async () => view.querySelector<HTMLButtonElement>('form [type=submit]')!.click());
    expect(save).toHaveBeenCalledExactlyOnceWith({
      playerId: 'a',
      entryType: 'cash_out',
      amountCents: 0,
      isFinal: true,
      finalBuyInId: 'buy',
    });
  } finally {
    close();
  }
});
