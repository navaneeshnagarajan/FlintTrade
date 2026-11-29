/**
 * ScalperCancelAllDialog.test.tsx
 *
 * The Cancel All dialog while a request is in flight. It uses the real
 * AlertDialog, so closing, focus and the disabled Confirm are the shipped ones.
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
import { act, render as rtlRender, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import { sendCancelAllOnce } from "@/lib/cancelAllInFlight";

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

vi.mock("@/lib/orderSubmitGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/orderSubmitGuard")>();
  return { ...actual, submitOrderOnce: vi.fn(actual.submitOrderOnce) };
});

// ---------------------------------------------------------------------------
// Import component under test
// ---------------------------------------------------------------------------

import ScalperWidget from "../ScalperWidget";

const defaultProps = makeWidgetPanelProps();
const WAITING = "Cancel all sent. Waiting for reply.";
const NO_REPLY = "No reply. Check Open Orders, then retry.";
const TITLE = "Cancel all pending orders?";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function cancelAllButton(): HTMLButtonElement {
  return screen.getByText("Cancel All").closest("button") as HTMLButtonElement;
}

function openDialog(): HTMLElement {
  fireEvent.click(cancelAllButton());
  return screen.getByRole("alertdialog");
}

function confirm(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole("button", { name: "Cancel All Orders" }) as HTMLButtonElement;
}

function message(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByTestId("cancel-all-dialog-message");
}

function httpError(status: number, body: Record<string, unknown>): Error {
  return Object.assign(new Error(String(body.message)), { status, body });
}

describe("Scalper Cancel All dialog in flight", () => {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "live" }));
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

  it("stays open with Confirm disabled and the waiting line while the request is in flight", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    expect(message(dialog)).toHaveTextContent("");

    fireEvent.click(confirm(dialog));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(message(dialog)).toHaveTextContent(WAITING);
    expect(within(dialog).getByRole("button", { name: "Keep Orders" })).toBeEnabled();
    fireEvent.click(confirm(dialog));
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

    await act(async () => settle.resolve({ order_outcome: "cancelled" }));
  });

  it("closes the dialog when the request succeeds", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.resolve({ order_outcome: "cancelled" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
  });

  it("closes the dialog when the request is accepted but not confirmed", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.resolve({ status: "success" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("keeps the dialog open with the error and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(httpError(422, { message: "Not cancelled. Broker session expired." })));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(message(dialog)).toHaveTextContent("Not cancelled. Broker session expired.");

    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(message(dialog)).toHaveTextContent(WAITING));
    await act(async () => settle.resolve({ order_outcome: "cancelled" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("keeps the dialog open with the no-reply line after a timeout and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(new Error("Request timed out")));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(message(dialog)).toHaveTextContent(NO_REPLY);
  });

  it("closes on Keep Orders during flight while the request keeps running, with one POST", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    fireEvent.click(within(dialog).getByRole("button", { name: "Keep Orders" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
    expect(cancelAllButton().disabled).toBe(true);

    await act(async () => settle.resolve({ order_outcome: "cancelled" }));
    await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);
  });

  it("does not reopen the dialog when a closed dialog's request fails", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep Orders" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    await act(async () => settle.reject(new Error("Request timed out")));

    await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("reserves the message line from the start so its height does not change", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    const line = message(dialog);
    expect(line.className).toContain("min-h-5");

    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    expect(message(dialog)).toBe(line);

    await act(async () => settle.reject(new Error("Request timed out")));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(message(dialog)).toBe(line);
    expect(line.className).toContain("min-h-5");
  });

  it("opens the same in-flight state from F7", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    act(() => (container.firstElementChild as HTMLElement).focus());
    const press = () => act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "F7", bubbles: true, cancelable: true }));
    });

    press();
    const dialog = screen.getByRole("alertdialog");
    expect(message(dialog)).toHaveTextContent("");
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    expect(message(dialog)).toHaveTextContent(WAITING);
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Keep Orders" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    act(() => (container.firstElementChild as HTMLElement).focus());
    press();
    const reopened = screen.getByRole("alertdialog");
    expect(confirm(reopened).disabled).toBe(true);
    expect(message(reopened)).toHaveTextContent(WAITING);
    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

    await act(async () => settle.resolve({ order_outcome: "cancelled" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });
});

describe("Scalper Cancel All dialog following a request started elsewhere", () => {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
  let elsewhere: Promise<unknown> | null;

  function startElsewhere(): void {
    elsewhere = sendCancelAllOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
    elsewhere?.catch(() => undefined);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "live" }));
    mockCancelAllOrders.mockResolvedValue({ order_outcome: "cancelled" });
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

  it("switches an open dialog to the waiting state, then closes it on success", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    expect(confirm(dialog).disabled).toBe(false);

    act(() => startElsewhere());

    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    expect(message(dialog)).toHaveTextContent(WAITING);

    await act(async () => settle.resolve({ order_outcome: "cancelled" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the error and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    act(() => startElsewhere());
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(httpError(422, { message: "Not cancelled. Broker session expired." })));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(message(dialog)).toHaveTextContent("Not cancelled. Broker session expired.");
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the no-reply line after a timeout and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    act(() => startElsewhere());
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(new Error("Request timed out")));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(message(dialog)).toHaveTextContent(NO_REPLY);
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });

  it("sends no second POST when Confirm is clicked while the other request is in flight", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    act(() => startElsewhere());
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    fireEvent.click(confirm(dialog));
    fireEvent.click(cancelAllButton());

    expect(mockCancelAllOrders).not.toHaveBeenCalled();
    await act(async () => settle.resolve({ order_outcome: "cancelled" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("opens in the waiting state, not on an enabled Confirm, when F7 is pressed during the other request", async () => {
    act(() => startElsewhere());
    const { container } = render(<ScalperWidget {...defaultProps} />);
    act(() => (container.firstElementChild as HTMLElement).focus());
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "F7", bubbles: true, cancelable: true }));
    });

    const opened = screen.getByRole("alertdialog");
    expect(confirm(opened).disabled).toBe(true);
    expect(message(opened)).toHaveTextContent(WAITING);

    await act(async () => settle.reject(new Error("Request timed out")));
    await waitFor(() => expect(confirm(opened).disabled).toBe(false));
    expect(message(opened)).toHaveTextContent(NO_REPLY);
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });
});
