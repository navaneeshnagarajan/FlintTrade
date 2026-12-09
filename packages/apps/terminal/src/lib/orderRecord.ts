import type { RawOrder } from "@/types/rawApi";

interface OrderRecord extends RawOrder {
  orderid?: string;
}

/** Whether a broker order status still allows cancel/modify. */
export function isOpenOrderStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s.includes("open") || s.includes("pending");
}

/** The broker's order id, whichever alias it sent, or null when it sent none. */
export function orderRecordId(o: OrderRecord): string | null {
  const candidate = o.orderid ?? o.orderId ?? o.order_id;
  if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  if (typeof candidate === "number") return String(candidate);
  return null;
}

export function openOrderIds(orders: readonly OrderRecord[]): string[] {
  return orders.flatMap((order) => {
    const id = orderRecordId(order);
    return id !== null && isOpenOrderStatus(order.order_status ?? order.status ?? "—") ? [id] : [];
  });
}
