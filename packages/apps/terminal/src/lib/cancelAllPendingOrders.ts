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

interface OrderRead {
  orderIds: readonly string[];
  readAt: number;
}

export interface CancelAllNote {
  scope: string;
  scopeKey: string;
  sentAt: number;
  /** Open ids in the cache when the request was sent, with that read's time. */
  cached: OrderRead | null;
  /** The send-time read. Resolves to null when it fails or times out. */
  read: Promise<OrderRead | null> | null;
}

function readOrders(context: Parameters<typeof getOrderbook>[0]): Promise<OrderRead | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ORDER_READ_TIMEOUT_MS);
  });
  const read = getOrderbook(context, controller.signal).then(
    (orders) => ({ orderIds: openOrderIds(orders), readAt: Date.now() }),
    () => null,
  );
  return Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * Notes the account's open orders when the request is sent: the cached ids, if
 * any, and a new read of the order book started now. That read is its own
 * request, never a join onto an Orders fetch already in flight, and it leaves
 * the query cache alone. It does not hold up the request, and no read that
 * starts later is used.
 */
export function noteOpenOrders(): CancelAllNote | null {
  if (!orderCache) return null;
  const { mode } = useModeStore.getState();
  const { accounts, activeAccountId } = useBrokerStore.getState();
  const identity = resolveAccountAuthorityIdentity({ mode, accounts, activeAccountId });
  const key = queryKeys.orders.list(identity.scopeKey);
  const cachedOrders = orderCache.getQueryData<Order[]>(key);
  const enabled = accountIdentityReadsEnabled(identity, useConnectionStore.getState().status, accounts);
  return {
    scope: pendingOrderScope(identity),
    scopeKey: identity.scopeKey,
    sentAt: Date.now(),
    cached: cachedOrders
      ? { orderIds: openOrderIds(cachedOrders), readAt: orderCache.getQueryState(key)?.dataUpdatedAt ?? 0 }
      : null,
    read: enabled ? readOrders({ identity, enabled }) : null,
  };
}

/**
 * Marks the account's orders once the send-time read settles: from that read
 * when it succeeds, else from the ids cached at send, else not at all.
 */
export function markPendingCancels(note: CancelAllNote | null): void {
  if (!note) return;
  void Promise.resolve(note.read).then((read) => {
    const used = read ?? note.cached;
    if (used) addPendingCancels(note.scope, used.orderIds, Date.now(), used.readAt, note.sentAt);
  });
}
