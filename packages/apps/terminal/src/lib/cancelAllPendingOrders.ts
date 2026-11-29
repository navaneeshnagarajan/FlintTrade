/**
 * Orders that show "Cancellation requested" after a cancel-all.
 *
 * Core answers a cancel-all with a count or a broker payload, not the order
 * ids. The ids come from the last order book read for the account, held in the
 * query cache that feeds Orders, so an Orders widget does not have to be open.
 * With no cached read for the account there are no ids and nothing is marked.
 */

import type { QueryClient } from "@tanstack/react-query";
import { resolveAccountAuthorityIdentity } from "@/hooks/useDataScope";
import { openOrderIds } from "@/lib/orderRecord";
import { addPendingCancels } from "@/lib/pendingOrderCancels";
import { pendingOrderScope } from "@/lib/pendingOrderStore";
import { queryKeys } from "@/services/queryKeys";
import { useBrokerStore } from "@/stores/brokerStore";
import { useModeStore } from "@/stores/modeStore";
import type { Order } from "@/types/api";

let orderCache: QueryClient | null = null;

export function registerOrderCache(client: QueryClient): () => void {
  orderCache = client;
  return () => {
    if (orderCache === client) orderCache = null;
  };
}

export interface CancelAllNote {
  scope: string;
  scopeKey: string;
  orderIds: readonly string[];
}

/** The open orders last read for the current account, noted when the request is sent. */
export function noteOpenOrders(): CancelAllNote | null {
  if (!orderCache) return null;
  const { mode } = useModeStore.getState();
  const { accounts, activeAccountId } = useBrokerStore.getState();
  const identity = resolveAccountAuthorityIdentity({ mode, accounts, activeAccountId });
  const orders = orderCache.getQueryData<Order[]>(queryKeys.orders.list(identity.scopeKey));
  if (!orders) return null;
  return { scope: pendingOrderScope(identity), scopeKey: identity.scopeKey, orderIds: openOrderIds(orders) };
}

/** Marks the noted orders on the account the request was sent for. */
export function markPendingCancels(note: CancelAllNote | null): void {
  if (!note || !orderCache) return;
  const listUpdatedAt = orderCache.getQueryState(queryKeys.orders.list(note.scopeKey))?.dataUpdatedAt ?? 0;
  addPendingCancels(note.scope, note.orderIds, Date.now(), listUpdatedAt);
}
