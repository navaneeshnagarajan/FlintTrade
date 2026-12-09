import { createSingleFlight } from "@/lib/singleFlight";

const closeAll = createSingleFlight();

/** True while any close-all request, from X, F6 or a button, has no reply. */
export const isCloseAllInFlight = closeAll.isInFlight;
export const useCloseAllInFlight = closeAll.useInFlight;
/** Start a close-all request unless one is already pending. Sends nothing and returns null when one is. */
export const sendCloseAllOnce = closeAll.sendOnce;
/** How each close-all request settles, including ones started by a hotkey. */
export const onCloseAllSettled = closeAll.onSettled;
