/**
 * Orders that show "Cancellation requested" after a cancel-all.
 *
 * Core answers a cancel-all with a count or a broker payload, not the order
 * ids. The ids come from the account's order book read, through the query that
 * feeds Orders, so an Orders widget does not have to be open. When that read
 * fails or times out there are no ids and nothing is marked.
 */

import type { QueryClient } from "@tanstack/react-query";
import { accountIdentityReadsEnabled } from "@/hooks/useAccountReadsEnabled";
import { resolveAccountAuthorityIdentity } from "@/hooks/useDataScope";
import { openOrderIds } from "@/lib/orderRecord";
import { addPendingCancels } from "@/lib/pendingOrderCancels";
import { pendingOrderScope } from "@/lib/pendingOrderStore";
import { getOrderbook } from "@/services/api";
import { queryKeys } from "@/services/queryKeys";
import { useBrokerStore } from "@/stores/brokerStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useModeStore } from "@/stores/modeStore";
import type { Order } from "@/types/api";

/** How long a send-time order read may take before the cancel-all marks nothing. */
export const ORDER_READ_TIMEOUT_MS = 5_000;

let orderCache: QueryClient | null = null;

export function registerOrderCache(client: QueryClient): () => void {
  orderCache = client;
  return () => {
    if (orderCache === client) orderCache = null;
  };
}

type NotedIds = readonly string[] | Promise<readonly string[] | null>;

export interface CancelAllNote {
  scope: string;
  scopeKey: string;
  orderIds: NotedIds;
}

function readOrders(
  client: QueryClient,
  scopeKey: string,
  context: Parameters<typeof getOrderbook>[0],
): Promise<readonly string[] | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ORDER_READ_TIMEOUT_MS);
  });
  const read = client
    .fetchQuery<Order[]>({
      queryKey: queryKeys.orders.list(scopeKey),
      queryFn: ({ signal }) => getOrderbook(context, AbortSignal.any([signal, controller.signal])),
      staleTime: 0,
      retry: false,
    })
    .then(openOrderIds, () => null);
  return Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * The account's open orders, noted when the request is sent: from the last
 * read in the cache, or from a read of the same query started now. That read
 * does not hold up the request.
 */
export function noteOpenOrders(): CancelAllNote | null {
  if (!orderCache) return null;
  const { mode } = useModeStore.getState();
  const { accounts, activeAccountId } = useBrokerStore.getState();
  const identity = resolveAccountAuthorityIdentity({ mode, accounts, activeAccountId });
  const base = { scope: pendingOrderScope(identity), scopeKey: identity.scopeKey };
  const orders = orderCache.getQueryData<Order[]>(queryKeys.orders.list(identity.scopeKey));
  if (orders) return { ...base, orderIds: openOrderIds(orders) };
  const context = {
    identity,
    enabled: accountIdentityReadsEnabled(identity, useConnectionStore.getState().status, accounts),
  };
  if (!context.enabled) return null;
  return { ...base, orderIds: readOrders(orderCache, identity.scopeKey, context) };
}

/** Marks the noted orders on the account the request was sent for. */
export function markPendingCancels(note: CancelAllNote | null): void {
  if (!note) return;
  const mark = (orderIds: readonly string[] | null) => {
    if (!orderIds || !orderCache) return;
    const listUpdatedAt = orderCache.getQueryState(queryKeys.orders.list(note.scopeKey))?.dataUpdatedAt ?? 0;
    addPendingCancels(note.scope, orderIds, Date.now(), listUpdatedAt);
  };
  if (note.orderIds instanceof Promise) void note.orderIds.then(mark);
  else mark(note.orderIds);
}
