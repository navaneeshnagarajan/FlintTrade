/**
 * ScalperPracticeCloseAll.test.tsx
 *
 * Close All in Practice, through the real exit-all path and the real dialog.
 * A lost reply reads as no reply, a refusal shows Core's words, and several
 * failed positions give one sentence.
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
import { cleanup, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { makeWidgetPanelProps } from "@/test-utils/widgetPanelProps";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import { renderAccountSurface, resetAccountRuntime, setAccountRuntime } from "@/test-utils/accountQueryHarness";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockGetExpiry = vi.hoisted(() => vi.fn());
const mockGetQuotes = vi.hoisted(() => vi.fn());
const mockGetSymbol = vi.hoisted(() => vi.fn());
const mockGetLotSize = vi.hoisted(() => vi.fn());
const mockPlaceBracketOrder = vi.hoisted(() => vi.fn());
const mockCancelBracket = vi.hoisted(() => vi.fn());
const mockListBrokerAccounts = vi.hoisted(() => vi.fn());
/** Mutable tick map handed to the widget by the mocked useWebSocket hook. */
const mockTicks = vi.hoisted(() => ({
  current: {} as Record<string, { ltp?: number; close?: number }>,
}));

const mockGetMultiQuotes = vi.hoisted(() => vi.fn());
const mockGetOrderbook = vi.hoisted(() => vi.fn());

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getExpiry: mockGetExpiry,
  getQuotes: mockGetQuotes,
  getSymbol: mockGetSymbol,
  getMultiQuotes: mockGetMultiQuotes,
  getOrderbook: mockGetOrderbook,
  searchSymbol: vi.fn().mockResolvedValue([]),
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

const defaultProps = makeWidgetPanelProps();
const POSITIONS = [
  { symbol: "INFY", exchange: "NSE", product: "MIS", net_qty: 2, avg_price: 100, unrealised_pnl: 0 },
  { symbol: "TCS", exchange: "NSE", product: "MIS", net_qty: -1, avg_price: 200, unrealised_pnl: 0 },
];
const NO_REPLY = "No reply. Check Positions, then retry.";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stubExchange(place: (symbol: string) => Response, positions = POSITIONS) {
  const placed: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (target.includes("/v1/sandbox/positions")) return json({ status: "success", data: { positions } });
    if (target.includes("/api/v1/orders/place")) {
      const symbol = (JSON.parse(String(init?.body ?? "{}")) as { symbol: string }).symbol;
      placed.push(symbol);
      return place(symbol);
    }
    return json({ status: "success", data: {} });
  }));
  return placed;
}

async function confirmCloseAll(): Promise<{ dialog: HTMLElement; line: HTMLElement }> {
  renderAccountSurface(() => <ScalperWidget {...defaultProps} />);
  fireEvent.click(screen.getByText("Close All").closest("button") as HTMLButtonElement);
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close All Positions" }));
  return { dialog, line: within(dialog).getByTestId("close-all-dialog-message") };
}

describe("Practice Close All dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingOrderOutcomes();
    setAccountRuntime({ mode: "practice", accounts: [] });
    mockGetOrderbook.mockResolvedValue([]);
    mockTicks.current = {};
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
    vi.unstubAllGlobals();
  });

  it("shows the no-reply line when a reply is lost, with no symbol and Confirm enabled again", async () => {
    const placed = stubExchange(() => { throw new TypeError("Failed to fetch"); });
    const { dialog, line } = await confirmCloseAll();

    await waitFor(() => expect(line).toHaveTextContent(NO_REPLY));

    expect(line).not.toHaveTextContent(/INFY|TCS/);
    expect(line).toHaveAttribute("title", NO_REPLY);
    expect(within(dialog).getByRole("button", { name: "Close All Positions" })).toBeEnabled();
    expect(placed).toEqual(["INFY", "TCS"]);
  });

  it("shows a refusal in Core's words with no symbol prefix", async () => {
    stubExchange(() => json({ status: "error", message: "Not placed. Practice margin is exhausted." }, 422), POSITIONS.slice(0, 1));
    const { dialog, line } = await confirmCloseAll();

    await waitFor(() => expect(line).toHaveTextContent("Not placed. Practice margin is exhausted."));

    expect(line.textContent).toBe("Not placed. Practice margin is exhausted.");
    expect(within(dialog).getByRole("button", { name: "Close All Positions" })).toBeEnabled();
  });

  it("gives one sentence, not a list, when two positions fail", async () => {
    stubExchange((symbol) => json({ status: "error", message: `Not placed. ${symbol} is halted.` }, 422));
    const { line } = await confirmCloseAll();

    await waitFor(() => expect(line).toHaveTextContent("Not placed. 2 positions were not closed. Check Positions, then retry."));

    expect(line.textContent).not.toMatch(/INFY|TCS/);
    expect(line.children).toHaveLength(0);
    expect(line.textContent).not.toContain("\n");
  });

  it("keeps a long refusal on the one 20px-high line and puts the full text in the title", async () => {
    const long = "Not placed. Positions cannot be squared while the ledger is reconciling after a corporate action on several holdings in this account.";
    stubExchange(() => json({ status: "error", message: long }, 422), POSITIONS.slice(0, 1));
    const { line } = await confirmCloseAll();

    await waitFor(() => expect(line).toHaveTextContent(long));

    expect(line).toHaveAttribute("title", long);
    expect(line.className).toContain("h-5");
    expect(line.className).toContain("truncate");
  });
});
