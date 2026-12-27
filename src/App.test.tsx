// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState(null, '', '/');
});

describe('App invalid link routing', () => {
  it('renders Not found instead of StartPage for truncated or punctuation-suffixed /g/ and /live/ URLs', async () => {
    window.history.replaceState(null, '', '/g/abc12345.');
    await act(async () => {
      root.render(<App />);
    });
    expect(container.textContent).toContain('Not found');
    expect(container.textContent).toContain(
      'That game link looks incomplete or invalid. Check the link or ask for a new one.'
    );

    act(() => root.unmount());
    root = createRoot(container);
    window.history.replaceState(null, '', '/live/short');
    await act(async () => {
      root.render(<App />);
    });
    expect(container.textContent).toContain('Not found');
    expect(container.textContent).toContain(
      'That table link looks incomplete or invalid. Check the link or ask for a new one.'
    );
  });
});
