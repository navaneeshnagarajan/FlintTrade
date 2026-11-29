/**
 * ScalperCloseAllDialog.test.tsx
 *
 * The Close All dialog while a request is in flight, started here or elsewhere. It uses the real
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
import { sendCloseAllOnce } from "@/lib/closeAllInFlight";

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
const WAITING = "Close all sent. Waiting for reply.";
const NO_REPLY = "No reply. Check Positions, then retry.";
const TITLE = "Close all open positions?";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function closeAllButton(): HTMLButtonElement {
  return screen.getByText("Close All").closest("button") as HTMLButtonElement;
}

function openDialog(): HTMLElement {
  fireEvent.click(closeAllButton());
  return screen.getByRole("alertdialog");
}

function confirm(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole("button", { name: "Close All Positions" }) as HTMLButtonElement;
}

function dismiss(dialog: HTMLElement): void {
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
}

function message(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByTestId("close-all-dialog-message");
}

function httpError(status: number, body: Record<string, unknown>): Error {
  return Object.assign(new Error(String(body.message)), { status, body });
}

function pressF6(container: HTMLElement): void {
  act(() => (container.firstElementChild as HTMLElement).focus());
  act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true }));
  });
}

describe("Scalper Close All dialog in flight", () => {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "live" }));
    mockExitAllPositions.mockImplementation(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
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
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
    fireEvent.click(confirm(dialog));
    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);

    await act(async () => settle.resolve(undefined));
  });

  it("closes the dialog when the request succeeds", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.resolve(undefined));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog open with the error and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(httpError(422, { message: "Not placed. No open positions to close." })));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(message(dialog)).toHaveTextContent("Not placed. No open positions to close.");

    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(mockExitAllPositions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(message(dialog)).toHaveTextContent(WAITING));
    await act(async () => settle.resolve(undefined));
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

  it("closes on Cancel during flight while the request keeps running, with one POST", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    dismiss(dialog);

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);

    await act(async () => settle.resolve(undefined));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);
  });

  it("opens the waiting state for a second F6 or a click during flight and sends nothing more", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));
    dismiss(dialog);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    pressF6(container);
    const byKey = screen.getByRole("alertdialog");
    expect(confirm(byKey).disabled).toBe(true);
    expect(message(byKey)).toHaveTextContent(WAITING);
    fireEvent.click(confirm(byKey));
    pressF6(container);
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);

    dismiss(byKey);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    const byClick = openDialog();
    expect(confirm(byClick).disabled).toBe(true);
    expect(message(byClick)).toHaveTextContent(WAITING);
    fireEvent.click(confirm(byClick));

    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);
    await act(async () => settle.resolve(undefined));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockExitAllPositions).toHaveBeenCalledTimes(1);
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

  it("shows a synchronous refusal as the error line", async () => {
    mockExitAllPositions.mockImplementation(() => {
      throw new Error("Exit all positions is available only in Live mode.");
    });
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();

    fireEvent.click(confirm(dialog));

    await waitFor(() => expect(message(dialog)).toHaveTextContent("Exit all positions is available only in Live mode."));
    expect(confirm(dialog).disabled).toBe(false);
  });
});

describe("Scalper Close All dialog following a request started elsewhere", () => {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

  function startElsewhere(): void {
    sendCloseAllOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }))?.catch(() => undefined);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "live" }));
    mockExitAllPositions.mockResolvedValue(undefined);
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
    fireEvent.click(confirm(dialog));

    await act(async () => settle.resolve(undefined));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mockExitAllPositions).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the error and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    act(() => startElsewhere());
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(httpError(422, { message: "Not placed. No open positions to close." })));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(message(dialog)).toHaveTextContent("Not placed. No open positions to close.");
    expect(mockExitAllPositions).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the no-reply line after a timeout and enables Confirm again", async () => {
    render(<ScalperWidget {...defaultProps} />);
    const dialog = openDialog();
    act(() => startElsewhere());
    await waitFor(() => expect(confirm(dialog).disabled).toBe(true));

    await act(async () => settle.reject(new Error("Request timed out")));

    await waitFor(() => expect(confirm(dialog).disabled).toBe(false));
    expect(message(dialog)).toHaveTextContent(NO_REPLY);
    expect(mockExitAllPositions).not.toHaveBeenCalled();
  });
});
