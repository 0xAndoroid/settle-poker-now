// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import type { LiveGameSnapshot } from '@/lib/types';
import { LiveActivityPanel } from './LiveActivityPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('tells an undone entry in one line, with both times', () => {
  const at = new Date(2026, 0, 1, 19, 24).getTime();
  const snapshot = {
    entries: [{ id: 'e1', playerId: 'a', entryType: 'buy_in', amountCents: 4000, createdAt: at,
      voidedAt: at + 7 * 60_000 }],
    chipCheckpoints: [],
    audit: [{ id: 'x1', action: 'void_entry', payload: { entryId: 'e1', playerId: 'a' },
      createdAt: at + 7 * 60_000 }],
  } as unknown as LiveGameSnapshot;
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <LiveActivityPanel
        snapshot={snapshot}
        playerName={() => 'Alex'}
        outboxItems={[]}
        onVoidEntry={async () => undefined}
        open={open}
        onOpenChange={setOpen}
      />
    );
  }
  const view = document.createElement('div');
  const root = createRoot(view);
  act(() => root.render(<Host />));
  act(() => view.querySelector('button')!.click());
  expect(Array.from(view.querySelectorAll('li'), (row) => row.textContent)).toEqual([
    'Alex bought in for $407:24 PM, undone 7:31 PM',
  ]);
  act(() => root.unmount());
});
