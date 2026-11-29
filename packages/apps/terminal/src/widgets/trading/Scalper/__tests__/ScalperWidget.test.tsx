/**
 * ScalperWidget.test.tsx
 *
 * Tests for the Scalper trading widget.
 * Verifies rendering, CE/PE sections, quantity controls, runtime lot-size
 * resolution (symbol master → resolver route → fail closed), and the
 * optional SL/Target bracket legs through the gated bracket endpoint.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/instrumentLots", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const actual = await vi.importActual<typeof import("@/lib/instrumentLots")>("@/lib/instrumentLots");
  const revision = JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../../../../core/core/tests/data/instrument_lot_revision_window.json",
      ),
      "utf8",
    ),
  ) as { rows: Parameters<typeof actual.contractsFromRows>[0] };
  return {
    ...actual,
    scalperLotLabel: (underlying: string) => actual.scalperLotLabel(underlying, revision.rows, "2026-09-01"),
  };
});
import { act, render as rtlRender, renderHook, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { createStore, Provider } from "jotai";
import { selectedSymbolAtom } from "@/atoms/marketAtoms";
import { broadcastInstrument, DEFAULT_CHANNEL_ID } from "@/services/fdc3/channels";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { EXPLORE_SCALPER_ORDER_HELPER } from "../exploreGate";
import { tabTo } from "@/test-utils/tabTo";
import useGlobalKeys from "@/hooks/useGlobalKeys";
import { LOT_SIZE_MASTER_HINT } from "../types";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import WatchlistWidget from "@/widgets/utility/Watchlist/WatchlistWidget";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockModeStore = vi.hoisted(() => vi.fn());
const mockPlaceOrder = vi.hoisted(() => vi.fn());
const mockCancelAllOrders = vi.hoisted(() => vi.fn());
const mockExitAllPositions = vi.hoisted(() => vi.fn());
const mockGetExpiry = vi.hoisted(() => vi.fn());
const mockGetQuotes = vi.hoisted(() => vi.fn());
const mockGetSymbol = vi.hoisted(() => vi.fn());
const mockGetLotSize = vi.hoisted(() => vi.fn());
const mockPlaceBracketOrder = vi.hoisted(() => vi.fn());
const mockCancelBracket = vi.hoisted(() => vi.fn());
/** Mutable tick map handed to the widget by the mocked useWebSocket hook. */
const mockTicks = vi.hoisted(() => ({
  current: {} as Record<string, { ltp?: number; close?: number }>,
}));

const mockGetMultiQuotes = vi.hoisted(() => vi.fn());
const mockGetOrderbook = vi.hoisted(() => vi.fn());

vi.mock("@/services/api", () => ({
  placeOrder: mockPlaceOrder,
  cancelAllOrders: mockCancelAllOrders,
  exitAllPositions: mockExitAllPositions,
  getExpiry: mockGetExpiry,
  getQuotes: mockGetQuotes,
  getSymbol: mockGetSymbol,
  getMultiQuotes: mockGetMultiQuotes,
  getOrderbook: mockGetOrderbook,
  searchSymbol: vi.fn().mockResolvedValue([]),
  normaliseMultiQuotes: () => [],
}));

vi.mock("@/services/ftApi", () => ({
  getLotSize: mockGetLotSize,
  placeBracketOrder: mockPlaceBracketOrder,
  cancelBracket: mockCancelBracket,
}));

vi.mock("@/hooks/useVoiceAlert", () => ({
  useVoiceAlert: () => ({ announceOrder: vi.fn() }),
}));

vi.mock("@/stores/modeStore", () => ({
  useModeStore: (selector: (s: { mode: string }) => unknown) =>
    mockModeStore(selector),
}));

vi.mock("@/hooks/useWebSocket", () => ({
  default: () => ({ ticks: mockTicks.current }),
}));

vi.mock("@/components/Chart", () => ({
  default: () => <div data-testid="mock-chart" />,
}));

// Mock radix Select to avoid complex portal/popover rendering in JSDOM.
// Expose the current value so channel-follow tests can assert retarget.
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value }: { children: React.ReactNode; value?: string }) => (
    <div data-testid="scalper-select" data-value={value}>{children}</div>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <div data-value={value}>{children}</div>
  ),
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
}));

// Mock AlertDialog similarly
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogAction: ({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" onClick={onClick} disabled={disabled}>{children}</button>
  ),
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/lib/orderSubmitGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orderSubmitGuard")>();
  return { ...actual, submitOrderOnce: vi.fn(actual.submitOrderOnce) };
});

// ---------------------------------------------------------------------------
// Import component under test
// ---------------------------------------------------------------------------

import ScalperWidget from "../ScalperWidget";
import { submitOrderOnce, UNKNOWN_SUBMIT_SETTLE_MS } from "@/lib/orderSubmitGuard";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultProps = makeWidgetPanelProps();

