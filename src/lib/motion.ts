/** Script-side motion. The curves and durations are the tokens in globals.css. */

export function motionAllowed(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

type Duration = '--d-fast' | '--d-med' | '--d-spring' | '--d-move' | '--d-slow';
type Curve = '--ease-out' | '--spring' | '--spring-soft';

export function timing(duration: Duration, easing: Curve): { duration: number; easing: string } {
  const tokens = getComputedStyle(document.documentElement);
  const time = tokens.getPropertyValue(duration).trim();
  return {
    // The build may write 560ms as .56s.
    duration: parseFloat(time) * (time.endsWith('ms') ? 1 : 1000),
    easing: tokens.getPropertyValue(easing).trim(),
  };
}
