import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost } from './games';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function postGames(body: unknown): Promise<Response> {
  const request = new Request('https://settle.andrew.ee/api/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return onRequestPost({
    request,
    env: { DB: {} as D1Database, ASSETS: {} as Fetcher },
    params: {},
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next: async () => new Response('not found', { status: 404 }),
    data: {},
    functionPath: '/api/games',
  } as Parameters<typeof onRequestPost>[0]);
}

describe('POST /api/games upstream error handling', () => {
  it('returns 502 JSON instead of throwing 500 when PokerNow sends a header-only CSV', async () => {
    globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/hand-replayer/')) {
        return new Response(JSON.stringify({ hands: [{ cents: true }] }), { status: 200 });
      }
      return new Response(
        'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net\n',
        { status: 200, headers: { 'Content-Type': 'text/csv' } }
      );
    });

    const res = await postGames({
      pokernowUrl: 'https://www.pokernow.club/games/pgl_test1234',
      finalize: true,
    });

    expect(res.status).toBe(502);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe(
      'PokerNow sent a ledger we couldn’t read. Your local edits are still here—try again in a minute.'
    );
  });

  it('returns 502 JSON when PokerNow CSV has a malformed numeric field', async () => {
    globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/hand-replayer/')) {
        return new Response(JSON.stringify({ hands: [{ cents: true }] }), { status: 200 });
      }
      return new Response(
        [
          'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net',
          'Alex,a1,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,100,200,0,notanumber',
        ].join('\n'),
        { status: 200, headers: { 'Content-Type': 'text/csv' } }
      );
    });

    const res = await postGames({
      pokernowUrl: 'https://www.pokernow.club/games/pgl_test1234',
      finalize: true,
    });

    expect(res.status).toBe(502);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe(
      'PokerNow sent a ledger we couldn’t read. Your local edits are still here—try again in a minute.'
    );
  });

  it('does not echo raw HTML error pages returned by PokerNow', async () => {
    globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/hand-replayer/')) {
        return new Response('<html>bad</html>', { status: 502 });
      }
      return new Response(
        '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>',
        { status: 502, headers: { 'Content-Type': 'text/html' } }
      );
    });

    const res = await postGames({
      pokernowUrl: 'https://www.pokernow.club/games/pgl_test1234',
      finalize: true,
    });

    expect(res.status).toBe(502);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain('Couldn’t reach PokerNow (HTTP 502).');
    expect(json.error).not.toMatch(/<!DOCTYPE|<html|nginx/i);
  });
});