/** The order-submit guard reads the order book through React Query. */
function render(ui: React.ReactElement, options?: Parameters<typeof rtlRender>[1]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...rtlRender(ui, {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
      ...options,
    }),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ScalperWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "live" }),
    );
    mockPlaceOrder.mockResolvedValue({});
    mockPlaceBracketOrder.mockResolvedValue({ message: "Bracket placed", data: null });
    mockCancelAllOrders.mockResolvedValue({});
    mockExitAllPositions.mockResolvedValue({});
    mockGetExpiry.mockResolvedValue(["2026-04-10", "2026-04-17"]);
    mockGetQuotes.mockResolvedValue({ ltp: 24000 });
    // Primary lot-size source: the broker symbol master (QuickTrade's
    // getSymbol pattern), probed with the concrete CE contract.
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY10APR2624000CE",
      name: "NIFTY",
      exchange: "NFO",
      instrumenttype: "OPTIDX",
      lotsize: 75,
      tick_size: 0.05,
    });
    // Secondary source: the backend resolver route. Sample-flagged by
    // default so tests prove the symbol master is what verifies.
    mockGetLotSize.mockResolvedValue({
      symbol: "NIFTY",
      exchange: "NFO",
      lot_size: 75,
      is_sample_data: true,
    });
    mockGetMultiQuotes.mockResolvedValue([]);
  });

  it("renders without crashing", () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    expect(container).toBeTruthy();
  });

  it("has CE section with Buy CE and Sell CE buttons", () => {
    render(<ScalperWidget {...defaultProps} />);

    expect(screen.getByText("Buy CE")).toBeInTheDocument();
    expect(screen.getByText("Sell CE")).toBeInTheDocument();
  });

  it("has PE section with Buy PE and Sell PE buttons", () => {
    render(<ScalperWidget {...defaultProps} />);

    expect(screen.getByText("Buy PE")).toBeInTheDocument();
    expect(screen.getByText("Sell PE")).toBeInTheDocument();
  });

  it("has lot quantity controls with increase/decrease buttons", () => {
    render(<ScalperWidget {...defaultProps} />);

    // The Lot stepper label should be present
    expect(screen.getByText("Lot")).toBeInTheDocument();

    // Increase/decrease buttons for Lot
    expect(screen.getByLabelText("Decrease Lot")).toBeInTheDocument();
    expect(screen.getByLabelText("Increase Lot")).toBeInTheDocument();
  });

  it("has CE Strike and PE Strike steppers", () => {
    render(<ScalperWidget {...defaultProps} />);

    expect(screen.getByText("CE Strike")).toBeInTheDocument();
    expect(screen.getByText("PE Strike")).toBeInTheDocument();

    expect(screen.getByLabelText("Decrease CE Strike")).toBeInTheDocument();
    expect(screen.getByLabelText("Increase CE Strike")).toBeInTheDocument();
    expect(screen.getByLabelText("Decrease PE Strike")).toBeInTheDocument();
    expect(screen.getByLabelText("Increase PE Strike")).toBeInTheDocument();
  });

  it("has Close All and Cancel All action buttons", () => {
    render(<ScalperWidget {...defaultProps} />);

    expect(screen.getByText("Close All")).toBeInTheDocument();
    expect(screen.getByText("Cancel All")).toBeInTheDocument();
    expect(screen.getByText(/all pending orders for the selected broker account/i)).toBeInTheDocument();
  });

  describe("Cancel all in flight", () => {
    function cancelAllButton(): HTMLButtonElement {
      return screen.getByText("Cancel All").closest("button") as HTMLButtonElement;
    }

    it("sends one cancel-all request for rapid confirms and disables the button until it settles", async () => {
      let release!: (value: unknown) => void;
      mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      render(<ScalperWidget {...defaultProps} />);

      const confirm = screen.getByText("Cancel All Orders");
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await waitFor(() => expect(cancelAllButton().disabled).toBe(true));
      fireEvent.click(cancelAllButton());
      fireEvent.click(confirm);
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
      expect(cancelAllButton()).not.toHaveAttribute("title");
      await tabTo(userEvent.setup(), cancelAllButton().parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Cancel all sent. Waiting for reply.");

      await act(async () => release({}));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
      expect(cancelAllButton()).toHaveAttribute("title", "Cancel all orders (F7)");
      expect(cancelAllButton().parentElement).not.toHaveAttribute("tabindex");
      fireEvent.click(confirm);
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(2);
      await act(async () => release({}));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
    });

    it("disables Confirm and says the request was sent while a cancel-all is in flight", async () => {
      let release!: (value: unknown) => void;
      mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      render(<ScalperWidget {...defaultProps} />);
      const confirm = screen.getByText("Cancel All Orders").closest("button") as HTMLButtonElement;
      expect(confirm.disabled).toBe(false);

      fireEvent.click(confirm);
      await waitFor(() => expect(confirm.disabled).toBe(true));
      expect(screen.getAllByRole("status").some((node) => node.textContent === "Cancel all sent. Waiting for reply.")).toBe(true);
      fireEvent.click(confirm);
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

      await act(async () => release({}));
      await waitFor(() => expect(confirm.disabled).toBe(false));
      expect(screen.getAllByRole("status").some((node) => node.textContent === "Cancel all sent. Waiting for reply.")).toBe(false);
    });

    function pressC(): void {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
    }

    it("sends nothing and opens no confirm on C while the button's request is pending", async () => {
      let release!: (value: unknown) => void;
      mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
      renderHook(() => useGlobalKeys({}));
      render(<ScalperWidget {...defaultProps} />);

      fireEvent.click(screen.getByText("Cancel All Orders"));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(true));
      pressC();

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
      await tabTo(userEvent.setup(), cancelAllButton().parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Cancel all sent. Waiting for reply.");

      await act(async () => release({}));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
      pressC();
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      confirmSpy.mockRestore();
      await act(async () => release({}));
    });

    it("keeps the button disabled and sends nothing on a confirm while C's request is pending", async () => {
      let release!: (value: unknown) => void;
      mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
      renderHook(() => useGlobalKeys({}));
      render(<ScalperWidget {...defaultProps} />);

      pressC();
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cancelAllButton().disabled).toBe(true));
      await tabTo(userEvent.setup(), cancelAllButton().parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Cancel all sent. Waiting for reply.");
      fireEvent.click(cancelAllButton());
      fireEvent.click(screen.getByText("Cancel All Orders"));
      pressC();

      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      await act(async () => release({}));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
      confirmSpy.mockRestore();
    });

    it("releases the shared flag when the request throws before it is sent", async () => {
      mockCancelAllOrders.mockImplementationOnce(() => { throw new Error("offline"); });
      render(<ScalperWidget {...defaultProps} />);

      fireEvent.click(screen.getByText("Cancel All Orders"));
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
    });

    it("labels Close All and Cancel All with their function keys", () => {
      render(<ScalperWidget {...defaultProps} />);

      expect(screen.getByText("F6")).toBeInTheDocument();
      expect(screen.getByText("F7")).toBeInTheDocument();
      expect(screen.getByText("Close All").closest("button")).toHaveAttribute("title", "Close all positions (F6)");
      expect(cancelAllButton()).toHaveAttribute("title", "Cancel all orders (F7)");
    });

    it("releases the guard after a failed request", async () => {
      mockCancelAllOrders.mockRejectedValueOnce(new Error("Gateway Timeout"));
      render(<ScalperWidget {...defaultProps} />);

      fireEvent.click(screen.getByText("Cancel All Orders"));
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
      expect(cancelAllButton()).toHaveAttribute("title", "Cancel all orders (F7)");
    });
  });

  // ── Interaction tests ────────────────────────────────────────────────────

  it("clicking 1-CLICK button toggles it to '1-CLICK ON' state", () => {
    render(<ScalperWidget {...defaultProps} />);

    // Initial state: one-click is OFF
    const toggleBtn = screen.getByTitle(/one-click off/i);
    expect(toggleBtn).toHaveTextContent("1-CLICK");

    fireEvent.click(toggleBtn);

    // After click: one-click is ON
    expect(screen.getByTitle(/one-click on/i)).toHaveTextContent("1-CLICK ON");
  });

  it("clicking 1-CLICK ON button toggles it back to OFF", () => {
    render(<ScalperWidget {...defaultProps} />);

    const toggleBtn = screen.getByTitle(/one-click off/i);
    fireEvent.click(toggleBtn);
    expect(screen.getByTitle(/one-click on/i)).toBeInTheDocument();

    // Click again to turn off
    fireEvent.click(screen.getByTitle(/one-click on/i));
    expect(screen.getByTitle(/one-click off/i)).toBeInTheDocument();
  });

  it("clicking Increase Lot increments the lot display span", () => {
    render(<ScalperWidget {...defaultProps} />);

    // The Lot Stepper renders the value as a <span> with text like "1 (50)"
    const increaseBtn = screen.getByLabelText("Increase Lot");
    const lotSpan = increaseBtn.closest("div")?.querySelector("span.font-mono") as HTMLElement;
    // Default lots = 1
    expect(lotSpan.textContent).toContain("1");

    fireEvent.click(increaseBtn);

    // After one click lots = 2
    expect(lotSpan.textContent).toContain("2");
  });

  it("clicking Decrease Lot when at minimum (1) keeps display at 1", () => {
    render(<ScalperWidget {...defaultProps} />);

    const decreaseBtn = screen.getByLabelText("Decrease Lot");
    const lotSpan = decreaseBtn.closest("div")?.querySelector("span.font-mono") as HTMLElement;

    // Default is 1; decrease is clamped by Math.max(1, l-1)
    fireEvent.click(decreaseBtn);
    expect(lotSpan.textContent).toContain("1");
  });

  it("keeps expiry and strike controls usable in explore mode without broker expiry calls", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "explore" }),
    );
    mockGetExpiry.mockRejectedValue(new Error("native broker unavailable"));

    render(<ScalperWidget {...defaultProps} />);

    const ceStrikeLabel = await screen.findByText("CE Strike");
    expect(ceStrikeLabel.closest("div")).toHaveTextContent(/\d{4,}/);
    expect(screen.queryByText("Failed to load")).not.toBeInTheDocument();
    expect(mockGetExpiry).not.toHaveBeenCalled();
  });

  // ── Explore external-action gate (Telegram Send Test class) ─

  const EXPLORE_SCALPER_HELPER = EXPLORE_SCALPER_ORDER_HELPER;
  const EXPLORE_ONE_CLICK_TITLE = "One-click is unavailable for Example";

  async function renderExploreScalper(): Promise<void> {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "explore" }),
    );
    render(<ScalperWidget {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText("Buy CE").closest("button")).not.toBeNull();
    });
  }

  it("never opens Confirm Order from Buy CE / Sell in Explore", async () => {
    await renderExploreScalper();

    fireEvent.click(screen.getByText("Buy CE"));
    fireEvent.click(screen.getByText("Sell CE"));
    fireEvent.click(screen.getByText("Buy PE"));
    fireEvent.click(screen.getByText("Sell PE"));

    expect(screen.queryByText("Confirm Order")).not.toBeInTheDocument();
    expect(screen.queryByText("Confirm BUY")).not.toBeInTheDocument();
    expect(screen.queryByText("Confirm SELL")).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
    expect(mockPlaceBracketOrder).not.toHaveBeenCalled();
  });

  it("shows the locked Explore helper and keeps Buy/Sell disarmed", async () => {
    await renderExploreScalper();

    expect(screen.getByText(EXPLORE_SCALPER_HELPER)).toBeInTheDocument();
    expect(screen.getByText("Buy CE").closest("button")).toBeDisabled();
    expect(screen.getByText("Sell CE").closest("button")).toBeDisabled();
    expect(screen.getByText("Buy PE").closest("button")).toBeDisabled();
    expect(screen.getByText("Sell PE").closest("button")).toBeDisabled();
  });

  it("keeps 1-CLICK OFF, disabled, and titled exactly in Explore", async () => {
    await renderExploreScalper();

    const toggleBtn = screen.getByRole("button", { name: /1-CLICK/ });
    expect(toggleBtn).toHaveTextContent("1-CLICK");
    expect(toggleBtn).toBeDisabled();
    expect(toggleBtn).toHaveAttribute("title", EXPLORE_ONE_CLICK_TITLE);

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent("1-CLICK");
    expect(screen.queryByText("1-CLICK ON")).not.toBeInTheDocument();
    expect(screen.queryByTitle(/one-click on/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Confirm Order")).not.toBeInTheDocument();
  });

  it("still opens Confirm Order in Practice when the mode allows it", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "practice" }),
    );
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    await waitFor(() => {
      const btn = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByText("Buy CE"));

    expect(await screen.findByText("Confirm Order")).toBeInTheDocument();
    expect(screen.getByText("Confirm BUY")).toBeInTheDocument();
    expect(screen.queryByText(EXPLORE_SCALPER_HELPER)).not.toBeInTheDocument();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  // ── Order safety tests ─────────────────────────────────────────────────────

  /** Wait for the CE contract to resolve, click Buy CE, confirm the modal. */
  function setLimit(value: string): void {
    fireEvent.change(screen.getByLabelText("Limit ₹"), { target: { value } });
  }

  async function buyCeWithConfirm(): Promise<void> {
    await waitFor(() => {
      const btn = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByText("Buy CE"));
    fireEvent.click(await screen.findByText("Confirm BUY"));
  }

  it("sends the admission note with the confirmed place", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");
    // The note is collapsed behind a link until asked for, as on the Order Pad.
    expect(screen.queryByRole("textbox", { name: "Add a reason (optional)" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a reason (optional)" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Add a reason (optional)" }), {
      target: { value: "Scalp the open" },
    });
    setLimit("150");
    await buyCeWithConfirm();
    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ action: "BUY", rationale: "Scalp the open" }),
      );
    });
  });

  it("renders the SL/Target points inputs (wired to the gated bracket route)", () => {
    render(<ScalperWidget {...defaultProps} />);

    expect(screen.getByLabelText("Stop-loss points")).toBeInTheDocument();
    expect(screen.getByLabelText("Target points")).toBeInTheDocument();
  });

  // ── Lot-size resolution (fetch → fallback → fail closed) ─────────────────

  it("sizes the order from the symbol master (getSymbol) — the QuickTrade pattern", async () => {
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY10APR2624000CE",
      name: "NIFTY",
      exchange: "NFO",
      instrumenttype: "OPTIDX",
      lotsize: 99,
      tick_size: 0.05,
    });
    render(<ScalperWidget {...defaultProps} />);

    // Sublabel confirms the dynamic lot size arrived (not the built-in 75)
    await screen.findByText("1 (99)");
    expect(mockGetSymbol).toHaveBeenCalledWith(expect.stringMatching(/CE$/), "NFO");

    setLimit("150");
    await buyCeWithConfirm();

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ action: "BUY", quantity: 99, price: 150, orderType: "LIMIT" }),
      );
    });
  });

  it("falls back to the resolver route when it is NOT sample-flagged", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol master unavailable"));
    mockGetLotSize.mockResolvedValue({
      symbol: "NIFTY",
      exchange: "NFO",
      lot_size: 80,
      is_sample_data: false,
    });
    render(<ScalperWidget {...defaultProps} />);

    await screen.findByText("1 (80)");

    setLimit("150");
    await buyCeWithConfirm();

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ action: "BUY", quantity: 80 }),
      );
    });
  });

  it("treats a sample-flagged resolver lot size as unverified and fails closed", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol master unavailable"));
    // Default mockGetLotSize is sample-flagged 75 — display only.
    render(<ScalperWidget {...defaultProps} />);

    await screen.findByText("75 · Oct expiry, 65 · Nov expiry");

    await buyCeWithConfirm();

    await screen.findByText(/Lot size not confirmed from the backend yet/);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
    expect(mockPlaceBracketOrder).not.toHaveBeenCalled();
  });

  it("fails closed when no backend source confirms the lot size", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol master unavailable"));
    mockGetLotSize.mockRejectedValue(new Error("backend down"));
    render(<ScalperWidget {...defaultProps} />);

    // Both live months stay on the caption. Orders stay blocked.
    await screen.findByText("75 · Oct expiry, 65 · Nov expiry");

    await buyCeWithConfirm();

    await screen.findByText(/Lot size not confirmed from the backend yet/);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("refuses a blank limit when the contract has no live premium", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    expect(screen.getByText("Limit ₹")).toBeInTheDocument();

    await buyCeWithConfirm();

    await screen.findByText(/^No live premium for .+\. Enter a limit price\.$/);
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("sends a blank limit at the contract's live premium", async () => {
    mockTicks.current = new Proxy(
      {},
      { get: () => ({ ltp: 123.42, close: 120 }) },
    ) as Record<string, { ltp?: number; close?: number }>;
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    await buyCeWithConfirm();

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ orderType: "LIMIT", price: 123.4, quantity: 75 }),
      );
    });
  });

  it("sends the entered limit price with a LIMIT order", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });

    await buyCeWithConfirm();

    await waitFor(() => {
      expect(mockPlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({ orderType: "LIMIT", price: 185.5, quantity: 75 }),
      );
    });
  });

  it("reports 'placed' — never 'filled' — after placeOrder resolves", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    setLimit("150");
    await buyCeWithConfirm();

    await screen.findByText(/placed$/);
    expect(screen.queryByText(/filled/)).not.toBeInTheDocument();
  });

  // ── SL/Target bracket legs (gated bracket endpoint) ───────────────────────

  it("keeps the plain gated order path when SL/Target are blank", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    setLimit("150");
    await buyCeWithConfirm();

    await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceBracketOrder).not.toHaveBeenCalled();
  });

  it("places a bracket with an SL leg anchored to the LIMIT price", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await buyCeWithConfirm();

    await waitFor(() => {
      expect(mockPlaceBracketOrder).toHaveBeenCalledWith({
        entry: expect.objectContaining({
          exchange: "NFO",
          action: "BUY",
          quantity: 75,
          price: 185.5,
          product: "MIS",
          strategy: "FlintScalper",
        }),
        stoploss: 165.5,
      });
    });
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("places a bracket with a target leg (and no stoploss key)", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Target points"), { target: { value: "10" } });

    await buyCeWithConfirm();

    await waitFor(() => expect(mockPlaceBracketOrder).toHaveBeenCalledTimes(1));
    const arg = mockPlaceBracketOrder.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.target).toBe(195.5);
    expect(arg).not.toHaveProperty("stoploss");
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("does not offer a market order type", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");
    expect(screen.queryByRole("button", { name: "MARKET" })).not.toBeInTheDocument();
    expect(screen.queryByText("MARKET")).not.toBeInTheDocument();
  });

  it("shows the preset's refusal and warning on the rule line before any order", async () => {
    mockTicks.current = new Proxy(
      {},
      { get: () => ({ ltp: 100, close: 100 }) },
    ) as Record<string, { ltp?: number; close?: number }>;
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");
    const line = document.getElementById("scalper-rule-line") as HTMLElement;

    setLimit("200");
    await waitFor(() => expect(line).toHaveTextContent("Price may be outside the exchange band (₹60–₹140)."));
    expect(line).toHaveAttribute("data-level", "warn");
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("tells a Practice user an SL or Target order will not be placed, and sends nothing", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "practice" }),
    );
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });
    setLimit("150");

    const line = document.getElementById("scalper-rule-line") as HTMLElement;
    await waitFor(() =>
      expect(line).toHaveTextContent("Not placed. Remove SL and Target for Practice orders."),
    );
    expect(line).toHaveAttribute("data-level", "block");

    await buyCeWithConfirm();

    await waitFor(() =>
      expect(screen.getAllByText("Not placed. Remove SL and Target for Practice orders.").length).toBeGreaterThan(1),
    );
    expect(document.body).not.toHaveTextContent(/aren't supported in Practice/i);
    expect(mockPlaceBracketOrder).not.toHaveBeenCalled();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("refuses SL and Target together (no OCO fill monitor) without sending", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Target points"), { target: { value: "10" } });

    setLimit("150");
    await buyCeWithConfirm();

    await screen.findByText(/Not placed. Use SL or Target, not both./);
    expect(mockPlaceBracketOrder).not.toHaveBeenCalled();
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it("reports a bracket as PLACED (legs pending) — never as filled", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await buyCeWithConfirm();

    await screen.findByText(/bracket placed — legs pending, not filled/);
  });

  it("surfaces the backend Practice-mode refusal and points to Live mode", async () => {
    mockPlaceBracketOrder.mockRejectedValue(
      Object.assign(
        new Error(
          "Advanced orders (basket, split, options-strategy, bracket) are not yet "
            + "available in Practice mode. Switch to Live with PIN verified, or use "
            + "single-leg orders which support practice.",
        ),
        { code: "practice_unsupported" },
      ),
    );
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await buyCeWithConfirm();

    await screen.findByText(/not yet available in Practice mode.*brackets need Live mode/);
  });

  it("surfaces other backend bracket errors verbatim", async () => {
    mockPlaceBracketOrder.mockRejectedValue(
      Object.assign(new Error("Safety layer L1 rejected the entry leg"), { code: "" }),
    );
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await buyCeWithConfirm();

    await screen.findByText("Safety layer L1 rejected the entry leg");
  });

  it("pins a persistent unprotected-position banner and cancels the partial bracket", async () => {
    // Entry leg live, exit leg rejected → HTTP 422 partial: the position is NAKED.
    mockPlaceBracketOrder.mockRejectedValue(
      Object.assign(new Error("Entry leg placed but the protective exit leg failed"), {
        code: "",
        data: { bracket_id: "brk-77", symbol: "NIFTY24APR24000CE", action: "BUY", quantity: 75, status: "partial" },
      }),
    );
    mockCancelBracket.mockResolvedValue({
      message: "Cancellation requested",
      warnings: [],
      order_outcome: "cancel_requested",
    });
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByPlaceholderText("Live premium"), { target: { value: "185.5" } });
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await buyCeWithConfirm();

    // Persistent alert (role="alert"), the bracket id, and a real cancel action.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Position unprotected");
    expect(alert).toHaveTextContent("brk-77");

    fireEvent.click(screen.getByRole("button", { name: "Cancel bracket" }));
    await waitFor(() => expect(mockCancelBracket).toHaveBeenCalledWith("brk-77"));
    // The broker acknowledged the leg cancels. That is a request, not a cancel:
    // the banner stays, and the cancel is not offered again.
    expect(await screen.findByText("Cancellation requested")).toBeInTheDocument();
    expect(screen.getByText("Position unprotected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel bracket" })).not.toBeInTheDocument();
    expect(screen.queryByText("Bracket cancelled")).not.toBeInTheDocument();
    expect(screen.queryByText("Order cancelled")).not.toBeInTheDocument();
    expect(mockCancelBracket).toHaveBeenCalledTimes(1);
  });

  it("treats a lost bracket cancel reply as a cancellation request", async () => {
    mockPlaceBracketOrder.mockRejectedValue(
      Object.assign(new Error("Entry leg placed but the protective exit leg failed"), {
        code: "",
        data: { bracket_id: "brk-78", symbol: "NIFTY24APR24000CE", action: "BUY", quantity: 75, status: "partial" },
      }),
    );
    mockCancelBracket.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    setLimit("185.5");
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });
    await buyCeWithConfirm();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel bracket" }));
    expect(await screen.findByText("Cancellation requested")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel bracket" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(mockCancelBracket).toHaveBeenCalledTimes(1);
  });

  // ── Lost submits: one request per intent, locked until a read settles it ──

  const LOST_SUBMITS: [string, () => Error][] = [
    ["a dropped connection", () => new TypeError("Failed to fetch")],
    ["a hang that ends in a gateway timeout", () => Object.assign(new Error("Gateway Timeout"), { status: 504, body: null })],
    ["an HTTP 500 after the broker accepted it", () => Object.assign(new Error("Internal Server Error"), { status: 500, body: null })],
  ];

  async function armOneClick(): Promise<void> {
    await screen.findByText("1 (75)");
    setLimit("185.5");
    fireEvent.click(screen.getByTitle(/one-click off/i));
    await waitFor(() => {
      const btn = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
  }

  function expectCeLocked(): void {
    expect((screen.getByText("Buy CE").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Sell CE").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText("Order status unknown. Check Orders before trying again.").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Open Orders" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  }

  it.each(LOST_SUBMITS)("locks the contract after a one-click submit lost to %s", async (_label, lost) => {
    mockPlaceOrder.mockRejectedValue(lost());
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();

    fireEvent.click(screen.getByText("Buy CE"));
    await waitFor(() => expectCeLocked());
    // Clicking again sends nothing; the PE side stays available.
    fireEvent.click(screen.getByText("Buy CE"));
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect((screen.getByText("Buy PE").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(LOST_SUBMITS)("locks the contract after a hotkey submit lost to %s", async (_label, lost) => {
    mockPlaceOrder.mockRejectedValue(lost());
    const { container } = render(<ScalperWidget {...defaultProps} />);
    await armOneClick();
    fireEvent.focus(container.firstChild as HTMLElement);

    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    await waitFor(() => expectCeLocked());
    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("explains the locked CE and PE buttons through a tooltip the keyboard reaches after a lost submit", async () => {
    mockPlaceOrder.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();
    fireEvent.click(screen.getByText("Buy CE"));
    await waitFor(() => expectCeLocked());

    for (const label of ["Buy CE", "Sell CE"]) {
      const button = screen.getByText(label).closest("button") as HTMLButtonElement;
      await tabTo(user, button.parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Order status unknown. Check Orders before trying again.");
    }
    const peWrapper = (screen.getByText("Buy PE").closest("button") as HTMLButtonElement).parentElement;
    expect(peWrapper).not.toHaveAttribute("tabindex");
  });

  it("says the order was sent on the CE buttons while the request has no reply", async () => {
    let release!: () => void;
    mockPlaceOrder.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const user = userEvent.setup();
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();
    fireEvent.click(screen.getByText("Buy CE"));

    const sell = screen.getByText("Sell CE").closest("button") as HTMLButtonElement;
    await waitFor(() => expect(sell.disabled).toBe(true));
    await tabTo(user, sell.parentElement as HTMLElement);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Order sent. Waiting for reply.");

    await act(async () => release());
    await screen.findByText(/placed$/);
  });

  it("gives the Explore reason on the order buttons through a tooltip the keyboard reaches", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "explore" }),
    );
    const user = userEvent.setup();
    render(<ScalperWidget {...defaultProps} />);

    const buy = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
    expect(buy).toBeDisabled();
    await tabTo(user, buy.parentElement as HTMLElement);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(EXPLORE_SCALPER_ORDER_HELPER);
  });

  it("asks for a strike on the CE and PE buttons while none is resolved", async () => {
    mockGetQuotes.mockRejectedValue(new Error("no quote"));
    const user = userEvent.setup();
    render(<ScalperWidget {...defaultProps} />);

    for (const label of ["Buy CE", "Sell CE", "Buy PE", "Sell PE"]) {
      const button = screen.getByText(label).closest("button") as HTMLButtonElement;
      expect(button).toBeDisabled();
      await tabTo(user, button.parentElement as HTMLElement);
      expect(await screen.findByRole("tooltip")).toHaveTextContent("No strike selected. Pick a strike.");
    }
  });

  it("sends one place request for a double-click", async () => {
    let release!: () => void;
    mockPlaceOrder.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();

    const buy = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
    fireEvent.click(buy);
    fireEvent.click(buy);
    fireEvent.doubleClick(buy);
    await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    await act(async () => release());
    await screen.findByText(/placed$/);
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("carries the lot quantity on the place request and the submit intent", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();

    fireEvent.click(screen.getByText("Buy CE"));
    await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({ action: "BUY", quantity: 75 }));
    const intent = vi.mocked(submitOrderOnce).mock.calls[0][1];
    expect(intent).toMatchObject({ action: "BUY", exchange: "NFO", quantity: 75 });
  });

  it("sends one place request for a fast double hotkey press", async () => {
    let release!: () => void;
    mockPlaceOrder.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const { container } = render(<ScalperWidget {...defaultProps} />);
    await armOneClick();
    fireEvent.focus(container.firstChild as HTMLElement);

    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    await waitFor(() => expect(mockPlaceOrder).toHaveBeenCalledTimes(1));
    await act(async () => release());
    await screen.findByText(/placed$/);
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  });

  it("unlocks only after a newer order read settles a lost submit", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "practice" }),
    );
    const readStarts: number[] = [];
    let answerFirstRead: (rows: unknown[]) => void = () => undefined;
    let lostAt = 0;
    mockGetOrderbook.mockImplementation(() => {
      readStarts.push(Date.now());
      if (readStarts.length > 1) return new Promise((resolve) => { setTimeout(() => resolve([]), 100); });
      return new Promise((resolve) => { answerFirstRead = resolve; });
    });
    mockPlaceOrder.mockImplementation(async () => {
      lostAt = Date.now();
      throw new TypeError("Failed to fetch");
    });
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();

    fireEvent.click(screen.getByText("Buy CE"));
    await waitFor(() => expectCeLocked());
    await waitFor(() => expect(readStarts.length).toBeGreaterThanOrEqual(1));
    // An empty read that started immediately after the loss does not unlock.
    await act(async () => answerFirstRead([]));
    expectCeLocked();

    let unlockedAt = 0;
    await waitFor(
      () => {
        expect((screen.getByText("Buy CE").closest("button") as HTMLButtonElement).disabled).toBe(false);
        unlockedAt = Date.now();
      },
      { timeout: 15_000 },
    );
    // Only a read that started after the settle delay may have cleared the lock.
    expect(unlockedAt - lostAt).toBeGreaterThanOrEqual(UNKNOWN_SUBMIT_SETTLE_MS);
    expect(readStarts.some((startedAt) => startedAt - lostAt >= UNKNOWN_SUBMIT_SETTLE_MS)).toBe(true);
    // The reserved slot remains; the persistent line beside the buttons is gone with the lock.
    expect(screen.getByTestId("scalper-ce-status-slot")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Orders" })).not.toBeInTheDocument();
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("does not lock after a definite refusal", async () => {
    mockPlaceOrder.mockRejectedValue(Object.assign(new Error("Quantity exceeds the freeze limit"), { status: 400, body: { message: "Quantity exceeds the freeze limit" } }));
    render(<ScalperWidget {...defaultProps} />);
    await armOneClick();

    fireEvent.click(screen.getByText("Buy CE"));
    await screen.findByText("Quantity exceeds the freeze limit");
    expect((screen.getByText("Buy CE").closest("button") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Order status unknown. Check Orders before trying again.")).not.toBeInTheDocument();
  });

  it("locks the contract after a lost bracket submit", async () => {
    mockPlaceBracketOrder.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");
    setLimit("185.5");
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });
    await buyCeWithConfirm();

    await waitFor(() => expectCeLocked());
    expect(mockPlaceBracketOrder).toHaveBeenCalledTimes(1);
  });

  it("locks the contract after a lost exit leg instead of calling it failed", async () => {
    const lostExit = Object.assign(new Error("Order status unknown. Check Orders before trying again."), {
      status: 502,
      data: { bracket_id: "br-lost", status: "partial", action: "BUY", quantity: 75, symbol: "NIFTY" },
      body: { order_outcome: "unknown", leg_outcomes: { entry: "confirmed", stop_loss: "unknown" } },
    });
    mockPlaceBracketOrder.mockRejectedValue(lostExit);
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");
    setLimit("185.5");
    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });
    await buyCeWithConfirm();

    await waitFor(() => expectCeLocked());
    expect(screen.getByText("Order status unknown. Check Orders before trying again.")).toBeInTheDocument();
    expect(screen.queryByText(/protective exit leg failed/)).not.toBeInTheDocument();
    expect(mockPlaceBracketOrder).toHaveBeenCalledTimes(1);
  });

  it("shows the SL leg in the confirm modal before placing", async () => {
    render(<ScalperWidget {...defaultProps} />);
    await screen.findByText("1 (75)");

    fireEvent.change(screen.getByLabelText("Stop-loss points"), { target: { value: "20" } });

    await waitFor(() => {
      const btn = screen.getByText("Buy CE").closest("button") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByText("Buy CE"));

    await screen.findByText("SL (bracket leg)");
    expect(screen.getByText("20 pts")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// shared symbol bus (FDC3 red channel / selectedSymbolAtom)
// ---------------------------------------------------------------------------

function scalperIndexValue(): string | null {
  return screen.getByTestId("scalper-index").getAttribute("data-symbol");
}

function renderScalperOnBus(
  store = createStore(),
  props: ReturnType<typeof makeWidgetPanelProps> = makeWidgetPanelProps(),
) {
  const view = render(
    <Provider store={store}>
      <ScalperWidget {...props} />
    </Provider>,
  );
  return { ...view, store };
}

describe("ScalperWidget — shared symbol bus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "live" }),
    );
    mockGetExpiry.mockResolvedValue(["2026-04-10", "2026-04-17"]);
    mockGetQuotes.mockResolvedValue({ ltp: 24000 });
    mockGetSymbol.mockResolvedValue({
      symbol: "NIFTY10APR2624000CE",
      name: "NIFTY",
      exchange: "NFO",
      instrumenttype: "OPTIDX",
      lotsize: 75,
      tick_size: 0.05,
    });
    mockGetLotSize.mockResolvedValue({
      symbol: "NIFTY",
      exchange: "NFO",
      lot_size: 75,
      is_sample_data: true,
    });
    mockGetMultiQuotes.mockResolvedValue([]);
    localStorage.removeItem("flinttrade:watchlists");
    localStorage.removeItem("flinttrade:watchlist");
    localStorage.removeItem("flinttrade:watchlist:view");
  });

  it("follows a watchlist selection written to selectedSymbolAtom", async () => {
    const { store } = renderScalperOnBus();
    expect(scalperIndexValue()).toBe("NIFTY");

    act(() => {
      store.set(selectedSymbolAtom, { symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
    });

    await waitFor(() => expect(scalperIndexValue()).toBe("BANKNIFTY"));
    expect(store.get(selectedSymbolAtom)).toEqual({ symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
  });

  it("follows a Watchlist row click onto the real Scalper widget", async () => {
    const store = createStore();
    localStorage.setItem(
      "flinttrade:watchlists",
      JSON.stringify([
        {
          id: "t1",
          name: "Watchlist 1",
          symbols: [
            { symbol: "NIFTY", exchange: "NSE_INDEX" },
            { symbol: "BANKNIFTY", exchange: "NSE_INDEX" },
          ],
        },
      ]),
    );

    render(
      <Provider store={store}>
        <WatchlistWidget
          {...makeWidgetPanelProps({
            api: { id: "watchlist-panel", updateParameters: () => undefined },
          })}
        />
        <ScalperWidget
          {...makeWidgetPanelProps({
            api: { id: "scalper-panel", updateParameters: () => undefined },
          })}
        />
      </Provider>,
    );

    expect(scalperIndexValue()).toBe("NIFTY");
    expect(store.get(selectedSymbolAtom)).toBeNull();

    // The row's accessible name includes its exchange and live quote cells;
    // anchor the instrument prefix without matching the sibling Buy/Sell buttons.
    await userEvent.click(screen.getByRole("button", { name: /^BANKNIFTY\s*NSE_INDEX\b/ }));

    await waitFor(() => expect(scalperIndexValue()).toBe("BANKNIFTY"));
    expect(store.get(selectedSymbolAtom)).toEqual({ symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
  });

  it("follows a Watchlist selection on the shared red channel", async () => {
    const { store } = renderScalperOnBus();
    expect(scalperIndexValue()).toBe("NIFTY");

    act(() => {
      broadcastInstrument(store, DEFAULT_CHANNEL_ID, { symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
    });

    await waitFor(() => expect(scalperIndexValue()).toBe("BANKNIFTY"));
    expect(store.get(selectedSymbolAtom)).toEqual({ symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
  });

  it("does not silently retarget when the shared bus is empty", async () => {
    const store = createStore();
    expect(store.get(selectedSymbolAtom)).toBeNull();
    renderScalperOnBus(store);
    expect(scalperIndexValue()).toBe("NIFTY");
    await waitFor(() => expect(store.get(selectedSymbolAtom)).toBeNull());
    expect(scalperIndexValue()).toBe("NIFTY");
  });

  it("keeps the current index when the broadcast is not a Scalper underlying", async () => {
    const { store } = renderScalperOnBus();
    act(() => {
      store.set(selectedSymbolAtom, { symbol: "RELIANCE", exchange: "NSE" });
    });
    await waitFor(() => {
      expect(store.get(selectedSymbolAtom)).toEqual({ symbol: "RELIANCE", exchange: "NSE" });
    });
    expect(scalperIndexValue()).toBe("NIFTY");
  });

  it("ignores the bus when joined to no channel", async () => {
    const { store } = renderScalperOnBus(
      createStore(),
      makeWidgetPanelProps({ params: { channel: "none" } }),
    );
    act(() => {
      broadcastInstrument(store, DEFAULT_CHANNEL_ID, { symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
    });
    await waitFor(() => {
      expect(store.get(selectedSymbolAtom)).toEqual({ symbol: "BANKNIFTY", exchange: "NSE_INDEX" });
    });
    expect(scalperIndexValue()).toBe("NIFTY");
  });

  it("keeps Explore Sample labels after a retarget", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "explore" }),
    );
    const { store } = renderScalperOnBus();
    expect(screen.queryByText("Sample data")).not.toBeInTheDocument();
    expect(screen.getByText(EXPLORE_SCALPER_ORDER_HELPER)).toBeInTheDocument();

    act(() => {
      broadcastInstrument(store, DEFAULT_CHANNEL_ID, { symbol: "SENSEX", exchange: "BSE_INDEX" });
    });

    await waitFor(() => expect(scalperIndexValue()).toBe("SENSEX"));
    expect(screen.queryByText("Sample data")).not.toBeInTheDocument();
    expect(screen.getByText(EXPLORE_SCALPER_ORDER_HELPER)).toBeInTheDocument();
    expect(screen.getByText("Buy CE").closest("button")).toBeDisabled();
  });

  it("shows an em dash when the instrument master has no lot for that index", async () => {
    mockGetSymbol.mockRejectedValue(new Error("symbol master unavailable"));
    mockGetLotSize.mockRejectedValue(new Error("backend down"));
    const { store } = renderScalperOnBus();

    act(() => {
      store.set(selectedSymbolAtom, { symbol: "FINNIFTY", exchange: "NSE_INDEX" });
    });

    await waitFor(() => expect(scalperIndexValue()).toBe("FINNIFTY"));
    expect(screen.getByTitle(LOT_SIZE_MASTER_HINT)).toHaveTextContent("—");
    expect(screen.queryByText("×65")).not.toBeInTheDocument();
    expect(screen.queryByText("×75")).not.toBeInTheDocument();
  });
});

describe("ScalperWidget expiry picker failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) =>
      selector({ mode: "live" }),
    );
    mockGetQuotes.mockResolvedValue({ ltp: 24000 });
  });

  it("shows a neutral connect-a-broker notice, with retry, when no broker is connected", async () => {
    mockGetExpiry.mockRejectedValue(
      new Error("A connected native broker account is required for expiry."),
    );

    render(<ScalperWidget {...defaultProps} />);

    expect(await screen.findByTestId("broker-required-notice")).toHaveTextContent(
      "Connect a broker to load expiries.",
    );
    expect(screen.queryByText("Failed to load")).not.toBeInTheDocument();

    const callsBeforeRetry = mockGetExpiry.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Retry loading expiries" }));
    await waitFor(() => expect(mockGetExpiry.mock.calls.length).toBe(callsBeforeRetry + 1));
  });

  it("keeps the red Failed to load retry for every other failure", async () => {
    mockGetExpiry.mockRejectedValue(new Error("upstream timed out"));

    render(<ScalperWidget {...defaultProps} />);

    const retry = (await screen.findByText("Failed to load")).closest("button");
    expect(retry).toHaveClass("text-loss");
    expect(screen.queryByTestId("broker-required-notice")).not.toBeInTheDocument();
  });
});
