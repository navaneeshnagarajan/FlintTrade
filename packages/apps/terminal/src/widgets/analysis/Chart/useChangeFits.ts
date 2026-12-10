import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Whether the day change fits on the symbol line after the symbol search, the
 * instrument and the last price. The line's own width decides, so the change
 * is the first thing dropped when the toolbar narrows.
 */
export function useChangeFits(dependencies: readonly unknown[]) {
  const lineRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const changeRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);

  const measure = useCallback(() => {
    const line = lineRef.current;
    const group = groupRef.current;
    const change = changeRef.current;
    const search = line?.firstElementChild;
    if (!line || !group || !change || !(search instanceof HTMLElement)) return;
    const gap = Number.parseFloat(getComputedStyle(group).columnGap) || 0;
    const identity = Array.from(group.children)
      .filter((child): child is HTMLElement => child instanceof HTMLElement && child !== change)
      .reduce((sum, child, index) => sum + child.offsetWidth + (index > 0 ? gap : 0), 0);
    setFits(line.clientWidth >= search.offsetWidth + gap + identity + gap + change.offsetWidth);
  }, []);

  useLayoutEffect(measure, [measure, ...dependencies]);

  useEffect(() => {
    const line = lineRef.current;
    if (!line || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, [measure]);

  return { lineRef, groupRef, changeRef, fits };
}
