import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, REQUEST_TIMEOUT_MS, RequestTimeoutError } from './apiClient';
import {
  deleteLiveGameRemote,
  fetchLiveGameRemote,
  sendLiveOutboxRequest,
} from './liveApiClient';

const fetchMock = vi.fn<typeof fetch>();
const realFetch = globalThis.fetch;

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

describe('liveApiClient', () => {
  it('deletes a live game by id', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await deleteLiveGameRemote('abc123');

    expect(fetchMock).toHaveBeenCalledWith('/api/live-games/abc123', {
      method: 'DELETE',
      signal: expect.any(AbortSignal),
    });
  });

  it('throws ApiError with server message when delete fails', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Live game is finalized.' }), {
        status: 423,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(deleteLiveGameRemote('abc123')).rejects.toMatchObject({
      name: 'ApiError',
      status: 423,
      message: 'Live game is finalized.',
    });
  });

  it('sanitizes HTML 502 and HTML 200 responses on live API calls', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    await expect(fetchLiveGameRemote('abc123')).rejects.toMatchObject(
      new ApiError(
        502,
        'The server returned an unexpected response (HTTP 502). Nothing was lost—try again in a moment.'
      )
    );

    fetchMock.mockResolvedValueOnce(
      new Response('<html><body>Captive portal</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    await expect(fetchLiveGameRemote('abc123')).rejects.toMatchObject(
      new ApiError(
        200,
        'The server returned an unexpected response (HTTP 200). Nothing was lost—try again in a moment.'
      )
    );
  });

  it('aborts hung live outbox requests after the timeout with the outbox-safe message', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const pending = sendLiveOutboxRequest({
      gameId: 'abc123',
      clientEventId: 'evt1',
      actorLabel: null,
      request: {
        kind: 'add_entry',
        body: { playerId: 'p1', entryType: 'buy_in', amountCents: 2000 },
      },
    });
    const caught = pending.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const err = await caught;
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect((err as Error).message).toBe(
      'The server took too long to respond. Your change is saved on this device and will retry automatically—check the table before re-entering.'
    );
  });
});
