import { useId, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { OpenOrdersButton, ORDER_STATUS_UNKNOWN_COMPACT } from "@/components/orders/OrderStatusUnknownLine";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";

/** Below this width the overlay shows the compact line whatever the sentence needs. */
export const COMPACT_BELOW_PX = 260;

/** Below this width the compact line drops its icon and tightens spacing to stay on one row at 12px. */
export const NO_ICON_BELOW_PX = 220;

const PADDING_PX = 16;

/**
 * Unknown-order status laid over the bottom 32px of a chart, above Buy and
 * Sell. It is absolute, so it takes no space while idle and moves nothing
 * when it shows or clears. It renders nothing when the status is known.
 */
export function ScalperStatusOverlay({ unknown, testId }: { unknown: boolean; testId: string }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const describedBy = useId();
  const [compact, setCompact] = useState(false);
  const [narrow, setNarrow] = useState(false);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!unknown || !overlay) return;
    const sync = () => {
      const width = overlay.clientWidth;
      if (width <= 0) {
        setCompact(false);
        setNarrow(false);
        return;
      }
      setNarrow(width < NO_ICON_BELOW_PX);
      const sentence = probeRef.current?.getBoundingClientRect().width ?? 0;
      setCompact(width < COMPACT_BELOW_PX || sentence > width - PADDING_PX);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(overlay);
    return () => observer.disconnect();
  }, [unknown]);

  if (!unknown) return null;

  return (
    <>
      <div
        ref={overlayRef}
        data-testid={testId}
        data-compact={compact ? "true" : "false"}
        data-narrow={compact && narrow ? "true" : "false"}
        className={`absolute inset-x-0 bottom-0 z-10 flex h-8 max-h-full items-center overflow-hidden border-t border-border-subtle bg-surface-card ${compact && narrow ? "px-1" : "px-2"}`}
      >
        <p
          role="status"
          aria-live="polite"
          title={ORDER_STATUS_UNKNOWN}
          aria-describedby={compact ? describedBy : undefined}
          className={`flex min-w-0 items-center whitespace-nowrap text-[12px] leading-4 text-warning ${compact && narrow ? "gap-1 tracking-tight" : "gap-1.5"}`}
        >
          {compact && narrow ? null : <AlertTriangle size={12} aria-hidden className="shrink-0" />}
          {compact ? (
            <>
              <span>{ORDER_STATUS_UNKNOWN_COMPACT}</span>
              <span aria-hidden="true">·</span>
              <span id={describedBy} hidden>{ORDER_STATUS_UNKNOWN}</span>
            </>
          ) : (
            <span>{ORDER_STATUS_UNKNOWN}</span>
          )}
          <OpenOrdersButton title={ORDER_STATUS_UNKNOWN} />
        </p>
      </div>
      <span
        ref={probeRef}
        aria-hidden
        data-text={`${ORDER_STATUS_UNKNOWN} Open Orders`}
        className="pointer-events-none invisible fixed left-[-10080px] top-0 whitespace-nowrap pl-[18px] pr-1.5 text-[12px] leading-4 after:content-[attr(data-text)]"
      />
    </>
  );
}
