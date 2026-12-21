import { describe, expect, it } from 'vitest';
import { readOptionalJsonBody } from './responses';

describe('readOptionalJsonBody', () => {
  it('treats an empty or whitespace body as an empty object', async () => {
    const empty = await readOptionalJsonBody(new Request('https://example.test', { method: 'POST' }));
    expect(empty).toEqual({ ok: true, body: {} });

    const spaces = await readOptionalJsonBody(
      new Request('https://example.test', { method: 'POST', body: '   ' })
    );
    expect(spaces).toEqual({ ok: true, body: {} });
  });

  it('rejects malformed or non-object JSON with 400', async () => {
    const malformed = await readOptionalJsonBody(
      new Request('https://example.test', { method: 'POST', body: '{bad' })
    );
    expect(malformed).toMatchObject({ ok: false, response: { status: 400 } });

    const array = await readOptionalJsonBody(
      new Request('https://example.test', { method: 'POST', body: '[]' })
    );
    expect(array).toMatchObject({ ok: false, response: { status: 400 } });
  });
});
