/**
 * ScalperCancelAllOrdersPending.test.tsx
 *
 * A cancel-all from the C key, F7 or the Cancel All button marks the open
 * orders shown in Orders as "Cancellation requested", as a row cancel does.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
import { act, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import { CANCELLATION_REQUESTED } from "@/lib/operatorIncident";
import useGlobalKeys from "@/hooks/useGlobalKeys";
import { renderAccountSurface, resetAccountRuntime, setAccountRuntime } from "@/test-utils/accountQueryHarness";
import { useBrokerStore } from "@/stores/brokerStore";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockPlaceOrder = vi.hoisted(() => vi.fn());
const mockCancelAllOrders = vi.hoisted(() => vi.fn());
const mockExitAllPositions = vi.hoisted(() => vi.fn());
const mockGetExpiry = vi.hoisted(() => vi.fn());
const mockGetQuotes = vi.hoisted(() => vi.fn());
const mockGetSymbol = vi.hoisted(() => vi.fn());
const mockGetLotSize = vi.hoisted(() => vi.fn());
const mockPlaceBracketOrder = vi.hoisted(() => vi.fn());
const mockCancelBracket = vi.hoisted(() => vi.fn());
const mockCancelOrder = vi.hoisted(() => vi.fn());
const mockListBrokerAccounts = vi.hoisted(() => vi.fn());
/** Mutable tick map handed to the widget by the mocked useWebSocket hook. */
const mockTicks = vi.hoisted(() => ({
  current: {} as Record<string, { ltp?: number; close?: number }>,
}));

const mockGetMultiQuotes = vi.hoisted(() => vi.fn());
const mockGetOrderbook = vi.hoisted(() => vi.fn());

vi.mock("@/services/api", () => ({
  placeOrder: mockPlaceOrder,
  cancelAllOrders: mockCancelAllOrders,
  cancelOrder: mockCancelOrder,
  modifyOrder: vi.fn(),
  exitAllPositions: mockExitAllPositions,
  getExpiry: mockGetExpiry,
  getQuotes: mockGetQuotes,
  getSymbol: mockGetSymbol,
  getMultiQuotes: mockGetMultiQuotes,
  getOrderbook: mockGetOrderbook,
  searchSymbol: vi.fn().mockResolvedValue([]),
  normaliseMultiQuotes: () => [],
}));

vi.mock("@/services/brokerAccountsApi", () => ({
  listBrokerAccounts: mockListBrokerAccounts,
}));

vi.mock("@/services/ftApi", () => ({
  getLotSize: mockGetLotSize,
  placeBracketOrder: mockPlaceBracketOrder,
  cancelBracket: mockCancelBracket,
}));

vi.mock("@/hooks/useVoiceAlert", () => ({
  useVoiceAlert: () => ({ announceOrder: vi.fn() }),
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

vi.mock("@/lib/orderSubmitGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orderSubmitGuard")>();
  return { ...actual, submitOrderOnce: vi.fn(actual.submitOrderOnce) };
});

// ---------------------------------------------------------------------------
// Import component under test
// ---------------------------------------------------------------------------

import ScalperWidget from "../ScalperWidget";
import OrdersWidget from "@/widgets/trading/Orders/OrdersWidget";

const defaultProps = makeWidgetPanelProps();
const ORDER = {
  orderid: "ORDER-1",
  symbol: "NIFTY",
  exchange: "NFO",
  action: "BUY",
  quantity: 50,
  price: 100,
  pricetype: "LIMIT",
  product: "MIS",
  order_status: "open",
  disclosedQuantity: "0",
};

function Keys() {
  useGlobalKeys({});
  return null;
}

function renderSurface() {
  return renderAccountSurface(() => (
    <>
      <Keys />
      <OrdersWidget {...defaultProps} />
      <ScalperWidget {...defaultProps} />
    </>
  ));
}

function rowCancel(): HTMLButtonElement {
  return screen.getByLabelText("Cancel order ORDER-1") as HTMLButtonElement;
}

function focusScalper(container: HTMLElement): void {
  act(() => (container.querySelector('[data-scalper-panel]')?.closest('div[tabindex="0"]') as HTMLElement).focus());
}

type Path = "C key" | "F7" | "Cancel All button";

async function startCancelAll(path: Path, container: HTMLElement): Promise<void> {
  if (path === "C key") {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
    });
    return;
  }
  if (path === "F7") {
    focusScalper(container);
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "F7", bubbles: true, cancelable: true }));
    });
  } else {
    fireEvent.click(screen.getByText("Cancel All").closest("button") as HTMLButtonElement);
  }
  const confirm = await screen.findByRole("button", { name: "Cancel All Orders" });
  fireEvent.click(confirm);
}

