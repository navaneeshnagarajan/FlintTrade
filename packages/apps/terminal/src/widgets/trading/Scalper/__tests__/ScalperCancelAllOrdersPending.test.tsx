/**
 * ScalperCancelAllOrdersPending.test.tsx
 *
 * A cancel-all from the C key, F7 or the Cancel All button marks the account's
 * open orders as "Cancellation requested", as a row cancel does, whether or
 * not an Orders widget was open when it was sent.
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
import {
  PRIMARY_NATIVE_ACCOUNT,
  renderAccountSurface,
  resetAccountRuntime,
  SECONDARY_NATIVE_ACCOUNT,
  setAccountRuntime,
} from "@/test-utils/accountQueryHarness";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { resolveAccountAuthorityIdentity } from "@/hooks/useDataScope";
import { useCancelAllOrderCache } from "@/hooks/useCancelAllOrderCache";
import { ORDER_READ_TIMEOUT_MS } from "@/lib/cancelAllPendingOrders";
import { clearPersistedAuthSession, writePersistedAuthSession } from "@/lib/homeEntry";
import { queryKeys } from "@/services/queryKeys";
import { brokerAccountKey, useBrokerStore } from "@/stores/brokerStore";
import { useModeStore } from "@/stores/modeStore";
import { SESSION_EXPIRES_AT } from "@/test-utils/sessionExpiry";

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
  useCancelAllOrderCache();
  return null;
}

function surface(showOrders: boolean) {
  return (
    <>
      <Keys />
      {showOrders && <OrdersWidget {...defaultProps} />}
      <ScalperWidget {...defaultProps} />
    </>
  );
}

function renderSurface(showOrders = true) {
  const view = renderAccountSurface(() => surface(showOrders));
  const showOrdersNow = (next: boolean) => view.rerender(
    <QueryClientProvider client={view.client}>{surface(next)}</QueryClientProvider>,
  );
  return { ...view, showOrdersNow };
}

function ordersKey() {
  const { mode } = useModeStore.getState();
  const { accounts, activeAccountId } = useBrokerStore.getState();
  return queryKeys.orders.list(resolveAccountAuthorityIdentity({ mode, accounts, activeAccountId }).scopeKey);
}

function refreshOrders() {
  act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });
}

function seedOrders(client: QueryClient, orders: unknown[]) {
  act(() => { client.setQueryData(ordersKey(), orders); });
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
    writePersistedAuthSession({ token: "token", username: "operator", expiresAt: SESSION_EXPIRES_AT });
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
    clearPendingOrderOutcomes();
    clearPersistedAuthSession();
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

  describe("with no Orders widget open when it was sent", () => {
    async function cancelAllWithoutOrders(path: Path, reply: unknown = { order_outcome: "cancel_requested" }) {
      const view = renderSurface(false);
      seedOrders(view.client, [ORDER, { ...ORDER, orderid: "ORDER-2", order_status: "complete" }]);
      await startCancelAll(path, view.container);
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await act(async () => settle.resolve(reply));
      return view;
    }

    it.each(["C key", "F7"] as Path[])("shows the open order as Cancellation requested when Orders opens after the %s", async (path) => {
      const view = await cancelAllWithoutOrders(path);

      view.showOrdersNow(true);

      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
      expect(rowCancel()).toBeDisabled();
      expect(rowCancel()).toHaveAttribute("title", CANCELLATION_REQUESTED);
      expect(view.container.ownerDocument.querySelector('[data-pending-cancel="ORDER-2"]')).toBeNull();
      expect(mockCancelOrder).not.toHaveBeenCalled();
    });

    it("marks the order seen by an Orders widget that was closed again before the cancel-all", async () => {
      const view = renderSurface(true);
      await screen.findByLabelText("Cancel order ORDER-1");
      view.showOrdersNow(false);

      await startCancelAll("C key", view.container);
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await act(async () => settle.resolve({ status: "success" }));
      view.showOrdersNow(true);

      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
      expect(rowCancel()).toBeDisabled();
    });

    it("clears the mark on a later read that shows the order cancelled", async () => {
      const view = await cancelAllWithoutOrders("F7");
      view.showOrdersNow(true);
      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());

      mockGetOrderbook.mockResolvedValue([{ ...ORDER, order_status: "cancelled" }]);
      act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });

      await waitFor(() => expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument());
      expect(view.container.ownerDocument.querySelector('[data-cancelled-order="ORDER-1"]')).not.toBeNull();
    });

    it("clears the mark on a later read that no longer lists the order", async () => {
      const view = await cancelAllWithoutOrders("C key");
      view.showOrdersNow(true);
      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());

      mockGetOrderbook.mockResolvedValue([]);
      act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });

      await waitFor(() => expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument());
    });

    it("keeps the mark while a later read still shows the order open", async () => {
      const view = await cancelAllWithoutOrders("F7");
      view.showOrdersNow(true);
      await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());

      act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });
      await waitFor(() => expect(mockGetOrderbook).toHaveBeenCalled());

      expect(screen.getByText("1 cancellation requested")).toBeInTheDocument();
      expect(rowCancel()).toBeDisabled();
    });

    it.each(["C key", "F7"] as Path[])("does not mark an order that opened after the %s was sent, when Orders opens late", async (path) => {
      const view = renderSurface(false);
      seedOrders(view.client, [ORDER]);
      await startCancelAll(path, view.container);
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      mockGetOrderbook.mockResolvedValue([ORDER, { ...ORDER, orderid: "ORDER-3" }]);
      await act(async () => settle.resolve({ order_outcome: "cancel_requested" }));

      view.showOrdersNow(true);
      act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });

      const opened = await screen.findByLabelText("Cancel order ORDER-3");
      expect(opened).toBeEnabled();
      expect(rowCancel()).toBeDisabled();
      expect(screen.getByText("1 cancellation requested")).toBeInTheDocument();
      expect(view.container.ownerDocument.querySelector('[data-pending-cancel="ORDER-3"]')).toBeNull();
    });

    it("does not mark an Orders widget on a different account", async () => {
      const view = await cancelAllWithoutOrders("C key");
      setAccountRuntime({
        accounts: [PRIMARY_NATIVE_ACCOUNT, SECONDARY_NATIVE_ACCOUNT],
        activeAccountId: brokerAccountKey(SECONDARY_NATIVE_ACCOUNT),
      });

      view.showOrdersNow(true);

      await screen.findByLabelText("Cancel order ORDER-1");
      expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
      expect(rowCancel()).toBeEnabled();
    });

    it("marks nothing for a cancel-all that is refused", async () => {
      const view = renderSurface(false);
      seedOrders(view.client, [ORDER]);
      await startCancelAll("F7", view.container);
      await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
      await act(async () => settle.reject(Object.assign(new Error("Not cancelled. Broker session expired."), {
        status: 422,
        body: { message: "Not cancelled. Broker session expired." },
      })));

      view.showOrdersNow(true);

      await screen.findByLabelText("Cancel order ORDER-1");
      expect(rowCancel()).toBeEnabled();
    });

    describe("the read of the order book started at send", () => {
      const paths: Path[] = ["C key", "F7", "Cancel All button"];
      const pendingOn = (view: { container: HTMLElement }, id: string) =>
        view.container.ownerDocument.querySelector(`[data-pending-cancel="${id}"]`);

      async function sendAndReply(view: { container: HTMLElement }, path: Path, reply: unknown = { order_outcome: "cancel_requested" }) {
        await startCancelAll(path, view.container);
        await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(mockGetOrderbook).toHaveBeenCalledTimes(1));
        await act(async () => settle.resolve(reply));
      }

      it.each(paths)("marks the open order of a successful read with no cache, for a late Orders open after the %s", async (path) => {
        mockGetOrderbook.mockResolvedValue([ORDER, { ...ORDER, orderid: "ORDER-2", order_status: "complete" }]);
        const view = renderSurface(false);
        await sendAndReply(view, path);

        view.showOrdersNow(true);

        await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
        await waitFor(() => expect(rowCancel()).toBeDisabled());
        expect(rowCancel()).toHaveAttribute("title", CANCELLATION_REQUESTED);
        expect(pendingOn(view, "ORDER-2")).toBeNull();
        expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
        expect(mockCancelOrder).not.toHaveBeenCalled();
      });

      it.each(paths)("marks an order that opened after the last cached read but before the %s", async (path) => {
        const view = renderSurface(false);
        seedOrders(view.client, [ORDER]);
        mockGetOrderbook.mockResolvedValue([ORDER, { ...ORDER, orderid: "ORDER-4" }]);
        await sendAndReply(view, path);

        view.showOrdersNow(true);
        refreshOrders();

        await waitFor(() => expect(screen.getByLabelText("Cancel order ORDER-4")).toBeDisabled());
        expect(rowCancel()).toBeDisabled();
        expect(pendingOn(view, "ORDER-4")).not.toBeNull();
      });

      it.each(paths)("does not mark an order that opened after the %s was sent", async (path) => {
        const view = renderSurface(false);
        seedOrders(view.client, [ORDER]);
        mockGetOrderbook.mockResolvedValue([ORDER]);
        await sendAndReply(view, path);
        mockGetOrderbook.mockResolvedValue([ORDER, { ...ORDER, orderid: "ORDER-3" }]);

        view.showOrdersNow(true);
        act(() => { window.dispatchEvent(new CustomEvent("flinttrade:ordersChanged")); });

        expect(await screen.findByLabelText("Cancel order ORDER-3")).toBeEnabled();
        expect(rowCancel()).toBeDisabled();
        expect(pendingOn(view, "ORDER-3")).toBeNull();
      });

      it.each(paths)("falls back to the cached open orders when the read fails, after the %s", async (path) => {
        const view = renderSurface(false);
        seedOrders(view.client, [ORDER]);
        mockGetOrderbook.mockRejectedValueOnce(new Error("Orders unavailable"));
        await sendAndReply(view, path);

        view.showOrdersNow(true);

        await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
        expect(rowCancel()).toBeDisabled();
      });

      it.each(paths)("marks nothing when the read fails and nothing is cached, after the %s", async (path) => {
        mockGetOrderbook.mockRejectedValueOnce(new Error("Orders unavailable"));
        const view = renderSurface(false);
        await sendAndReply(view, path);
        mockGetOrderbook.mockResolvedValue([ORDER]);

        view.showOrdersNow(true);

        await screen.findByLabelText("Cancel order ORDER-1");
        expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
        expect(rowCancel()).toBeEnabled();
      });

      describe("while an Orders read is already in flight", () => {
        type Phase = "mount" | "inflight" | "send" | "later";
        const ORDER_4 = { ...ORDER, orderid: "ORDER-4" };
        const ORDER_5 = { ...ORDER, orderid: "ORDER-5" };

        function readsByPhase(initial: Phase, send: () => Promise<unknown[]>) {
          const state = { phase: initial, landInFlight: undefined as ((orders: unknown[]) => void) | undefined, sendReads: 0 };
          mockGetOrderbook.mockImplementation(() => {
            if (state.phase === "mount") return Promise.resolve([ORDER]);
            if (state.phase === "inflight") return new Promise((resolve) => { state.landInFlight = resolve; });
            if (state.phase === "send") { state.sendReads += 1; return send(); }
            return Promise.resolve([ORDER, ORDER_4, ORDER_5]);
          });
          return state;
        }

        it.each(["C key", "F7"] as Path[])("marks an order that opened after that read started and before the %s, not one that opens after it", async (path) => {
          const state = readsByPhase("mount", () => Promise.resolve([ORDER, ORDER_4]));
          const view = renderSurface(true);
          await screen.findByLabelText("Cancel order ORDER-1");
          state.phase = "inflight";
          refreshOrders();
          await waitFor(() => expect(state.landInFlight).toBeDefined());

          state.phase = "send";
          await startCancelAll(path, view.container);
          await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
          await waitFor(() => expect(state.sendReads).toBe(1));
          state.phase = "later";
          await act(async () => settle.resolve({ order_outcome: "cancel_requested" }));
          await act(async () => state.landInFlight?.([ORDER]));
          refreshOrders();

          await waitFor(() => expect(screen.getByLabelText("Cancel order ORDER-4")).toBeDisabled());
          expect(rowCancel()).toBeDisabled();
          expect(await screen.findByLabelText("Cancel order ORDER-5")).toBeEnabled();
          expect(pendingOn(view, "ORDER-5")).toBeNull();
          expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
        });

        describe("a read that began before the send", () => {
          const ORDER_2 = { ...ORDER, orderid: "ORDER-2" };
          const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

          async function sendWithReadInFlight(path: Path) {
            const state = { phase: "mount" as "mount" | "inflight" | "send" | "later", landInFlight: undefined as ((orders: unknown[]) => void) | undefined };
            mockGetOrderbook.mockImplementation(() => {
              if (state.phase === "inflight") return new Promise((resolve) => { state.landInFlight = resolve; });
              return Promise.resolve([ORDER, ORDER_2]);
            });
            const view = renderSurface(true);
            await screen.findByLabelText("Cancel order ORDER-2");
            state.phase = "inflight";
            refreshOrders();
            await waitFor(() => expect(state.landInFlight).toBeDefined());
            await pause();

            state.phase = "send";
            await startCancelAll(path, view.container);
            await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
            await act(async () => settle.resolve({ order_outcome: "cancel_requested" }));
            await waitFor(() => expect(screen.getByText("2 cancellations requested")).toBeInTheDocument());
            return { state, view };
          }

          it.each(["F7", "Cancel All button"] as Path[])("does not clear a mark by landing after the %s without an order that was open at send", async (path) => {
            const { state } = await sendWithReadInFlight(path);

            await act(async () => state.landInFlight?.([ORDER]));
            await pause();

            expect(screen.getByText("2 cancellations requested")).toBeInTheDocument();
            expect(rowCancel()).toBeDisabled();

            state.phase = "later";
            await pause();
            refreshOrders();
            const order2 = await screen.findByLabelText("Cancel order ORDER-2");
            expect(order2).toBeDisabled();
            expect(order2).toHaveAttribute("title", CANCELLATION_REQUESTED);
            expect(screen.getByText("2 cancellations requested")).toBeInTheDocument();
          });

          it("still settles on a read that began after the send", async () => {
            const { state } = await sendWithReadInFlight("F7");
            await act(async () => state.landInFlight?.([ORDER]));
            await pause();
            mockGetOrderbook.mockResolvedValue([{ ...ORDER, order_status: "cancelled" }]);

            refreshOrders();

            await waitFor(() => expect(screen.queryByText("2 cancellations requested")).not.toBeInTheDocument());
            expect(screen.queryByText(/cancellations? requested/)).not.toBeInTheDocument();
          });

          it("still clears a gone order on a read that began after the send", async () => {
            const { state } = await sendWithReadInFlight("F7");
            await act(async () => state.landInFlight?.([ORDER, ORDER_2]));
            await pause();
            mockGetOrderbook.mockResolvedValue([ORDER]);

            refreshOrders();

            await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
            expect(rowCancel()).toBeDisabled();
          });
        });

        it.each(["C key", "F7"] as Path[])("falls back to the open orders cached at send when its own read fails, after the %s", async (path) => {
          const state = readsByPhase("mount", () => Promise.reject(new Error("Orders unavailable")));
          const view = renderSurface(true);
          await screen.findByLabelText("Cancel order ORDER-1");
          state.phase = "inflight";
          refreshOrders();
          await waitFor(() => expect(state.landInFlight).toBeDefined());

          state.phase = "send";
          await startCancelAll(path, view.container);
          await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
          await waitFor(() => expect(state.sendReads).toBe(1));
          await act(async () => settle.resolve({ order_outcome: "cancel_requested" }));

          await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument());
          expect(rowCancel()).toBeDisabled();
          expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
        });
      });

      it("falls back to the cached open orders when the read times out", async () => {
        const view = renderSurface(false);
        seedOrders(view.client, [ORDER]);
        mockGetOrderbook.mockImplementationOnce(() => new Promise(() => undefined));
        await sendAndReply(view, "F7");
        view.showOrdersNow(true);
        expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();

        await waitFor(() => expect(screen.getByText("1 cancellation requested")).toBeInTheDocument(), { timeout: ORDER_READ_TIMEOUT_MS + 3000 });
        expect(rowCancel()).toBeDisabled();
      }, ORDER_READ_TIMEOUT_MS + 10_000);

      it("marks nothing when the read times out and nothing is cached", async () => {
        const view = renderSurface(false);
        mockGetOrderbook.mockImplementationOnce(() => new Promise(() => undefined));
        await sendAndReply(view, "C key");
        mockGetOrderbook.mockResolvedValue([ORDER]);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ORDER_READ_TIMEOUT_MS + 500)); });

        view.showOrdersNow(true);

        await screen.findByLabelText("Cancel order ORDER-1");
        expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
        expect(rowCancel()).toBeEnabled();
      }, ORDER_READ_TIMEOUT_MS + 10_000);

      it.each(paths)("marks once the read lands after the reply, with the dialog already closed, after the %s", async (path) => {
        let land!: (orders: unknown[]) => void;
        mockGetOrderbook.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
        const view = renderSurface(false);
        seedOrders(view.client, [ORDER]);

        await sendAndReply(view, path);
        view.showOrdersNow(true);
        expect(screen.queryByText("1 cancellation requested")).not.toBeInTheDocument();
        await act(async () => land([ORDER, { ...ORDER, orderid: "ORDER-4" }]));
        mockGetOrderbook.mockResolvedValue([ORDER, { ...ORDER, orderid: "ORDER-4" }]);
        refreshOrders();

        await waitFor(() => expect(screen.getByLabelText("Cancel order ORDER-4")).toBeDisabled());
        expect(rowCancel()).toBeDisabled();
        expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
      });

      it.each(paths)("writes nothing when the %s is refused", async (path) => {
        mockGetOrderbook.mockResolvedValue([ORDER]);
        const view = renderSurface(false);
        await startCancelAll(path, view.container);
        await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(mockGetOrderbook).toHaveBeenCalledTimes(1));
        await act(async () => settle.reject(Object.assign(new Error("Not cancelled. Broker session expired."), {
          status: 422,
          body: { message: "Not cancelled. Broker session expired." },
        })));

        view.showOrdersNow(true);

        await screen.findByLabelText("Cancel order ORDER-1");
        expect(rowCancel()).toBeEnabled();
      });
    });
  });
});
