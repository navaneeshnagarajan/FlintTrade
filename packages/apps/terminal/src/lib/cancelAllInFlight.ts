import { createSingleFlight } from "@/lib/singleFlight";
import { markPendingCancels, noteOpenOrders, type CancelAllNote } from "@/lib/cancelAllPendingOrders";
import { presentCancelResult } from "@/lib/orderOutcome";

const cancelAll = createSingleFlight();
let sentWith: CancelAllNote | null = null;

/** True while any cancel-all request, from a hotkey or a button, has no reply. */
export const isCancelAllInFlight = cancelAll.isInFlight;
export const useCancelAllInFlight = cancelAll.useInFlight;

/**
 * Start a cancel-all request unless one is already pending. Sends nothing and
 * returns null when one is. The account's open orders, as last read, are noted
 * at send time.
 */
export const sendCancelAllOnce: typeof cancelAll.sendOnce = (send) => {
  if (cancelAll.isInFlight()) return null;
  const noted = noteOpenOrders();
  const request = cancelAll.sendOnce(send);
  if (request) sentWith = noted;
  return request;
};

/** How each cancel-all request settles, including ones started by a hotkey. */
export const onCancelAllSettled = cancelAll.onSettled;

// A requested cancel, or a lost reply that may have reached the broker, leaves
// the noted orders awaiting an order read. A rejected or confirmed one does not.
cancelAll.onSettled((result) => {
  const presented = result.ok ? presentCancelResult(result.value) : presentCancelResult(undefined, result.error);
  const noted = sentWith;
  sentWith = null;
  if (presented.kind === "cancel_requested" || presented.kind === "unknown") markPendingCancels(noted);
});
