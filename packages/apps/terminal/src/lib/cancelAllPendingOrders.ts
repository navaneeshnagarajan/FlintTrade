/**
 * Orders that show "Cancellation requested" after a cancel-all.
 *
 * Core answers a cancel-all with a count or a broker payload, not the order
 * ids, so the ids come from the open orders each Orders widget had on screen
 * when the request was sent. A cancel-all that is only requested, or whose
 * reply is lost, marks those orders the same way a row cancel does.
 */

export interface OnScreenOrders {
  scope: () => string;
  openOrderIds: () => readonly string[];
  markPendingCancel: (orderId: string) => void;
}

const widgets = new Set<OnScreenOrders>();

export function registerOnScreenOrders(widget: OnScreenOrders): () => void {
  widgets.add(widget);
  return () => widgets.delete(widget);
}

export interface OnScreenSnapshot {
  widget: OnScreenOrders;
  scope: string;
  orderIds: readonly string[];
}

export function snapshotOnScreenOrders(): OnScreenSnapshot[] {
  return [...widgets].map((widget) => ({
    widget,
    scope: widget.scope(),
    orderIds: [...widget.openOrderIds()],
  }));
}

/** Marks only widgets still on the account the request was sent for. */
export function markPendingCancels(snapshot: readonly OnScreenSnapshot[]): void {
  for (const { widget, scope, orderIds } of snapshot) {
    if (!widgets.has(widget) || widget.scope() !== scope) continue;
    orderIds.forEach((orderId) => widget.markPendingCancel(orderId));
  }
}
