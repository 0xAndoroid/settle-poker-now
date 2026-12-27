// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { LiveGameSnapshot } from '@/lib/types';
import { ChipBankPanel } from './ChipBankPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const at = new Date(2026, 11, 25, 20, 16).getTime();

function makeSnapshot(
  overrides: Partial<LiveGameSnapshot['bankSummary']>,
  checkpoints: LiveGameSnapshot['chipCheckpoints'] = []
): LiveGameSnapshot {
  return {
    game: {
      id: 'live1',
      status: 'active',
      hostPlayerId: 'p1',
      title: null,
      note: null,
      totalChipBankCents: overrides.totalChipBankCents ?? null,
      version: 1,
      createdAt: at,
      updatedAt: at,
      finalizedAt: null,
      finalizedGameId: null,
    },
    players: [],
    entries: [],
    chipCheckpoints: checkpoints,
    audit: [],
    playerSummaries: [],
    bankSummary: {
      totalChipBankCents: null,
      chipsInPlayCents: 0,
      expectedBankOnHandCents: null,
      latestTableCountCents: null,
      latestTableExpectedCents: null,
      latestTableDeltaCents: null,
      latestBankCountCents: null,
      latestBankExpectedCents: null,
      latestBankDeltaCents: null,
      ...overrides,
    },
  };
}

