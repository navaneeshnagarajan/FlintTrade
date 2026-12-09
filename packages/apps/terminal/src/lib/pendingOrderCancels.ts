/**
 * Orders with a cancel requested but not yet settled by an order read.
 *
 * The records live in the pending-order store, keyed by operator and account
 * scope, so an Orders widget mounted later on the same account shows them too.
 * A mounted widget is told about additions made outside it.
 */

import { z } from "zod";
import { createPendingOrderStore, ORDER_PENDING_CANCELS_PREFIX } from "@/lib/pendingOrderStore";

const pendingCancelSchema = z.object({
  orderId: z.string().min(1),
  receivedAt: z.number().finite(),
  listUpdatedAt: z.number().finite(),
  /** Set by a cancel-all: only a read that began after this time may settle the record. */
  sentAt: z.number().finite().optional(),
});

export type PendingOrderCancel = z.infer<typeof pendingCancelSchema>;

export const pendingCancelStore = createPendingOrderStore(ORDER_PENDING_CANCELS_PREFIX, pendingCancelSchema);

type AddedListener = (scope: string, added: readonly PendingOrderCancel[]) => void;

const addedListeners = new Set<AddedListener>();

export function onPendingCancelsAdded(listener: AddedListener): () => void {
  addedListeners.add(listener);
  return () => addedListeners.delete(listener);
}

/** Mark orders as cancel requested on one account, as a row cancel does. */
export function addPendingCancels(
  scope: string,
  orderIds: readonly string[],
  receivedAt: number,
  listUpdatedAt: number,
  sentAt?: number,
): void {
  if (orderIds.length === 0) return;
  const added = orderIds.map((orderId) => ({
    orderId,
    receivedAt,
    listUpdatedAt,
    ...(sentAt === undefined ? {} : { sentAt }),
  }));
  const kept = pendingCancelStore.read(scope).filter((record) => !orderIds.includes(record.orderId));
  pendingCancelStore.write(scope, [...kept, ...added]);
  addedListeners.forEach((listener) => listener(scope, added));
}
