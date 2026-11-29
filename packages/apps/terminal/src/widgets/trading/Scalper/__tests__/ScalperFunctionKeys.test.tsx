/**
 * ScalperFunctionKeys.test.tsx
 *
 * F6 and F7 open the Close All and Cancel All dialogs of a focused Scalper.
 * The dialog mock here follows `open`, so a closed dialog is absent.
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
import { act, render as rtlRender, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import { sendCancelAllOnce } from "@/lib/cancelAllInFlight";
import { EXAMPLE_ORDERS_REFUSAL } from "@/lib/orderGuards";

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
  AlertDialog: ({ open, children }: { open?: boolean; children: React.ReactNode }) => (
    open ? <div role="alertdialog">{children}</div> : null
  ),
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

import ScalperWidget from "../ScalperWidget";

const defaultProps = makeWidgetPanelProps();
const CANCEL_ALL_TITLE = "Cancel all pending orders?";
const CLOSE_ALL_TITLE = "Close all open positions?";
const WAITING = "Cancel all sent. Waiting for reply.";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function focusScalper(container: HTMLElement): HTMLElement {
  const root = container.firstElementChild as HTMLElement;
  act(() => root.focus());
  return root;
}

function press(key: string, init: KeyboardEventInit = {}, target: HTMLElement = document.activeElement as HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function confirmButton(label: string): HTMLButtonElement {
  return screen.getByText(label).closest("button") as HTMLButtonElement;
}

function cancelAllButton(): HTMLButtonElement {
  return screen.getByText("Cancel All").closest("button") as HTMLButtonElement;
}

describe("Scalper F6 and F7", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "live" }));
    mockPlaceOrder.mockResolvedValue({});
    mockCancelAllOrders.mockResolvedValue({});
    mockExitAllPositions.mockResolvedValue({});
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

  it("opens only the Close All dialog on F6 and sends nothing", () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    const event = press("F6");

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByText(CLOSE_ALL_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
    expect(mockExitAllPositions).not.toHaveBeenCalled();
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });

  it("opens only the Cancel All dialog on F7 and sends nothing until Confirm", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    const event = press("F7");

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByText(CANCEL_ALL_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
    expect(mockExitAllPositions).not.toHaveBeenCalled();

    fireEvent.click(confirmButton("Cancel All Orders"));
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("sends Close All only from Confirm", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);
    press("F6");

    fireEvent.click(confirmButton("Close All Positions"));

    await waitFor(() => expect(mockExitAllPositions).toHaveBeenCalledTimes(1));
  });

  it("does nothing and leaves the browser default alone when the Scalper has no focus", () => {
    render(<ScalperWidget {...defaultProps} />);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    act(() => outside.focus());

    const f6 = press("F6");
    const f7 = press("F7");

    expect(f6.defaultPrevented).toBe(false);
    expect(f7.defaultPrevented).toBe(false);
    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
    outside.remove();
  });

  it.each([
    ["an input", () => document.createElement("input")],
    ["a textarea", () => document.createElement("textarea")],
    ["a contenteditable element", () => {
      const node = document.createElement("div");
      node.setAttribute("contenteditable", "true");
      node.tabIndex = 0;
      return node;
    }],
  ])("does nothing while focus is in %s", (_name, make) => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    const root = focusScalper(container);
    const field = make();
    root.appendChild(field);
    act(() => field.focus());

    const f6 = press("F6");
    const f7 = press("F7");

    expect(f6.defaultPrevented).toBe(false);
    expect(f7.defaultPrevented).toBe(false);
    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("does nothing while focus is in a quantity or price field of the widget", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);
    const fields = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
    expect(fields.length).toBeGreaterThan(0);

    for (const field of fields) {
      act(() => field.focus());
      press("F6");
      press("F7");
    }

    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("ignores F6 and F7 with a modifier and every other function key", () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(press("F6", init).defaultPrevented).toBe(false);
      expect(press("F7", init).defaultPrevented).toBe(false);
    }
    expect(press("F5").defaultPrevented).toBe(false);
    expect(press("F8").defaultPrevented).toBe(false);

    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("opens no second dialog on a key repeat", () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    const repeat = press("F7", { repeat: true });

    expect(repeat.defaultPrevented).toBe(true);
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("opens one dialog and sends one request when F7 is pressed twice before and after Confirm", async () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    press("F7");
    press("F7");
    expect(screen.getAllByText(CANCEL_ALL_TITLE)).toHaveLength(1);
    press("F6");
    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();

    fireEvent.click(confirmButton("Cancel All Orders"));
    await waitFor(() => expect(mockCancelAllOrders).toHaveBeenCalledTimes(1));
    expect(mockExitAllPositions).not.toHaveBeenCalled();
  });

  it("opens no second Close All dialog while one is open", () => {
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    press("F6");
    press("F6");
    press("F7");

    expect(screen.getAllByText(CLOSE_ALL_TITLE)).toHaveLength(1);
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
  });

  it("opens the Cancel All dialog with Confirm disabled while a cancel-all is in flight", async () => {
    let release!: (value: unknown) => void;
    const pending = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    press("F7");

    expect(screen.getByText(CANCEL_ALL_TITLE)).toBeInTheDocument();
    expect(confirmButton("Cancel All Orders").disabled).toBe(true);
    expect(screen.getAllByRole("status").some((node) => node.textContent === WAITING)).toBe(true);
    fireEvent.click(confirmButton("Cancel All Orders"));
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
    press("F7");
    expect(screen.getAllByText(CANCEL_ALL_TITLE)).toHaveLength(1);

    await act(async () => { release({}); await pending; });
    await waitFor(() => expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument());
  });

  it("sends exactly one cancel-all for F7, Confirm, then a click on the button", async () => {
    let release!: (value: unknown) => void;
    mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    press("F7");
    fireEvent.click(confirmButton("Cancel All Orders"));
    await waitFor(() => expect(cancelAllButton().disabled).toBe(true));
    fireEvent.click(cancelAllButton());
    press("F7");
    fireEvent.click(confirmButton("Cancel All Orders"));

    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

    await act(async () => release({}));
    await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
  });

  it("sends exactly one cancel-all for the button, then F7 and Confirm", async () => {
    let release!: (value: unknown) => void;
    mockCancelAllOrders.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    fireEvent.click(cancelAllButton());
    fireEvent.click(confirmButton("Cancel All Orders"));
    await waitFor(() => expect(cancelAllButton().disabled).toBe(true));
    press("F7");
    fireEvent.click(confirmButton("Cancel All Orders"));

    expect(mockCancelAllOrders).toHaveBeenCalledTimes(1);

    await act(async () => release({}));
    await waitFor(() => expect(cancelAllButton().disabled).toBe(false));
  });

  it("refuses in Example with the line the buttons use and opens no dialog", () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "explore" }));
    const { container } = render(<ScalperWidget {...defaultProps} />);
    focusScalper(container);

    const f6 = press("F6");
    expect(f6.defaultPrevented).toBe(true);
    expect(screen.getByText(EXAMPLE_ORDERS_REFUSAL)).toBeInTheDocument();
    expect(screen.queryByText(CLOSE_ALL_TITLE)).not.toBeInTheDocument();

    const f7 = press("F7");
    expect(f7.defaultPrevented).toBe(true);
    expect(screen.queryByText(CANCEL_ALL_TITLE)).not.toBeInTheDocument();
    expect(mockExitAllPositions).not.toHaveBeenCalled();
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
  });

  it("refuses Close All and Cancel All from the buttons in Example with the shared Orders line", async () => {
    mockModeStore.mockImplementation((selector: (s: { mode: string }) => unknown) => selector({ mode: "explore" }));
    render(<ScalperWidget {...defaultProps} />);

    fireEvent.click(screen.getByText("Close All").closest("button") as HTMLButtonElement);
    fireEvent.click(confirmButton("Close All Positions"));
    expect(await screen.findByText(EXAMPLE_ORDERS_REFUSAL)).toBeInTheDocument();
    expect(mockExitAllPositions).not.toHaveBeenCalled();

    fireEvent.click(cancelAllButton());
    fireEvent.click(confirmButton("Cancel All Orders"));
    expect(screen.getByText(EXAMPLE_ORDERS_REFUSAL)).toBeInTheDocument();
    expect(mockCancelAllOrders).not.toHaveBeenCalled();
    expect(screen.queryByText("Connect a broker to manage live orders")).not.toBeInTheDocument();
  });

  it("shows the function keys as hints on the buttons", () => {
    render(<ScalperWidget {...defaultProps} />);

    const hints = screen.getAllByTestId("scalper-key-hint");
    expect(hints.map((node) => node.textContent)).toEqual(["F6", "F7"]);
    expect(hints[0].className).toContain("text-[12px]");
  });
});
