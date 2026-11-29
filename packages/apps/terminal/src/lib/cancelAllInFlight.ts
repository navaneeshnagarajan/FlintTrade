import { createSingleFlight } from "@/lib/singleFlight";
import { markPendingCancels, snapshotOnScreenOrders, type OnScreenSnapshot } from "@/lib/cancelAllPendingOrders";
import { presentCancelResult } from "@/lib/orderOutcome";

const cancelAll = createSingleFlight();
let sentWith: OnScreenSnapshot[] = [];

/** True while any cancel-all request, from a hotkey or a button, has no reply. */
export const isCancelAllInFlight = cancelAll.isInFlight;
export const useCancelAllInFlight = cancelAll.useInFlight;

/**
 * Start a cancel-all request unless one is already pending. Sends nothing and
 * returns null when one is. The open orders on screen are noted at send time.
 */
export const sendCancelAllOnce: typeof cancelAll.sendOnce = (send) => {
  if (cancelAll.isInFlight()) return null;
  const onScreen = snapshotOnScreenOrders();
  const request = cancelAll.sendOnce(send);
  if (request) sentWith = onScreen;
  return request;
};

/** How each cancel-all request settles, including ones started by a hotkey. */
export const onCancelAllSettled = cancelAll.onSettled;

// A requested cancel, or a lost reply that may have reached the broker, leaves
// the noted orders awaiting an order read. A rejected or confirmed one does not.
cancelAll.onSettled((result) => {
  const presented = result.ok ? presentCancelResult(result.value) : presentCancelResult(undefined, result.error);
  const noted = sentWith;
  sentWith = [];
  if (presented.kind === "cancel_requested" || presented.kind === "unknown") markPendingCancels(noted);
});
