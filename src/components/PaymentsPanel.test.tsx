// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { computePlan } from '@/lib/settle';
import { PaymentsPanel } from './PaymentsPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('keeps the row and the keyboard on a payment that moves to Paid', () => {
  const { plan, balances } = computePlan(
    Object.entries({ a: -3000, b: -1000, c: 4000 }).map(([playerId, netCents]) => ({
      playerId, nickname: playerId, netCents, buyInCents: 10_000, buyOutCents: 10_000 + netCents,
    })),
    [],
    []
  );
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const show = (paid: boolean) =>
    act(() =>
      root.render(
        <PaymentsPanel
          plan={plan}
          balances={balances}
          shared={{
            ids: ['p0', 'p1'],
            completionById: new Map([['p0', { completedAt: paid ? 1 : null, completedBy: null }]]),
            onToggle: () => undefined,
            methodsByPlayerId: new Map(),
            gameNote: null,
            currentPlayerId: null,
            pushToast: () => undefined,
          }}
        />
      )
    );
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>('[data-row]')].map((row) => row.dataset.row);

  show(false);
  expect(rows()).toEqual(['p0', 'p1']);
  const check = document.querySelector<HTMLInputElement>('[data-row="p0"] input')!;
  check.focus();

  show(true);
  expect(rows()).toEqual(['p1', 'title-paid', 'p0']);
  expect(document.querySelector('[data-row="p0"] input')).toBe(check);
  expect(document.activeElement).toBe(check);
  act(() => root.unmount());
});
