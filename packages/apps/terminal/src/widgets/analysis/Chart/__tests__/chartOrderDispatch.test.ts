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

import { cancelOrder, modifyOrder, placeOrder } from "@/services/api";
import { pendingCancelStore } from "@/lib/pendingOrderCancels";
import { writePersistedAuthSession } from "@/lib/homeEntry";
import { SESSION_EXPIRES_AT } from "@/test-utils/sessionExpiry";
import { addChartPriceAlert, dispatchChartCancel, dispatchChartModify, dispatchChartOrder } from "../chartOrderDispatch";
import { stopLossLimitPrice } from "@/lib/orderRules";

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
    expect(result).toEqual({ outcome: "example" });
  });

  it("does not send a Live order", async () => {
    const named = await dispatchChartOrder({ ...staged, mode: "live", broker: "dhan", scope: "live" });
    const unnamed = await dispatchChartOrder({ ...staged, mode: "live", broker: "unconfigured", scope: "live-none" });

    expect(placeOrder).not.toHaveBeenCalled();
    expect(named).toEqual({
      outcome: "refused",
      reason: "Not placed. Live orders can't be sent to Dhan. Use Practice.",
    });
    expect(unnamed).toEqual({
      outcome: "refused",
      reason: "Not placed. No execution account set.",
    });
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
      reason: "Tick capture off. Limit and stop orders need it in Practice.",
    });
  });

  it("sends a stop with the rules limit and the dragged trigger", async () => {
    const limit = stopLossLimitPrice({
      symbol: staged.symbol,
      exchange: staged.exchange,
      exitAction: "SELL",
      trigger: 130,
    });
    await dispatchChartOrder({
      ...staged,
      side: "SELL",
      type: "SL",
      price: 130,
      scope: "stop-limit",
    });
    expect(vi.mocked(placeOrder).mock.calls[0]?.[0]).toMatchObject({
      orderType: "SL",
      triggerPrice: 130,
      price: limit,
    });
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

  it("blocks a modify while tick capture is off and otherwise calls modifyOrder", async () => {
    const authority = {
      mode: "practice" as const,
      scopeKey: "practice:sandbox:default",
      brokerType: "sandbox",
      accountId: "default",
    };
    const params = {
      orderId: "CH-9",
      symbol: staged.symbol,
      exchange: staged.exchange,
      action: "BUY" as const,
      quantity: 65,
      orderType: "LIMIT" as const,
      product: "MIS" as const,
      price: 140,
      strategy: "Chart",
    };
    const blocked = await dispatchChartModify({
      tickCaptureOff: true,
      orderType: "LIMIT",
      authority,
      params,
    });
    expect(modifyOrder).not.toHaveBeenCalled();
    expect(blocked.outcome).toBe("refused");

    vi.mocked(modifyOrder).mockResolvedValueOnce({ orderId: "CH-9" });
    const sent = await dispatchChartModify({
      tickCaptureOff: false,
      orderType: "LIMIT",
      authority,
      params,
    });
    expect(modifyOrder).toHaveBeenCalledWith(params, authority);
    expect(sent).toEqual({ outcome: "accepted", toast: "Modify requested" });
  });

  it("records a cancel on the same pending-cancel scope Orders reads", async () => {
    const authority = {
      mode: "practice" as const,
      scopeKey: "practice:sandbox:default",
      brokerType: "sandbox",
      accountId: "default",
    };
    writePersistedAuthSession({ token: "token", username: "ada", expiresAt: SESSION_EXPIRES_AT });
    vi.mocked(cancelOrder).mockResolvedValueOnce({});
    const scope = "practice:sandbox:default";
    const result = await dispatchChartCancel({
      scope,
      orderId: "CH-4",
      strategy: "Chart",
      authority,
      listUpdatedAt: 0,
    });
    expect(cancelOrder).toHaveBeenCalledWith("CH-4", "Chart", authority);
    expect(result).toEqual({ outcome: "accepted", toast: "Cancellation requested" });
    expect(pendingCancelStore.read(scope).some((record) => record.orderId === "CH-4")).toBe(true);
  });

  it("adds a price alert to the Alerts list", () => {
    localStorage.removeItem("flinttrade:alerts");
    const text = addChartPriceAlert({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      price: 137.5,
      ltp: 142.5,
    });
    expect(text).toBe("Alert at 137.50 added.");
    const stored = JSON.parse(localStorage.getItem("flinttrade:alerts") ?? "[]") as Array<{
      symbol: string;
      targetPrice: number;
      status: string;
      condition: string;
    }>;
    expect(stored[0]).toMatchObject({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      targetPrice: 137.5,
      status: "armed",
      condition: "below",
    });
  });
});