describe("Orders after a cancel-all", () => {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    setAccountRuntime();
    mockListBrokerAccounts.mockImplementation(async () => useBrokerStore.getState().accounts);
    mockGetOrderbook.mockResolvedValue([ORDER]);
    mockTicks.current = {};
    mockCancelAllOrders.mockImplementation(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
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
    mockGetLotSize.mockResolvedValue({ symbol: "NIFTY", exchange: "NFO", lot_size: 75, is_sample_data: true });
    mockGetMultiQuotes.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    resetAccountRuntime();
    vi.restoreAllMocks();
  });

  const requested: Array<[string, unknown]> = [
    ["cancel_requested", { order_outcome: "cancel_requested" }],
    ["status success", { status: "success" }],
  ];
  const paths: Path[] = ["C key", "F7", "Cancel All button"];

  describe.each(paths)("started from the %s", (path) => {
    it.each(requested)("marks the open order Cancellation requested and disables its row Cancel on %s", async (_name, reply) => {
      const { container } = renderSurface();
      await screen.findByLabelText("Cancel order ORDER-1");
      expect(rowCancel()).toBeEnabled();

      await startCancelAll(path, container);
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await act(async () => settle.resolve(reply));

      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
      expect(container.ownerDocument.querySelector('[data-pending-cancel="ORDER-1"]')).not.toBeNull();
      expect(rowCancel()).toBeDisabled();
      expect(rowCancel()).toHaveAttribute("title", CANCELLATION_REQUESTED);
      expect(mockCancelOrder).not.toHaveBeenCalled();
      expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
    });
  });

  it.each(paths)("marks the order when the %s reply is lost, because the cancel may have reached the broker", async (path) => {
    const { container } = renderSurface();
    await screen.findByLabelText("Cancel order ORDER-1");

    await startCancelAll(path, container);
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    await act(async () => settle.reject(new Error("Request timed out")));

    await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
    expect(rowCancel()).toBeDisabled();
  });

  it.each(paths)("leaves the order open when the %s cancel-all is refused", async (path) => {
    const { container } = renderSurface();
    await screen.findByLabelText("Cancel order ORDER-1");

    await startCancelAll(path, container);
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    await act(async () => settle.reject(Object.assign(new Error("Not cancelled. Broker session expired."), {
      status: 422,
      body: { message: "Not cancelled. Broker session expired." },
    })));

    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
    expect(rowCancel()).toBeEnabled();
  });

  it("leaves the order open when the cancel-all is confirmed cancelled, for the next order read to show", async () => {
    const { container } = renderSurface();
    await screen.findByLabelText("Cancel order ORDER-1");

    await startCancelAll("F7", container);
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    await act(async () => settle.resolve({ order_outcome: "cancelled" }));

    expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
  });

  it("settles the marked order on a newer order read that shows it cancelled", async () => {
    const { container } = renderSurface();
    await screen.findByLabelText("Cancel order ORDER-1");
    await startCancelAll("F7", container);
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    await act(async () => settle.resolve({ order_outcome: "cancel_requested" }));
    await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());

    mockGetOrderbook.mockResolvedValue([{ ...ORDER, order_status: "cancelled" }]);
    act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });

    await waitFor(() => expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument());
    expect(container.ownerDocument.querySelector('[data-cancelled-order="ORDER-1"]')).not.toBeNull();
  });
});
