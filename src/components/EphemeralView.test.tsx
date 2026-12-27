// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EphemeralView } from './EphemeralView';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState(null, '', '/');
});

describe('EphemeralView corrupted hash handling', () => {
  it('shows a clear error card for a corrupted hash link instead of silently resetting', async () => {
    window.history.replaceState(null, '', '/#invalid!!!');

    await act(async () => {
      root.render(
        <EphemeralView
          registerReset={() => undefined}
          onResultChange={() => undefined}
          onShared={() => undefined}
          pushToast={() => undefined}
        />
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Link couldn’t be loaded');
    expect(alert?.textContent).toContain(
      'That shared link was incomplete and couldn’t be loaded. Paste the PokerNow link or ask for the link again.'
    );
    expect(window.location.hash).toBe('#invalid!!!');

    const startBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Go to the start page'
    )!;
    await act(async () => {
      startBtn.click();
    });

    expect(window.location.hash).toBe('');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Settle the night in the fewest payments');
  });
});
