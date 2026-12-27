import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  REQUEST_TIMEOUT_MS,
  RequestTimeoutError,
  createFinalizedGame,
  fetchPersistentGame,
  setPaymentCompleted,
} from './apiClient';
import type { PersistedGameSnapshot } from './types';

const SAMPLE_SNAPSHOT: PersistedGameSnapshot = {
  game: {
    id: 'abc12345',
    pokernowGameId: 'pokernow-test',
    sourceUnit: 'cents',
    unitProvenance: 'header',
    startedAt: 0,
    endedAt: 0,
    createdAt: 0,
    updatedAt: 1,
    finalizedAt: 1,
    finalizedBy: 'Andrew',
    note: null,
  },
  players: [
    { playerId: 'a', nickname: 'A', netCents: -5000 },
    { playerId: 'b', nickname: 'B', netCents: 5000 },
  ],
  payments: [
    {
      id: 'p1',
      fromPlayerId: 'a',
      toPlayerId: 'b',
      amountCents: 5000,
      forced: false,
      position: 0,
      completedAt: 1234,
      completedBy: 'Andrew',
    },
  ],
  adjustments: [],
  isolations: [],
  aliases: [],
  paymentMethods: [],
  audit: [],
};

const okJson = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const fetchMock = vi.fn<typeof fetch>();
const realFetch = globalThis.fetch;

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

describe('apiClient', () => {
  it('sends the manual ledger unit when locking the preview', async () => {
    fetchMock.mockResolvedValueOnce(okJson({ game: SAMPLE_SNAPSHOT }));
    await createFinalizedGame({
      pokernowUrl: 'abc123',
      unitOverride: 'dollars',
      adjustments: [],
      isolations: [],
      aliases: [],
      paymentPreferences: [],
    });
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string).unitOverride).toBe('dollars');
  });

  it('setPaymentCompleted sends the actor and completion state and returns the full snapshot', async () => {
    fetchMock.mockResolvedValueOnce(okJson({ game: SAMPLE_SNAPSHOT }));

    const result = await setPaymentCompleted({
      gameId: 'abc12345',
      paymentId: 'p1',
      completed: true,
      actorLabel: 'Andrew',
    });

    expect(result).toEqual(SAMPLE_SNAPSHOT);
    const call = fetchMock.mock.calls[0]!;
    const url = String(call[0]);
    const init = call[1] as RequestInit;
    expect(url).toBe('/api/games/abc12345/payments/p1');
    expect(init.method).toBe('PATCH');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Actor-Label']).toBe('Andrew');
    expect(JSON.parse(init.body as string)).toEqual({ completed: true });
  });

  it('setPaymentCompleted throws ApiError with server message on non-2xx', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'No payment with id "ghost".' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(
      setPaymentCompleted({
        gameId: 'abc12345',
        paymentId: 'ghost',
        completed: true,
        actorLabel: null,
      })
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      message: 'No payment with id "ghost".',
    });
  });

  it('sanitizes HTML 502 error pages and plain-text errors to a plain status message', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>Cloudflare</h1></body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );
    await expect(
      setPaymentCompleted({
        gameId: 'abc12345',
        paymentId: 'p1',
        completed: true,
        actorLabel: null,
      })
    ).rejects.toMatchObject(
      new ApiError(502, 'The server returned an unexpected response (HTTP 502). Nothing was lost—try again in a moment.')
    );

    fetchMock.mockResolvedValueOnce(
      new Response('upstream went away', {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      })
    );
    await expect(fetchPersistentGame('abc12345')).rejects.toMatchObject(
      new ApiError(502, 'The server returned an unexpected response (HTTP 502). Nothing was lost—try again in a moment.')
    );
  });

  it('converts captive-portal HTML 200 responses into a plain ApiError instead of SyntaxError', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<html><body>Sign in to Wi-Fi</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    const err = await fetchPersistentGame('abc12345').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(200);
    expect((err as ApiError).message).toBe(
      'The server returned an unexpected response (HTTP 200). Nothing was lost—try again in a moment.'
    );
    expect((err as ApiError).message).not.toMatch(/<html|SyntaxError|Unexpected token/i);
  });

  it('aborts hung requests after the timeout with a plain retryable message', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const pending = fetchPersistentGame('abc12345');
    const caught = pending.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const err = await caught;
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect((err as Error).message).toContain('The server took too long to respond.');
  });
});
