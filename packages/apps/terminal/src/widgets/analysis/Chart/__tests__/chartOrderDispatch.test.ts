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
import { orderReviewDescription } from "@/lib/modeVocabulary";
import { pendingCancelStore } from "@/lib/pendingOrderCancels";
import { writePersistedAuthSession } from "@/lib/homeEntry";
import { stopLossLimitPrice } from "@/lib/orderRules";
import { loadPriceAlerts, PRICE_ALERTS_KEY } from "@/lib/priceAlerts";
import { SESSION_EXPIRES_AT } from "@/test-utils/sessionExpiry";
import { addChartPriceAlert, dispatchChartCancel, dispatchChartModify, dispatchChartOrder } from "../chartOrderDispatch";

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
    const result = await dispatchChartOrder({
      ...staged,
      mode: "live",
      accounts: [],
      activeAccountId: null,
      scope: "live",
    });

    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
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
      reason: "Not placed. Tick capture off. Start it to place limit and stop orders.",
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

  it("does not send an option stop-market", async () => {
    const result = await dispatchChartOrder({
      ...staged,
      type: "SL-M",
      scope: "stop-market",
    });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "refused",
      reason: "FlintTrade · Stop-market orders aren't accepted on options. Use stop-limit.",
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

  it("modifies through modifyOrder and records a cancel on the Orders scope", async () => {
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
    vi.mocked(modifyOrder).mockResolvedValueOnce({ orderId: "CH-9" });
    const modified = await dispatchChartModify({
      tickCaptureOff: false,
      orderType: "LIMIT",
      authority,
      accounts: [],
      activeAccountId: null,
      params,
    });
    expect(modifyOrder).toHaveBeenCalledWith(params, authority);
    expect(modified).toEqual({ outcome: "accepted", toast: "Modify requested" });

    const held = await dispatchChartModify({
      tickCaptureOff: true,
      orderType: "LIMIT",
      authority,
      accounts: [],
      activeAccountId: null,
      params,
    });
    expect(held).toEqual({
      outcome: "refused",
      reason: "Not placed. Tick capture off. Start it to place limit and stop orders.",
    });

    writePersistedAuthSession({ token: "token", username: "ada", expiresAt: SESSION_EXPIRES_AT });
    vi.mocked(cancelOrder).mockResolvedValueOnce(undefined);
    const scope = "practice:sandbox:default";
    const cancelled = await dispatchChartCancel({
      scope,
      orderId: "CH-4",
      strategy: "Chart",
      authority,
      accounts: [],
      activeAccountId: null,
      listUpdatedAt: 0,
    });
    expect(cancelOrder).toHaveBeenCalledWith("CH-4", "Chart", authority);
    expect(cancelled).toEqual({ outcome: "accepted", toast: "Cancellation requested" });
    expect(pendingCancelStore.read(scope).some((record) => record.orderId === "CH-4")).toBe(true);
  });

  describe("Live", () => {
    const live = {
      mode: "live" as const,
      scopeKey: "live:dhan:dhan-1",
      brokerType: "dhan",
      accountId: "dhan-1",
    };
    const dhan = {
      account_id: "dhan-1",
      broker: "dhan",
      label: "dhan",
      status: "connected" as const,
      connected_at: null,
      error_message: null,
      is_primary: true,
      source: "native" as const,
    };

    beforeEach(() => {
      vi.mocked(modifyOrder).mockReset();
      vi.mocked(cancelOrder).mockReset();
    });

    it("refuses a modify before any request leaves", async () => {
      const result = await dispatchChartModify({
        tickCaptureOff: false,
        orderType: "LIMIT",
        authority: live,
        accounts: [dhan],
        activeAccountId: "native:dhan:dhan-1",
        params: {
          orderId: "CH-9",
          symbol: staged.symbol,
          exchange: staged.exchange,
          action: "BUY",
          quantity: 65,
          orderType: "LIMIT",
          product: "MIS",
          price: 140,
          strategy: "Chart",
        },
      });

      expect(modifyOrder).not.toHaveBeenCalled();
      expect(result).toEqual({
        outcome: "refused",
        reason: "Not placed. Live orders can't be sent to Dhan. Use Practice.",
      });
    });

    it("refuses a Live modify ahead of the tick-capture check", async () => {
      const result = await dispatchChartModify({
        tickCaptureOff: true,
        orderType: "LIMIT",
        authority: live,
        accounts: [],
        activeAccountId: null,
        params: {
          orderId: "CH-9",
          symbol: staged.symbol,
          exchange: staged.exchange,
          action: "BUY",
          quantity: 65,
          orderType: "LIMIT",
          product: "MIS",
          price: 140,
          strategy: "Chart",
        },
      });

      expect(modifyOrder).not.toHaveBeenCalled();
      expect(result).toEqual({ outcome: "refused", reason: "Not placed. No execution account set." });
    });

    it("refuses a cancel before any request leaves", async () => {
      const scope = "live:dhan:dhan-1";
      const result = await dispatchChartCancel({
        scope,
        orderId: "CH-4",
        strategy: "Chart",
        authority: live,
        accounts: [dhan],
        activeAccountId: "native:dhan:dhan-1",
        listUpdatedAt: 0,
      });

      expect(cancelOrder).not.toHaveBeenCalled();
      expect(result).toEqual({
        outcome: "refused",
        reason: "Not placed. Live orders can't be sent to Dhan. Use Practice.",
      });
      expect(pendingCancelStore.read(scope)).toEqual([]);
    });
  });

  it("adds a price alert to the Alerts list", () => {
    localStorage.removeItem(PRICE_ALERTS_KEY);
    expect(addChartPriceAlert({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      price: 137.5,
      ltp: 142.5,
    })).toBe("Alert at 137.50 added.");
    const stored = JSON.parse(localStorage.getItem(PRICE_ALERTS_KEY) ?? "[]") as Array<{
      targetPrice: number;
      status: string;
    }>;
    expect(stored[0]).toMatchObject({
      symbol: "NIFTY 25900 CE",
      targetPrice: 137.5,
      status: "armed",
      condition: "below",
    });
    expect(loadPriceAlerts()).toHaveLength(stored.length);
  });
});
