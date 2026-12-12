import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { normalizeLiveIsolations } from '@/lib/liveProjection';
import type { IsolationRule, LiveGameSnapshot } from '@/lib/types';
import { LiveIsolationRulesPanel } from './LiveIsolationRulesPanel';

it('replaces the selected rule when both player IDs change during editing', () => {
  const view = document.createElement('div');
  const root = createRoot(view);
  const onChange = vi.fn<(rules: IsolationRule[]) => void>();
  const rules = [{ playerId: 'pending_guest', counterpartId: 'other' }];
  const render = (ids: Map<string, string>) => {
    const players = ['pending_guest', 'pending_host', 'other'].map((name, sortOrder) => ({
      gameId: 'live1', name, sortOrder, playerId: ids.get(name) ?? name,
      status: 'active' as const, isHost: name === 'pending_host', createdAt: 1, updatedAt: 1,
    }));
    act(() => root.render(
      <LiveIsolationRulesPanel
        snapshot={{ players } as LiveGameSnapshot}
        ids={ids}
        isolations={normalizeLiveIsolations(rules, ids)}
        onChange={onChange}
      />
    ));
  };
  const select = (id: string, value: string) => {
    const input = view.querySelector<HTMLSelectElement>(id)!;
    input.value = value;
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    render(new Map());
    select('#live-isolation-player', 'pending_guest');
    select('#live-isolation-counterpart', 'pending_host');
    render(new Map([['pending_guest', 'guest'], ['pending_host', 'host']]));
    expect(view.querySelector('button[type=submit]')?.textContent).toBe('update');
    act(() => { view.querySelector('form')!.requestSubmit(); });
    expect(onChange).toHaveBeenCalledWith([{ playerId: 'guest', counterpartId: 'host' }]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
