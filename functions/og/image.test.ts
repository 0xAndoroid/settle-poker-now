import { expect, it, vi } from 'vitest';
import type { DbGameSnapshot } from '../lib/db';

const initWasm = vi.hoisted(() => vi.fn<(module: unknown) => Promise<void>>());
vi.mock('@resvg/resvg-wasm', () => ({
  initWasm,
  Resvg: class {
    render() {
      return { asPng: () => new Uint8Array([137, 80, 78, 71]) };
    }
  },
}));
vi.mock('../../node_modules/@resvg/resvg-wasm/index_bg.wasm', () => ({ default: {} }));
vi.mock('../lib/db', () => ({
  loadGame: async () =>
    ({
      game: { id: 'abc123', updatedAt: 1 },
      players: [], payments: [], aliases: [], isolations: [], adjustments: [],
    }) as unknown as DbGameSnapshot,
}));

const { onRequestGet } = await import('./[id].png');

it('retries resvg initialization after a failed cold start', async () => {
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => undefined } });
  initWasm.mockRejectedValueOnce(new Error('compile failed')).mockResolvedValue(undefined);
  const render = () =>
    onRequestGet({
      params: { id: 'abc123' },
      env: { DB: {}, ASSETS: { fetch: async () => new Response(new Uint8Array([0])) } },
      request: new Request('https://settle.example/og/abc123.png'),
      waitUntil: () => undefined,
    } as unknown as Parameters<typeof onRequestGet>[0]);
  try {
    expect((await render()).status).toBe(500);
    expect((await render()).status).toBe(200);
    expect(initWasm).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
