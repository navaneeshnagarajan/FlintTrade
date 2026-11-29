import { createSingleFlight } from "@/lib/singleFlight";

const cancelAll = createSingleFlight();

/** True while any cancel-all request, from a hotkey or a button, has no reply. */
export const isCancelAllInFlight = cancelAll.isInFlight;
export const useCancelAllInFlight = cancelAll.useInFlight;
/** Start a cancel-all request unless one is already pending. Sends nothing and returns null when one is. */
export const sendCancelAllOnce = cancelAll.sendOnce;
/** How each cancel-all request settles, including ones started by a hotkey. */
export const onCancelAllSettled = cancelAll.onSettled;
