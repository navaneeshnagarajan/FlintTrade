/**
 * OrderPadWidget.test.tsx
 *
 * Tests for the OrderPad trading widget.
 * Verifies rendering, form elements, buy/sell toggle, and capital calculator.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, act, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { setInstrumentLotRows } from "@/lib/instrumentLots";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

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
    searchSymbol: vi.fn().mockResolvedValue([]),
    placeOrder: vi.fn().mockResolvedValue({ orderId: "TEST001" }),
    getPositionbook: vi.fn().mockResolvedValue([]),
    getSymbol: vi.fn().mockResolvedValue({ symbol: "NIFTY", exchange: "NSE", lotsize: 50, tick_size: 0.05 }),
    OrderApiError,
  };
});

vi.mock("@/hooks/useMargin", () => ({
  useMargin: () => ({ data: null, isFetching: false }),
}));

vi.mock("@/hooks/useBrokerCapabilities", () => ({
  useBrokerCapabilities: () => ({ data: null }),
}));

const mockOpenPositions = vi.hoisted(() => ({
  rows: [] as Array<{
    symbol: string;
    exchange: string;
    product: string;
    quantity: number;
    averagePrice: number;
    ltp: number;
    pnl: number;
    pnlPercent: number;
  }>,
}));

const mockOrderPadPracticeExits = vi.hoisted(() => ({ exits: [] as unknown[] }));
vi.mock("@/hooks/usePracticeExits", () => ({
  usePracticeExits: () => ({ exits: mockOrderPadPracticeExits.exits, refetch: () => Promise.resolve() }),
}));
vi.mock("@/hooks/usePositions", () => ({
  usePositions: () => ({ data: mockOpenPositions.rows, isFetching: false }),
}));

const mockOpenOrders = vi.hoisted(() => ({
  isFetching: false,
  updatedAt: 0,
  rows: [] as Array<{
    symbol: string;
    exchange: string;
    product: string;
    action: "BUY" | "SELL";
    status: string;
  }>,
}));

vi.mock("@/hooks/useOrders", () => ({
  useOrders: () => ({ data: mockOpenOrders.rows, isFetching: mockOpenOrders.isFetching, isError: false, dataUpdatedAt: mockOpenOrders.updatedAt }),
}));

// Setup imports the real account/incident scope readers. Keep their mode and
// the widget's mode on the same production store; a module mock splits them.
import { useModeStore, type AppMode } from "@/stores/modeStore";

const selectedMode = {
  set current(mode: AppMode) {
    act(() => useModeStore.setState({ mode }));
  },
};

vi.mock("@/lib/market", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market")>()),
  isMarketHours: () => false,
  orderPadSessionBadge: () => ({ greenContinuous: false, label: "Closed" }),
}));

// Jotai atoms — default to null tick (no LTP) unless test overrides
vi.mock("jotai", async () => {
  const actual = await vi.importActual<typeof import("jotai")>("jotai");
  return {
    ...actual,
    useAtomValue: vi.fn(() => null),
  };
});

// ---------------------------------------------------------------------------
// Import component under test
// ---------------------------------------------------------------------------

import OrderPadWidget, { stepQuantityOnLotGrid } from "../OrderPadWidget";
import { practiceRefusal } from "@/lib/orderRules";
import { OrderApiError, placeOrder, getPositionbook, getSymbol, searchSymbol } from "@/services/api";
import { OrderPreflightRefusal } from "@/services/orderPreflightRefusal";
import { useOperatorSignalStore } from "@/stores/operatorSignalStore";
import * as jotai from "jotai";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";

const mockPlaceOrder = vi.mocked(placeOrder);
const mockGetSymbol = vi.mocked(getSymbol);
const mockGetPositionbook = vi.mocked(getPositionbook);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultProps = makeWidgetPanelProps();

async function reviewAndConfirmPractice(buttonName: RegExp = /practice (buy|sell)/i): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: buttonName }));
  const confirm = await screen.findByRole("button", {
    name: /confirm (simulated practice|example) order/i,
  });
  fireEvent.click(confirm);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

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

describe("stepQuantityOnLotGrid", () => {
  it("steps to the next lot and clamps to the lot and the placeable cap", () => {
    expect(stepQuantityOnLotGrid(100, "up", 65, 65, 1755)).toBe(130);
    expect(stepQuantityOnLotGrid(1801, "down", 65, 65, 1755)).toBe(1755);
    expect(stepQuantityOnLotGrid(1800, "down", 65, 65, 1755)).toBe(1755);
    expect(stepQuantityOnLotGrid(1755, "up", 65, 65, 1755)).toBe(1755);
    expect(stepQuantityOnLotGrid(65, "down", 65, 65, 1755)).toBe(65);
  });
});

describe("OrderPadWidget", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    selectedMode.current = "practice";
    mockOpenPositions.rows = [];
    mockOpenOrders.rows = [];
    mockOpenOrders.updatedAt = 0;
    mockOpenOrders.isFetching = false;
    clearPendingOrderOutcomes();
    useOperatorSignalStore.setState({ decisionStatus: "ready", layaPracticeStatus: "ready" });
    mockPlaceOrder.mockReset();
    mockPlaceOrder.mockResolvedValue({ orderId: "TEST001" });
    mockGetSymbol.mockReset();
    mockGetSymbol.mockImplementation(async (symbol, exchange) => ({
      symbol, name: symbol, exchange, instrumenttype: "INDEX", lotsize: 1, tick_size: 0.05,
    }));
    // Default: no LTP available
    vi.spyOn(jotai, "useAtomValue").mockReturnValue(null);
  });

  it("renders without crashing", () => {
    const { container } = render(<OrderPadWidget {...defaultProps} />);
    expect(container.querySelector("[data-tour-target='order-pad']")).toBeInTheDocument();
  });

  it("displays the Order Pad header", () => {
    render(<OrderPadWidget {...defaultProps} />);

    expect(screen.getByText("Order Pad")).toBeInTheDocument();
  });

  it("has BUY and SELL radio buttons", () => {
    render(<OrderPadWidget {...defaultProps} />);

    const radioGroup = screen.getByRole("radiogroup", { name: /transaction type/i });
    expect(radioGroup).toBeInTheDocument();

    // BUY and SELL each appear in the radio group AND in the order summary preview
    expect(screen.getAllByText("BUY").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("SELL").length).toBeGreaterThanOrEqual(1);
  });

  it("has quantity and price fields", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // Quantity label
    expect(screen.getByText("Quantity")).toBeInTheDocument();
    // Price label
    expect(screen.getByText("Price")).toBeInTheDocument();
  });

  it("shows submit button with Practice prefix in practice mode", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // In practice mode with BUY as default action, button text is "Practice Buy"
    const submitButton = screen.getByRole("button", { name: /practice buy/i });
    expect(submitButton).toBeInTheDocument();
  });

  it("seeds symbol/exchange/action from launcher params (W2 prefill)", () => {
    // A watchlist quick-Sell opens the ticket prefilled — the side seeds to SELL.
    render(
      <OrderPadWidget
        {...makeWidgetPanelProps({
          params: { symbol: "RELIANCE", exchange: "NSE", action: "SELL" },
        })}
      />,
    );

    // Action seeded to SELL → submit button reads "Practice Sell".
    expect(screen.getByRole("button", { name: /practice sell/i })).toBeInTheDocument();
    // Symbol seeded into the search field.
    expect(screen.getByDisplayValue("RELIANCE")).toBeInTheDocument();
  });

  it("applies a watchlist prefill for this pad only", () => {
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "SBIN", exchange: "NSE", action: "BUY" },
      api: { id: "pad-1", updateParameters: () => {} },
    })} />);
    const input = screen.getByPlaceholderText("Search symbol…") as HTMLInputElement;
    expect(input.value).toBe("SBIN");

    act(() => {
      window.dispatchEvent(new CustomEvent("flinttrade:orderPadPrefill", {
        detail: { tabId: "other-pad", params: { symbol: "TCS", exchange: "NSE", action: "BUY" } },
      }));
    });
    expect(input.value).toBe("SBIN");

    act(() => {
      window.dispatchEvent(new CustomEvent("flinttrade:orderPadPrefill", {
        detail: { tabId: "pad-1", params: { symbol: "RELIANCE", exchange: "NSE", action: "SELL" } },
      }));
    });
    expect(input.value).toBe("RELIANCE");
  });

  it("reapplies the same quick-trade target when the event nonce changes", async () => {
    vi.mocked(searchSymbol).mockResolvedValue([{ symbol: "INFY", exchange: "NSE" }]);
    render(<OrderPadWidget {...makeWidgetPanelProps({
      api: { id: "pad-1", updateParameters: () => {} },
    })} />);

    act(() => {
      window.dispatchEvent(new CustomEvent("flinttrade:orderPadPrefill", {
        detail: {
          tabId: "pad-1",
          nonce: "trade-1",
          params: { symbol: "SBIN", exchange: "NSE", action: "BUY" },
        },
      }));
    });
    expect(screen.getByDisplayValue("SBIN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "SELL" }));
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "INFY" } });
    fireEvent.click(await screen.findByRole("button", { name: /INFY/ }));
    expect(screen.getByDisplayValue("INFY")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice sell/i })).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent("flinttrade:orderPadPrefill", {
        detail: {
          tabId: "pad-1",
          nonce: "trade-2",
          params: { symbol: "SBIN", exchange: "NSE", action: "BUY" },
        },
      }));
    });
    expect(screen.getByDisplayValue("SBIN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeInTheDocument();
    expect(screen.queryByDisplayValue("INFY")).not.toBeInTheDocument();
  });

  it("Enter selects the typed symbol and does not submit the previous one", async () => {
    vi.mocked(searchSymbol).mockResolvedValue([{ symbol: "INFY", exchange: "NSE" }]);
    render(
      <OrderPadWidget
        {...makeWidgetPanelProps({
          params: { symbol: "NIFTY", exchange: "NSE", action: "BUY" },
        })}
      />,
    );

    const input = screen.getByPlaceholderText("Search symbol…");
    fireEvent.change(input, { target: { value: "INFY" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(screen.getByDisplayValue("INFY")).toBeInTheDocument());
    expect(mockPlaceOrder).not.toHaveBeenCalled();
    expect(screen.queryByText(/No match for INFY/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
  });

  it("Enter shows no match and does not submit the previous symbol", async () => {
    vi.mocked(searchSymbol).mockResolvedValue([]);
    render(
      <OrderPadWidget
        {...makeWidgetPanelProps({
          params: { symbol: "NIFTY", exchange: "NSE", action: "BUY" },
        })}
      />,
    );

    const input = screen.getByPlaceholderText("Search symbol…");
    fireEvent.change(input, { target: { value: "ZZZNOT" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("No match for ZZZNOT")).toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("ZZZNOT")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
  });

  it("Practice Buy after typing SBIN opens the review and does not place yet", async () => {
    vi.mocked(searchSymbol).mockResolvedValue([{ symbol: "SBIN", exchange: "NSE" }]);
    render(<OrderPadWidget {...defaultProps} />);

    fireEvent.change(screen.getByPlaceholderText("Search symbol…"), { target: { value: "SBIN" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const review = await screen.findByRole("dialog", { name: /review practice order/i });
    expect(within(review).getByText(/SBIN/)).toBeInTheDocument();
    expect(screen.queryByText(/No match for SBIN/)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();

    fireEvent.click(within(review).getByRole("button", { name: /confirm simulated practice order/i }));
    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "SBIN", exchange: "NSE", action: "BUY" }),
      expect.objectContaining({ mode: "practice" }),
    ));
  });

  it("refuses a quantity above the NSE ceiling before opening a review", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    const qty = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qty, { target: { value: "9999999" } });
    expect(screen.queryByText(/exceeds NSE limit/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Quantity 9999999 exceeds NSE limit of 50000",
    );
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("shows the Decision model Down notice on the Practice pad without blocking the review", async () => {
    useOperatorSignalStore.setState({ layaPracticeStatus: "down" });
    render(<OrderPadWidget {...defaultProps} />);

    expect(screen.getByTestId("laya-down-notice")).toHaveTextContent(
      "Decision model is down. New orders are paused until it's ready. Closing positions still works.",
    );
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("dialog", { name: /review practice order/i })).toBeInTheDocument();
    expect(screen.getByTestId("laya-down-notice")).toBeInTheDocument();
  });

  it("has order type pills (MARKET, LIMIT, SL, SL-M)", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // MARKET appears in both the pill group and the order summary preview,
    // so use getAllByText for it. Others may also appear in the summary.
    expect(screen.getAllByText("MARKET").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("LIMIT").length).toBeGreaterThanOrEqual(1);
    // SL and SL-M appear only in their pill buttons
    expect(screen.getByRole("radio", { name: "SL" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SL-M" })).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Capital-to-quantity calculator tests
  // -------------------------------------------------------------------------

  it("renders Fund toggle and switches to fund mode", () => {
    render(<OrderPadWidget {...defaultProps} />);
    const fundBtn = screen.getByRole("button", { name: /fund/i });
    expect(fundBtn).toBeTruthy();
    fireEvent.click(fundBtn);
    expect(screen.getByLabelText(/fund amount/i)).toBeInTheDocument();
  });

  it("shows LTP unavailable message when LTP is zero and fund amount is entered", () => {
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /fund/i }));

    const capitalInput = screen.getByLabelText(/fund amount/i);
    fireEvent.change(capitalInput, { target: { value: "50000" } });

    expect(screen.getByText(/ltp unavailable/i)).toBeInTheDocument();
  });

  it("calculates quantity from fund amount when LTP is available", () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 200 });
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /fund/i }));

    const capitalInput = screen.getByLabelText(/fund amount/i);
    fireEvent.change(capitalInput, { target: { value: "50000" } });

    // floor(50000 / 200) = 250
    expect(screen.getByText("250")).toBeInTheDocument();
  });

  it("shows 'amount too small' when fund value is less than one unit", () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 200 });
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /fund/i }));

    const capitalInput = screen.getByLabelText(/fund amount/i);
    fireEvent.change(capitalInput, { target: { value: "100" } });

    expect(screen.getByText(/amount too small/i)).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Interaction tests
  // -------------------------------------------------------------------------

  it("switches from BUY to SELL when SELL radio is clicked", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // Default is BUY — submit button says "Practice Buy"
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeInTheDocument();

    // Click the SELL radio button in the transaction type radiogroup
    const radioGroup = screen.getByRole("radiogroup", { name: /transaction type/i });
    const sellRadio = radioGroup.querySelector('[role="radio"][aria-checked="false"]') as HTMLElement;
    fireEvent.click(sellRadio);

    // Submit button should now say "Practice Sell"
    expect(screen.getByRole("button", { name: /practice sell/i })).toBeInTheDocument();
  });

  it("updates order summary when order type pill is changed to LIMIT", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // Default order type is MARKET — visible in the order summary preview
    expect(screen.getAllByText("MARKET").length).toBeGreaterThanOrEqual(1);

    // Click the LIMIT pill (role=radio, name="LIMIT") inside the Order Type radiogroup
    const limitRadio = screen.getByRole("radio", { name: "LIMIT" });
    fireEvent.click(limitRadio);

    // Order summary preview should now show LIMIT
    expect(screen.getAllByText("LIMIT").length).toBeGreaterThanOrEqual(1);
    // MARKET should be aria-checked=false
    const marketRadio = screen.getByRole("radio", { name: "MARKET" });
    expect(marketRadio).toHaveAttribute("aria-checked", "false");
  });

  it("decreasing quantity below 1 is clamped by the stepper", () => {
    render(<OrderPadWidget {...defaultProps} />);

    // Default qty is 1; decrease button tries to go below min=1
    const decreaseBtn = screen.getByLabelText("Decrease Quantity");
    fireEvent.click(decreaseBtn);

    // The qty input should still be 1 (clamped at min)
    const qtyInput = decreaseBtn.closest("div")?.querySelector("input") as HTMLInputElement;
    expect(Number(qtyInput.value)).toBeGreaterThanOrEqual(1);
  });

  it("keeps the reason collapsed until the operator opens it", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    expect(screen.getByRole("button", { name: "Add a reason (optional)" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Add a reason (optional)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a reason (optional)" }));
    const note = screen.getByLabelText("Add a reason (optional)");
    expect(note.tagName).toBe("INPUT");
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeEnabled();
  });

  it("sends the admission note with a practice place", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: "Add a reason (optional)" }));
    fireEvent.change(screen.getByLabelText("Add a reason (optional)"), {
      target: { value: "Planned breakout" },
    });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ rationale: "Planned breakout" }),
      expect.objectContaining({ mode: "practice" }),
    );
  });

  it.each(DENIAL_CASES)("shows %s on the pad as one line with no headline row", async (_name, body, text) => {
    mockPlaceOrder.mockRejectedValue(new OrderApiError("", 403, { code: "decision_model_denied", ...body }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));

    expectOneLineDenial(await screen.findByTestId("laya-denied"), text);
  });

  it("closes the review and shows a Laya denial on the pad", async () => {
    mockPlaceOrder.mockRejectedValue(new OrderApiError("Example cannot place orders.", 403, {
      code: "decision_model_denied",
      reason: "Example cannot place orders.",
      message: "Example cannot place orders.",
      limits: { max_quantity: 100 },
    }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));
    const denied = await screen.findByTestId("laya-denied");
    expectOneLineDenial(denied, "Example cannot place orders. Max quantity 100.");
    expect(denied.closest("[role='dialog']")).toBeNull();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();
    expect(screen.queryByText(/Approved by Laya/)).not.toBeInTheDocument();
    expect(denied.textContent).not.toMatch(/llm/i);
  });

  it("clears a Laya denial when decision status changes and leaves confirm retryable", async () => {
    mockPlaceOrder.mockRejectedValue(new OrderApiError("Not placed. Decision model is down. Start it from Status.", 403, {
      code: "decision_model_denied",
      reason: "Not placed. Decision model is down. Start it from Status.",
      message: "Not placed. Decision model is down. Start it from Status.",      limits: { max_quantity: 100 },
    }));
    useOperatorSignalStore.setState({ decisionStatus: "down" });
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const confirm = await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    });
    fireEvent.click(confirm);
    expect(await screen.findByTestId("laya-denied")).toHaveTextContent(
      "Not placed. Decision model is down. Start it from Status.",
    );
    expect(screen.queryByTestId("laya-limits")).not.toBeInTheDocument();
    expect(screen.queryByText(/Max quantity/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Start the Laya model/)).not.toBeInTheDocument();
    expect(screen.getByTestId("laya-denied").closest("[role='dialog']")).toBeNull();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();

    act(() => {
      useOperatorSignalStore.setState({ decisionStatus: "ready", layaPracticeStatus: "ready" });
    });

    expect(screen.queryByTestId("laya-denied")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeEnabled();
  });

  it("shows a clamp and does not place until Place N is clicked", async () => {
    const clamp = "Not placed. Decision model allows up to 1.";
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(clamp, 409, {
      code: "decision_model_clamp",
      message: clamp,
      applied_quantity: 1,
      limits: { max_quantity: 1 },
    }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    const qty = screen.getByLabelText("Quantity") as HTMLInputElement;
    fireEvent.change(qty, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));
    expect(await screen.findByTestId("laya-clamp")).toHaveTextContent(clamp);
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/TEST001/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /confirm (simulated practice|example) order/i })).toBeDisabled();
    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    let releasePlaced: (value: { orderId: string }) => void = () => {};
    mockPlaceOrder.mockImplementationOnce(
      () => new Promise((resolve) => {
        releasePlaced = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Place 1" }));
    const review = screen.getByRole("dialog");
    const quantityRow = within(review).getByText("Quantity").parentElement;
    expect(quantityRow).toHaveTextContent("1");
    expect(quantityRow).not.toHaveTextContent("4");
    releasePlaced({ orderId: "TEST001" });
    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(2));
    expect(mockPlaceOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ quantity: 1, strategy: "FlintOrderPad" }),
      expect.objectContaining({ mode: "practice" }),
    );
  });

  it("cancels a clamp without placing", async () => {
    const clamp = "Not placed. Decision model allows up to 1.";
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(clamp, 409, {
      code: "decision_model_clamp",
      message: clamp,
      applied_quantity: 1,
      limits: { max_quantity: 1 },
    }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));
    expect(await screen.findByTestId("laya-clamp")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/TEST001/)).not.toBeInTheDocument();
  });

  it("submits the desk Order Pad request with no note", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    expect(screen.getByRole("button", { name: "Add a reason (optional)" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Add a reason (optional)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));
    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy: "FlintOrderPad",
        orderType: "MARKET",
        quantity: 1,
        triggerPrice: 0,
        rationale: "",
      }),
      expect.objectContaining({ mode: "practice" }),
    );
    const params = mockPlaceOrder.mock.calls[0]?.[0];
    expect(params?.rationale).toBe("");
    expect(params).not.toHaveProperty("note");
  });

  it("caps Close at the open quantity and keeps it enabled while Laya is Down", async () => {
    selectedMode.current = "live";
    useOperatorSignalStore.setState({ decisionStatus: "down" });
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder.mockResolvedValue({ orderId: "CLOSE1" });
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");

    expect(screen.getByRole("button", { name: /place buy order/i })).toBeDisabled();
    expect(screen.getByTestId("live-write-rectify")).toHaveTextContent(
      "Decision model is down. New orders are paused until it's ready. Closing positions still works.",
    );
    const close = screen.getByTestId("orderpad-close");
    expect(close).toBeEnabled();
    expect(close).toHaveTextContent("Close");

    fireEvent.click(screen.getByRole("radio", { name: "SELL" }));
    const qty = screen.getByLabelText("Quantity") as HTMLInputElement;
    fireEvent.change(qty, { target: { value: "10" } });
    expect(Number(qty.value)).toBe(4);
    fireEvent.click(screen.getByLabelText("Increase Quantity"));
    expect(Number((screen.getByLabelText("Quantity") as HTMLInputElement).value)).toBe(4);

    fireEvent.click(close);
    expect(screen.queryByRole("button", { name: /confirm/i })).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "NIFTY",
        exchange: "NSE",
        action: "SELL",
        product: "MIS",
        quantity: 4,
      }),
      { mode: "live" },
      { exit: true },
    );
    const acknowledgement = await screen.findByRole("alert");
    expect(acknowledgement).toHaveTextContent(
      "Exit requested. Check Positions and Orders for the result.",
    );
    expect(acknowledgement).not.toHaveTextContent(/closed|filled/i);
  });

  describe("Practice exits", () => {
    const held = { symbol: "NIFTY", exchange: "NSE", product: "MIS", quantity: 4, averagePrice: 100, ltp: 101, pnl: 0, pnlPercent: 0 };

    afterEach(() => {
      mockOrderPadPracticeExits.exits = [];
      mockOpenPositions.rows = [];
    });

    it("shows the exit on the open Practice position and offers to edit it", () => {
      act(() => useModeStore.setState({ mode: "practice" }));
      mockOpenPositions.rows = [held];
      mockOrderPadPracticeExits.exits = [{
        exit_id: "E1", scope: "leg", legs: [{ symbol: "NIFTY", exchange: "NSE", product: "MIS" }],
        stop: 95, target: null, trail: 2, status: "ACTIVE", reason: null, trigger_value: null,
        exit_order_ids: [], created_at: "", updated_at: "", side: "LONG", effective_stop: 99, best_price: 101,
      }];
      render(<OrderPadWidget {...makeWidgetPanelProps({ params: { symbol: "NIFTY", exchange: "NSE", product: "MIS" } })} />);
      const row = screen.getByTestId("orderpad-practice-exits");
      expect(row).toHaveTextContent("SL 95.00 · Trail 2.00 (stop now 99.00)");
      expect(within(row).getByRole("button", { name: "Edit exits for NIFTY" })).toBeInTheDocument();
    });

    it("has no exits row in Live", () => {
      act(() => useModeStore.setState({ mode: "live" }));
      mockOpenPositions.rows = [held];
      render(<OrderPadWidget {...makeWidgetPanelProps({ params: { symbol: "NIFTY", exchange: "NSE", product: "MIS" } })} />);
      expect(screen.queryByTestId("orderpad-practice-exits")).not.toBeInTheDocument();
    });
  });

  describe("Exit now ticket", () => {
    const held = (quantity: number) => ({
      symbol: "NIFTY", exchange: "NSE", product: "MIS", quantity, averagePrice: 100, ltp: 101, pnl: 0, pnlPercent: 0,
    });
    const exitTicket = (openQuantity: number) => makeWidgetPanelProps({
      params: {
        symbol: "NIFTY", exchange: "NSE", action: "SELL", orderType: "LIMIT", price: 101, qty: openQuantity,
        product: "MIS", exitOnly: true, openQuantity,
      },
    });
    const line = () => screen.getAllByTestId("order-rule-line")[0];
    const fill = (quantity: number) => {
      fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: String(quantity) } });
      fireEvent.change(document.getElementById("orderpad-price") as HTMLInputElement, { target: { value: "101" } });
    };

    it("keeps the prefilled position size when the lot lookup lands", async () => {
      mockGetSymbol.mockResolvedValue({
        symbol: "NIFTY", name: "NIFTY", exchange: "NSE", instrumenttype: "FUTIDX", lotsize: 75, tick_size: 0.05,
      });
      render(<OrderPadWidget {...exitTicket(150)} />);
      await screen.findByText("Lot 75 · Max 1,800 per order");
      expect(Number((screen.getByLabelText("Quantity") as HTMLInputElement).value)).toBe(150);
    });

    it("fills one lot on a plain ticket when the lot lookup lands", async () => {
      mockGetSymbol.mockResolvedValue({
        symbol: "NIFTY", name: "NIFTY", exchange: "NSE", instrumenttype: "FUTIDX", lotsize: 75, tick_size: 0.05,
      });
      render(<OrderPadWidget {...makeWidgetPanelProps({ params: { symbol: "NIFTY", exchange: "NSE" } })} />);
      await screen.findByText("Lot 75 · Max 1,800 per order");
      expect(Number((screen.getByLabelText("Quantity") as HTMLInputElement).value)).toBe(75);
    });

    it("caps the quantity at the open position and says so", async () => {
      mockOpenPositions.rows = [held(4)];
      render(<OrderPadWidget {...exitTicket(4)} />);
      await screen.findByText("Lot 1 · Max 1,800 per order");
      const qty = screen.getByLabelText("Quantity") as HTMLInputElement;
      fireEvent.change(qty, { target: { value: "10" } });
      expect(Number(qty.value)).toBe(4);
      expect(line()).toHaveTextContent("Quantity reduced to 4, the open position.");
      expect(line()).toHaveAttribute("data-level", "warn");
    });

    it("blocks Place when the position has closed", async () => {
      mockOpenPositions.rows = [];
      render(<OrderPadWidget {...exitTicket(4)} />);
      await screen.findByText("Lot 1 · Max 1,800 per order");
      expect(line()).toHaveTextContent("Position is closed. Order not sent.");
      expect(line()).toHaveAttribute("data-level", "block");
      expect(screen.getByRole("button", { name: /practice sell/i })).toBeDisabled();
    });

    it("re-reads the position before sending and cuts the quantity to it", async () => {
      mockOpenPositions.rows = [held(4)];
      mockGetPositionbook.mockResolvedValue([held(2)]);
      render(<OrderPadWidget {...exitTicket(4)} />);
      await screen.findByText("Lot 1 · Max 1,800 per order");
      fill(4);

      fireEvent.click(screen.getByRole("button", { name: /practice sell/i }));
      await waitFor(() => expect(line()).toHaveTextContent("Quantity reduced to 2, the open position."));
      expect(Number((screen.getByLabelText("Quantity") as HTMLInputElement).value)).toBe(2);
      expect(mockPlaceOrder).not.toHaveBeenCalled();

      await reviewAndConfirmPractice(/practice sell/i);
      await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
      expect(mockPlaceOrder.mock.calls[0][0]).toMatchObject({ action: "SELL", quantity: 2, exitOnly: true });
    });

    it("sends nothing when the re-read finds the position flat", async () => {
      mockOpenPositions.rows = [held(4)];
      mockGetPositionbook.mockResolvedValue([]);
      render(<OrderPadWidget {...exitTicket(4)} />);
      await screen.findByText("Lot 1 · Max 1,800 per order");
      fill(4);

      fireEvent.click(screen.getByRole("button", { name: /practice sell/i }));
      await waitFor(() => expect(line()).toHaveTextContent("Position is closed. Order not sent."));
      expect(mockPlaceOrder).not.toHaveBeenCalled();
    });

    it("sends nothing when the position cannot be read", async () => {
      mockOpenPositions.rows = [held(4)];
      mockGetPositionbook.mockRejectedValue(new Error("down"));
      render(<OrderPadWidget {...exitTicket(4)} />);
      await screen.findByText("Lot 1 · Max 1,800 per order");
      fill(4);

      fireEvent.click(screen.getByRole("button", { name: /practice sell/i }));
      expect(await screen.findByText("Open position could not be read. Order not sent.")).toBeInTheDocument();
      expect(mockPlaceOrder).not.toHaveBeenCalled();
    });
  });

  it("uses the shared requested exit line on Practice while Laya is Down", async () => {
    selectedMode.current = "practice";
    useOperatorSignalStore.setState({ decisionStatus: "down" });
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder.mockResolvedValue({ orderId: "CLOSE-PRACTICE" });
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "10" } });

    fireEvent.click(screen.getByTestId("orderpad-close"));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SELL", quantity: 4 }),
      { mode: "practice" },
      { exit: true },
    );
    const acknowledgement = await screen.findByRole("alert");
    expect(acknowledgement).toHaveTextContent(
      "Exit requested. Check Positions and Orders for the result.",
    );
    expect(acknowledgement).not.toHaveTextContent(/closed|filled/i);
  });

  it("keeps Close reduce-only on a new explicit request, never offering Retry after a lost response", async () => {
    selectedMode.current = "live";
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder
      .mockRejectedValueOnce(new Error("Connection failed"))
      .mockResolvedValueOnce({ orderId: "CLOSE2" });
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "10" } });

    fireEvent.click(screen.getByTestId("orderpad-close"));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SELL", quantity: 4 }),
      { mode: "live" },
      { exit: true },
    );
    expect(await screen.findByTestId("order-pad-status-unknown")).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(screen.queryByTestId("order-pad-outcome")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    // The contract stays locked until a newer order read settles the lost exit.
    expect(screen.getByTestId("orderpad-close")).toBeDisabled();
    fireEvent.click(screen.getByTestId("orderpad-close"));
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("tells Practice a dropped submit is unknown and does not offer Retry", async () => {
    selectedMode.current = "practice";
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder.mockRejectedValueOnce(new Error("Connection failed. Check FlintTrade backend is running."));
    const listener = vi.fn();
    window.addEventListener("flinttrade:notify", listener);
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByTestId("orderpad-close"));

    const outcome = await screen.findByTestId("order-pad-status-unknown");
    expect(outcome).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(screen.queryByTestId("order-pad-outcome")).not.toBeInTheDocument();
    const unknownNotify = listener.mock.calls
      .map((call) => (call[0] as CustomEvent).detail)
      .find((detail) => detail?.title?.startsWith("Order status unknown"));
    expect(unknownNotify).toMatchObject({ category: "order", skipAccountRefresh: true });
    window.removeEventListener("flinttrade:notify", listener);
    expect(outcome.className).not.toMatch(/text-loss/);
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByText(/order failed|rejected|try again in a few seconds/i)).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("treats a Practice 500 without a broker result as unknown, not a rejection", async () => {
    selectedMode.current = "practice";
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      "FlintTrade backend error. Try again in a few seconds.",
      500,
      { status: "error", message: "Practice trading engine encountered an error" },
    ));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByTestId("orderpad-close"));

    const outcome = await screen.findByTestId("order-pad-status-unknown");
    expect(outcome).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(screen.queryByTestId("order-pad-outcome")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("still shows a confirmed Practice rejection as a rejection", async () => {
    selectedMode.current = "practice";
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      "Practice order rejected",
      400,
      { status: "error", message: "Practice order rejected", order_outcome: "rejected", reason: "broker_rejected" },
    ));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByTestId("orderpad-close"));

    const outcome = await screen.findByRole("alert");
    expect(outcome).toHaveTextContent("Practice order rejected");
    expect(outcome).not.toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("shows the Practice no-live-price refusal inside the review dialog", async () => {
    selectedMode.current = "practice";
    const refusal = practiceRefusal("practice_no_live_price", "NIFTY");
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      refusal,
      400,
      { status: "error", message: refusal },
    ));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", {
      name: /confirm (simulated practice|example) order/i,
    }));

    const dialog = screen.getByRole("dialog");
    const line = await within(dialog).findByRole("alert");
    expect(line).toHaveTextContent("No live price for NIFTY. Connect a broker.");
    expect(line).not.toHaveTextContent("{symbol}");
    expect(screen.queryByTestId("order-pad-status-unknown")).not.toBeInTheDocument();
  });

  // ── Lost submits: one request per intent, locked until a read settles it ──

  const LOST_SUBMITS: [string, () => Error][] = [
    ["a dropped connection", () => new TypeError("Failed to fetch")],
    ["a hang that ends in a timeout", () => new OrderApiError("Request timed out", 408, null)],
    ["an HTTP 500 after the broker accepted it", () => new OrderApiError("Internal Server Error", 500, null)],
  ];

  it.each(LOST_SUBMITS)("keeps Buy locked beside the unknown line after a Practice submit lost to %s", async (_label, lost) => {
    mockPlaceOrder.mockRejectedValueOnce(lost());
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice();

    const line = await screen.findByTestId("order-pad-status-unknown");
    expect(line).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(within(line).getByRole("button", { name: "Open Orders" })).toBeInTheDocument();
    expect(screen.queryByTestId("order-pad-outcome")).not.toBeInTheDocument();
    const statuses = screen.getAllByRole("status").filter((el) => el.textContent?.includes("Order status unknown"));
    expect(statuses).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    const buy = screen.getByRole("button", { name: /practice buy/i });
    expect(buy).toBeDisabled();
    fireEvent.click(buy);
    fireEvent.submit(buy.closest("form")!);
    await act(async () => {});
    expect(screen.queryByRole("dialog", { name: "Review Practice order" })).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("shows the unknown sentence and Open Orders beside a locked Buy without a bottom bar", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice();
    const line = await screen.findByTestId("order-pad-status-unknown");
    expect(within(line).getByRole("status")).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    expect(within(line).getByRole("button", { name: "Open Orders" })).toBeInTheDocument();
    expect(screen.queryByTestId("order-pad-outcome")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();
  });

  it("sends one Live place request for a fast double submit", async () => {
    selectedMode.current = "live";
    let release!: (value: { orderId: string }) => void;
    mockPlaceOrder.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    const place = screen.getByRole("button", { name: "Place BUY Order" });
    const form = place.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    fireEvent.submit(form);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    await act(async () => release({ orderId: "ONE" }));
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("unlocks only after a newer order read settles a lost submit", async () => {
    selectedMode.current = "live";
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError("Internal Server Error", 500, null));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    fireEvent.click(screen.getByRole("button", { name: "Place BUY Order" }));
    await screen.findByTestId("order-pad-status-unknown");
    expect(screen.getByRole("button", { name: "Place BUY Order" })).toBeDisabled();

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5_000)); });
    mockOpenOrders.isFetching = true;
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "2" } });
    await act(async () => {});
    mockOpenOrders.isFetching = false;
    mockOpenOrders.updatedAt = Date.now();
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "3" } });
    await waitFor(() => expect(screen.queryByTestId("order-pad-status-unknown")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Place BUY Order" })).not.toBeDisabled();
  }, 15_000);

  it("does not lock after a definite refusal", async () => {
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      "Practice order rejected",
      400,
      { status: "error", message: "Practice order rejected", order_outcome: "rejected", reason: "broker_rejected" },
    ));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice();
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("Practice order rejected");
    expect(screen.queryByTestId("order-pad-status-unknown")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /practice buy/i })).not.toBeDisabled();
  });

  it("keeps GTT visible and disabled", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    const gtt = screen.getByRole("button", { name: "GTT" });
    expect(gtt).toBeDisabled();
    expect(gtt).toHaveAttribute("title", "GTT orders aren't supported right now.");
  });

  it("shows the GTT refusal when a stale client is rejected", async () => {
    mockPlaceOrder.mockRejectedValue(new OrderApiError("rejected", 422, {
      code: "gtt_unsupported",
      message: "Not placed. GTT orders aren't supported right now.",
    }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice(/practice buy/i);
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Not placed. GTT orders aren't supported right now.",
    );
  });

  it("shows the unreadable-book exit refusal", async () => {
    mockPlaceOrder.mockRejectedValue(new OrderApiError("rejected", 409, {
      code: "exit_orders_unreadable",
      message: "Not placed. Broker orders for NIFTY are unavailable. Reconcile them before another exit.",
    }));
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice(/practice buy/i);
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Not placed. Broker orders for NIFTY are unavailable. Reconcile them before another exit.",
    );
  });

  it("does not send Close while an exit for the contract is pending", async () => {
    mockOpenPositions.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      quantity: 4,
      averagePrice: 100,
      ltp: 101,
      pnl: 4,
      pnlPercent: 1,
    }];
    mockOpenOrders.rows = [{
      symbol: "NIFTY",
      exchange: "NSE",
      product: "MIS",
      action: "SELL",
      status: "OPEN",
    }];
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    expect(screen.getByTestId("exit-already-pending")).toHaveTextContent(
      "Not placed. An exit for NIFTY is already pending. Wait for it to fill, or cancel it and try again.",
    );
    const close = screen.getByTestId("orderpad-close");
    expect(close).toBeDisabled();
    fireEvent.click(close);
    expect(mockPlaceOrder).not.toHaveBeenCalled();  });

  it("shows tighter Degraded limits without Blocked chrome", async () => {
    useOperatorSignalStore.setState({ decisionStatus: "degraded" });
    render(<OrderPadWidget {...defaultProps} />);
    const note = await screen.findByTestId("laya-degraded-limits");
    expect(note).toHaveTextContent("Decision model degraded. Tighter limits apply.");
    expect(note).not.toHaveTextContent("Blocked");
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeEnabled();
  });

  it("shows success toast after submitting a valid order", async () => {
    const { placeOrder } = await import("@/services/api");
    vi.mocked(placeOrder).mockResolvedValue({ orderId: "TEST001" });

    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");

    // Practice requires an explicit review before the existing placement path.
    await reviewAndConfirmPractice(/practice buy/i);

    // Toast appears with order ID
    await screen.findByRole("alert");
    expect(screen.getByRole("alert")).toHaveTextContent(/TEST001/i);
  });

  it("emits an order notification to the central log on success", async () => {
    const { placeOrder } = await import("@/services/api");
    vi.mocked(placeOrder).mockResolvedValue({ orderId: "TEST001" });

    const listener = vi.fn();
    window.addEventListener("flinttrade:notify", listener);

    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice(/practice buy/i);
    await screen.findByRole("alert");

    expect(listener).toHaveBeenCalled();
    const detail = (listener.mock.calls[0][0] as CustomEvent).detail;
    expect(detail.category).toBe("order");
    expect(detail.title).toMatch(/order placed/i);
    window.removeEventListener("flinttrade:notify", listener);
  });

  it("feeds the live LTP as the price for a Practice MARKET order", async () => {
    // The paper engine rejects a zero-price market fill (it would fabricate a
    // fill at 0.0), so a Practice MARKET order must carry the live LTP.
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 250.5 });
    vi.mocked(placeOrder).mockResolvedValue({ orderId: "TEST001" });

    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");
    await reviewAndConfirmPractice(/practice buy/i);
    await screen.findByRole("alert");

    expect(placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({ orderType: "MARKET", price: 250.5 }),
      { mode: "practice" },
    );
  });
});

// ---------------------------------------------------------------------------
// Options price prefill — the LIMIT/SL price must come from the option's own
// live premium, never from strike arithmetic. Regression for the bug where a
// strike-gap-rounded transform of the premium was written into the price
// field, producing economically absurd limit prices.
// ---------------------------------------------------------------------------

describe("OrderPadWidget options premium prefill", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    selectedMode.current = "practice";
  });

  function renderOptionsPad(): void {
    render(
      <OrderPadWidget
        {...makeWidgetPanelProps({
          params: { symbol: "NIFTY28MAR2422000CE", exchange: "NFO" },
        })}
      />,
    );
  }

  it("prefills the LIMIT price with the option premium, not a strike-like value", () => {
    // Premium ₹623.45 — the old bug would have written 600/1600-style strike
    // numbers (gap-rounded ± offsets) into the price field.
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 623.45 });
    renderOptionsPad();

    fireEvent.click(screen.getByRole("radio", { name: "LIMIT" }));

    const priceInput = document.getElementById("orderpad-price") as HTMLInputElement;
    expect(Number(priceInput.value)).toBe(623.45);
  });

  it("shows the sandbox premium hint on options exchanges in Practice", () => {
    selectedMode.current = "practice";
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 623.45 });
    renderOptionsPad();

    expect(screen.getByText("Option Premium")).toBeInTheDocument();
    expect(screen.getByText(/Practice premium ₹623.45/)).toBeInTheDocument();
  });

  it("labels Explore option premium as sample, not Live", () => {
    selectedMode.current = "explore";
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 623.45 });
    renderOptionsPad();

    expect(screen.getByText(/Example premium ₹623.45/)).toBeInTheDocument();
    expect(screen.queryByText(/Live premium/i)).not.toBeInTheDocument();
  });

  it("leaves the price empty and asks for manual entry when no premium is available", () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue(null);
    renderOptionsPad();

    fireEvent.click(screen.getByRole("radio", { name: "LIMIT" }));

    const priceInput = document.getElementById("orderpad-price") as HTMLInputElement;
    expect(priceInput.value).toBe("");
    expect(screen.getByText(/premium unavailable\. Enter a limit price\./i)).toBeInTheDocument();
  });

  it("does not render the removed strike-offset selector", () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 623.45 });
    renderOptionsPad();

    expect(screen.queryByText("Strike Offset")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// F&O lot-multiple validation — quantity on derivative exchanges (NFO/BFO/
// MCX/CDS) must be a positive multiple of the instrument's lot size, and
// submission fails closed when the lot size is unknown for a derivative.
// ---------------------------------------------------------------------------

describe("OrderPadWidget F&O lot-size validation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    selectedMode.current = "practice";
    vi.spyOn(jotai, "useAtomValue").mockReturnValue(null);
    mockPlaceOrder.mockReset();
    mockPlaceOrder.mockResolvedValue({ orderId: "TEST001" });
    mockGetSymbol.mockReset();
    // Selected-contract metadata controls the lot, regardless of underlying rows.
    setInstrumentLotRows([]);
  });

  function renderNfoPad(): void {
    render(
      <OrderPadWidget
        {...makeWidgetPanelProps({
          params: { symbol: "NIFTY28MAR2422000CE", exchange: "NFO" },
        })}
      />,
    );
  }

  it("blocks submission when the quantity is not a lot multiple on NFO", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();

    // Lot size loads asynchronously; qty auto-fills to one lot.
    await screen.findByText("Lot 75 · Max 1,800 per order");

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const messages = await screen.findAllByText("Quantity must be a multiple of the lot size (75).");
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("fails closed when the lot size is unknown for a derivative exchange", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol not found"));
    renderNfoPad();

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const refusal = "Not placed. The lot size for NIFTY isn't verified.";
    const messages = await screen.findAllByText(refusal);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/lot size unknown/i)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("uses selected-contract metadata rather than another master contract", async () => {
    setInstrumentLotRows([
      {
        SEM_SMST_SECURITY_ID: "CACHE-NIFTY",
        SEM_CUSTOM_SYMBOL: "NIFTY",
        SEM_INSTRUMENT_NAME: "FUTIDX",
        SEM_TRADING_SYMBOL: "NIFTY-Oct2026-FUT",
        SEM_EXPIRY_DATE: "2099-12-31",
        SEM_LOT_UNITS: "65",
      },
    ]);
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();

    await screen.findByText("Lot 75 · Max 1,800 per order");
    expect(screen.queryByText("Lot: 65")).not.toBeInTheDocument();
    expect(mockGetSymbol).toHaveBeenCalledWith("NIFTY28MAR2422000CE", "NFO");
  });

  it("uses the selected later expiry's lot during a revision window", async () => {
    setInstrumentLotRows([
      {
        SEM_SMST_SECURITY_ID: "SYNTHETIC-OCT", SEM_CUSTOM_SYMBOL: "NIFTY",
        SEM_INSTRUMENT_NAME: "FUTIDX", SEM_TRADING_SYMBOL: "NIFTY-OCT2099-FUT",
        SEM_EXPIRY_DATE: "2099-10-27", SEM_LOT_UNITS: "75",
      },
      {
        SEM_SMST_SECURITY_ID: "SYNTHETIC-NOV", SEM_CUSTOM_SYMBOL: "NIFTY",
        SEM_INSTRUMENT_NAME: "FUTIDX", SEM_TRADING_SYMBOL: "NIFTY-NOV2099-FUT",
        SEM_EXPIRY_DATE: "2099-11-24", SEM_LOT_UNITS: "65",
      },
    ]);
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-NOV2099-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-NOV2099-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 1,755 per order");
    expect(mockGetSymbol).toHaveBeenCalledWith("NIFTY-NOV2099-FUT", "NFO");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    expect(qtyInput).toHaveValue(65);
    fireEvent.change(qtyInput, { target: { value: "75" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect((await screen.findAllByText("Quantity must be a multiple of the lot size (65).")).length).toBeGreaterThanOrEqual(1);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("does not treat an underlying row as proof when contract lookup fails", async () => {
    setInstrumentLotRows([
      { UNDERLYING_SYMBOL: "NIFTY", SEM_LOT_UNITS: "75" },
    ]);
    mockGetSymbol.mockRejectedValue(new Error("selected contract unavailable"));
    renderNfoPad();
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const refusal = "Not placed. The lot size for NIFTY isn't verified.";
    expect((await screen.findAllByText(refusal)).length).toBeGreaterThanOrEqual(1);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it.each([
    { symbol: "NIFTY25APR2422000CE", exchange: "NFO" },
    { symbol: "NIFTY28MAR2422000CE", exchange: "BFO" },
    { symbol: "", exchange: "NFO" },
    { symbol: "NIFTY28MAR2422000CE", exchange: "" },
  ])("refuses lot metadata for a different or missing identity: $symbol / $exchange", async (identity) => {
    mockGetSymbol.mockResolvedValue({
      ...identity, name: "NIFTY", instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await waitFor(() => expect(mockGetSymbol).toHaveBeenCalledWith("NIFTY28MAR2422000CE", "NFO"));
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const refusal = "Not placed. The lot size for NIFTY isn't verified.";
    expect((await screen.findAllByText(refusal)).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Lot 75 · Max 1,800 per order")).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("clears a NIFTY lot-multiple refusal when quantity changes, then opens the review", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05, freezeQty: 3510,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 3,510 per order");

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    const lotMessage = "Quantity must be a multiple of the lot size (65).";
    fireEvent.change(qtyInput, { target: { value: "100" } });
    expect(screen.queryByText(lotMessage)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect((await screen.findAllByText(lotMessage)).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();

    fireEvent.change(qtyInput, { target: { value: "130" } });
    await waitFor(() => expect(screen.queryByText(lotMessage)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("dialog", { name: /review practice order/i })).toBeInTheDocument();
    expect(screen.queryByText(lotMessage)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("clears a freeze refusal when quantity returns to the freeze maximum", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05, freezeQty: 3510,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 3,510 per order");

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    const freezeMessage = "Max 3,510 per order for NIFTY. Place smaller orders.";
    fireEvent.change(qtyInput, { target: { value: "3575" } });
    expect(screen.queryByText(freezeMessage)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(freezeMessage);
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();

    fireEvent.change(qtyInput, { target: { value: "3510" } });
    await waitFor(() => expect(screen.queryByText(freezeMessage)).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("dialog", { name: /review practice order/i })).toBeInTheDocument();
    expect(screen.queryByText(freezeMessage)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("clears a quantity-check refusal when the instrument changes", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05, freezeQty: 3510,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 3,510 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const lotMessage = "Quantity must be a multiple of the lot size (65).";
    expect((await screen.findAllByText(lotMessage)).length).toBeGreaterThanOrEqual(1);

    act(() => {
      window.dispatchEvent(new CustomEvent("flinttrade:orderPadPrefill", {
        detail: {
          tabId: "test-panel",
          nonce: "instrument-change",
          params: { symbol: "SBIN", exchange: "NSE", action: "BUY" },
        },
      }));
    });
    await waitFor(() => expect(screen.queryByText(lotMessage)).not.toBeInTheDocument());
    expect(screen.getByDisplayValue("SBIN")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
  });

  it("shows the freeze-quantity refusal on the pad and does not open a review", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "3525" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Max 1,800 per order for NIFTY. Place smaller orders.",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["SENSEX26DEC85000CE", "SENSEX", 20, 1000, "1,000", "OPTIDX"],
    ["SENSEX26DECFUT", "SENSEX", 20, 500, "500", "FUTIDX"],
    ["BANKEX26DEC60000CE", "BANKEX", 30, 900, "900", "OPTIDX"],
    ["BANKEX26DECFUT", "BANKEX", 30, 600, "600", "FUTIDX"],
    ["SENSEX5026DEC30000CE", "SENSEX50", 75, 1800, "1,800", "OPTIDX"],
    ["SENSEX5026DECFUT", "SENSEX50", 75, 1800, "1,800", "FUTIDX"],
  ])("refuses %s one lot above the BSE freeze value and reviews it at the limit", async (
    symbol, name, lot, limit, shown, type,
  ) => {
    mockGetSymbol.mockResolvedValue({
      symbol, name, exchange: "BFO", instrumenttype: type, lotsize: lot, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol, exchange: "BFO" },
    })} />);
    await screen.findByText(`Lot ${lot} · Max ${shown} per order`);
    fireEvent.click(screen.getByRole("radio", { name: "LIMIT" }));
    fireEvent.change(document.getElementById("orderpad-price") as HTMLInputElement, { target: { value: "200" } });
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;

    fireEvent.change(qtyInput, { target: { value: String(limit + lot) } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Max ${shown} per order for ${name}. Place smaller orders.`);
    expect(alert).toHaveClass("text-loss");
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();

    fireEvent.change(qtyInput, { target: { value: String(limit) } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("dialog", { name: /review practice order/i })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reserves a full-width two-line row for the quantity refusal so the pad below does not shift", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");

    const errorRow = document.getElementById("orderpad-qty-error");
    expect(errorRow).toBeInstanceOf(HTMLElement);
    expect(errorRow).toHaveClass("min-h-8", "text-xxs");
    expect(errorRow?.className).not.toMatch(/truncate|line-clamp|overflow-hidden|text-ellipsis/);
    expect(errorRow).not.toHaveAttribute("role");
    expect(errorRow?.previousElementSibling).toHaveClass("grid", "grid-cols-2");

    const hint = document.getElementById("orderpad-qty-hint");
    expect(hint).toHaveClass("min-h-8", "text-xs", "leading-4");
    expect(hint?.className).not.toMatch(/truncate|line-clamp|overflow-hidden|text-ellipsis|whitespace-nowrap/);

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "3525" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const refusal = "Max 1,800 per order for NIFTY. Place smaller orders.";
    const alert = await screen.findByRole("alert");
    expect(alert).toBe(errorRow);
    expect(alert).toHaveTextContent(refusal);
    expect(alert).toHaveClass("min-h-8", "text-xxs", "text-loss");
    expect(alert.className).not.toMatch(/truncate|line-clamp|overflow-hidden|text-ellipsis/);
    expect(alert.previousElementSibling).toHaveClass("grid", "grid-cols-2");
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("uses the selected contract freeze quantity ahead of the index table", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "BANKNIFTY-OCT2026-FUT", name: "BANKNIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 30, tick_size: 0.05, freezeQty: 90,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "BANKNIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 30 · Max 90 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Max 90 per order for BANKNIFTY. Place smaller orders.",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("shows the same freeze refusal under Quantity in Live", async () => {
    selectedMode.current = "live";
    useOperatorSignalStore.setState({ decisionStatus: "ready", layaPracticeStatus: "ready" });
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "3525" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /place buy order/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Max 1,800 per order for NIFTY. Place smaller orders.",
    );
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("submits when the quantity is an exact lot multiple", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "150" } });
    // Options open as a limit ticket, so the order needs a price.
    fireEvent.change(document.getElementById("orderpad-price") as HTMLInputElement, { target: { value: "100" } });
    await reviewAndConfirmPractice(/practice buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "NIFTY28MAR2422000CE", exchange: "NFO", quantity: 150, orderType: "LIMIT", price: 100,
      }),
      { mode: "practice" },
    );
  });

  it("opens an option ticket as a limit order and refuses market on the reserved line", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");
    expect(screen.getByRole("radio", { name: "LIMIT" })).toBeChecked();
    const place = screen.getByRole("button", { name: /practice buy/i });
    expect(place).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: "MARKET" }));
    const line = document.getElementById("orderpad-rule-line") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent(
      "Market orders aren't accepted on options. Use a limit price.",
    ));
    expect(line).toHaveAttribute("role", "alert");
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "SL-M" }));
    await waitFor(() => expect(line).toHaveTextContent(
      "Stop-market orders aren't accepted on options. Use stop-limit.",
    ));
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("refuses a BSE stop-loss limit too far from its trigger without changing the price", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "SENSEX27NOV2680000CE", name: "SENSEX", exchange: "BFO",
      instrumenttype: "OPTIDX", lotsize: 20, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "SENSEX27NOV2680000CE", exchange: "BFO" },
    })} />);
    fireEvent.click(screen.getByRole("radio", { name: "SL" }));
    const priceInput = document.getElementById("orderpad-price") as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "39.95" } });
    fireEvent.change(document.getElementById("orderpad-trig-price") as HTMLInputElement, { target: { value: "50" } });
    const line = document.getElementById("orderpad-rule-line") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent("Stop-loss limit must be within ₹10 of trigger."));
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeDisabled();
    expect(priceInput.value).toBe("39.95");

    fireEvent.change(priceInput, { target: { value: "40" } });
    await waitFor(() => expect(line).not.toHaveTextContent("Stop-loss limit"));
  });

  it("warns about a price outside the band but leaves Place enabled", async () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 100 });
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");
    const priceInput = document.getElementById("orderpad-price") as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "200" } });
    const line = document.getElementById("orderpad-rule-line") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent("Price may be outside the exchange band (₹60–₹140)."));
    expect(line).toHaveAttribute("data-level", "warn");
    expect(line).not.toHaveAttribute("role", "alert");
    expect(screen.getByRole("button", { name: /practice buy/i })).toBeEnabled();
    expect(priceInput.value).toBe("200");
  });

  it("shows a server rule refusal on the reserved line", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY28MAR2422000CE", name: "NIFTY", exchange: "NFO",
      instrumenttype: "OPTIDX", lotsize: 75, tick_size: 0.05,
    });
    mockPlaceOrder.mockRejectedValueOnce(new OrderApiError(
      "FlintTrade · Position is closed. Order not sent.",
      400,
      {
        code: "order_rule_blocked",
        message: "FlintTrade · Position is closed. Order not sent.",
        rule_results: [
          { level: "block", source: "FlintTrade", rule_id: "exit-position-closed", message: "Position is closed. Order not sent." },
          { level: "warn", source: "Exchange", rule_id: "nse-limit-price-protection-options", message: "Price may be outside the exchange band (₹60–₹140)." },
        ],
      },
    ));
    renderNfoPad();
    await screen.findByText("Lot 75 · Max 1,800 per order");
    fireEvent.change(document.getElementById("orderpad-price") as HTMLInputElement, { target: { value: "300" } });
    await reviewAndConfirmPractice(/practice buy/i);
    const line = document.getElementById("orderpad-rule-line") as HTMLElement;
    await waitFor(() => expect(line).toHaveTextContent("Position is closed. Order not sent."));
    fireEvent.click(screen.getByTestId("order-rule-more"));
    expect(screen.getByTestId("order-rule-list")).toHaveTextContent("Exchange · Price may be outside the exchange band (₹60–₹140).");
  });

  it("refuses NIFTY 1801 and a pasted 1800 with the lot-aligned cap only", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 1,755 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    const overMax = "Max 1,755 per order for NIFTY. Place smaller orders.";
    const lotMessage = "Quantity must be a multiple of the lot size (65).";

    fireEvent.change(qtyInput, { target: { value: "1800" } });
    expect(qtyInput).toHaveValue(1800);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(overMax);
    expect(screen.queryByText(lotMessage)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(qtyInput).toHaveValue(1800);

    fireEvent.change(qtyInput, { target: { value: "1801" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(overMax);
    expect(screen.queryByText(lotMessage)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("snaps arrow keys and stepper buttons onto the next lot", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 1,755 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    const increase = screen.getByRole("button", { name: "Increase Quantity" });
    const decrease = screen.getByRole("button", { name: "Decrease Quantity" });

    fireEvent.change(qtyInput, { target: { value: "100" } });
    fireEvent.keyDown(qtyInput, { key: "ArrowUp" });
    expect(qtyInput).toHaveValue(130);
    fireEvent.change(qtyInput, { target: { value: "100" } });
    fireEvent.click(increase);
    expect(qtyInput).toHaveValue(130);

    fireEvent.change(qtyInput, { target: { value: "1801" } });
    fireEvent.keyDown(qtyInput, { key: "ArrowDown" });
    expect(qtyInput).toHaveValue(1755);
    fireEvent.change(qtyInput, { target: { value: "1801" } });
    fireEvent.click(decrease);
    expect(qtyInput).toHaveValue(1755);

    fireEvent.change(qtyInput, { target: { value: "1800" } });
    fireEvent.keyDown(qtyInput, { key: "ArrowDown" });
    expect(qtyInput).toHaveValue(1755);
    fireEvent.change(qtyInput, { target: { value: "1800" } });
    fireEvent.click(decrease);
    expect(qtyInput).toHaveValue(1755);

    fireEvent.change(qtyInput, { target: { value: "1755" } });
    fireEvent.keyDown(qtyInput, { key: "ArrowUp" });
    expect(qtyInput).toHaveValue(1755);
    expect(increase).toBeDisabled();
    fireEvent.click(increase);
    expect(qtyInput).toHaveValue(1755);

    fireEvent.change(qtyInput, { target: { value: "65" } });
    fireEvent.keyDown(qtyInput, { key: "ArrowDown" });
    expect(qtyInput).toHaveValue(65);
    fireEvent.click(decrease);
    expect(qtyInput).toHaveValue(65);
  });

  it("stops the quantity stepper at the lot-aligned cap", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY-OCT2026-FUT", name: "NIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 65, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 65 · Max 1,755 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "1690" } });
    fireEvent.click(screen.getByRole("button", { name: "Increase Quantity" }));
    expect(qtyInput).toHaveValue(1755);
    expect(screen.getByRole("button", { name: "Increase Quantity" })).toBeDisabled();
    fireEvent.keyDown(qtyInput, { key: "ArrowUp" });
    expect(qtyInput).toHaveValue(1755);
  });

  it("refuses BANKNIFTY 601 with the lot-aligned cap and keeps a non-lot under the cap", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "BANKNIFTY-OCT2026-FUT", name: "BANKNIFTY", exchange: "NFO",
      instrumenttype: "FUTIDX", lotsize: 30, tick_size: 0.05,
    });
    render(<OrderPadWidget {...makeWidgetPanelProps({
      params: { symbol: "BANKNIFTY-OCT2026-FUT", exchange: "NFO" },
    })} />);
    await screen.findByText("Lot 30 · Max 600 per order");
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "601" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Max 600 per order for BANKNIFTY. Place smaller orders.",
    );
    expect(screen.queryByText("Quantity must be a multiple of the lot size (30).")).not.toBeInTheDocument();

    fireEvent.change(qtyInput, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Quantity must be a multiple of the lot size (30).",
    );
    expect(screen.queryByText(
      "Max 600 per order for BANKNIFTY. Place smaller orders.",
    )).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("does not apply the lot constraint to equity exchanges", async () => {
    // Equity NSE with a failed symbol lookup — no lot constraint applies.
    mockGetSymbol.mockRejectedValue(new Error("lookup unavailable"));
    render(<OrderPadWidget {...defaultProps} />);

    await reviewAndConfirmPractice(/practice buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ exchange: "NSE", quantity: 1 }),
      { mode: "practice" },
    );
  });
});

// ---------------------------------------------------------------------------
// Shared pre-trade guards (lib/orderGuards). The pad previously had no
// explore-mode block of its own, sent LIMIT orders with a ₹0 price, and
// discarded the disclosed quantity the operator typed.
// ---------------------------------------------------------------------------

describe("OrderPadWidget shared pre-trade guards", () => {
  beforeEach(() => {
    mockPlaceOrder.mockReset();
    mockPlaceOrder.mockResolvedValue({ orderId: "OP001" });
    mockGetSymbol.mockReset();
    mockGetSymbol.mockImplementation(async (symbol, exchange) => ({
      symbol, name: symbol, exchange, instrumenttype: "EQ", lotsize: 1, tick_size: 0.05,
    }));
    selectedMode.current = "practice";
  });

  it("opens the sample review from Explore Sample Buy without requiring a broker", async () => {
    selectedMode.current = "explore";
    render(<OrderPadWidget {...defaultProps} />);

    expect(screen.getByRole("button", { name: /example buy/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /practice buy/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /example buy/i }));

    expect(await screen.findByRole("dialog", { name: /review example order/i })).toBeInTheDocument();
    expect(screen.queryByText(/connect a broker to place orders/i)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("confirms an Explore Sample Buy on the paper path, never as a live order", async () => {
    selectedMode.current = "explore";
    mockPlaceOrder.mockResolvedValue({ orderId: "SAMPLE-EXPLORE" });
    render(<OrderPadWidget {...defaultProps} />);

    await reviewAndConfirmPractice(/example buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "NIFTY", action: "BUY" }),
      { mode: "practice" },
    );
    expect(mockPlaceOrder.mock.calls[0][1]).not.toEqual({ mode: "live" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/SAMPLE-EXPLORE/i);
  });

  it("refuses a LIMIT order with no price instead of sending it at zero", async () => {
    render(<OrderPadWidget {...defaultProps} />);

    fireEvent.click(screen.getByRole("radio", { name: "LIMIT" }));
    const priceInput = document.getElementById("orderpad-price") as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const messages = await screen.findAllByText(/price above zero/i);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("sends the disclosed quantity the operator typed", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await screen.findByText("Lot 1 · Max 1,800 per order");

    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "100" } });
    const discInput = document.getElementById("orderpad-disc-qty") as HTMLInputElement;
    fireEvent.change(discInput, { target: { value: "25" } });
    await reviewAndConfirmPractice(/practice buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 100, disclosedQuantity: 25 }),
      { mode: "practice" },
    );
  });

  it("omits the disclosed quantity when the operator leaves it blank", async () => {
    render(<OrderPadWidget {...defaultProps} />);

    await reviewAndConfirmPractice(/practice buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder.mock.calls[0][0]).not.toHaveProperty("disclosedQuantity");
  });
});

// ---------------------------------------------------------------------------
// Practice-only order review/confirm stage
// Distinct stage, not a generic dialog. Explicit instrument/side/type/qty/price/exposure.
// Simulated/no-broker copy. Edits/back invalidate. Final confirm revalidates mode+intent.
// Covers mode switch while open, double submit, stale intent (no native call), accessible labels.
// ---------------------------------------------------------------------------
describe("OrderPadWidget Practice review/confirm stage", () => {
  beforeEach(() => {
    useOperatorSignalStore.setState({ decisionStatus: "ready", layaPracticeStatus: "ready" });
    mockPlaceOrder.mockReset();
    mockPlaceOrder.mockResolvedValue({ orderId: "PRAC001" });
    mockGetSymbol.mockReset();
    mockGetSymbol.mockImplementation(async (symbol, exchange) => ({
      symbol, name: symbol, exchange, instrumenttype: "EQ", lotsize: 1, tick_size: 0.05,
    }));
    selectedMode.current = "practice";
  });

  it("renders distinct Practice review stage with exact details and simulated/no-broker copy before any placement", async () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 250.5 });
    render(<OrderPadWidget {...defaultProps} />);

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const review = await screen.findByRole("dialog", { name: /review practice order/i });
    const reviewQueries = within(review);
    expect(reviewQueries.getByText("NIFTY · NSE")).toBeInTheDocument();
    expect(reviewQueries.getByText("BUY")).toBeInTheDocument();
    expect(reviewQueries.getByText("MARKET")).toBeInTheDocument();
    expect(reviewQueries.getByText("1")).toBeInTheDocument();
    expect(reviewQueries.getByText("₹250.50 (estimated fill)")).toBeInTheDocument();
    expect(reviewQueries.getByText("₹250.50")).toBeInTheDocument();
    expect(reviewQueries.getByText("Confirm places this simulated order.")).toBeInTheDocument();
    expect(reviewQueries.queryByText(/Explore records a sample fill/i)).not.toBeInTheDocument();
    expect(reviewQueries.queryByText(/sandboxengine/i)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("submits the exact reviewed snapshot only after final confirmation", async () => {
    vi.spyOn(jotai, "useAtomValue").mockReturnValue({ ltp: 250.5 });
    render(<OrderPadWidget {...defaultProps} />);

    await reviewAndConfirmPractice(/practice buy/i);

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      {
        symbol: "NIFTY",
        exchange: "NSE",
        action: "BUY",
        product: "MIS",
        orderType: "MARKET",
        quantity: 1,
        price: 250.5,
        priceBasis: "ltp",
        triggerPrice: 0,
        strategy: "FlintOrderPad",
        rationale: "",
      },
      { mode: "practice" },
    );
  });

  it("Back invalidates the review and a later edit requires a fresh review", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await vi.waitFor(() => expect((document.getElementById("orderpad-qty") as HTMLInputElement).value).toBe("1"));

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    await screen.findByRole("dialog", { name: /review practice order/i });
    fireEvent.click(screen.getByRole("button", { name: "Back to edit" }));

    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    const qtyInput = document.getElementById("orderpad-qty") as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));

    const freshReview = await screen.findByRole("dialog", { name: /review practice order/i });
    expect(within(freshReview).getByText("3")).toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("invalidates an open review as soon as the form intent is edited", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    await vi.waitFor(() => expect((document.getElementById("orderpad-qty") as HTMLInputElement).value).toBe("1"));

    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    await screen.findByRole("dialog", { name: /review practice order/i });
    fireEvent.change(document.getElementById("orderpad-qty") as HTMLInputElement, { target: { value: "2" } });

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/order details changed/i);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("invalidates an open review when the selected mode switches away from Practice", async () => {
    const props = makeWidgetPanelProps();
    const view = render(<OrderPadWidget {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    await screen.findByRole("dialog", { name: /review practice order/i });

    selectedMode.current = "live";
    view.rerender(<OrderPadWidget {...props} params={{ channel: "blue" }} />);

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/mode changed/i);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("re-queries mode at final confirm and blocks a switch React has not rendered yet", async () => {
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const confirm = await screen.findByRole("button", { name: /confirm simulated practice order/i });

    act(() => {
      useModeStore.setState({ mode: "live" });
      // The review is still committed: confirm must read the store before
      // React renders the subscription update and removes this button.
      expect(confirm).toBeInTheDocument();
      expect(screen.getByRole("dialog", { name: /review practice order/i })).toBeVisible();
      fireEvent.click(confirm);
      expect(mockPlaceOrder).not.toHaveBeenCalled();
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/mode changed/i);
    expect(screen.getByRole("alert").closest("[role='dialog']")).toBeNull();
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("closes the review and shows a placement mode mismatch on the pad", async () => {
    mockPlaceOrder.mockRejectedValue(new OrderPreflightRefusal(
      "Order blocked: mode changed from Practice to Live before submission.",
    ));
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    fireEvent.click(await screen.findByRole("button", { name: /confirm simulated practice order/i }));

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Order blocked: mode changed from Practice to Live before submission.");
    expect(alert.closest("[role='dialog']")).toBeNull();
  });

  it("pins Practice authority into placeOrder so a mid-flight mode flip cannot retarget Live", async () => {
    let resolveOrder!: (value: { orderId: string }) => void;
    mockPlaceOrder.mockImplementation(() => new Promise((resolve) => {
      resolveOrder = resolve;
    }));
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const confirm = await screen.findByRole("button", { name: /confirm simulated practice order/i });

    fireEvent.click(confirm);
    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "NIFTY", action: "BUY" }),
      { mode: "practice" },
    );

    selectedMode.current = "live";
    await act(async () => {
      resolveOrder({ orderId: "PRAC-PIN" });
      await Promise.resolve();
    });
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("does not leave a Practice review payload available for a later Live retry", async () => {
    const props = makeWidgetPanelProps();
    const view = render(<OrderPadWidget {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    await screen.findByRole("dialog", { name: /review practice order/i });

    selectedMode.current = "live";
    view.rerender(<OrderPadWidget {...props} params={{ channel: "blue" }} />);
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    });

    // No placement occurred from the invalidated Practice review, and Live
    // must not inherit a Practice lastParams payload for toast retry.
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("blocks double confirmation while the sandbox request is in flight", async () => {
    let resolveOrder!: (value: { orderId: string }) => void;
    mockPlaceOrder.mockImplementation(() => new Promise((resolve) => {
      resolveOrder = resolve;
    }));
    render(<OrderPadWidget {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /practice buy/i }));
    const confirm = await screen.findByRole("button", { name: /confirm simulated practice order/i });

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect(confirm).toBeDisabled();
    await act(async () => {
      resolveOrder({ orderId: "PRAC001" });
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
  });

  it("leaves the existing Live placement behaviour untouched and never opens Practice review", async () => {
    selectedMode.current = "live";
    render(<OrderPadWidget {...defaultProps} />);

    fireEvent.click(screen.getByRole("button", { name: /place buy order/i }));

    await vi.waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "NIFTY", action: "BUY" }),
      { mode: "live" },
    );
    expect(screen.queryByRole("dialog", { name: /review practice order/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/connect a broker to place orders/i)).not.toBeInTheDocument();
  });

  it("shows the Muhurat after-market-order note before the F&O open", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-08T08:30:00.000Z")); // 14:00 IST
    render(<OrderPadWidget {...defaultProps} />);
    expect(screen.getByTestId("muhurat-amo-note")).toHaveTextContent(
      "14:02 IST, 3 minutes before pre-open",
    );
    expect(screen.getByTestId("muhurat-amo-note")).toHaveTextContent(
      "4 minutes before the 14:20 normal open",
    );
    vi.useRealTimers();
  });
});
