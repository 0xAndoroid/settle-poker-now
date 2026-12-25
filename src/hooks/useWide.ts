import { useSyncExternalStore } from 'react';

/** The width where the hero moves beside the lists: `wide` in tailwind.config.js. */
const QUERY = '(min-width: 1000px)';

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches);
}
