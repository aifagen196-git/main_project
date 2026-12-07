import { useEffect, useRef, useState } from "react";

const reduced = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Rolls a number up from 0 (or from its previous value) to `target` with an
 * ease-out curve. Returns the current value to display.
 *
 * @param {number|null} target  null / NaN shows nothing yet (returns null)
 * @param {object} opts  duration (ms), start (bool: wait until true, e.g. in view)
 */
export function useCountUp(target, { duration = 1100, start = true } = {}) {
  const [value, setValue] = useState(() => (reduced() ? target : 0));
  const from = useRef(0);

  useEffect(() => {
    if (target == null || Number.isNaN(target)) return undefined;
    if (!start) return undefined;
    if (reduced()) {
      setValue(target);
      return undefined;
    }
    const begin = performance.now();
    const a = from.current;
    let raf;
    const tick = (now) => {
      const p = Math.min(1, (now - begin) / duration);
      const eased = 1 - Math.pow(1 - p, 4);
      setValue(Math.round(a + (target - a) * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    // Background tabs pause rAF: land on the final value regardless.
    const settle = setTimeout(() => {
      setValue(target);
      from.current = target;
    }, duration + 200);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
    };
  }, [target, duration, start]);

  return target == null || Number.isNaN(target) ? null : value;
}

/** True once the element has scrolled into view (stays true). */
export function useInView(ref, threshold = 0.3) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return undefined;
    if (!("IntersectionObserver" in window)) {
      setSeen(true);
      return undefined;
    }
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold, seen]);
  return seen;
}
