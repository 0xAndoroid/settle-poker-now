import { describe, expect, it } from 'vitest';
import { gamePath, liveGamePath, parseRoute } from './routing';

describe('parseRoute', () => {
  it('returns home for /', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home' });
  });

  it('returns home for unrelated paths', () => {
    expect(parseRoute('/about')).toEqual({ kind: 'home' });
    expect(parseRoute('/anything-else/at-all')).toEqual({ kind: 'home' });
  });

  it('extracts a 6–16 char alphanumeric game id', () => {
    expect(parseRoute('/g/abc123')).toEqual({ kind: 'game', id: 'abc123' });
    expect(parseRoute('/g/abc123def456')).toEqual({
      kind: 'game',
      id: 'abc123def456',
    });
    expect(parseRoute('/g/7k3m9p2x/')).toEqual({ kind: 'game', id: '7k3m9p2x' });
  });

  it('extracts a live game id', () => {
    expect(parseRoute('/live/7k3m9p2x')).toEqual({
      kind: 'live',
      id: '7k3m9p2x',
    });
  });

  it('marks truncated or punctuation-suffixed /g/ and /live/ URLs as invalid links', () => {
    expect(parseRoute('/g/')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/g/abc')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/g/abc12345.')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/g/foo bar')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/g/has-dashes')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/g/x')).toEqual({ kind: 'invalid', what: 'game' });
    expect(parseRoute('/live/')).toEqual({ kind: 'invalid', what: 'table' });
    expect(parseRoute('/live/short')).toEqual({ kind: 'invalid', what: 'table' });
    expect(parseRoute('/live/abc12345.')).toEqual({ kind: 'invalid', what: 'table' });
  });
});

describe('gamePath', () => {
  it('builds /g/<id>', () => {
    expect(gamePath('abc123')).toBe('/g/abc123');
  });
});

describe('liveGamePath', () => {
  it('builds /live/<id>', () => {
    expect(liveGamePath('abc123')).toBe('/live/abc123');
  });
});
