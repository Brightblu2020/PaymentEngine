import { useEffect, useRef, useState } from 'react';
import { formatCount, formatINR } from '../lib/format';

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Animates a number from 0 (first render) or from its previous value (later updates) to `value`.
 * Screen readers get the final value only; users who prefer reduced motion see it at once.
 * Money is counted in whole rupees while moving, then lands on the exact paise value.
 */
export function CountUp({ value, kind = 'count', duration = 900 }: { value: number; kind?: 'count' | 'money'; duration?: number }) {
  const reduced = prefersReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  const from = useRef(reduced ? value : 0);

  useEffect(() => {
    if (reduced || !Number.isFinite(value)) {
      setShown(value);
      from.current = value;
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    let current = a;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      current = t === 1 ? value : a + (value - a) * easeOutCubic(t);
      setShown(current);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      from.current = current; // a new value continues from where the number is now
    };
  }, [value, duration, reduced]);

  const finalText = kind === 'money' ? formatINR(value) : formatCount(value);
  const text = shown === value ? finalText : kind === 'money' ? formatINR(Math.round(shown / 100) * 100) : formatCount(Math.round(shown));
  return (
    <span className="tabular-nums" aria-label={finalText}>
      <span aria-hidden>{text}</span>
    </span>
  );
}

/** Animated count, e.g. 1,286. */
export const Num = ({ v }: { v: number }) => <CountUp value={v} />;
/** Animated rupees from paise, e.g. ₹1,18,000. */
export const Money = ({ v }: { v: number }) => <CountUp value={v} kind="money" />;
