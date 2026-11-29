/**
 * Orders that show "Cancellation requested" after a cancel-all.
 *
 * Core answers a cancel-all with a count or a broker payload, not the order
 * ids. The ids come from a read of the order book query that feeds Orders,
 * started when the request is sent, so an Orders widget does not have to be
 * open. If that read fails or times out, the ids cached at send are used, and
 * with none cached nothing is marked.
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

export interface CancelAllNote {
  scope: string;
  scopeKey: string;
  /** Open ids in the cache when the request was sent, if the account had a read. */
  cachedIds: readonly string[] | null;
  /** The read of the same query started when the request was sent. Null when it fails or times out. */
  read: Promise<readonly string[] | null> | null;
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
      void client.cancelQueries({ queryKey: queryKeys.orders.list(scopeKey), exact: true });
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
 * Notes the account's open orders when the request is sent: the cached ids, if
 * any, and a read of the query that feeds Orders, started now. The read does
 * not hold up the request, and no read that starts later is used.
 */
export function noteOpenOrders(): CancelAllNote | null {
  if (!orderCache) return null;
  const { mode } = useModeStore.getState();
  const { accounts, activeAccountId } = useBrokerStore.getState();
  const identity = resolveAccountAuthorityIdentity({ mode, accounts, activeAccountId });
  const cached = orderCache.getQueryData<Order[]>(queryKeys.orders.list(identity.scopeKey));
  const enabled = accountIdentityReadsEnabled(identity, useConnectionStore.getState().status, accounts);
  return {
    scope: pendingOrderScope(identity),
    scopeKey: identity.scopeKey,
    cachedIds: cached ? openOrderIds(cached) : null,
    read: enabled ? readOrders(orderCache, identity.scopeKey, { identity, enabled }) : null,
  };
}

/**
 * Marks the account's orders once the send-time read settles: from that read
 * when it succeeds, else from the cached ids, else not at all.
 */
export function markPendingCancels(note: CancelAllNote | null): void {
  if (!note) return;
  void Promise.resolve(note.read).then((read) => {
    const orderIds = read ?? note.cachedIds;
    if (!orderIds || !orderCache) return;
    const listUpdatedAt = orderCache.getQueryState(queryKeys.orders.list(note.scopeKey))?.dataUpdatedAt ?? 0;
    addPendingCancels(note.scope, orderIds, Date.now(), listUpdatedAt);
  });
}
