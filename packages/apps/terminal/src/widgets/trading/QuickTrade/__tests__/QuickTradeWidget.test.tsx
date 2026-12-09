import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import userEvent from "@testing-library/user-event";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { tabTo } from "@/test-utils/tabTo";

// ---------------------------------------------------------------------------
// Mocks — factory functions only; no variable references (hoisting safety)
// ---------------------------------------------------------------------------

const { mockPlaceOrder, mockGetSymbol, OrderApiError } = vi.hoisted(() => {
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
    mockPlaceOrder: vi.fn(),
    mockGetSymbol: vi.fn(),
    OrderApiError,
  };
});

vi.mock("@/services/api", () => ({
  placeOrder: mockPlaceOrder,
  getSymbol: mockGetSymbol,
  OrderApiError,
}));

vi.mock("@/stores/modeStore", () => ({
  useModeStore: (selector: (s: { mode: string }) => unknown) =>
    selector({ mode: "practice" }),
}));

// The shared submit lock polls the order book only while a lost submit is unsettled.
vi.mock("@/hooks/useOrders", () => ({
  useOrders: () => ({ data: [], isFetching: false, isError: false, dataUpdatedAt: 0 }),
}));

vi.mock("@/hooks/useTrackBehavior", () => ({
  useTrackBehavior: () => vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { createStore, Provider } from "jotai";
import { useOperatorSignalStore } from "@/stores/operatorSignalStore";
import { selectedSymbolAtom } from "@/atoms/marketAtoms";
import { broadcastInstrument, DEFAULT_CHANNEL_ID } from "@/services/fdc3/channels";
import QuickTradeWidget from "../QuickTradeWidget";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";

function renderQuickTrade(params: Record<string, unknown> = {}) {
  return render(<QuickTradeWidget {...makeWidgetPanelProps({ params })} />);
}

beforeEach(() => {
  clearPendingOrderOutcomes();
  useOperatorSignalStore.setState({ decisionStatus: "down" });
  mockPlaceOrder.mockReset();
  mockPlaceOrder.mockResolvedValue({ orderId: "QT001" });
  mockGetSymbol.mockReset();
  mockGetSymbol.mockResolvedValue({
    symbol: "NIFTY",
    exchange: "NSE",
    lotsize: 1,
    tick_size: 0.05,
  });
});

const DENIAL_CASES: Array<[string, Record<string, unknown>, string]> = [
  ["a bare reason", { reason: "Order is outside today's plan." }, "Order is outside today's plan."],
  ["a reason that starts with Not placed.", { reason: "Not placed. Order is outside today's plan." }, "Not placed. Order is outside today's plan."],
  ["no reason", {}, "Not placed. Decision model denied this order."],
  ["a reason with Max quantity", { reason: "Quantity is above the limit.", limits: { max_quantity: 50 } }, "Quantity is above the limit. Max quantity 50."],
];

function expectOneLineDenial(denied: HTMLElement, text: string) {
  expect(denied.textContent).toBe(text);
  expect(denied.querySelectorAll("p")).toHaveLength(1);
  expect(denied.querySelector("p")).toHaveClass("text-xs", "text-loss");
  expect(denied.querySelector("p")).not.toHaveClass("text-text-secondary");
  expect(denied.querySelector(".font-semibold")).toBeNull();
  expect(denied.querySelector("[aria-label]")).toBeNull();
  expect(denied).toHaveAttribute("role", "alert");
  expect(denied).not.toHaveTextContent("Denied by decision model");
}

describe("QuickTradeWidget", () => {
  it("renders widget header with symbol and exchange from panel params", () => {
    renderQuickTrade({ symbol: "RELIANCE", exchange: "NSE" });
    expect(screen.getByText("Quick Trade")).toBeTruthy();
    expect(screen.getByText("RELIANCE")).toBeTruthy();
    expect(screen.getByText("NSE")).toBeTruthy();
  });

  it("fails closed with a select-an-instrument state when there are no params and no selection", () => {
    // Item 7: no panel params + no workspace selection must NOT default to
    // NIFTY/NSE — a one-click widget silently targeting an instrument the
    // trader never chose is an order-safety bug.
    renderQuickTrade();

    expect(screen.getByText("Select an instrument")).toBeInTheDocument();
    expect(screen.queryByText("NIFTY")).toBeNull();
    expect(screen.queryByRole("button", { name: /buy/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /sell/i })).toBeNull();
    expect(mockGetSymbol).not.toHaveBeenCalled();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("follows the workspace's selected instrument when no panel params are given", async () => {
    const store = createStore();
    store.set(selectedSymbolAtom, { symbol: "TCS", exchange: "NSE" });

    render(
      <Provider store={store}>
        <QuickTradeWidget {...makeWidgetPanelProps({ params: {} })} />
      </Provider>,
    );

    expect(screen.getByText("TCS")).toBeInTheDocument();
    expect(screen.queryByText("Select an instrument")).toBeNull();
    await screen.findByText(/Qty: 1 × 1 = 1/);
  });

  it("follows an instrument broadcast on its FDC3 channel", async () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <QuickTradeWidget
          {...makeWidgetPanelProps({ params: { channel: "fdc3.channel.green" } })}
        />
      </Provider>,
    );

    // Nothing broadcast yet — the fail-closed empty state stands.
    expect(screen.getByText("Select an instrument")).toBeInTheDocument();

    act(() => broadcastInstrument(store, "fdc3.channel.green", { symbol: "INFY", exchange: "NSE" }));

    expect(screen.getByText("INFY")).toBeInTheDocument();
    expect(screen.queryByText("Select an instrument")).toBeNull();
    await screen.findByText(/Qty: 1 × 1 = 1/);
  });

  it("joined to no channel (channel: none) ignores broadcasts and stays fail-closed", () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <QuickTradeWidget {...makeWidgetPanelProps({ params: { channel: "none" } })} />
      </Provider>,
    );

    act(() => broadcastInstrument(store, DEFAULT_CHANNEL_ID, { symbol: "TCS", exchange: "NSE" }));

    expect(screen.getByText("Select an instrument")).toBeInTheDocument();
    expect(screen.queryByText("TCS")).toBeNull();
    expect(screen.queryByRole("button", { name: /buy/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /sell/i })).toBeNull();
    expect(mockGetSymbol).not.toHaveBeenCalled();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("keeps a panel-pinned symbol over a broadcast on its channel", () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <QuickTradeWidget
          {...makeWidgetPanelProps({ params: { symbol: "RELIANCE", exchange: "NSE" } })}
        />
      </Provider>,
    );

    act(() => broadcastInstrument(store, DEFAULT_CHANNEL_ID, { symbol: "TCS", exchange: "BSE" }));

    // The pin wins — the ticket must not silently retarget under the trader.
    expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    expect(screen.queryByText("TCS")).toBeNull();
  });

  it("renders lot preset buttons", () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    // LOT_PRESETS: 1, 2, 5, 10
    const group = screen.getByRole("group", { name: "Lot size presets" });
    expect(group).toBeTruthy();
    expect(group.querySelectorAll("button").length).toBe(4);
  });

  it("renders BUY and SELL buttons", () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /sell 1 lot /i })).toBeTruthy();
  });

  it("shows limit price input when LIMIT order type is selected", () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    const limitBtn = screen.getByRole("button", { name: /LIMIT/i });
    fireEvent.click(limitBtn);
    expect(screen.getByLabelText("Limit price")).toBeTruthy();
  });

  it("does not show limit price input when MARKET is selected", () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    expect(screen.queryByLabelText("Limit price")).toBeNull();
  });


  it("defaults an option ticket to LIMIT and shows the market refusal before submit", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "BANKNIFTY26JUN56000CE",
      exchange: "NFO",
      lotsize: 30,
      tick_size: 0.05,
    });
    renderQuickTrade({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO" });
    await screen.findByText(/Qty: 1 × 30 = 30/);
    expect(screen.getByLabelText("Limit price")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /MARKET/i }));
    expect(await screen.findByTestId("order-rule-line")).toHaveTextContent(
      "Market orders aren't accepted on options. Use a limit price.",
    );
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });


  it("sends quantity = lots × lot size for a derivatives contract", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "BANKNIFTY26JUN56000CE",
      exchange: "NFO",
      lotsize: 30,
      tick_size: 0.05,
    });
    renderQuickTrade({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO" });

    // Wait for the lot size to be confirmed (the qty summary appears)
    await screen.findByText(/Qty: 1 × 30 = 30/);
    expect(screen.getByLabelText("Limit price")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Limit price"), { target: { value: "120.5" } });
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: /buy 2 lots/i }));

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: "BANKNIFTY26JUN56000CE",
          exchange: "NFO",
          action: "BUY",
          quantity: 60, // 2 lots × 30 — NOT the raw preset number
          product: "MIS",
          orderType: "LIMIT",
          price: 120.5,
        }),
      );
    });
  });

  it("disables Buy and Sell and names the underlying when the lot lookup fails", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol not found"));
    renderQuickTrade({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO" });

    expect(await screen.findByText("The lot size for BANKNIFTY isn't verified.")).toBeInTheDocument();
    const buy = screen.getByRole("button", { name: /buy 1 lot /i });
    const sell = screen.getByRole("button", { name: /sell 1 lot /i });
    expect(buy).toBeDisabled();
    expect(sell).toBeDisabled();
    fireEvent.click(buy);
    fireEvent.click(sell);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("gives the rule's own text as the reason while a rule blocks the ticket", async () => {
    mockGetSymbol.mockResolvedValue({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO", lotsize: 30, tick_size: 0.05 });
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO" });
    await screen.findByText(/Qty: 1 × 30 = 30/);
    fireEvent.click(screen.getByRole("button", { name: /MARKET/i }));
    const rule = (await screen.findByTestId("order-rule-line")).textContent ?? "";
    expect(rule).toContain("Market orders aren't accepted on options. Use a limit price.");

    await tabTo(user, screen.getByRole("button", { name: /buy 1 lot /i }).parentElement as HTMLElement);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Market orders aren't accepted on options. Use a limit price.");
  });

  it("names the symbol when its lot size is not confirmed", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol not found"));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "BANKNIFTY26JUN56000CE", exchange: "NFO" });
    await screen.findByText("The lot size for BANKNIFTY isn't verified.");

    for (const name of [/buy 1 lot /i, /sell 1 lot /i]) {
      await tabTo(user, screen.getByRole("button", { name }).parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Lot size not confirmed for BANKNIFTY26JUN56000CE. Refresh instruments.");
    }
  });

  it("states the lots a decision model clamp allows", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("Not placed. Decision model allows up to 4.", 409, {
      code: "decision_model_clamp",
      message: "Not placed. Decision model allows up to 4.",
      applied_quantity: 4,
      limits: { max_quantity: 4 },
    }));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    await screen.findByTestId("laya-clamp");

    await tabTo(user, screen.getByRole("button", { name: /sell 1 lot /i }).parentElement as HTMLElement);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Decision model allows max 4 lots. Reduce quantity.");
  });

  it("repeats the visible denial when a clamp leaves no quantity", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("Not placed. Review the quantity and resubmit.", 409, {
      code: "decision_model_clamp",
      message: "Not placed. Review the quantity and resubmit.",
    }));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    const clamp = await screen.findByTestId("laya-clamp");

    await tabTo(user, screen.getByRole("button", { name: /sell 1 lot /i }).parentElement as HTMLElement);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(clamp.textContent ?? "");
  });

  it("never sends a derivative at lot 1 when the broker reports no lot", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY26DECFUT",
      exchange: "NFO",
      lotsize: 0,
      tick_size: 0.05,
    });
    renderQuickTrade({ symbol: "NIFTY26DECFUT", exchange: "NFO" });

    expect(await screen.findByText("The lot size for NIFTY isn't verified.")).toBeInTheDocument();
    expect(screen.queryByText(/Qty: 1 × 1/)).toBeNull();
    const buy = screen.getByRole("button", { name: /buy 1 lot /i });
    expect(buy).toBeDisabled();
    fireEvent.click(buy);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("uses quantity = lots for an equity (lot size 1)", async () => {
    renderQuickTrade({ symbol: "RELIANCE", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);

    fireEvent.click(screen.getByRole("button", { name: "5" }));
    fireEvent.click(screen.getByRole("button", { name: /sell 5 lots/i }));

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ symbol: "RELIANCE", action: "SELL", quantity: 5 }),
      );
    });
  });

  it("sends the admission note with the place", async () => {
    renderQuickTrade({ symbol: "RELIANCE", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.change(screen.getByLabelText("Add a reason (optional)"), {
      target: { value: "Planned breakout" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sell 1 lot of/i }));
    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ action: "SELL", quantity: 1, rationale: "Planned breakout" }),
      );
    });
  });

  it("requires confirmation for a 10-lot order (threshold is reachable)", async () => {
    renderQuickTrade({ symbol: "RELIANCE", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);

    fireEvent.click(screen.getByRole("button", { name: "10" }));
    fireEvent.click(screen.getByRole("button", { name: /buy 10 lots/i }));

    // Confirm dialog appears; nothing sent yet
    expect(screen.getByRole("dialog", { name: /confirm large order/i })).toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /confirm buy/i }));
    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ action: "BUY", quantity: 10 }),
      );
    });
  });

  it("shows success status after successful order", async () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toBeTruthy();
      expect(screen.getByText(/BUY order placed/i)).toBeTruthy();
    });
  });

  it("shows error status when placeOrder throws", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new Error("Connection refused"));
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /sell 1 lot /i }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toBeTruthy();
      expect(screen.getByText(/Connection refused/i)).toBeTruthy();
    });
  });

  it.each([
    ["a dropped connection", () => new TypeError("Failed to fetch")],
    ["a hang that ends in a timeout", () => new OrderApiError("Request timed out", 408, null)],
    ["an HTTP 500 after the broker accepted it", () => new OrderApiError("Internal Server Error", 500, null)],
  ])("locks Buy and Sell beside the unknown line after a submit lost to %s", async (_label, lost) => {
    mockPlaceOrder.mockRejectedValueOnce(lost());
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    const buy = screen.getByRole("button", { name: /buy 1 lot /i });
    fireEvent.click(buy);
    fireEvent.click(buy);

    expect(await screen.findByRole("button", { name: "Open Orders" })).toBeInTheDocument();
    expect(screen.getByText("Order status unknown. Check Orders before trying again.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /sell 1 lot /i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /sell 1 lot /i }));
    await act(async () => {});
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("explains a lost submit on Buy and Sell through a tooltip the keyboard reaches", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    await screen.findByRole("button", { name: "Open Orders" });

    for (const name of [/buy 1 lot /i, /sell 1 lot /i]) {
      const trigger = screen.getByRole("button", { name }).parentElement as HTMLElement;
      await tabTo(user, trigger);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    }
  });

  it("says the order was sent while its request has no reply", async () => {
    let reply!: (value: unknown) => void;
    mockPlaceOrder.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));

    const trigger = screen.getByRole("button", { name: /sell 1 lot /i }).parentElement as HTMLElement;
    await tabTo(user, trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Order sent. Waiting for reply.");

    await act(async () => reply({ orderId: "QT001" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /sell 1 lot /i })).toBeEnabled());
    expect(screen.getByRole("button", { name: /sell 1 lot /i }).parentElement).not.toHaveAttribute("tabindex");
  });

  it("adds no tab stop around Buy and Sell while they are enabled", async () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);

    expect(screen.getByRole("button", { name: /buy 1 lot /i }).parentElement).not.toHaveAttribute("tabindex");
    expect(screen.getByRole("button", { name: /sell 1 lot /i }).parentElement).not.toHaveAttribute("tabindex");
  });

  it.each(DENIAL_CASES)("shows %s under Buy and Sell as one line with no headline row", async (_name, body, text) => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("", 403, { code: "decision_model_denied", ...body }));
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));

    expectOneLineDenial(await screen.findByTestId("laya-denied"), text);
  });

  it("shows Laya denied under Buy and Sell and leaves both off", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("Quantity must be a positive whole number.", 403, {
      code: "decision_model_denied",
      reason: "Quantity must be a positive whole number.",
      message: "Quantity must be a positive whole number.",
      limits: { max_quantity: 1 },
    }));
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    const denied = await screen.findByTestId("laya-denied");
    expectOneLineDenial(denied, "Quantity must be a positive whole number. Max quantity 1.");
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /sell 1 lot /i })).toBeDisabled();
    expect(screen.queryByText(/Approved by Laya/)).not.toBeInTheDocument();
  });

  it("repeats the visible denial on Buy and Sell through a tooltip the keyboard reaches", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("Quantity must be a positive whole number.", 403, {
      code: "decision_model_denied",
      reason: "Quantity must be a positive whole number.",
      message: "Quantity must be a positive whole number.",
      limits: { max_quantity: 1 },
    }));
    const user = userEvent.setup();
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    const denied = await screen.findByTestId("laya-denied");
    const visible = Array.from(denied.querySelectorAll("p")).map((line) => line.textContent).join(" ");
    expect(visible).toBe("Quantity must be a positive whole number. Max quantity 1.");

    for (const name of [/buy 1 lot /i, /sell 1 lot /i]) {
      const trigger = screen.getByRole("button", { name }).parentElement as HTMLElement;
      await tabTo(user, trigger);
      expect(await screen.findByRole("tooltip")).toHaveTextContent(visible);
    }
  });

  it("clears a Laya denial when decision status recovers and leaves Buy and Sell retryable", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      "Not placed. Decision model is down. Start it from Status.",
      403,
      {
      code: "decision_model_denied",
      reason: "Not placed. Decision model is down. Start it from Status.",
      message: "Not placed. Decision model is down. Start it from Status.",      limits: { max_quantity: 100 },
    }));
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    const denied = await screen.findByTestId("laya-denied");
    expect(denied).toHaveTextContent("Not placed. Decision model is down. Start it from Status.");
    expect(denied).not.toHaveTextContent("Max quantity");
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeDisabled();

    act(() => {
      useOperatorSignalStore.setState({ decisionStatus: "ready" });
    });

    expect(screen.queryByTestId("laya-denied")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /buy 1 lot /i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /sell 1 lot /i })).toBeEnabled();
  });

  it("refuses a LIMIT order with no price instead of sending it at zero", async () => {
    // A ₹0 limit price is a guaranteed broker rejection, and a lenient bridge
    // could treat it as marketable — turning a price-protected order into an
    // unprotected market order.
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /LIMIT/i }));
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    await waitFor(() => {
      expect(screen.getByText(/price above zero/i)).toBeTruthy();
    });
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("sends a LIMIT order once a real price is entered", async () => {
    renderQuickTrade({ symbol: "NIFTY", exchange: "NSE" });
    await screen.findByText(/Qty: 1 × 1 = 1/);
    fireEvent.click(screen.getByRole("button", { name: /LIMIT/i }));
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "22150.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: /buy 1 lot /i }));
    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ orderType: "LIMIT", price: 22150.5 }),
      );
    });
  });
});