describe('ChipBankPanel', () => {
  it('explains an overdrawn table, keeps counts and the count form working, and opens the log', () => {
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    const onOpenLog = vi.fn<() => void>();
    const snap = makeSnapshot(
      {
        totalChipBankCents: 50_000,
        chipsInPlayCents: -5_040,
        expectedBankOnHandCents: 55_040,
        latestTableCountCents: 10_000,
        latestTableExpectedCents: -5_040,
        latestTableDeltaCents: 15_040,
        latestBankCountCents: 40_000,
        latestBankExpectedCents: 55_040,
        latestBankDeltaCents: -15_040,
      },
      [
        {
          id: 'c1',
          gameId: 'live1',
          checkpointType: 'verify_table_count',
          amountCents: 10_000,
          expectedCents: -5_040,
          deltaCents: 15_040,
          note: null,
          clientEventId: 'c1',
          createdAt: at,
          createdBy: null,
        },
      ]
    );
    act(() =>
      root.render(
        <ChipBankPanel snapshot={snap} onAddCheckpoint={async () => undefined} onOpenLog={onOpenLog} />
      )
    );
    const text = view.textContent ?? '';
    expect(text).toContain('$50.40 more cashed out than bought in');
    expect(text).toContain('Undo the wrong cash-out in the log, or add the missing buy-in at the table.');
    expect(text).toContain('$100');
    expect(text).toContain('$400');
    expect(text).not.toContain('expected');
    expect(text).not.toContain('−$');

    const logBtn = [...view.querySelectorAll('button')].find((b) => b.textContent === 'Open the log')!;
    act(() => logBtn.click());
    expect(onOpenLog).toHaveBeenCalledTimes(1);

    const countBtn = [...view.querySelectorAll('button')].find((b) => b.textContent === 'Count again')!;
    act(() => countBtn.click());
    expect(view.querySelector('form')).not.toBeNull();

    act(() => root.unmount());
    view.remove();
  });

  it('keeps the open count form and typed value when a cash-out makes the table overdrawn', () => {
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    const healthy = makeSnapshot({ chipsInPlayCents: 10_000 });
    const overdrawn = makeSnapshot({ chipsInPlayCents: -5_000 });

    act(() =>
      root.render(
        <ChipBankPanel
          snapshot={healthy}
          onAddCheckpoint={async () => undefined}
          onOpenLog={() => undefined}
        />
      )
    );
    const openBtn = [...view.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Count the chips')
    )!;
    act(() => openBtn.click());
    const input = view.querySelector<HTMLInputElement>('#chip-amount')!;
    act(() => {
      input.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, '123');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('123');

    act(() =>
      root.render(
        <ChipBankPanel
          snapshot={overdrawn}
          onAddCheckpoint={async () => undefined}
          onOpenLog={() => undefined}
        />
      )
    );
    expect(view.querySelector<HTMLInputElement>('#chip-amount')).toBe(input);
    expect(input.value).toBe('123');
    expect(document.activeElement).toBe(input);

    act(() => root.unmount());
    view.remove();
  });

  it('labels the button Update “All chips”, omits Counted at under the issue heading, and opens on All chips even with a saved count', () => {
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    const snap = makeSnapshot(
      {
        totalChipBankCents: 15_000,
        chipsInPlayCents: 20_000,
        expectedBankOnHandCents: -5_000,
        latestBankCountCents: 1_000,
        latestBankExpectedCents: -5_000,
        latestBankDeltaCents: 6_000,
      },
      [
        {
          id: 'c1',
          gameId: 'live1',
          checkpointType: 'verify_bank_count',
          amountCents: 1_000,
          expectedCents: -5_000,
          deltaCents: 6_000,
          note: null,
          clientEventId: 'c1',
          createdAt: at,
          createdBy: null,
        },
      ]
    );
    act(() =>
      root.render(
        <ChipBankPanel
          snapshot={snap}
          onAddCheckpoint={async () => undefined}
          onOpenLog={() => undefined}
        />
      )
    );
    const text = view.textContent ?? '';
    expect(text).toContain('$50 more in play than all chips');
    expect(text).toContain('Update “All chips” below, or check the buy-ins at the table.');
    expect(text).toContain('$200 expected');
    expect(text).toContain('Update “All chips” to check');
    expect(text).not.toContain('Count the box again');
    expect(text).not.toContain('Counted at');
    expect(text).not.toContain('−$');

    const btn = [...view.querySelectorAll('button')].find(
      (b) => b.textContent === 'Update “All chips”'
    )!;
    act(() => btn.click());
    const allChipsRadio = [...view.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === 'All chips'
    )!;
    expect(allChipsRadio.getAttribute('aria-checked')).toBe('true');

    act(() => root.unmount());
    view.remove();
  });

  it('opens Count the chips on the table on Table after saving or cancelling All chips, without carrying over cancelled text', async () => {
    const view = document.body.appendChild(document.createElement('div'));
    const root = createRoot(view);
    const onAdd = vi.fn<() => Promise<void>>(async () => undefined);
    const overTotal = makeSnapshot({
      totalChipBankCents: 15_000,
      chipsInPlayCents: 20_000,
      expectedBankOnHandCents: -5_000,
    });
    const afterSave = makeSnapshot({
      totalChipBankCents: 50_000,
      chipsInPlayCents: 20_000,
      expectedBankOnHandCents: 30_000,
    });

    act(() =>
      root.render(
        <ChipBankPanel snapshot={overTotal} onAddCheckpoint={onAdd} onOpenLog={() => undefined} />
      )
    );
    const updateBtn = [...view.querySelectorAll('button')].find(
      (b) => b.textContent === 'Update “All chips”'
    )!;
    act(() => updateBtn.click());
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const input = view.querySelector<HTMLInputElement>('#chip-amount')!;
    act(() => {
      setVal.call(input, '500');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Cancel clears the typed amount so it does not leak into another question.
    const cancelBtn = [...view.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!;
    act(() => cancelBtn.click());

    // Save the new total, then re-render with the updated snapshot.
    act(() => updateBtn.click());
    expect(view.querySelector<HTMLInputElement>('#chip-amount')!.value).toBe('');
    act(() => {
      setVal.call(view.querySelector<HTMLInputElement>('#chip-amount')!, '500');
      view.querySelector<HTMLInputElement>('#chip-amount')!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      view.querySelector('form')!.requestSubmit();
    });
    expect(onAdd).toHaveBeenCalledWith({ checkpointType: 'set_bank_total', amountCents: 50_000 });

    act(() =>
      root.render(
        <ChipBankPanel snapshot={afterSave} onAddCheckpoint={onAdd} onOpenLog={() => undefined} />
      )
    );
    const countBtn = [...view.querySelectorAll('button')].find(
      (b) => b.textContent === 'Count the chips on the table'
    )!;
    act(() => countBtn.click());
    const tableRadio = [...view.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === 'Table'
    )!;
    expect(tableRadio.getAttribute('aria-checked')).toBe('true');
    expect(view.querySelector<HTMLInputElement>('#chip-amount')!.value).toBe('');

    act(() => root.unmount());
    view.remove();
  });
});
