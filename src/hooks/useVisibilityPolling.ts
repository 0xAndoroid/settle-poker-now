import { useEffect, useRef } from 'react';

export function useVisibilityPolling(intervalMs: number, onTick: () => void): void {
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;

  useEffect(() => {
    let timer: number | null = null;
    const tick = () => {
      if (document.hidden) return;
      onTickRef.current();
    };
    const start = () => {
      if (timer !== null) return;
      timer = window.setInterval(tick, intervalMs);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        tick();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs]);
}
