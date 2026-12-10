/** Practice order copy shared by the Order Pad and Settings → Practice Mode. */

import table from "@flinttrade/order-rules";

/** Refusal when a Practice market order marks a live price and no broker is connected. */
export function practiceNoLivePrice(symbol: string): string {
  const name = symbol.trim().toUpperCase() || "this symbol";
  return table.messages.practice_no_live_price.replace("{symbol}", name);
}

/** Legacy engine refusal. It must never be shown; the price rule replaces it. */
export const RAW_MISSING_LTP_MESSAGE =
  "A market fill needs a positive live price; no LTP was available";

/** Plain refusal when a Practice market order has no live price to fill at. */
export function practicePriceUnavailable(symbol: string): string {
  const name = symbol.trim().toUpperCase() || "this symbol";
  return table.messages.practice_price_unavailable.replace("{symbol}", name);
}

/**
 * Replace the raw missing-LTP 400 with the price rule's locked refusal.
 */
export function visiblePracticeRefusal(message: string, symbol = ""): string {
  if (message === RAW_MISSING_LTP_MESSAGE || message.includes("no LTP was available")) {
    return practicePriceUnavailable(symbol);
  }
  return message;
}

/** Operator sentence for a place response. */
export function visiblePracticeFill(record: { message?: unknown }): string {
  return typeof record.message === "string" ? record.message.trim() : "";
}
