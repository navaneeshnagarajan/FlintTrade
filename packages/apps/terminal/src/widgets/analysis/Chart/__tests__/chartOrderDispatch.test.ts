import { beforeEach, describe, expect, it, vi } from "vitest";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import { orderSuccessToast } from "@/lib/modeVocabulary";

vi.mock("@/services/api", () => {
  class OrderApiError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(message: string, status: number, body: unknown) {
      super(message);
      this.name = "OrderApiError";
      this.status = status;
      this.body = body;
    }
  }
  return {
    placeOrder: vi.fn(),
    modifyOrder: vi.fn(),
    cancelOrder: vi.fn(),
    OrderApiError,
  };
});

import { placeOrder } from "@/services/api";
import { orderReviewDescription } from "@/lib/modeVocabulary";
import { dispatchChartOrder } from "../chartOrderDispatch";

const staged = {
  symbol: "NIFTY 25900 CE",
  exchange: "NFO",
  lotSize: 65,
  lotVerified: true,
  side: "BUY" as const,
  type: "LMT" as const,
  lots: 1,
  price: 137.5,
  ltp: 142.5,
  mode: "practice" as const,
  broker: "Zerodha",
  replay: false,
  statusUnknown: false,
  exit: false,
  openQty: 0,
  workingExitQty: 0,
};

describe("dispatchChartOrder", () => {
  beforeEach(() => {
    vi.mocked(placeOrder).mockReset();
    vi.mocked(placeOrder).mockResolvedValue({ orderId: "CH-1" });
  });

  it("sends a Practice order through placeOrder with source Chart", async () => {
    const result = await dispatchChartOrder({ ...staged, scope: "practice-send" });

    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(placeOrder).mock.calls[0]?.[0]).toMatchObject({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      action: "BUY",
      orderType: "LIMIT",
      quantity: 65,
      price: 137.5,
      strategy: "Chart",
      lotSize: 65,
    });
    expect(vi.mocked(placeOrder).mock.calls[0]?.[1]).toEqual({ mode: "practice" });
    expect(result).toEqual({
      outcome: "accepted",
      toast: orderSuccessToast("practice", "CH-1"),
    });
  });

  it("does not create an Example order", async () => {
    const result = await dispatchChartOrder({ ...staged, mode: "explore", scope: "example" });

    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "example",
      helper: orderReviewDescription("explore"),
    });
    expect(orderReviewDescription("explore")).toBe(
      "Example only. Nothing is sent to a broker and no order is placed.",
    );
  });

  it("does not send a Live order", async () => {
    const result = await dispatchChartOrder({ ...staged, mode: "live", broker: "dhan", scope: "live" });

    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: "refused", reason: null });
  });

  it("refuses a quantity over the maximum without sending", async () => {
    const result = await dispatchChartOrder({ ...staged, lots: 30, scope: "over-max" });

    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "refused",
      reason: "Max 1,755 per order for NIFTY. Place smaller orders.",
    });
  });

  it("reports a dropped submit as unknown and does not send again", async () => {
    vi.mocked(placeOrder).mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const result = await dispatchChartOrder({ ...staged, scope: "lost-submit" });

    expect(result).toEqual({ outcome: "unknown", reason: ORDER_STATUS_UNKNOWN });
    expect(placeOrder).toHaveBeenCalledTimes(1);

    vi.mocked(placeOrder).mockClear();
    const locked = await dispatchChartOrder({ ...staged, scope: "lost-submit" });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(locked.outcome).toBe("unknown");
  });

  it("does not send a limit while tick capture is off", async () => {
    const result = await dispatchChartOrder({ ...staged, scope: "ticks-off", tickCaptureOff: true });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "refused",
      reason: "Not placed. Tick capture off. Start it to place limit and stop orders.",
    });
  });

  it("does not send a stop while the option stop type is unsettled", async () => {
    const result = await dispatchChartOrder({
      ...staged,
      side: "SELL",
      type: "SL",
      price: 130,
      scope: "stop-unbuilt",
    });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: "unbuilt" });
  });

  it("reads a tick-capture 503 as the start sentence", async () => {
    vi.mocked(placeOrder).mockRejectedValueOnce({
      status: 503,
      body: { message: "Practice LIMIT and stop orders require tick capture to be running" },
    });
    const result = await dispatchChartOrder({ ...staged, scope: "ticks-503" });
    expect(result).toEqual({
      outcome: "rejected",
      reason: "Not placed. Tick capture off. Start it to place limit and stop orders.",
    });
  });

});
