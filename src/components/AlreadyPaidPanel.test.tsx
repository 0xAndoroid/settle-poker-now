// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AlreadyPaidPanel } from './AlreadyPaidPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('moves the keyboard into the form and back, and marks the field that is wrong', async () => {
  const view = document.body.appendChild(document.createElement('div'));
  const root = createRoot(view);
  const onAdd = vi.fn<() => void>();
  act(() =>
    root.render(
      <AlreadyPaidPanel
        players={[{ playerId: 'a', nickname: 'Alex' }, { playerId: 'b', nickname: 'Bea' }]}
        payments={[]}
        onAdd={onAdd}
      />
    )
  );
  const button = (name: string) =>
    [...view.querySelectorAll('button')].find((item) => item.textContent === name)!;
  const field = (id: string) => view.querySelector<HTMLSelectElement>(`#${id}`)!;
  const submit = () => act(async () => view.querySelector('form')!.requestSubmit());

  act(() => button('Add').click());
  expect(document.activeElement).toBe(field('paid-from'));

  await submit();
  expect(field('paid-from').getAttribute('aria-invalid')).toBe('true');
  expect(field('paid-to').getAttribute('aria-invalid')).toBe('false');
  expect(view.querySelector('#paid-from-error')?.textContent).toBe('Choose who paid.');
  expect(onAdd).not.toHaveBeenCalled();

  act(() => button('Cancel').click());
  await act(async () => undefined);
  expect(document.activeElement).toBe(button('Add'));
  act(() => root.unmount());
});
