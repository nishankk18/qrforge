import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Tracks the content width of an element with a ResizeObserver so SVG charts can draw at their real pixel size
 * (crisp 1 px gridlines, bars capped at 24 px) instead of scaling a fixed viewBox.
 * Returns 0 until the first measurement.
 */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (w: number) => setWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : Math.floor(w)));
    measure(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}
