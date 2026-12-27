// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePersistentGame } from './usePersistentGame';

it('orders a quick undo after the original payment acknowledgement', async () => {
  const root = createRoot(document.createElement('div'));
  let toggle: ReturnType<typeof usePersistentGame>['togglePayment'];
  function Game() {
    const { state, togglePayment } = usePersistentGame('fixture', null);
    toggle = togglePayment;
    return state.game?.payments[0]?.completedAt ? 'paid' : 'open';
  }

  let release!: () => void;
  let ready!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { ready = resolve; });
  let paid = false;
  const writes: boolean[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'PATCH') {
      const { completed } = JSON.parse(String(init.body));
      if (completed) {
        ready();
        await blocked;
      }
      paid = completed;
      writes.push(paid);
    }
    return Response.json({
      game: {
        game: { id: 'fixture', updatedAt: writes.length },
        payments: [{ id: 'p', completedAt: paid ? 1 : null }],
      },
    });
  });
  try {
    await act(async () => root.render(<Game />));
    await act(async () => {
      const check = toggle('p', true);
      await started;
      const undo = toggle('p', false);
      release();
      await Promise.all([check, undo]);
    });
    expect(writes).toEqual([true, false]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
