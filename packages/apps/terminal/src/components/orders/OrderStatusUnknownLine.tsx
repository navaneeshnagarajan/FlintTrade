import { useId } from "react";
import { AlertTriangle } from "lucide-react";
import { DisabledReason } from "@/components/DisabledActionButton";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";

function openOrders(): void {
  window.dispatchEvent(new CustomEvent("flinttrade:addWidget", { detail: { widgetId: "orders" } }));
}

export function OpenOrdersButton({ title, describedBy }: { title?: string; describedBy?: string }) {
  return (
    <button
      type="button"
      onClick={openOrders}
      title={title}
      aria-describedby={describedBy}
      className="shrink-0 whitespace-nowrap underline underline-offset-2 hover:text-text-primary"
    >
      Open Orders
    </button>
  );
}

/**
 * Open Orders alone, for a row that has no room for the sentence. The
 * sentence is the control's tooltip and accessible description.
 */
export function OrderStatusUnknownLink({ className = "" }: { className?: string }) {
  const id = useId();
  return (
    <span className={`inline-flex items-center gap-1 text-xxs text-warning ${className}`}>
      <AlertTriangle size={10} aria-hidden className="shrink-0" />
      <OpenOrdersButton title={ORDER_STATUS_UNKNOWN} describedBy={id} />
      <span id={id} hidden>{ORDER_STATUS_UNKNOWN}</span>
    </span>
  );
}

/** Short label used when the full unknown sentence does not fit on one row. */
export const ORDER_STATUS_UNKNOWN_COMPACT = "Status unknown";

/**
 * One-line unknown status for a 20px header row, at 12px and never clipped.
 * The visible words are the compact form. The full sentence is the title and
 * the text a screen reader announces.
 */
export function OrderStatusUnknownHeaderLine() {
  return (
    <p
      role="status"
      aria-live="polite"
      title={ORDER_STATUS_UNKNOWN}
      className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[12px] font-normal normal-case leading-4 tracking-tight text-warning"
    >
      <span className="sr-only">{ORDER_STATUS_UNKNOWN}</span>
      <span aria-hidden="true">{ORDER_STATUS_UNKNOWN_COMPACT} ·</span>
      <OpenOrdersButton title={ORDER_STATUS_UNKNOWN} />
    </p>
  );
}

/**
 * Persistent line beside locked Buy/Sell controls after a lost submit.
 * `linkOnly` drops the sentence while the widget's own outcome line already
 * says it, so the sentence is shown and announced once.
 */
export function OrderStatusUnknownLine({
  className = "",
  linkOnly = false,
  clip = false,
}: {
  className?: string;
  linkOnly?: boolean;
  /** Keep to one row: the sentence truncates and its tooltip carries the full text. */
  clip?: boolean;
}) {
  if (clip && !linkOnly) {
    return (
      <p role="status" className={`flex min-w-0 items-center gap-1.5 text-xs text-warning ${className}`}>
        <AlertTriangle size={12} aria-hidden className="shrink-0" />
        <DisabledReason reason={ORDER_STATUS_UNKNOWN} className="block min-w-0 truncate">
          {ORDER_STATUS_UNKNOWN}
        </DisabledReason>
        <OpenOrdersButton />
      </p>
    );
  }
  if (linkOnly) {
    return (
      <p className={`flex items-center text-xs text-warning ${className}`}>
        <OpenOrdersButton />
      </p>
    );
  }
  return (
    <p role="status" className={`flex items-center gap-1.5 text-xs text-warning ${className}`}>
      <AlertTriangle size={12} aria-hidden className="shrink-0" />
      <span>{ORDER_STATUS_UNKNOWN}</span>
      <OpenOrdersButton />
    </p>
  );
}
