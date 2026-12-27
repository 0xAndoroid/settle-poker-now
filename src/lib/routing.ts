import { flushSync } from 'react-dom';

export type Route =
  | { kind: 'home' }
  | { kind: 'game'; id: string }
  | { kind: 'live'; id: string }
  | { kind: 'invalid'; what: 'game' | 'table' };

const GAME_PATH = /^\/g\/([0-9a-z]{6,16})\/?$/i;
const LIVE_PATH = /^\/live\/([0-9a-z]{6,16})\/?$/i;
const GAME_PREFIX = /^\/g(?:\/.*)?$/i;
const LIVE_PREFIX = /^\/live(?:\/.*)?$/i;

export function parseRoute(pathname: string): Route {
  const gameMatch = pathname.match(GAME_PATH);
  if (gameMatch) return { kind: 'game', id: gameMatch[1]! };
  const liveMatch = pathname.match(LIVE_PATH);
  if (liveMatch) return { kind: 'live', id: liveMatch[1]! };
  if (GAME_PREFIX.test(pathname)) return { kind: 'invalid', what: 'game' };
  if (LIVE_PREFIX.test(pathname)) return { kind: 'invalid', what: 'table' };
  return { kind: 'home' };
}

export function gamePath(id: string): string {
  return `/g/${id}`;
}

export function liveGamePath(id: string): string {
  return `/live/${id}`;
}

let changingRoute = false;

/** True while a route change puts the next page in place, so it skips its own entrance. */
export function isChangingRoute(): boolean {
  return changingRoute;
}

let pageShown = false;

/** Once something has been on screen, the next page replaces it instead of arriving. */
export function markPageShown(): void {
  pageShown = true;
}

export function isPageShown(): boolean {
  return pageShown;
}

export function navigate(path: string): void {
  if (typeof window === 'undefined') return;
  const apply = () => {
    window.history.pushState(null, '', path);
    // Synthesize a popstate so the app can re-read the path. flushSync so
    // the new view is committed to the DOM inside the view-transition
    // callback — otherwise the morph captures a stale frame.
    changingRoute = true;
    flushSync(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    changingRoute = false;
    window.scrollTo(0, 0);
  };
  if (typeof document.startViewTransition === 'function') {
    document.startViewTransition(apply);
  } else {
    apply();
  }
}
