import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLedgerCsv } from './ledger-fetch';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

describe('fetchLedgerCsv', () => {
  it('aborts hung upstream requests and returns 504', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });
    globalThis.fetch = fetchMock;

    const pending = fetchLedgerCsv('slowgame');
    await vi.advanceTimersByTimeAsync(12_000);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(504);
    expect(result.csv).toBe('');
  });
});
