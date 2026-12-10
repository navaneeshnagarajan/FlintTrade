import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";

import { presentSubmitError } from "@/lib/orderOutcome";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import { useConnectionStore } from "@/stores/connectionStore";
import { useModeStore, type AppMode, type SessionMode } from "@/stores/modeStore";
import { useBrokerStore } from "@/stores/brokerStore";
import type { BrokerAccount } from "@/types/broker";
import type { ConnectionStatus } from "@/types/stores";

const initialConnection = useConnectionStore.getState();
const initialMode = useModeStore.getState();
const initialBroker = useBrokerStore.getState();
type BrokerFixture = Pick<BrokerAccount, "account_id" | "broker"> & Partial<BrokerAccount>;

// Preserve the existing scenarios, but drive the real stores. Test setup also
// imports market-data authority: module mocks split its owner from the client.
const mockConnectionState = {
  get apiKey() { return useConnectionStore.getState().apiKey; },
  set apiKey(apiKey: string) { useConnectionStore.setState({ apiKey }); },
  get status() { return useConnectionStore.getState().status; },
  set status(status: ConnectionStatus) { useConnectionStore.getState().setStatus(status); },
};
const mockModeState = {
  get mode(): SessionMode { return useModeStore.getState().mode; },
  set mode(mode: AppMode) { useModeStore.getState().setMode(mode); },
};
const mockBrokerState = {
  get accounts() { return useBrokerStore.getState().accounts; },
  set accounts(accounts: BrokerFixture[]) {
    useBrokerStore.setState({ accounts: accounts.map(account => ({
      label: "Synthetic fixture", status: "disconnected", connected_at: null,
      error_message: null, is_primary: false, ...account,
    })) });
  },
  get activeAccountId() { return useBrokerStore.getState().activeAccountId; },
  set activeAccountId(activeAccountId: string | null) { useBrokerStore.setState({ activeAccountId }); },
};

// Rate admission remains an explicit unit-test input; no authority is mocked.
vi.mock("@/services/rateLimiter", () => ({
  orderLimiter: { tryConsume: vi.fn(() => true) },
  smartOrderLimiter: { tryConsume: vi.fn(() => true) },
  generalLimiter: { tryConsume: vi.fn(() => true) },
}));

// Now import the functions under test and the mocked limiters
import {
  placeOrder,
  placeGtt,
  modifyGtt,
  cancelGtt,
  basketOrder,
  splitOrder,
  OrderApiError,
  cancelAllOrders,
  exitAllPositions,
  cancelOrder,
  modifyOrder,
  type OrderAuthorityPin,
  orderStatus,
  getGttOrderbook,
  getQuotes,
  getDepth,
  getIntervals,
  getFunds,
  getMargin,
  getHolidays,
  getTimings,
  getMultiOptionGreeks,
  getHistory,
  getExpiry,
  getOptionChain,
  getOptionSymbol,
  getGex,
  getIVSmile,
  getMaxPain,
  getOIProfile,
  getSyntheticFuture,
  getTicker,
  getSymbol,
  getBrokerCapabilities,
  getLeverageSettings,
  updateChartPreferences,
  sendTelegram,
  searchSymbol,
  getHoldings,
  getOrderbook,
  getPositionbook,
  getTradebook,
  getQuoteDetails,
  getBrokerLimits,
  getScripMaster,
  searchScrip,
  getOrderHistory,
  getOrderTrades,
} from "../api";
import {
  orderLimiter,
  generalLimiter,
} from "@/services/rateLimiter";
import {
  CONNECTED_NATIVE_READ_CONTEXT,
  EXPLORE_READ_CONTEXT,
  PRACTICE_READ_CONTEXT,
  UNCONFIGURED_LIVE_READ_CONTEXT,
} from "@/test-utils/accountReadFixtures";
import type { AccountReadContext } from "@/hooks/useAccountReadsEnabled";

function nativeReadContext(brokerType: string, accountId: string): AccountReadContext {
  return Object.freeze({
    identity: Object.freeze({
      mode: "live" as const,
      scopeKey: `live:native:${brokerType}:${accountId}`,
      brokerType,
      accountId,
    }),
    enabled: true,
    host: "",
    apiKey: "",
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}


// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Native FlintTrade API client (api.ts)", () => {
  let fetchSpy: MockInstance<typeof globalThis.fetch>;

  beforeEach(async () => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
    // Reset rate limiter mocks to allow requests by default
    vi.mocked(orderLimiter.tryConsume).mockReturnValue(true);
    vi.mocked(generalLimiter.tryConsume).mockReturnValue(true);
    mockConnectionState.apiKey = "";
    mockConnectionState.status = "connected";
    mockModeState.mode = "live";
    const { useOperatorSignalStore } = await import("@/stores/operatorSignalStore");
    useOperatorSignalStore.setState({ decisionStatus: "ready" });
    mockBrokerState.accounts = [
      {
        account_id: "U1",
        broker: "upstox",
        source: "native",
        status: "connected",
        is_primary: true,
      },
    ];
    mockBrokerState.activeAccountId = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useConnectionStore.setState(initialConnection);
    useModeStore.setState(initialMode);
    useBrokerStore.setState(initialBroker);
  });

  it.each([
    { name: "quotes", read: () => getQuotes("INFY", "NSE") },
    { name: "depth", read: () => getDepth("INFY", "NSE") },
    { name: "history", read: () => getHistory("INFY", "NSE", "D", "2026-09-01", "2026-10-01") },
    { name: "instrument master", read: () => getScripMaster("NSE") },
  ])("auto-captures $name authority when the caller omits a scope", async ({ read }) => {
    let finish!: (response: Response) => void;
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { accounts: [
      { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
    ] } })).mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const request = read();
    const refused = expect(request).rejects.toThrow(/Market data authority changed/);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(String(fetchSpy.mock.calls[1][0])).toContain("/native/accounts/upstox/U1/");
    mockBrokerState.accounts = [{ account_id: "B1", broker: "dhan", source: "native", status: "connected" }];
    mockBrokerState.activeAccountId = "native:dhan:B1";
    finish(jsonResponse({ status: "success", data: [] }));
    await refused;
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("rejects an unpinned market read during account discovery after switching to Explore", async () => {
    let finish!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const request = getQuotes("INFY", "NSE");
    const refused = expect(request).rejects.toThrow(/Market data authority changed/);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    mockModeState.mode = "explore";
    finish(jsonResponse({ status: "success", data: { accounts: [
      { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
    ] } }));
    await refused;
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "intervals", read: () => getIntervals() },
    { name: "capabilities", read: () => getBrokerCapabilities() },
    { name: "Max Pain", read: () => getMaxPain("NIFTY", "NFO") },
    { name: "GEX", read: () => getGex("NIFTY", "NFO") },
    { name: "IV smile", read: () => getIVSmile("NIFTY", "NFO") },
    { name: "OI profile", read: () => getOIProfile("NIFTY", "NFO") },
  ])("refuses late unpinned $name success and failure after mode retirement", async ({ read }) => {
    for (const failure of [false, true]) {
      mockModeState.mode = "live";
      fetchSpy.mockClear();
      let finish!: (response: Response) => void;
      let fail!: (error: Error) => void;
      fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve, reject) => { finish = resolve; fail = reject; }));
      const request = read();
      const refused = expect(request).rejects.toThrow(/Market data authority changed/);
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
      mockModeState.mode = "explore";
      if (failure) fail(new Error("Old provider unavailable"));
      else finish(jsonResponse({ status: "success", data: {} }));
      await refused;
      expect(fetchSpy).toHaveBeenCalledOnce();
    }
  });

  it("keeps an unpinned synthetic future request in its original Example scope", async () => {
    mockModeState.mode = "explore";
    const request = getSyntheticFuture("NIFTY", "NFO");
    mockModeState.mode = "live";
    await expect(request).rejects.toThrow(/Market data authority changed/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // ---- POST requests ----



  it("uses the exact captured live native account for funds without account discovery", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: { available_balance: "100.50", used_margin: "20.25", total_balance: "120.75" },
      }),
    );

    const result = await getFunds(nativeReadContext("dhan", "D1"));

    expect(result).toEqual({ availableCash: 100.5, usedMargin: 20.25, totalBalance: 120.75 });
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/dhan/D1/funds",
    );
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/funds"),
      expect.anything(),
    );
  });



  it("keeps a captured active native position read pinned when mutable stores change", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "D1", broker: "dhan", source: "native" },
      { account_id: "U1", broker: "upstox", source: "native" },
    ];
    mockBrokerState.activeAccountId = "U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: [{ symbol: "INFY", quantity: 2 }],
      }),
    );

    const result = await getPositionbook(nativeReadContext("upstox", "U1"));

    expect(result).toEqual([{ symbol: "INFY", quantity: 2 }]);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/positions",
    );
  });

  it("uses the broker encoded in context when multiple brokers share an account id", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "SHARED", broker: "dhan", source: "native" },
      { account_id: "SHARED", broker: "upstox", source: "native" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:SHARED";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: [{ symbol: "SBIN", quantity: 5 }],
      }),
    );

    const result = await getPositionbook(nativeReadContext("upstox", "SHARED"));

    expect(result).toEqual([{ symbol: "SBIN", quantity: 5 }]);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/SHARED/positions",
    );
  });

  it.each([
    {
      name: "orderbook",
      read: getOrderbook,
      response: [{ orderId: "O-1", symbol: "SBIN", exchange: "NSE" }],
      path: "/api/v1/native/accounts/dhan/A1/orders",
    },
    {
      name: "positionbook",
      read: getPositionbook,
      response: [{ symbol: "SBIN", exchange: "NSE", quantity: 2 }],
      path: "/api/v1/native/accounts/dhan/A1/positions",
    },
    {
      name: "holdings",
      read: getHoldings,
      response: [{ symbol: "RELIANCE", exchange: "NSE", quantity: 2 }],
      path: "/api/v1/native/accounts/dhan/A1/holdings",
    },
    {
      name: "tradebook",
      read: getTradebook,
      response: [{ tradeId: "T-1", orderId: "O-1", symbol: "SBIN", exchange: "NSE" }],
      path: "/api/v1/native/accounts/dhan/A1/trades",
    },
  ])(
    "routes $name through the exact immutable native account context",
    async ({ read, response, path }) => {
      mockConnectionState.apiKey = "mutable-dhan-key";
      mockBrokerState.accounts = [
        { account_id: "B2", broker: "upstox", source: "native", status: "connected" },
      ];
      mockBrokerState.activeAccountId = "native:upstox:B2";
      fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: response }));
      const controller = new AbortController();

      await expect(read(CONNECTED_NATIVE_READ_CONTEXT, controller.signal)).resolves.toEqual(response);

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(path);
      expect(url).not.toContain("upstox/B2");
      expect(init.signal).toBe(controller.signal);
    },
  );

  it.each([
    ["funds", getFunds],
    ["orderbook", getOrderbook],
    ["positionbook", getPositionbook],
  ])("rejects %s before transport when immutable account context is missing", async (_name, read) => {
    fetchSpy.mockResolvedValue(jsonResponse({ status: "success", data: [] }));

    await expect(
      (read as unknown as (context?: AccountReadContext) => Promise<unknown>)(undefined),
    ).rejects.toThrow("Account read context is required");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects margin before transport when immutable account context is missing", async () => {
    fetchSpy.mockResolvedValue(jsonResponse({ status: "success", data: {} }));

    await expect(
      (getMargin as unknown as (
        context: AccountReadContext | undefined,
        symbol: string,
        exchange: string,
        qty: number,
        product: string,
        action: string,
      ) => Promise<unknown>)(undefined, "INFY", "NSE", 10, "MIS", "BUY"),
    ).rejects.toThrow("Account read context is required");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects margin before transport when immutable Live authority is unavailable", async () => {
    fetchSpy.mockResolvedValue(jsonResponse({ status: "success", data: {} }));

    await expect(
      getMargin(UNCONFIGURED_LIVE_READ_CONTEXT, "INFY", "NSE", 10, "MIS", "BUY"),
    ).rejects.toThrow("Account reads are unavailable");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["holdings", getHoldings],
    ["tradebook", getTradebook],
  ])(
    "rejects %s before transport when immutable Live authority is unavailable",
    async (_name, read) => {
      fetchSpy.mockResolvedValue(jsonResponse({ status: "success", data: [] }));

      await expect(read(UNCONFIGURED_LIVE_READ_CONTEXT)).rejects.toThrow(
        "Account reads are unavailable",
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("fails closed instead of serving another account's data when the active native session lapses", async () => {
    // Wave-2 audit finding: silently falling back to the primary account would
    // render a DIFFERENT real account's positions under the operator's
    // selection with no affordance. The read must fail so the UI surfaces the
    // needs-relogin state.
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "D1", broker: "dhan", source: "native" },
      { account_id: "U1", broker: "upstox", source: "native" },
    ];
    mockBrokerState.activeAccountId = "U1";
    fetchSpy.mockResolvedValue(
      jsonResponse({
        status: "success",
        data: {
          accounts: [
            { adapter_id: "dhan", account_id: "D1", is_primary: true, has_session: true },
            { adapter_id: "upstox", account_id: "U1", is_primary: false, has_session: false },
          ],
        },
      }),
    );

    await expect(getPositionbook(UNCONFIGURED_LIVE_READ_CONTEXT)).rejects.toThrow(
      "Account reads are unavailable",
    );
    const urls = fetchSpy.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/api/v1/native/accounts/dhan/D1/positions"))).toBe(false);
  });

  it("reads a caller-captured primary native account without a mutable fallback", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: [{ symbol: "RELIANCE", quantity: 1 }],
      }),
    );

    const result = await getPositionbook(nativeReadContext("dhan", "D1"));

    expect(result).toEqual([{ symbol: "RELIANCE", quantity: 1 }]);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/dhan/D1/positions",
    );
  });

  it("uses native order status when a live native account is connected without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: { order_id: "OID-1", order_status: "COMPLETE" },
        }),
      );

    const result = await orderStatus({ orderId: "OID-1" });

    expect(result).toEqual({ status: "COMPLETE" });
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/orderstatus?order_id=OID-1",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/orderstatus"),
      expect.anything(),
    );
  });

  it("uses native quotes when a live native account is connected without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{ symbol: "INFY", exchange: "NSE", ltp: "1450.25", open: 1440, high: 1460, low: 1430, close: 1448 }],
        }),
      );

    const result = await getQuotes("INFY", "NSE");

    expect(result).toMatchObject({ symbol: "INFY", exchange: "NSE", ltp: 1450.25 });
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/quotes?symbol=INFY&exchange=NSE",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/quotes"),
      expect.anything(),
    );
  });

  it("does not start a native quote read when account discovery retires into Explore", async () => {
    mockConnectionState.apiKey = "";
    let resolveDiscovery!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveDiscovery = resolve;
    }));

    const quote = getQuotes("INFY", "NSE");
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    mockModeState.mode = "explore";
    resolveDiscovery(jsonResponse({
      status: "success",
      data: {
        accounts: [
          { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
        ],
      },
    }));

    await expect(quote).rejects.toThrow(/Market data authority changed/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts",
    );
  });



  it("rejects a native quote whose LTP is missing instead of materialising zero", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{ symbol: "INFY", exchange: "NSE", open: 1440 }],
        }),
      );

    await expect(getQuotes("INFY", "NSE")).rejects.toThrow(/valid positive LTP/i);
  });

  it("uses the native quote route for ticker fallback when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "D1", broker: "dhan", source: "native", status: "connected", is_primary: true },
    ];
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "dhan", account_id: "D1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{ symbol: "RELIANCE", exchange: "NSE", last_price: "3010.75" }],
        }),
      );

    const result = await getTicker("RELIANCE", "NSE");

    expect(result).toMatchObject({ symbol: "RELIANCE", exchange: "NSE", ltp: 3010.75 });
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/dhan/D1/quotes?symbol=RELIANCE&exchange=NSE",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/ticker"),
      expect.anything(),
    );
  });

  it("uses native market depth when a live native account is connected without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{
            symbol: "INFY",
            exchange: "NSE",
            bids: [{ price: "1450.0", quantity: "10", orders: "2" }],
            asks: [{ price: 1450.5, quantity: 8, orders: 1 }],
          }],
        }),
      );

    const result = await getDepth("INFY", "NSE");

    expect(result).toEqual({
      buy: [{ price: 1450, quantity: 10, orders: 2 }],
      sell: [{ price: 1450.5, quantity: 8, orders: 1 }],
    });
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/depth?symbol=INFY&exchange=NSE",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/depth"),
      expect.anything(),
    );
  });

  it("uses the exact captured native account and AbortSignal for margin", async () => {
    mockConnectionState.apiKey = "mutable-dhan-key";
    mockBrokerState.accounts = [
      { account_id: "B2", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:B2";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          required_margin: "2500.5",
          span_margin: "2000.25",
          exposure_margin: "500.25",
        },
      }),
    );
    const controller = new AbortController();

    const result = await getMargin(
      CONNECTED_NATIVE_READ_CONTEXT,
      "INFY",
      "NSE",
      10,
      "MIS",
      "BUY",
      controller.signal,
    );

    expect(result).toMatchObject({
      required_margin: 2500.5,
      total_margin_required: 2500.5,
      span_margin: 2000.25,
      exposure_margin: 500.25,
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(
      "/api/v1/native/accounts/dhan/A1/margin?symbol=INFY&exchange=NSE&qty=10&product=MIS&action=BUY",
    );
    expect(url).not.toContain("upstox/B2");
    expect(init.signal).toBe(controller.signal);
  });

  it("keeps Practice margin on sandbox authority without touching a Live target", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockBrokerState.accounts = [
      { account_id: "D1", broker: "dhan", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:dhan:D1";
    fetchSpy.mockResolvedValue(jsonResponse({ status: "success", data: {} }));
    const controller = new AbortController();

    await expect(
      getMargin(PRACTICE_READ_CONTEXT, "INFY", "NSE", 10, "MIS", "BUY", controller.signal),
    ).rejects.toThrow("margin is not available in Practice");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads native broker verbs as thin envelope readers with no per-broker branching", async () => {
    // One-core rule: the core facade absorbs broker payload differences and
    // serves canonical shapes, so these clients pass rows through unchanged
    // and EVERY broker uses the same verb — a groww account calls
    // quote_details exactly like kotakneo (the facade falls back server-side).
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "G1", broker: "groww", source: "native", status: "connected", is_primary: true },
    ];
    const accounts = {
      status: "success",
      data: {
        accounts: [
          { adapter_id: "groww", account_id: "G1", is_primary: true, has_session: true },
        ],
      },
    };
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({
        status: "success",
        data: [{ symbol: "INFY", exchange: "NSE", ltp: 1450.25 }],
      }))
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: { segment: "CASH" } }))
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: { segments: [{ exchange: "NSE" }] } }))
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: [{ symbol: "NIFTY", token: "12345" }] }))
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: [{ order_id: "OID-1", status: "OPEN" }] }))
      .mockResolvedValueOnce(jsonResponse(accounts))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: [{ order_id: "OID-1", trade_id: "T1" }] }));

    await expect(getQuoteDetails("INFY", "NSE", "ltp")).resolves.toEqual(
      [{ symbol: "INFY", exchange: "NSE", ltp: 1450.25 }],
    );
    await expect(getBrokerLimits("CASH", "NSE", "MIS")).resolves.toMatchObject({ segment: "CASH" });
    await expect(getScripMaster("NSE")).resolves.toMatchObject({ segments: [{ exchange: "NSE" }] });
    await expect(searchScrip("NIFTY", { exchange: "NFO" })).resolves.toEqual(
      [{ symbol: "NIFTY", token: "12345" }],
    );
    await expect(getOrderHistory("OID-1")).resolves.toEqual([{ order_id: "OID-1", status: "OPEN" }]);
    await expect(getOrderTrades("OID-1")).resolves.toEqual([{ order_id: "OID-1", trade_id: "T1" }]);

    const urls = fetchSpy.mock.calls.map(([url]) => String(url));
    // The SAME quote_details verb for a non-Kotak broker — no client-side
    // adapter_id branch, no client-side ltp reshaping.
    expect(urls.some((url) => url.includes(
      "/api/v1/native/accounts/groww/G1/quote_details?symbol=INFY&exchange=NSE&quote_type=ltp",
    ))).toBe(true);
    expect(urls.some((url) => url.includes("/api/v1/native/accounts/groww/G1/limits"))).toBe(true);
    expect(urls.some((url) => url.includes("/api/v1/native/accounts/groww/G1/orderhistory?order_id=OID-1"))).toBe(true);
  });

  it("uses native market calendar reads when a live native account is connected without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{
            date: "2026-08-15",
            description: "Independence Day",
            holiday_type: "SPECIAL_SESSION",
            closed_exchanges: ["NSE", "BSE"],
            open_exchanges: [{
              exchange: "NSE",
              start_time: "1786811400000",
              end_time: "1786815000000",
            }],
          }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{ exchange: "NSE", start_time: "1718595000000", end_time: "1718618400000" }],
        }),
      );

    const holidays = await getHolidays(2026);
    const timings = await getTimings();

    expect(holidays).toEqual([{
      date: "2026-08-15",
      description: "Independence Day",
      holiday_type: "SPECIAL_SESSION",
      closed_exchanges: ["NSE", "BSE"],
      open_exchanges: [{
        exchange: "NSE",
        start_time: 1786811400000,
        end_time: 1786815000000,
      }],
    }]);
    expect(timings).toEqual([
      { exchange: "NSE", start_time: 1718595000000, end_time: 1718618400000 },
    ]);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/holidays?year=2026",
    );
    expect((fetchSpy.mock.calls[3] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/timings",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/holidays"),
      expect.anything(),
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/market/holidays"),
      expect.anything(),
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/timings"),
      expect.anything(),
    );
  });

  it("forwards each lookahead year on native holiday reads across 1 January", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-28T18:30:00.000Z")); // 29 Dec 2026 IST
      mockConnectionState.apiKey = "";
      const accountsPayload = {
        status: "success",
        data: {
          accounts: [
            { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
          ],
        },
      };
      fetchSpy.mockImplementation(async (input: string | URL | Request) => {
        const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (path.includes("/native/accounts/upstox/U1/holidays?year=2026")) {
          return jsonResponse({
            status: "success",
            data: [{
              date: "2026-12-31",
              description: "New Year's Eve",
              holiday_type: "TRADING_HOLIDAY",
              closed_exchanges: ["NSE"],
              open_exchanges: [],
            }],
          });
        }
        if (path.includes("/native/accounts/upstox/U1/holidays?year=2027")) {
          return jsonResponse({
            status: "success",
            data: [{
              date: "2027-01-01",
              description: "New Year's Day",
              holiday_type: "TRADING_HOLIDAY",
              closed_exchanges: ["NSE"],
              open_exchanges: [],
            }],
          });
        }
        if (path.includes("/api/v1/native/accounts")) {
          return jsonResponse(accountsPayload);
        }
        throw new Error(`unexpected native holiday URL ${path}`);
      });

      await expect(getHolidays()).resolves.toEqual([
        expect.objectContaining({ date: "2026-12-31" }),
        expect.objectContaining({ date: "2027-01-01" }),
      ]);
      const holidayUrls = fetchSpy.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes("/holidays?"));
      expect(holidayUrls.some((url) => url.includes("year=2026"))).toBe(true);
      expect(holidayUrls.some((url) => url.includes("year=2027"))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "2026-08-15 00:00:00+05:30",
    "2026-08-15T00:00:00.000Z",
  ])("normalises a valid Upstox _date datetime %s to its calendar date", async (_date) => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{
            _date,
            description: "Independence Day",
            holiday_type: "TRADING_HOLIDAY",
            closed_exchanges: ["NSE", "BSE"],
            open_exchanges: [],
          }],
        }),
      );

    await expect(getHolidays(2026)).resolves.toEqual([
      {
        date: "2026-08-15",
        description: "Independence Day",
        holiday_type: "TRADING_HOLIDAY",
        closed_exchanges: ["NSE", "BSE"],
        open_exchanges: [],
      },
    ]);
  });

  it.each([
    ["non-array payload", { holidays: [] }],
    ["non-object row", [null]],
    [
      "invalid calendar date",
      [{
        _date: "2026-02-30 00:00:00+05:30",
        description: "Invalid holiday",
        holiday_type: "TRADING_HOLIDAY",
        closed_exchanges: ["NSE"],
        open_exchanges: [],
      }],
    ],
    [
      "invalid datetime",
      [{
        _date: "2026-08-15T25:00:00+05:30",
        description: "Invalid holiday",
        holiday_type: "TRADING_HOLIDAY",
        closed_exchanges: ["NSE"],
        open_exchanges: [],
      }],
    ],
    [
      "invalid special-session timestamp",
      [{
        date: "2026-08-15",
        description: "Independence Day",
        holiday_type: "SPECIAL_SESSION",
        closed_exchanges: ["NSE", "BSE"],
        open_exchanges: [{
          exchange: "NSE",
          start_time: "not-an-epoch",
          end_time: "1786815000000",
        }],
      }],
    ],
  ])("rejects a malformed native holiday %s", async (_caseName, payload) => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: payload }));

    await expect(getHolidays(2026)).rejects.toThrow(/invalid native holiday response/i);
  });

  it("uses native option Greeks when a live native account is connected without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [
            {
              symbol: "NIFTY24600CE", exchange: "NFO", instrument_id: "NSE_FO|CE",
              delta: "0.55", gamma: "0.002", theta: "-8.1", vega: "6.4", iv: "13.2",
            },
            {
              symbol: "NIFTY24700PE", exchange: "NFO", instrument_id: "NSE_FO|PE",
              Delta: "-0.45", Gamma: "0.003", Theta: "-7.1", Vega: "5.4", IV: "14.2",
            },
          ],
        }),
      );

    const result = await getMultiOptionGreeks([
      { symbol: "NIFTY24600CE", exchange: "NFO" },
      { symbol: "NIFTY24700PE", exchange: "NFO" },
    ]);

    expect(result).toEqual([
      {
        symbol: "NIFTY24600CE", exchange: "NFO", instrument_id: "NSE_FO|CE",
        delta: 0.55, gamma: 0.002, theta: -8.1, vega: 6.4, iv: 13.2,
      },
      {
        symbol: "NIFTY24700PE", exchange: "NFO", instrument_id: "NSE_FO|PE",
        delta: -0.45, gamma: 0.003, theta: -7.1, vega: 5.4, iv: 14.2,
      },
    ]);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/optiongreeks?symbols=NFO%3ANIFTY24600CE%2CNFO%3ANIFTY24700PE",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/multioptiongreeks"),
      expect.anything(),
    );
  });

  it.each([
    { name: "empty string", delta: "" },
    { name: "blank string", delta: "   " },
    { name: "two-space string", delta: "  " },
    { name: "missing field", delta: undefined },
    { name: "empty array", delta: [] },
    { name: "empty-string array", delta: [""] },
    { name: "blank-string array", delta: ["  "] },
  ])(
    "rejects malformed native Greek values ($name) instead of coercing to zero",
    async ({ delta }) => {
      mockConnectionState.apiKey = "";
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse({
            status: "success",
            data: {
              accounts: [
                { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
              ],
            },
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            status: "success",
            data: [{
              symbol: "NIFTY24600CE",
              exchange: "NFO",
              instrument_id: "NSE_FO|CE",
              delta,
              gamma: "0.002",
              theta: "-8.1",
              vega: "6.4",
              iv: "13.2",
            }],
          }),
        );

      await expect(getMultiOptionGreeks([
        { symbol: "NIFTY24600CE", exchange: "NFO" },
      ])).rejects.toThrow(/lacks delta|invalid delta/i);
    },
  );

  it("uses native instrument search when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{
            symbol: "RELIANCE",
            name: "Reliance Industries",
            instrument_key: "NSE_EQ|INE002A01018",
            lot_size: 1,
          }],
        }),
      );

    const result = await searchSymbol("RELIANCE");

    expect(result).toEqual([
      expect.objectContaining({
        symbol: "RELIANCE",
        exchange: "NSE_EQ",
        instrument_key: "NSE_EQ|INE002A01018",
      }),
    ]);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/search?query=RELIANCE",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/search"),
      expect.anything(),
    );
  });

  it("uses native instrument search to resolve symbol metadata when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [{
            symbol: "NIFTY",
            name: "NIFTY 50",
            exchange: "NSE_INDEX",
            instrument_type: "INDEX",
            lot_size: 75,
            tick_size: 0.05,
          }],
        }),
      );

    const result = await getSymbol("NIFTY", "NSE_INDEX");

    expect(result).toEqual({
      symbol: "NIFTY",
      name: "NIFTY 50",
      exchange: "NSE_INDEX",
      instrumenttype: "INDEX",
      lotsize: 75,
      tick_size: 0.05,
    });
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/search?query=NIFTY&exchange=NSE_INDEX",
    );
  });



  it("uses FlintTrade broker capabilities for the active native broker without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        broker: "upstox",
        capabilities: {
          broker_name: "upstox",
          supports_equity: true,
          supports_options: true,
          supports_futures: true,
          supports_bracket_orders: false,
          supports_cover_orders: false,
        },
      }),
    );

    const result = await getBrokerCapabilities();

    expect(result).toEqual({
      broker_name: "upstox",
      broker_type: "equity",
      supported_exchanges: ["BFO", "BSE", "NFO", "NSE"],
      features: {
        market_protection: false,
        leverage: false,
        bracket_orders: false,
        cover_orders: false,
      },
    });
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/broker/capabilities?broker=upstox",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/broker/capabilities"),
      expect.anything(),
    );
  });

  it("uses Explore broker capabilities without discovering live native accounts", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      brokers: [{
        broker_name: "unexpected-live-catalogue",
        broker_type: "equity",
        supported_exchanges: ["NSE"],
      }],
    }));

    await expect(getBrokerCapabilities()).resolves.toEqual({
      broker_name: "Example",
      broker_type: "multi",
      supported_exchanges: ["NSE", "BSE", "NFO", "BFO", "MCX"],
      features: {
        market_protection: false,
        leverage: false,
        bracket_orders: false,
        cover_orders: false,
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not issue a capability request when Live native discovery retires into Explore", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [];
    let resolveDiscovery!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveDiscovery = resolve;
    }));

    const capabilities = getBrokerCapabilities();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    mockModeState.mode = "explore";
    resolveDiscovery(jsonResponse({ status: "success", data: { accounts: [] } }));

    await expect(capabilities).rejects.toThrow(/Market data authority changed/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts",
    );
  });



  it("uses FlintTrade native interval metadata for the active broker without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        broker: "upstox",
        capabilities: {
          broker_name: "upstox",
          historical_intervals: ["1m", "3m", "5m", "15m", "30m", "1D", "1W"],
          historical_intraday_intervals_minutes: [1, 3, 5, 15, 30],
        },
      }),
    );

    const result = await getIntervals();

    expect(result).toEqual(["1m", "3m", "5m", "15m", "30m", "1D", "1W"]);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/broker/capabilities?broker=upstox",
    );
    expect(fetchSpy.mock.calls.map((call) => String(call[0]))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("/api/v1/intervals")]),
    );
  });

  it("does not issue an interval capability request when native discovery retires into Explore", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [];
    let resolveDiscovery!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveDiscovery = resolve;
    }));

    const intervals = getIntervals();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    mockModeState.mode = "explore";
    resolveDiscovery(jsonResponse({
      status: "success",
      data: {
        accounts: [
          { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
        ],
      },
    }));

    await expect(intervals).rejects.toThrow(/Market data authority changed/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts",
    );
  });



  it("combines native intraday and calendar interval metadata when the backend omits the prebuilt list", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        broker: "upstox",
        capabilities: {
          broker_name: "upstox",
          historical_intraday_intervals_minutes: [1, 3, 5, 15, 30],
          historical_calendar_intervals: ["1D", "1W", "1M"],
        },
      }),
    );

    const result = await getIntervals();

    expect(result).toEqual(["1m", "3m", "5m", "15m", "30m", "1D", "1W", "1M"]);
  });

  it("uses FlintTrade leverage margin snapshot instead of the stale broker leverage path", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        available: 50000,
        used: 10000,
        total: 60000,
        leverage_ratio: 0.1667,
      }),
    );

    const result = await getLeverageSettings();

    expect(result).toEqual({ available: 50000, used: 10000, total: 60000, leverage_ratio: 0.1667 });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ft-api/api/v1/leverage/margin/current");
    expect(url).not.toContain("/api/v1/../broker/leverage");
    expect(init.method).toBeUndefined();
    expect(init.body).toBeUndefined();
  });





  it("uses native history and normalises candle envelopes when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            symbol: "INFY",
            exchange: "NSE",
            interval: "1d",
            bars: [
              {
                timestamp: "2026-01-02T09:15:00+05:30",
                open: "1",
                high: "2",
                low: "0.5",
                close: "1.5",
                volume: "10",
              },
            ],
          },
        }),
      );

    const result = await getHistory("INFY", "NSE", "1d", "2026-01-01", "2026-01-31");

    expect(result).toEqual([
      { timestamp: 1767325500, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    ]);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/history?symbol=INFY&exchange=NSE&interval=1d&start_date=2026-01-01&end_date=2026-01-31",
    );
  });

  it("uses native expiry and option chain reads when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: ["2026-07-30"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying: "NIFTY",
            exchange: "NSE_INDEX",
            spot_price: "25020",
            strikes: [
              {
                strike_price: 25000,
                ce_ltp: "100.5",
                ce_oi: "10",
                ce_volume: "1000",
                ce_iv: "18.4",
                ce_delta: "0.55",
                ce_gamma: "0.002",
                ce_theta: "-8.1",
                ce_vega: "6.4",
                ce_greeks_complete: true,
                pe_ltp: "80.25",
                pe_oi: "20",
                pe_volume: "2000",
                pe_iv: "17.2",
                pe_delta: "-0.45",
                pe_gamma: "0.003",
                pe_theta: "-7.1",
                pe_vega: "5.4",
                pe_greeks_complete: false,
              },
            ],
          },
        }),
      );

    const expiries = await getExpiry("NIFTY", "NSE_INDEX");
    const chain = await getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30") as unknown as {
      chain: Array<{ strike: number; ce: { ltp: number; oi: number }; pe: { ltp: number; oi: number } }>;
      pcr: number;
      underlying_ltp: number;
    };

    expect(expiries).toEqual({ expiry: ["2026-07-30"] });
    expect(chain.chain[0]).toMatchObject({
      strike: 25000,
      ce: { ltp: 100.5, oi: 10, iv: 0.184, delta: 0.55 },
      pe: { ltp: 80.25, oi: 20, iv: null, delta: null },
    });
    expect(chain.pcr).toBe(2);
    expect(chain.underlying_ltp).toBe(25020);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit | undefined])[0]).toContain(
      "/api/v1/native/accounts/upstox/U1/expiry?symbol=NIFTY&exchange=NSE_INDEX",
    );
    const optionChainUrl = (fetchSpy.mock.calls[3] as [string, RequestInit | undefined])[0];
    expect(optionChainUrl).toContain("/api/v1/native/accounts/upstox/U1/optionchain?");
    expect(optionChainUrl).toContain("underlying=NIFTY");
    expect(optionChainUrl).toContain("exchange=NSE_INDEX");
    expect(optionChainUrl).toContain("expiry=2026-07-30");
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/optionchain"),
      expect.anything(),
    );
  });

  it("keeps only non-blank string expiries from native responses", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: [null, 0, true, "", "   ", " 2026-07-30 "],
        }),
      );

    await expect(getExpiry("NIFTY", "NSE_INDEX")).resolves.toEqual({
      expiry: ["2026-07-30"],
    });
  });

  it("preserves omitted native option OI as unavailable and refuses a partial PCR", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying: "NIFTY",
            exchange: "NSE_INDEX",
            spot_price: "25020",
            strikes: [
              { strike_price: 25000, ce_ltp: "100", pe_ltp: "90", pe_oi: "0" },
              { strike_price: 25100, ce_ltp: "50", ce_oi: "50", pe_ltp: "140", pe_oi: "50" },
            ],
          },
        }),
      );

    const chain = await getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30") as unknown as {
      chain: Array<{
        strike: number;
        ce: Record<string, unknown>;
        pe: Record<string, unknown>;
      }>;
      pcr: number | null;
    };

    expect(chain.chain[0]?.ce).not.toHaveProperty("oi");
    expect(chain.chain[0]?.ce).not.toHaveProperty("open_interest");
    expect(chain.chain[0]?.pe).toMatchObject({ oi: 0, open_interest: 0 });
    expect(chain.pcr).toBeNull();
  });

  it("normalises pre-shaped native chains through strict spot, strike, and OI validation", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying_ltp: "25020",
            chain: [
              { strike: true, ce: { oi: 100 }, pe: { oi: 100 } },
              { strike: 0, ce: { oi: 100 }, pe: { oi: 100 } },
              { strike: "25000", ce: { oi: 0 }, pe: {} },
              { strike: 25100, ce: {}, pe: { open_interest: "10" } },
            ],
          },
        }),
      );

    const chain = await getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30") as unknown as {
      underlying_ltp: number;
      pcr: number | null;
      chain: Array<{ strike: number; ce: Record<string, unknown>; pe: Record<string, unknown> }>;
    };

    expect(chain.underlying_ltp).toBe(25020);
    expect(chain.chain.map((row) => row.strike)).toEqual([25000, 25100]);
    expect(chain.chain[0]?.ce).toMatchObject({ oi: 0, open_interest: 0 });
    expect(chain.chain[0]?.pe).not.toHaveProperty("oi");
    expect(chain.chain[1]?.ce).not.toHaveProperty("oi");
    expect(chain.chain[1]?.pe).toMatchObject({ oi: 10, open_interest: 10 });
    expect(chain.pcr).toBeNull();
  });

  it("rejects malformed native option-leg numeric fields instead of dropping them", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying_ltp: 25020,
            chain: [{
              strike: 25000,
              ce: { change: "bad", change_percent: "0", oi_change: "bad" },
              pe: { change_pct: "-1.5", oi_change: "0" },
            }],
          },
        }),
      );

    await expect(getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30"))
      .rejects.toThrow(/option-chain.*change/i);
  });

  it.each([
    ["ltp", true],
    ["bid", []],
    ["ask", {}],
    ["change", "bad"],
    ["change_percent", []],
    ["change_pct", true],
    ["oi_change", {}],
    ["oi", 1.5],
    ["volume", true],
    ["delta", []],
    ["gamma", {}],
    ["theta", true],
    ["vega", "Infinity"],
    ["iv", -1],
  ])("rejects invalid flattened native option-leg %s values", async (field, invalidValue) => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying_ltp: 25020,
            strikes: [{ strike_price: 25000, [`ce_${field}`]: invalidValue }],
          },
        }),
      );

    await expect(getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30"))
      .rejects.toThrow(new RegExp(`option-chain.*${field}`, "i"));
  });

  it("preserves explicit native LTP zero while leaving omitted LTP unavailable", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying_ltp: 25020,
            strikes: [{ strike_price: 25000, ce_ltp: "0" }],
          },
        }),
      );

    const chain = await getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30") as unknown as {
      chain: Array<{ ce: Record<string, unknown>; pe: Record<string, unknown> }>;
    };

    expect(chain.chain[0]?.ce).toMatchObject({ ltp: 0, last_price: 0 });
    expect(chain.chain[0]?.pe).not.toHaveProperty("ltp");
    expect(chain.chain[0]?.pe).not.toHaveProperty("last_price");
  });

  it("rejects a native option chain whose spot price is unavailable", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: { chain: [{ strike: 25000, ce: { oi: 10 }, pe: { oi: 20 } }] },
        }),
      );

    await expect(getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30"))
      .rejects.toThrow(/valid positive spot price/i);
  });

  it("selects the native ATM fallback nearest the authoritative spot instead of the middle row", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            underlying_ltp: 92,
            chain: [
              { strike: 50, ce: { oi: 1 }, pe: { oi: 1 } },
              { strike: 90, ce: { oi: 1 }, pe: { oi: 1 } },
              { strike: 110, ce: { oi: 1 }, pe: { oi: 1 } },
              { strike: 200, ce: { oi: 1 }, pe: { oi: 1 } },
            ],
          },
        }),
      );

    const chain = await getOptionChain("NIFTY", "NSE_INDEX", "2026-07-30") as unknown as {
      atm_strike: number;
    };

    expect(chain.atm_strike).toBe(90);
  });











































  it("derives synthetic futures from native option-chain rows without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            accounts: [
              { adapter_id: "upstox", account_id: "U1", is_primary: true, has_session: true },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          data: {
            spot_price: "25020",
            atm_strike: 25000,
            strikes: [
              { strike_price: 24950, ce_ltp: "125.5", pe_ltp: "76.25" },
              { strike_price: 25000, ce_ltp: "101.25", pe_ltp: "86.75" },
              { strike_price: 25050, ce_ltp: "79.5", pe_ltp: "111.25" },
            ],
          },
        }),
      );

    const result = await getSyntheticFuture("NIFTY", "NSE_INDEX", "2026-07-30");

    expect(result).toEqual({
      underlying: "NIFTY",
      underlying_ltp: 25020,
      expiry: "2026-07-30",
      atm_strike: 25000,
      synthetic_future_price: 25014.5,
    });
    const urls = fetchSpy.mock.calls.map((call) => (call as [string, RequestInit | undefined])[0]);
    expect(urls[1]).toContain("/api/v1/native/accounts/upstox/U1/optionchain?");
    expect(urls.some((url) => url.includes("/api/v1/syntheticfuture"))).toBe(false);
  });

  it("builds compact option symbols locally when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";

    const result = await getOptionSymbol("NIFTY", "NFO", "2026-07-30", "CE", "25000");

    expect(result).toEqual({ symbol: "NIFTY30JUL2625000CE", exchange: "NFO" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });



  it("bypasses native broker option-symbol for an explicit strike and builds the compact contract locally", async () => {
    const result = await getOptionSymbol("NIFTY", "NFO", "2026-07-30", "CE", "25000");

    expect(result).toEqual({ symbol: "NIFTY30JUL2625000CE", exchange: "NFO" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });





  it("routes max pain through the FlintTrade backend and normalises strike losses", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          max_pain_strike: "25000",
          total_loss_at_max_pain: "123456",
          strike_losses: [
            { strike: "24950", total_loss: "456789" },
            { strike: "25000", total_loss: "123456" },
          ],
        },
      }),
    );

    const result = await getMaxPain("NIFTY", "NFO", "2026-07-30");

    expect(result).toEqual({
      is_sample_data: true,
      max_pain_strike: 25000,
      total_loss_at_max_pain: 123456,
      strike_losses: [
        { strike: 24950, total_loss: 456789 },
        { strike: 25000, total_loss: 123456 },
      ],
      strikes: [
        { strike: 24950, total_pain: 456789 },
        { strike: 25000, total_pain: 123456 },
      ],
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/maxpain");
    expect(url).not.toContain("/api/v1/max_pain");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      symbol: "NIFTY",
      exchange: "NFO",
      expiry_date: "2026-07-30",
    });
  });

  it("rejects unavailable Max Pain strikes and rows instead of fabricating zero pain", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          max_pain_strike: true,
          strike_losses: [
            { strike: true, total_loss: 400 },
            { total_loss: 300 },
            { strike: 25000 },
            { strike: 25100, total_loss: false },
            { strike: 25200, total_loss: 500 },
            { strike: 25300, total_loss: 0 },
          ],
          strikes: [
            { strike: true, total_pain: 400 },
            { total_pain: 300 },
            { strike: 25000 },
            { strike: 25100, total_pain: false },
            { strike: 25200, call_pain: 0, total_pain: 500 },
            { strike: 25300, total_pain: 0 },
          ],
        },
      }),
    );

    await expect(getMaxPain("NIFTY", "NFO", "2026-07-30")).resolves.toEqual({
      is_sample_data: false,
      max_pain_strike: null,
      strike_losses: [{ strike: 25200, total_loss: 500 }],
      strikes: [{ strike: 25200, call_pain: 0, total_pain: 500 }],
    });
  });

  it("preserves zero Max Pain losses when a positive authoritative strike is present", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          max_pain_strike: 25000,
          total_loss_at_max_pain: 0,
          strike_losses: [
            { strike: 24950, total_loss: 10 },
            { strike: 25000, total_loss: 0 },
          ],
          strikes: [
            { strike: 24950, total_pain: 10 },
            { strike: 25000, call_pain: 0, put_pain: 0, total_pain: 0 },
          ],
        },
      }),
    );

    await expect(getMaxPain("NIFTY", "NFO", "2026-07-30")).resolves.toEqual({
      is_sample_data: false,
      max_pain_strike: 25000,
      total_loss_at_max_pain: 0,
      strike_losses: [
        { strike: 24950, total_loss: 10 },
        { strike: 25000, total_loss: 0 },
      ],
      strikes: [
        { strike: 24950, total_pain: 10 },
        { strike: 25000, call_pain: 0, put_pain: 0, total_pain: 0 },
      ],
    });
  });

  it("keeps an all-zero unavailable Max Pain response empty", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          max_pain_strike: null,
          total_loss_at_max_pain: 0,
          strike_losses: [{ strike: 25000, total_loss: 0 }],
          strikes: [{ strike: 25000, call_pain: 0, put_pain: 0, total_pain: 0 }],
        },
      }),
    );

    await expect(getMaxPain("NIFTY", "NFO", "2026-07-30")).resolves.toEqual({
      is_sample_data: false,
      max_pain_strike: null,
      strike_losses: [],
      strikes: [],
    });
  });

  it("routes legacy market-intelligence reads through FlintTrade backend shapes", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          is_sample_data: false,
          data: {
            strikes: [
              {
                strike: "25000",
                call_gex: "1.5",
                put_gex: "-0.25",
                net_gex: "1.25",
                call_oi: "100",
                put_oi: "80",
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          is_sample_data: false,
          data: {
            is_sample_data: false,
            curves: [
              {
                points: [
                  { strike: 25000, call_iv: "0.125", put_iv: "0.1325", moneyness: "1" },
                ],
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          is_sample_data: false,
          data: {
            strikes: [
              {
                strike: "25000",
                ce_oi: "100",
                pe_oi: "130",
                ce_oi_change: "5",
                pe_oi_change: "-3",
              },
            ],
          },
        }),
      );

    const [gex, ivSmile, oiProfile] = await Promise.all([
      getGex("NIFTY", "NFO", "2026-07-30"),
      getIVSmile("NIFTY", "NFO", "2026-07-30"),
      getOIProfile("NIFTY", "NFO", "2026-07-30"),
    ]);

    expect(gex).toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25000, call_gex: 1.5, put_gex: -0.25, net_gex: 1.25, call_oi: 100, put_oi: 80 },
      ],
    });
    expect(ivSmile).toEqual({
      is_sample_data: false,
      points: [{ strike: 25000, call_iv: 0.125, put_iv: 0.1325, moneyness: 1 }],
    });
    expect(oiProfile).toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25000, type: "CE", oi: 100, oi_delta_d: 5 },
        { strike: 25000, type: "PE", oi: 130, oi_delta_d: -3 },
      ],
    });
    const urls = fetchSpy.mock.calls.map((call) => (call as [string, RequestInit])[0]);
    expect(urls).toEqual([
      expect.stringContaining("/api/v1/gex"),
      expect.stringContaining("/api/v1/ivsmile"),
      expect.stringContaining("/api/v1/oiprofile"),
    ]);
    expect(urls.some((url) => url.includes("/api/v1/iv_smile"))).toBe(false);
    expect(urls.some((url) => url.includes("/api/v1/oi_profile"))).toBe(false);
  });

  it("treats an IV Smile payload without explicit provenance as sample data", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          curves: [{
            points: [
              { strike: 25000, call_iv: 0.125, put_iv: 0.1325, moneyness: 1 },
              { strike: 25100, call_iv: 0.126, put_iv: 0, moneyness: 1.004 },
            ],
          }],
        },
      }),
    );

    await expect(getIVSmile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: true,
      points: [{ strike: 25000, call_iv: 0.125, put_iv: 0.1325, moneyness: 1 }],
    });
  });

  it("rejects boolean, array, and object values in IV Smile numeric provenance", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        is_sample_data: false,
        data: {
          is_sample_data: false,
          points: [
            { strike: true, call_iv: [0.125], put_iv: true, moneyness: ["1"] },
            { strike: 25000, call_iv: 0.125, put_iv: 0.1325, moneyness: 1 },
          ],
        },
      }),
    );

    await expect(getIVSmile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: false,
      points: [{ strike: 25000, call_iv: 0.125, put_iv: 0.1325, moneyness: 1 }],
    });
  });

  it("rejects malformed strikes and negative OI without fabricating zeros", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          strikes: [
            { strike: true, ce_oi: 100, pe_oi: 80 },
            { strike: 25000, ce_oi: -1, pe_oi: "80" },
            { strike: 25100, ce_oi: false, pe_oi: [] },
            { strike: 25200, ce_oi: 1.5, pe_oi: "Infinity" },
            { strike: 25300, ce_oi: 0, pe_oi: "0" },
          ],
        },
      }),
    );

    await expect(getOIProfile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25000, type: "PE", oi: 80 },
        { strike: 25300, type: "CE", oi: 0 },
        { strike: 25300, type: "PE", oi: 0 },
      ],
    });
  });

  it("validates legacy OI Profile rows instead of trusting fractional OI", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: [
          { strike: 25000, type: "CE", oi: 1.5 },
          { strike: 25100, type: "PE", oi: 0 },
        ],
      }),
    );

    await expect(getOIProfile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: true,
      rows: [{ strike: 25100, type: "PE", oi: 0 }],
    });
  });

  it("keeps explicit zero legacy LTP but withholds negative LTP as unavailable", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: [
          { strike: 25000, type: "CE", oi: 10, ltp: 0 },
          { strike: 25000, type: "PE", oi: 20, ltp: -1 },
        ],
      }),
    );

    await expect(getOIProfile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: true,
      rows: [
        { strike: 25000, type: "CE", oi: 10, ltp: 0 },
        { strike: 25000, type: "PE", oi: 20 },
      ],
    });
  });

  it("preserves explicit zero canonical OI changes while leaving omitted changes unavailable", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          strikes: [{ strike: 25000, ce_oi: 0, pe_oi: 0, ce_oi_change: 0 }],
        },
      }),
    );

    await expect(getOIProfile("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25000, type: "CE", oi: 0, oi_delta_d: 0 },
        { strike: 25000, type: "PE", oi: 0 },
      ],
    });
  });

  it("requires exposure fields and integer OI for GEX while preserving explicit zero", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          strikes: [
            {
              strike: 25000,
              call_gamma: 1.5,
              put_gamma: -0.25,
              net_gamma: 1.25,
              call_oi: 100,
              put_oi: 80,
            },
            { strike: 25100, call_gex: 1, put_gex: -1, net_gex: 0, call_oi: 1.5, put_oi: 2 },
            { strike: 25200, call_gex: 1, put_gex: -1, net_gex: 0, call_oi: "Infinity", put_oi: 2 },
            { strike: 25300, call_gex: 0, put_gex: 0, net_gex: 0, call_oi: 0, put_oi: "0" },
          ],
        },
      }),
    );

    await expect(getGex("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25300, call_gex: 0, put_gex: 0, net_gex: 0, call_oi: 0, put_oi: 0 },
      ],
    });
  });

  it("drops GEX rows whose net exposure disagrees with call plus put exposure beyond scale-aware tolerance", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: {
          is_sample_data: false,
          strikes: [
            { strike: 25000, call_gex: 1, put_gex: -1, net_gex: 10, call_oi: 100, put_oi: 100 },
            { strike: 25100, call_gex: 1.2, put_gex: -0.2, net_gex: 1.0000005, call_oi: 100, put_oi: 100 },
          ],
        },
      }),
    );

    await expect(getGex("NIFTY", "NFO")).resolves.toEqual({
      is_sample_data: false,
      rows: [
        { strike: 25100, call_gex: 1.2, put_gex: -0.2, net_gex: 1.0000005, call_oi: 100, put_oi: 100 },
      ],
    });
  });

  it("refuses account funds in Explore instead of inventing an account fallback", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    await expect(getFunds(EXPLORE_READ_CONTEXT)).rejects.toThrow("Account reads are unavailable");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps Explore history synthetic even when an native broker key is configured", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockModeState.mode = "explore";

    const result = await getHistory("NIFTY", "NSE_INDEX", "5m", "2026-07-01", "2026-07-14");

    expect(result).toHaveLength(96);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("spaces Explore history by the requested interval so 1D is not stale 5-minute sample data", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    const fiveMin = await getHistory("NIFTY", "NSE_INDEX", "5m", "2026-07-01", "2026-07-14");
    const daily = await getHistory("NIFTY", "NSE_INDEX", "1D", "2025-07-01", "2026-07-14");

    expect(fiveMin.length).toBeGreaterThan(1);
    expect(daily.length).toBeGreaterThan(1);
    const fiveMinStep = Number(fiveMin[1]?.timestamp) - Number(fiveMin[0]?.timestamp);
    const dailyStep = Number(daily[1]?.timestamp) - Number(daily[0]?.timestamp);
    expect(fiveMinStep).toBe(300);
    expect(dailyStep).toBe(86_400);
    expect(Number(daily[daily.length - 1]?.timestamp) - Number(daily[0]?.timestamp))
      .toBeGreaterThan(Number(fiveMin[fiveMin.length - 1]?.timestamp) - Number(fiveMin[0]?.timestamp));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves sample expiries and a sample option chain in Explore instead of erroring", async () => {
    // Regression: expiry/optionchain had no Explore fallback, so the Option
    // Chain and OI Chart widgets errored with "native broker API key is not
    // configured" in demo mode instead of rendering sample data.
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    const expiries = await getExpiry("NIFTY", "NFO");
    expect(expiries.expiry.length).toBeGreaterThan(0);
    expect(expiries.expiry[0]).toMatch(/^\d{2}-[A-Z]{3}-\d{2}$/);

    const chain = await getOptionChain("NIFTY", "NFO", expiries.expiry[0]) as unknown as {
      chain: Array<{ strike: number; ce: { ltp: number; oi: number }; pe: { ltp: number; oi: number } }>;
      atm_strike: number;
      underlying_ltp: number;
      is_sample_data: boolean;
    };
    expect(chain.is_sample_data).toBe(true);
    expect(chain.chain.length).toBeGreaterThan(10);
    expect(chain.atm_strike).toBeGreaterThan(0);
    for (const row of chain.chain) {
      expect(row.ce.ltp).toBeGreaterThanOrEqual(0);
      expect(row.pe.oi).toBeGreaterThan(0);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves sample symbols from the Explore catalogue instead of erroring", async () => {
    // Regression: search had no Explore fallback, so Ctrl+K
    // Symbols errored with "native broker API key is not configured" instead of
    // returning sample instruments such as NIFTY.
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    const results = await searchSymbol("NIFTY");
    expect(results.some((row) => row.symbol === "NIFTY")).toBe(true);
    expect(results.every((row) => row.symbol.toUpperCase().includes("NIFTY"))).toBe(true);
    expect(results.find((row) => row.symbol === "NIFTY")?.exchange).toBe("NSE_INDEX");
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "NIFTY-OCT2026-FUT", exchange: "NFO" }),
      expect.objectContaining({ symbol: "NIFTY 24500 CE", exchange: "NFO" }),
    ]));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps Explore symbol search synthetic even when an native broker key is configured", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockModeState.mode = "explore";

    const results = await searchSymbol("REL");
    expect(results).toEqual([
      expect.objectContaining({ symbol: "RELIANCE", exchange: "NSE" }),
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns an empty Explore search without treating it as a connection error", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    await expect(searchSymbol("XYZNOMATCH")).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("filters Explore sample symbols by exchange", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";

    const nseIndex = await searchSymbol("NIFTY", "NSE_INDEX");
    expect(nseIndex.every((row) => row.exchange === "NSE_INDEX")).toBe(true);
    expect(nseIndex.some((row) => row.symbol === "NIFTY")).toBe(true);

    await expect(searchSymbol("NIFTY", "MCX")).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("resolves Example and Practice F&O contracts with offline lot sizes", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    const explored = await getSymbol("NIFTY-OCT2026-FUT", "NFO");
    expect(explored).toEqual(expect.objectContaining({
      symbol: "NIFTY-OCT2026-FUT",
      exchange: "NFO",
      instrumenttype: "FUTIDX",
      lotsize: 65,
      freezeQty: 1800,
      freeze_qty: 1800,
    }));

    mockModeState.mode = "practice";
    mockBrokerState.accounts = [];
    mockBrokerState.activeAccountId = null;
    const practised = await getSymbol("BANKNIFTY 52000 CE", "NFO");
    expect(practised).toEqual(expect.objectContaining({
      symbol: "BANKNIFTY 52000 CE",
      exchange: "NFO",
      instrumenttype: "OPTIDX",
      lotsize: 30,
      freezeQty: 600,
      freeze_qty: 600,
    }));
    const searched = await searchSymbol("BANKNIFTY", "NFO");
    expect(searched).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "BANKNIFTY-OCT2026-FUT", exchange: "NFO" }),
    ]));
    expect(searched.every((row) => row.exchange === "NFO")).toBe(true);
  });

  it.each([
    ["NIFTY", "NSE_INDEX", 65],
    ["BANKNIFTY", "NSE_INDEX", 30],
    ["FINNIFTY", "NSE_INDEX", 60],
    ["MIDCPNIFTY", "NSE_INDEX", 120],
    ["NIFTYNXT50", "NSE_INDEX", 25],
    ["NIFTYFPI", "NSE_INDEX", 1100],
    ["SENSEX", "BSE_INDEX", 20],
    ["BANKEX", "BSE_INDEX", 30],
    ["SENSEX50", "BSE_INDEX", 75],
  ])("shows the %s Example lot size, not 1", async (symbol, exchange, lotsize) => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    vi.setSystemTime(new Date("2026-12-09T10:00:00+05:30"));
    try {
      await expect(getSymbol(symbol, exchange)).resolves.toEqual(expect.objectContaining({ symbol, lotsize }));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["FINNIFTY-OCT2026-FUT", "NFO", 60, 1200],
    ["FINNIFTY 24000 CE", "NFO", 60, 1200],
    ["MIDCPNIFTY 12000 PE", "NFO", 120, 2800],
    ["NIFTYNXT50-OCT2026-FUT", "NFO", 25, 600],
    ["NIFTYFPI-OCT2026-FUT", "NFO", 1100, 8500],
    ["SENSEX-OCT2026-FUT", "BFO", 20, 500],
    ["SENSEX 80000 CE", "BFO", 20, 1000],
    ["BANKEX-OCT2026-FUT", "BFO", 30, 600],
    ["BANKEX 60000 PE", "BFO", 30, 900],
    ["SENSEX50-OCT2026-FUT", "BFO", 75, 1800],
    ["SENSEX50 30000 CE", "BFO", 75, 1800],
  ])("resolves the Example contract %s with lot %i and freeze %i", async (symbol, exchange, lotsize, freeze) => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    vi.setSystemTime(new Date("2026-12-09T10:00:00+05:30"));
    try {
      await expect(getSymbol(symbol, exchange)).resolves.toEqual(
        expect.objectContaining({ symbol, exchange, lotsize, freezeQty: freeze, freeze_qty: freeze }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves the Example SENSEX lot to 25 when the December contract expires", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    try {
      vi.setSystemTime(new Date("2026-12-31T23:00:00+05:30"));
      await expect(getSymbol("SENSEX 80000 CE", "BFO")).resolves.toEqual(expect.objectContaining({ lotsize: 20 }));
      vi.setSystemTime(new Date("2027-01-01T00:30:00+05:30"));
      await expect(getSymbol("SENSEX 80000 CE", "BFO")).resolves.toEqual(expect.objectContaining({ lotsize: 25 }));
      await expect(getSymbol("SENSEX", "BSE_INDEX")).resolves.toEqual(expect.objectContaining({ lotsize: 25 }));
      await expect(getSymbol("BANKEX 60000 PE", "BFO")).resolves.toEqual(expect.objectContaining({ lotsize: 30 }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps lot 1 for the default Order Pad symbol NIFTY on NSE", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    await expect(getSymbol("NIFTY", "NSE")).resolves.toEqual(expect.objectContaining({ lotsize: 1 }));
  });

  it("keeps lot 1 for a symbol that is not an Example index", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "explore";
    await expect(getSymbol("RELIANCE", "NSE")).resolves.toEqual(expect.objectContaining({ lotsize: 1 }));
  });

  it("resolves Practice symbol search from the Example catalogue when native search is unavailable", async () => {
    mockModeState.mode = "practice";
    mockBrokerState.accounts = [];
    mockBrokerState.activeAccountId = null;

    const results = await searchSymbol("SBIN");
    expect(results).toEqual([
      expect.objectContaining({ symbol: "SBIN", exchange: "NSE" }),
    ]);
  });

  it("does not replace a Live search failure with Example symbols", async () => {
    mockModeState.mode = "live";
    mockBrokerState.accounts = [];
    mockBrokerState.activeAccountId = null;

    await expect(searchSymbol("SBIN")).rejects.toThrow();
  });

  it("reads Practice funds from the order-execution sandbox, never a real account", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockModeState.mode = "practice";
    mockBrokerState.accounts = [{ account_id: "D1", broker: "dhan", source: "native" }];
    mockBrokerState.activeAccountId = "native:dhan:D1";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success",
      data: {
        funds: {
          available_balance: 900_000,
          used_margin: 112_500,
          current_balance: 1_012_500,
          ledger_balance: 1_000_000,
          futures_mtm_in_ledger: false,
        },
      },
    }));

    await expect(getFunds(PRACTICE_READ_CONTEXT)).resolves.toEqual({
      availableCash: 900_000,
      usedMargin: 112_500,
      totalBalance: 1_012_500,
      ledgerBalance: 1_000_000,
      futuresMtmInLedger: false,
    });
    const urls = fetchSpy.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([expect.stringContaining("/v1/sandbox/funds")]);
    expect(urls.some((url) => url.includes("/api/v1/funds"))).toBe(false);
    expect(urls.some((url) => url.includes("/api/v1/native/accounts"))).toBe(false);
  });

  it("reads Practice positions from the same sandbox used for Practice orders", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success",
      data: {
        positions: [{
          symbol: "INFY",
          exchange: "NSE",
          product: "MIS",
          net_qty: 10,
          avg_price: 1500,
          realised_pnl: 100,
          unrealised_pnl: 50,
        }],
      },
    }));

    await expect(getPositionbook(PRACTICE_READ_CONTEXT)).resolves.toEqual([{
      symbol: "INFY",
      exchange: "NSE",
      product: "MIS",
      quantity: 10,
      averagePrice: 1500,
      ltp: 1505,
      pnl: 150,
      pnlPercent: 1,
      restored: false,
    }]);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/v1/sandbox/positions");
  });

  it("reads Practice holdings from sandbox authority without touching a Live broker", async () => {
    mockConnectionState.apiKey = "";
    mockConnectionState.status = "disconnected";
    mockModeState.mode = "live";

    await expect(getHoldings(PRACTICE_READ_CONTEXT)).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads Practice trades from the canonical fill ledger authority", async () => {
    mockConnectionState.apiKey = "";
    mockConnectionState.status = "disconnected";
    mockModeState.mode = "live";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success",
      data: {
        trades: [{
          trade_id: "TR-1",
          order_id: "SB-1",
          symbol: "INFY",
          exchange: "NSE",
          action: "BUY",
          quantity: 10,
          price: 1_500,
          traded_at: "2026-07-14T10:00:00+00:00",
        }],
      },
    }));

    await expect(getTradebook(PRACTICE_READ_CONTEXT)).resolves.toEqual([{
      tradeId: "TR-1",
      orderId: "SB-1",
      symbol: "INFY",
      exchange: "NSE",
      action: "BUY",
      quantity: 10,
      price: 1_500,
      timestamp: "2026-07-14T10:00:00+00:00",
    }]);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/v1/sandbox/trades");
    expect(String(fetchSpy.mock.calls[0]?.[0])).not.toContain("/v1/sandbox/orders");
  });

  it("names Practice fill charges from the fill exchange, never a stored brokerage line", async () => {
    mockConnectionState.apiKey = "";
    mockConnectionState.status = "disconnected";
    mockModeState.mode = "live";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success",
      data: {
        trades: [
          {
            trade_id: "TR-N",
            order_id: "SB-N",
            symbol: "NIFTY24APR23000CE",
            exchange: "NFO",
            action: "BUY",
            quantity: 65,
            price: 150,
            traded_at: "2026-04-08T10:30:00+05:30",
            charges_breakdown: {
              total: 12.5,
              stt: 4,
              exchange_charges: 3.5,
              exchange_label: "BSE transaction",
              sebi_fee: 0.1,
              stamp_duty: 1.2,
              gst: 3.7,
              brokerage: 40,
            },
          },
          {
            trade_id: "TR-S",
            order_id: "SB-S",
            symbol: "SENSEX24APR75000CE",
            exchange: "BFO",
            action: "BUY",
            quantity: 20,
            price: 400,
            traded_at: "2026-04-08T10:40:00+05:30",
            charges_breakdown: {
              total: 8.25,
              stt: 2,
              exchange_charges: 2.6,
              exchange_label: "NSE transaction",
              sebi_fee: 0.05,
              stamp_duty: 0.8,
              gst: 2.8,
              brokerage: 40,
            },
          },
        ],
      },
    }));

    const trades = await getTradebook(PRACTICE_READ_CONTEXT);
    expect(trades.map((trade) => trade.estimatedCharges?.exchangeLabel)).toEqual([
      "NSE transaction",
      "BSE transaction",
    ]);
    expect(JSON.stringify(trades)).not.toMatch(/Brokerage/i);
    expect(trades[0]?.estimatedCharges).not.toHaveProperty("brokerage");
  });







  it("updates chart preferences through the FlintTrade backend route", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        data: { user_id: "default", theme: { background: "#111" }, indicator_sets: {}, layouts: {}, layout: {} },
      }),
    );

    const result = await updateChartPreferences({ theme: { background: "#111" } });

    expect(result).toMatchObject({ user_id: "default", theme: { background: "#111" } });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ft-api/api/v1/chart");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ theme: { background: "#111" } });
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("sends Telegram test messages through FlintTrade backend credentials", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { message: "sent" } }));

    const result = await sendTelegram("hello", { botToken: "tok-test", chatId: "123" });

    expect(result).toEqual({ message: "sent" });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ft-api/api/v1/telegram");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      message: "hello",
      bot_token: "tok-test",
      chat_id: "123",
    });
    expect(JSON.parse(init.body as string)).not.toHaveProperty("apikey");
  });

  it("supports Telegram test messages from workspace configuration without a separate transport key", async () => {
    mockConnectionState.apiKey = "";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { message: "sent" } }));

    await sendTelegram("hello");

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ft-api/api/v1/telegram");
    expect(JSON.parse(init.body as string)).toEqual({ message: "hello" });
  });









  it("keeps Practice sandbox trigger_price on stop orders", async () => {
    mockConnectionState.apiKey = "configured-live-key";
    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success",
      data: {
        orders: [{
          order_id: "SB-SL-1",
          symbol: "INFY",
          exchange: "NSE",
          action: "SELL",
          quantity: 10,
          price: 1490,
          trigger_price: 1490.5,
          order_type: "SL",
          product: "MIS",
          strategy: "Practice",
          status: "open",
          created_at: "2026-09-01T10:00:00+00:00",
        }],
      },
    }));

    await expect(getOrderbook(PRACTICE_READ_CONTEXT)).resolves.toEqual([{
      orderId: "SB-SL-1",
      symbol: "INFY",
      exchange: "NSE",
      action: "SELL",
      quantity: 10,
      price: 1490,
      orderType: "SL",
      status: "open",
      product: "MIS",
      strategy: "Practice",
      timestamp: "2026-09-01T10:00:00+00:00",
      triggerPrice: 1490.5,
    }]);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/v1/sandbox/orders");
  });

  it.each([
    { field: "orders", read: getOrderbook },
    { field: "positions", read: getPositionbook },
    { field: "trades", read: getTradebook },
    { field: "holdings", read: getHoldings },
  ])("retains every readonly native $field observation through direct and wrapped books", async ({ field, read }) => {
    // HTTP JSON can carry unknown native keys, including prototype-like names.
    // These are observations, never object-merge instructions or schema defaults.
    const row = Object.freeze(JSON.parse('{"symbol":"SYNTHETIC","order_type":"NATIVE-LMT","quantity":"10","filled_quantity":null,"native_observation":{"price":"73.55","nullable":null,"inactive":false,"values":[0,"0",null,false]},"constructor":{"native":true},"__proto__":{"observed":"native JSON key"}}') as Record<string, unknown>);
    for (const wrapped of [false, true]) {
      fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: wrapped ? { [field]: [row] } : [row] }));
      const result = await read(nativeReadContext("dhan", "SYNTHETIC-SCHEMA"));
      expect(JSON.stringify(result)).toBe(JSON.stringify([row]));
      expect(Object.keys(result[0]!)).toEqual(Object.keys(row));
      expect(Object.hasOwn(result[0]!, "__proto__")).toBe(true);
      expect(Object.getPrototypeOf(result[0]!).observed).toBeUndefined();
      expect(result[0]).not.toHaveProperty("requested_price");
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      `/ft-api/api/v1/native/accounts/dhan/SYNTHETIC-SCHEMA/${field}`,
      `/ft-api/api/v1/native/accounts/dhan/SYNTHETIC-SCHEMA/${field}`,
    ]);
  });

  // ---- Native acknowledgement evidence at the actual placeOrder seam ----

  it("preserves the actual native scalar-data/top-level INDstocks acknowledgement evidence", async () => {
    mockBrokerState.accounts = [{ account_id: "IND-OFFLINE", broker: "indmoney", source: "native", status: "connected" }];
    mockBrokerState.activeAccountId = "native:indmoney:IND-OFFLINE";
    // Pinned by test_indmoney_http_evidence.py at the normal gated HTTP seam.
    // The backend intentionally keeps BOTH legacy first-ID slots scalar.
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success", orderid: "EQ-OFFLINE", data: "EQ-OFFLINE",
      order_ids: ["EQ-OFFLINE"], child_order_id: null,
      execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: ["MARKET_TO_LIMIT"] },
      broker_response: { order_id: "EQ-OFFLINE", order_status: "INITIATED", extra_info: { observations: ["accepted", null] } },
    }));
    const result = await placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" });
    expect(result).toEqual({
      orderid: "EQ-OFFLINE", order_ids: ["EQ-OFFLINE"], child_order_id: null,
      execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: ["MARKET_TO_LIMIT"] },
      broker_response: { order_id: "EQ-OFFLINE", order_status: "INITIATED", extra_info: { observations: ["accepted", null] } },
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ft-api/api/v1/orders/indmoney/place");
    expect(JSON.parse(String(init.body))).toEqual({
      symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET",
      order_type: "MARKET", broker: "indmoney", account_id: "IND-OFFLINE",
    });
    expect(init.headers).toMatchObject({ "X-FlintTrade-Mode": "live", "Content-Type": "application/json" });
  });

  it.each([
    { name: "Upstox regular/AMO", broker: "upstox", id: "SYNTHETIC-U1", fields: {
      order_ids: ["SYNTHETIC-U1"], broker_response: { status: "success", data: { order_ids: ["SYNTHETIC-U1"] }, metadata: { latency: 12 } },
    } },
    { name: "Upstox sliced children", broker: "upstox", id: "SLICE-1", fields: {
      order_ids: ["SLICE-1", "SLICE-2"], broker_response: { status: "success", data: { order_ids: ["SLICE-1", "SLICE-2"] }, metadata: { latency: 12, native_items: [{ order_id: "SLICE-2", message: "accepted" }] } },
    } },
    { name: "Upstox trigger resources", broker: "upstox", id: "SYNTHETIC-GTT", fields: {
      gtt_order_ids: ["SYNTHETIC-GTT", "SYNTHETIC-GTT-2"], broker_response: { status: "success", data: { gtt_order_ids: ["SYNTHETIC-GTT", "SYNTHETIC-GTT-2"] } },
    } },
    { name: "INDstocks smart parent and independent child", broker: "indmoney", id: "SYNTHETIC-PARENT", fields: {
      order_ids: ["SYNTHETIC-PARENT"], child_order_id: "SYNTHETIC-CHILD",
      execution_effects: { requested_type: "TRIGGER", effective_type: "TRIGGER_LIMIT", effective_limit_price: null, trailing_active: false, limitations: [] },
      broker_response: { order_id: "SYNTHETIC-PARENT", child_order_id: "SYNTHETIC-CHILD", order_status: "CREATED", data: { status: "ACTIVE", nullable: null, inactive: false } },
    } },
  ])("preserves actual scalar-envelope $name without treating resource/status evidence as execution", async ({ broker, id, fields }) => {
    mockBrokerState.accounts = [{ account_id: "SYNTHETIC-ACK", broker, source: "native", status: "connected" }];
    mockBrokerState.activeAccountId = `native:${broker}:SYNTHETIC-ACK`;
    // Concrete receipt shapes from the known HTTP bridge, not creation authority
    // or a new GTT/smart creation entrypoint in the client.
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", orderid: id, data: id, ...fields }));
    const result = await placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" });
    expect(result).toEqual({ orderid: id, ...fields });
    expect(result.orderid).toBe(id);
    expect(result.order_ids).toEqual("order_ids" in fields ? fields.order_ids : undefined);
    expect(result.gtt_order_ids).toEqual("gtt_order_ids" in fields ? fields.gtt_order_ids : undefined);
    expect(result.child_order_id).toEqual("child_order_id" in fields ? fields.child_order_id : undefined);
    expect(result.broker_response).toEqual(fields.broker_response);
    if ("gtt_order_ids" in fields) expect(result).not.toHaveProperty("order_ids");
    if (!("execution_effects" in fields)) expect(result).not.toHaveProperty("execution_effects");
    expect(result).not.toHaveProperty("orderId");
    expect(result).not.toHaveProperty("status");
    expect(result).not.toHaveProperty("data");
    expect(result).not.toHaveProperty("filled_quantity");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "missing ID arrays/effects", fields: { broker_response: { status: "ACTIVE" } }, expected: { broker_response: { status: "ACTIVE" } } },
    { name: "null ID arrays/effects/child/response", fields: { order_ids: null, gtt_order_ids: null, execution_effects: null, child_order_id: null, broker_response: null }, expected: { order_ids: null, gtt_order_ids: null, execution_effects: null, child_order_id: null, broker_response: null } },
    { name: "empty ID arrays and limitations", fields: { order_ids: [], gtt_order_ids: [], execution_effects: { limitations: [] } }, expected: { order_ids: [], gtt_order_ids: [], execution_effects: { limitations: [] } } },
    { name: "absent requested/effective types", fields: { execution_effects: { effective_limit_price: null, trailing_active: false } }, expected: { execution_effects: { effective_limit_price: null, trailing_active: false } } },
    { name: "null requested/effective types", fields: { execution_effects: { requested_type: null, effective_type: null, effective_limit_price: null } }, expected: { execution_effects: { requested_type: null, effective_type: null, effective_limit_price: null } } },
    { name: "absent effective price", fields: { execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", trailing_active: false, limitations: [] } }, expected: { execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", trailing_active: false, limitations: [] } } },
    { name: "null effective price", fields: { child_order_id: null, execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: [] } }, expected: { child_order_id: null, execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: [] } } },
    { name: "observed empty string/zero native values", fields: { child_order_id: "", execution_effects: { requested_type: "", effective_type: "", effective_limit_price: 0 } }, expected: { child_order_id: "", execution_effects: { requested_type: "", effective_type: "", effective_limit_price: 0 } } },
  ])("retains scalar-envelope $name exactly without manufacturing known observations", async ({ fields, expected }) => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", orderid: "SYNTHETIC-PRESENCE", data: "SYNTHETIC-PRESENCE", ...fields }));
    const result = await placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" });
    expect(result).toEqual({ orderid: "SYNTHETIC-PRESENCE", ...expected });
    expect(Object.keys(result).sort()).toEqual(["orderid", ...Object.keys(expected)].sort());
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("retains exact nested native JSON once and excludes unrelated scalar-envelope fields", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    const nativeJson = '{"status":"ACTIVE","data":{"order_status":"INITIATED","observations":[0,"0",null,false,""]},"constructor":{"native":true},"__proto__":{"observed":"native JSON key"}}';
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "success", orderid: "SYNTHETIC-JSON", data: "SYNTHETIC-JSON",
      broker_response: JSON.parse(nativeJson), account_id: "UNRELATED", latest_result: { filled: true }, future_field: "UNRECOGNISED",
    }));
    const result = await placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" });
    expect(JSON.stringify(result.broker_response)).toBe(nativeJson);
    expect(Object.keys(result)).toEqual(["orderid", "broker_response"]);
    if (typeof result.broker_response !== "object" || result.broker_response === null) throw new Error("Native JSON object was discarded");
    expect(Object.hasOwn(result.broker_response, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(result.broker_response).observed).toBeUndefined();
    expect(result).not.toHaveProperty("execution_effects");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "scalar with no known evidence", response: { status: "success", orderid: "LEGACY", data: "LEGACY", future_field: true }, expected: "LEGACY" },
    { name: "object data with unrelated top-level receipt fields", response: { status: "success", orderid: "OUTER", data: { orderId: "INNER", native_extra: { accepted: true } }, order_ids: ["OUTER"], execution_effects: { requested_type: "MARKET" } }, expected: { orderId: "INNER", native_extra: { accepted: true } } },
    { name: "scalar data without the known orderid envelope", response: { status: "success", data: "LEGACY", order_ids: ["LEGACY"] }, expected: "LEGACY" },
    { name: "null data", response: { status: "success", orderid: "LEGACY", data: null, broker_response: null }, expected: { status: "success", orderid: "LEGACY", data: null, broker_response: null } },
    { name: "empty scalar without evidence", response: { status: "success", orderid: "", data: "" }, expected: "" },
    { name: "numeric scalar without the string envelope", response: { status: "success", orderid: "LEGACY", data: 0, order_ids: [] }, expected: 0 },
  ])("does not widen decoding of legacy $name", async ({ response, expected }) => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(jsonResponse(response));
    await expect(placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" })).resolves.toEqual(expected);
  });

  it("limits the scalar-evidence repair to the public placeOrder seam, not basket responses", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", orderid: "LEGACY-BASKET", data: "LEGACY-BASKET", order_ids: ["LEGACY-BASKET"], broker_response: { status: "ACTIVE" } }));
    await expect(basketOrder({ strategy: "synthetic-contract", orders: [] })).resolves.toBe("LEGACY-BASKET");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("keeps actual top-level receipts per-call and pinned to the origin across late A/early B and read-only retirement", async () => {
    const params = { symbol: "RELIANCE", exchange: "NSE", action: "BUY" as const, quantity: 1, product: "MIS" as const, orderType: "MARKET" as const };
    const pinA: OrderAuthorityPin = Object.freeze({ mode: "live", scopeKey: "live:native:indmoney:IND-OFFLINE", brokerType: "indmoney", accountId: "IND-OFFLINE" });
    const pinB: OrderAuthorityPin = Object.freeze({ mode: "live", scopeKey: "live:native:upstox:U2", brokerType: "upstox", accountId: "U2" });
    mockBrokerState.accounts = [
      { account_id: "IND-OFFLINE", broker: "indmoney", source: "native", status: "connected" },
      { account_id: "U2", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:indmoney:IND-OFFLINE";
    let finish!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const first = placeOrder(params, pinA);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    mockBrokerState.activeAccountId = "native:upstox:U2";
    const nativeB = { status: "success", data: { order_ids: ["SYNTHETIC-B"] }, metadata: { values: [null, false, "B"] } };
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", orderid: "SYNTHETIC-B", data: "SYNTHETIC-B", order_ids: ["SYNTHETIC-B"], broker_response: nativeB }));
    const second = await placeOrder(params, pinB);
    mockBrokerState.accounts = mockBrokerState.accounts.map((account) => ({ ...account, read_only: true }));
    await expect(placeOrder(params, pinB)).rejects.toThrow(/account authority|not available for live writes/);
    const nativeA = { order_id: "EQ-LATE-A", order_status: "INITIATED", extra_info: { observations: ["accepted", null] } };
    finish(jsonResponse({ status: "success", orderid: "EQ-LATE-A", data: "EQ-LATE-A", order_ids: ["EQ-LATE-A"], child_order_id: null,
      execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: ["MARKET_TO_LIMIT"] }, broker_response: nativeA,
    }));
    const firstResult = await first;
    expect(firstResult).toEqual({ orderid: "EQ-LATE-A", order_ids: ["EQ-LATE-A"], child_order_id: null,
      execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: ["MARKET_TO_LIMIT"] }, broker_response: nativeA,
    });
    expect(second).toEqual({ orderid: "SYNTHETIC-B", order_ids: ["SYNTHETIC-B"], broker_response: nativeB });
    expect(second).not.toHaveProperty("execution_effects");
    expect(firstResult.broker_response).not.toBe(nativeA);
    expect(second.broker_response).not.toBe(nativeB);
    nativeB.data.order_ids.push("NOT-OBSERVED");
    nativeA.extra_info.observations.push("NOT-OBSERVED");
    expect(JSON.stringify(firstResult.broker_response)).toBe('{"order_id":"EQ-LATE-A","order_status":"INITIATED","extra_info":{"observations":["accepted",null]}}');
    expect(JSON.stringify(second.broker_response)).toBe('{"status":"success","data":{"order_ids":["SYNTHETIC-B"]},"metadata":{"values":[null,false,"B"]}}');
    mockBrokerState.activeAccountId = "native:indmoney:IND-OFFLINE";
    await expect(placeOrder(params, pinA)).rejects.toThrow(/account authority|not available for live writes/);
    expect(mockBrokerState.accounts.every((account) => account.read_only)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual(["/ft-api/api/v1/orders/indmoney/place", "/ft-api/api/v1/orders/upstox/place"]);
    expect(fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { ...params, order_type: "MARKET", broker: "indmoney", account_id: "IND-OFFLINE" },
      { ...params, order_type: "MARKET", broker: "upstox", account_id: "U2" },
    ]);
    expect(fetchSpy.mock.calls.map(([, init]) => init?.headers)).toEqual([
      expect.objectContaining({ "X-FlintTrade-Mode": "live" }), expect.objectContaining({ "X-FlintTrade-Mode": "live" }),
    ]);
  });

  it.each([
    {
      name: "Upstox regular/AMO acknowledgement",
      broker: "upstox",
      evidence: { order_id: "SYNTHETIC-U1", order_ids: ["SYNTHETIC-U1"], broker_response: { order_ids: ["SYNTHETIC-U1"], metadata: { latency: 12 } } },
    },
    {
      name: "Upstox sliced children (ACKs, not fills)",
      broker: "upstox",
      evidence: { order_id: "SYNTHETIC-U1", order_ids: ["SYNTHETIC-U1", "SYNTHETIC-U2"], broker_response: { order_ids: ["SYNTHETIC-U1", "SYNTHETIC-U2"], outcomes: [{ accepted: true }, { status: "ACK" }] } },
    },
    {
      name: "Upstox GTT resource IDs (not exchange children)",
      broker: "upstox",
      evidence: { order_id: "SYNTHETIC-GTT", gtt_order_ids: ["SYNTHETIC-GTT", "SYNTHETIC-GTT-2"], broker_response: { gtt_order_ids: ["SYNTHETIC-GTT", "SYNTHETIC-GTT-2"] } },
    },
    {
      name: "INDstocks smart parent, distinct child and documented unknown price",
      broker: "indmoney",
      evidence: {
        order_id: "SYNTHETIC-PARENT", order_ids: ["SYNTHETIC-PARENT"], child_order_id: "SYNTHETIC-CHILD",
        execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: ["MARKET_TO_LIMIT"] },
        broker_response: { order_id: "SYNTHETIC-PARENT", child_order_id: "SYNTHETIC-CHILD", order_status: "INITIATED", metadata: { native_null: null, inactive: false } },
      },
    },
  ])("preserves all $name fields without projecting or inventing evidence", async ({ broker, evidence }) => {
    mockBrokerState.accounts = [{ account_id: "SYNTHETIC-ACK", broker, source: "native", status: "connected" }];
    mockBrokerState.activeAccountId = `native:${broker}:SYNTHETIC-ACK`;
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", orderid: evidence.order_id, data: evidence }));
    const result = await placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" });
    expect(result).toEqual(evidence);
    // These direct reads also exercise the public TypeScript response contract.
    expect(result.order_ids).toEqual("order_ids" in evidence ? evidence.order_ids : undefined);
    expect(result.gtt_order_ids).toEqual("gtt_order_ids" in evidence ? evidence.gtt_order_ids : undefined);
    expect(result.child_order_id).toEqual("child_order_id" in evidence ? evidence.child_order_id : undefined);
    expect(result.execution_effects).toEqual("execution_effects" in evidence ? evidence.execution_effects : undefined);
    expect(result.broker_response).toEqual(evidence.broker_response);
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/ft-api/api/v1/orders/${broker}/place`);
    expect(init.headers).toMatchObject({ "X-FlintTrade-Mode": "live" });
    expect(JSON.parse(String(init.body))).toMatchObject({ broker, account_id: "SYNTHETIC-ACK", order_type: "MARKET" });
    expect(JSON.parse(String(init.body))).not.toHaveProperty("execution_effects");
  });

  it.each([
    { name: "legacy scalar", response: { status: "success", orderid: "SYNTHETIC-SCALAR", data: "SYNTHETIC-SCALAR" }, expected: "SYNTHETIC-SCALAR" },
    { name: "legacy camel-case ID", response: { status: "success", data: { orderId: "SYNTHETIC-CAMEL" } }, expected: { orderId: "SYNTHETIC-CAMEL" } },
    { name: "missing evidence", response: { status: "success", data: { order_id: "SYNTHETIC-MISSING" } }, expected: { order_id: "SYNTHETIC-MISSING" } },
    { name: "observed empty arrays", response: { status: "success", data: { order_id: "SYNTHETIC-EMPTY", order_ids: [], gtt_order_ids: [] } }, expected: { order_id: "SYNTHETIC-EMPTY", order_ids: [], gtt_order_ids: [] } },
    { name: "observed null child/price", response: { status: "success", data: { order_id: "SYNTHETIC-NULL", child_order_id: null, broker_response: null, execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: [] } } }, expected: { order_id: "SYNTHETIC-NULL", child_order_id: null, broker_response: null, execution_effects: { requested_type: "MARKET", effective_type: "LIMIT", effective_limit_price: null, trailing_active: false, limitations: [] } } },
    { name: "unwrapped response", response: { order_id: "SYNTHETIC-BARE", order_ids: ["SYNTHETIC-BARE"], broker_response: { order_id: "SYNTHETIC-BARE" } }, expected: { order_id: "SYNTHETIC-BARE", order_ids: ["SYNTHETIC-BARE"], broker_response: { order_id: "SYNTHETIC-BARE" } } },
  ])("retains $name without missing-to-empty or scalar-to-object coercion", async ({ response, expected }) => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(jsonResponse(response));
    await expect(placeOrder({ symbol: "RELIANCE", exchange: "NSE", action: "BUY", quantity: 1, product: "MIS", orderType: "MARKET" })).resolves.toEqual(expected);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("detaches each HTTP receipt and retains A's evidence after a concurrent switch to B", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    let finish!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const params = { symbol: "RELIANCE", exchange: "NSE", action: "BUY" as const, quantity: 1, product: "MIS" as const, orderType: "MARKET" as const };
    const first = placeOrder(params);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    mockBrokerState.accounts = [{ account_id: "U2", broker: "upstox", source: "native", status: "connected" }];
    mockBrokerState.activeAccountId = "native:upstox:U2";
    const nativeResponse = { order_ids: ["SYNTHETIC-B"], metadata: { observed: [null, false, "B"] } };
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { order_id: "SYNTHETIC-B", order_ids: ["SYNTHETIC-B"], broker_response: nativeResponse } }));
    const second = await placeOrder(params);
    finish(jsonResponse({ status: "success", data: { order_id: "SYNTHETIC-A", order_ids: ["SYNTHETIC-A", "SYNTHETIC-A2"], broker_response: { order_ids: ["SYNTHETIC-A", "SYNTHETIC-A2"] } } }));
    const firstResult = await first;
    expect(firstResult.order_ids).toEqual(["SYNTHETIC-A", "SYNTHETIC-A2"]);
    expect(second.order_ids).toEqual(["SYNTHETIC-B"]);
    expect(second.broker_response).toEqual(nativeResponse);
    expect(second.broker_response).not.toBe(nativeResponse);
    nativeResponse.order_ids.push("SYNTHETIC-NOT-OBSERVED");
    expect(second.broker_response).toEqual({ order_ids: ["SYNTHETIC-B"], metadata: { observed: [null, false, "B"] } });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).account_id)).toEqual(["U1", "U2"]);
  });

  // ---- postOrder — mode header ----

  it("places with the Practice claim when the mode cache says live", async () => {
    const payload = btoa(JSON.stringify({ mode: "practice", typ: "session" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const token = `header.${payload}.sig`;
    sessionStorage.setItem(
      "flinttrade:auth-session",
      JSON.stringify({ token, username: "operator", expiresAt: "" }),
    );
    useModeStore.persist.getOptions().storage?.setItem("flinttrade:mode", {
      state: { mode: "live" },
      version: 2,
    });
    await useModeStore.persist.rehydrate();
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { orderId: "ORD-1" } }));

    await placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0]);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-FlintTrade-Mode"]).toBe("practice");
  });

  it("does not post an order when the session mode is unavailable", async () => {
    useModeStore.setState({ mode: "unavailable" });

    await expect(placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0])).rejects.toThrow(/Unavailable/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("postOrder attaches X-FlintTrade-Mode header from modeStore", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "ORD-1" } }),
    );

    await placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0]);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/upstox/place");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-FlintTrade-Mode"]).toBe("live");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("placeOrder drops Ready on the Laya pause and says Checking when a Down chip then admits", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    const { resetOperatorSignals, useOperatorSignalStore } = await import("@/stores/operatorSignalStore");
    const pause = "Not placed. Decision model is down. Start it from Status.";
    resetOperatorSignals();
    useOperatorSignalStore.setState({
      decisionStatus: "ready",
      layaPracticeStatus: "ready",
      layaChecking: false,
    });
    const order = {
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY" as const,
      quantity: 1,
      product: "MIS" as const,
      orderType: "MARKET" as const,
    };
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      status: "error",
      code: "decision_model_denied",
      message: pause,
      reason: pause,
    }, 403));
    await expect(placeOrder(order)).rejects.toThrow(pause);
    expect(useOperatorSignalStore.getState().decisionStatus).toBe("down");
    expect(useOperatorSignalStore.getState().layaPracticeStatus).toBe("down");
    expect(useOperatorSignalStore.getState().layaChecking).toBe(false);

    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: { orderId: "ORD-1" } }));
    await placeOrder(order);
    expect(useOperatorSignalStore.getState().layaChecking).toBe(true);
    resetOperatorSignals();
  });

  it("placeOrder sends the operator admission note and an empty note", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockImplementation(() => Promise.resolve(
      jsonResponse({ status: "success", data: { orderId: "ORD-NOTE" } }),
    ));
    const order = {
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY" as const,
      quantity: 1,
      product: "MIS" as const,
      orderType: "MARKET" as const,
    };

    await placeOrder({ ...order, rationale: "Planned breakout" });
    await placeOrder({ ...order, rationale: "" });

    const noted = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    const empty = JSON.parse(String((fetchSpy.mock.calls[1]![1] as RequestInit).body));
    expect(noted.rationale).toBe("Planned breakout");
    expect(empty.rationale).toBe("");
  });

  it("placeOrder with a Practice authority pin keeps sandbox mode even if the store flips after the gate", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    mockModeState.mode = "practice";
    fetchSpy.mockImplementation(async (_url, init) => {
      // Flip after the transport has already chosen the pinned mode.
      mockModeState.mode = "live";
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-FlintTrade-Mode"]).toBe("practice");
      return jsonResponse({ status: "success", data: { orderId: "PRAC-PIN" } });
    });

    await placeOrder(
      {
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "BUY",
        quantity: 1,
        product: "MIS",
        orderType: "MARKET",
      },
      { mode: "practice" },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const headers = (fetchSpy.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers["X-FlintTrade-Mode"]).toBe("practice");
  });

  it("placeOrder with a Practice authority pin rejects when the store already left Practice", async () => {
    mockModeState.mode = "live";
    await expect(
      placeOrder(
        {
          symbol: "RELIANCE",
          exchange: "NSE",
          action: "BUY",
          quantity: 1,
          product: "MIS",
          orderType: "MARKET",
        },
        { mode: "practice" },
      ),
    ).rejects.toThrow(/mode changed from practice to live/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("placeOrder in Explore returns a sample fill and never contacts the order proxy", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    mockModeState.mode = "explore";
    mockConnectionState.apiKey = "";

    const result = await placeOrder({
      symbol: "NIFTY",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      product: "MIS",
      orderType: "MARKET",
    });

    expect(result.orderId).toMatch(/^SAMPLE-/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("placeOrder in Explore with a Practice pin still records a sample fill", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    mockModeState.mode = "explore";

    const result = await placeOrder(
      {
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "BUY",
        quantity: 1,
        product: "MIS",
        orderType: "MARKET",
      },
      { mode: "practice" },
    );

    expect(result.orderId).toMatch(/^SAMPLE-/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("placeOrder in Explore still refuses a Live authority pin", async () => {
    mockModeState.mode = "explore";
    await expect(
      placeOrder(
        {
          symbol: "RELIANCE",
          exchange: "NSE",
          action: "BUY",
          quantity: 1,
          product: "MIS",
          orderType: "MARKET",
        },
        { mode: "live" },
      ),
    ).rejects.toThrow(/mode changed from Live to Example/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects an exact account-A authority pin after the active account changes to B", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "ACCOUNT-A", broker: "dhan", source: "native", status: "connected" },
      { account_id: "ACCOUNT-B", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:ACCOUNT-B";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "WRONG-ACCOUNT" } }),
    );

    await expect(placeOrder(
      {
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "SELL",
        quantity: 1,
        product: "MIS",
        orderType: "MARKET",
      },
      {
        mode: "live",
        scopeKey: "live:native:dhan:ACCOUNT-A",
        brokerType: "dhan",
        accountId: "ACCOUNT-A",
      },
    )).rejects.toThrow(/authority|account|scope/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });



  it("routes an exact native square-off pin to the literal displayed account", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [
      { account_id: "ACCOUNT-A", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:ACCOUNT-A";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "UP-SQUARE-OFF" } }),
    );

    await placeOrder(
      {
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "SELL",
        quantity: 1,
        product: "MIS",
        orderType: "MARKET",
        strategy: "FlintPositions",
      },
      {
        mode: "live",
        scopeKey: "live:native:upstox:ACCOUNT-A",
        brokerType: "upstox",
        accountId: "ACCOUNT-A",
      },
    );

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/upstox/place");
    expect(JSON.parse(String(init.body))).toMatchObject({
      broker: "upstox",
      account_id: "ACCOUNT-A",
      symbol: "RELIANCE",
    });
  });

  it("postOrder normalises terminal order body fields before sending", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "ORD-1" } }),
    );

    await placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price: 100,
      triggerPrice: 99,
      product: "MIS",
      orderType: "SL",
      strategy: "TestStrategy",
      marketProtection: true,
    });

    const body = JSON.parse(
      (fetchSpy.mock.calls[0] as [string, RequestInit])[1].body as string,
    );
    expect(body).toMatchObject({
      order_type: "SL",
      trigger_price: 99,
      market_protection: true,
    });
    expect(body).not.toHaveProperty("apikey");
  });

  it("posts the desk Order Pad body with no note", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "PAD-1" } }),
    );

    await placeOrder({
      symbol: "SBIN",
      exchange: "NSE",
      action: "BUY",
      product: "MIS",
      orderType: "MARKET",
      quantity: 1,
      price: 0,
      triggerPrice: 0,
      strategy: "FlintOrderPad",
    }, { mode: "practice" });

    const body = JSON.parse(
      (fetchSpy.mock.calls[0] as [string, RequestInit])[1].body as string,
    );
    expect(body).toEqual({
      symbol: "SBIN",
      exchange: "NSE",
      action: "BUY",
      product: "MIS",
      orderType: "MARKET",
      quantity: 1,
      price: 0,
      triggerPrice: 0,
      strategy: "FlintOrderPad",
      order_type: "MARKET",
      trigger_price: 0,
    });
    expect(body).not.toHaveProperty("rationale");
    expect(body).not.toHaveProperty("note");
  });

  it("routes live placeOrder through the active connected native account when no separate transport key is configured", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "UP-1" } }),
    );

    await placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0]);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/upstox/place");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ broker: "upstox", account_id: "U1", symbol: "RELIANCE" });
    expect(body).not.toHaveProperty("apikey");
  });

  it("refuses a Live placeOrder while a money-path incident is latched and still allows Practice", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    const { useOperatorSignalStore } = await import("@/stores/operatorSignalStore");
    useOperatorSignalStore.setState({ brokerRateLimited: true });
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    const order = {
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0];

    await expect(placeOrder(order)).rejects.toThrow(/rate-limit/i);
    expect(fetchSpy).not.toHaveBeenCalled();

    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "PR-1" } }),
    );
    await placeOrder(order, { mode: "practice" });
    expect(fetchSpy).toHaveBeenCalled();
    useOperatorSignalStore.setState({ brokerRateLimited: false });
  });

  it("refuses a Live place while Laya is Down and still allows Practice", async () => {
    const { resetOperatorSignals, useOperatorSignalStore } = await import("@/stores/operatorSignalStore");
    resetOperatorSignals();
    useOperatorSignalStore.setState({ decisionStatus: "down", llmChrome: "ready" });
    mockModeState.mode = "live";
    const order = {
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0];

    try {
      await expect(placeOrder(order)).rejects.toThrow(
        "Not placed. Decision model is down. Start it from Status.",
      );
      expect(fetchSpy).not.toHaveBeenCalled();

      mockConnectionState.apiKey = "";
      mockBrokerState.accounts = [
        { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
      ];
      mockBrokerState.activeAccountId = "native:upstox:U1";
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ status: "success", data: { orderId: "EX-1" } }),
      );
      await placeOrder(
        { ...order, action: "SELL" },
        undefined,
        { exit: true },
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const exitInit = (fetchSpy.mock.calls[0] as [string, RequestInit])[1];
      const exitBody = JSON.parse(String(exitInit.body)) as Record<string, unknown>;
      expect(exitBody).not.toHaveProperty("exit");
      expect(exitBody).not.toHaveProperty("reduce_only");
      expect(exitBody.action).toBe("SELL");

      mockModeState.mode = "practice";
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ status: "success", data: { orderId: "PR-2" } }),
      );
      await placeOrder(order, { mode: "practice" });
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      resetOperatorSignals();
    }
  });

  it("does not refuse a Live place when only Chat is unavailable", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    const { resetOperatorSignals, useOperatorSignalStore } = await import("@/stores/operatorSignalStore");
    resetOperatorSignals();
    useOperatorSignalStore.setState({ decisionStatus: "ready", llmChrome: "error" });
    mockModeState.mode = "live";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "LIVE-1" } }),
    );
    try {
      await placeOrder({
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "BUY",
        quantity: 1,
        product: "MIS",
        orderType: "MARKET",
      } as unknown as Parameters<typeof placeOrder>[0]);
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      resetOperatorSignals();
    }
  });

  it("fails closed instead of retargeting when the active native account is not yet connected", async () => {
    // Re-audit finding #1: after a reload the persisted active native account
    // rehydrates as not-yet-connected (status !== "connected") until the first
    // poll. Sending on the bare path would let the backend resolve
    // brokers.execution.default and silently route this LIVE order to a
    // different target — so postOrder must reject, not fetch.
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "disconnected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";

    await expect(
      placeOrder({
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "BUY",
        quantity: 1,
        price_type: "MARKET",
        product: "MIS",
        orderType: "MARKET",
      } as unknown as Parameters<typeof placeOrder>[0]),
    ).rejects.toThrow(/not available for live writes/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });





  it("never resolves a rejected Practice order as success", async () => {
    mockModeState.mode = "practice";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        order_id: "",
        status: "REJECTED",
        message: "A market order needs a live price (LTP) to fill",
      }),
    );

    await expect(placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0])).rejects.toThrow(
      /needs a live price/i,
    );
  });

  it("routes live modifyOrder through the active connected native account", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "UP-7" } }),
    );

    await modifyOrder(
      {
        orderId: "UP-7",
        symbol: "RELIANCE",
        exchange: "NSE",
        action: "BUY",
        quantity: 1,
        price: 101,
        product: "MIS",
        orderType: "LIMIT",
        strategy: "TestStrategy",
      },
      {
        mode: "live",
        scopeKey: "live:native:upstox:U1",
        brokerType: "upstox",
        accountId: "U1",
      },
    );

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/upstox/modify");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      broker: "upstox",
      account_id: "U1",
      orderid: "UP-7",
      order_type: "LIMIT",
    });
  });

  it("routes live cancelOrder through the active connected native account", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "UP-7" } }),
    );

    await cancelOrder("UP-7", "OrderLadder", {
      mode: "live",
      scopeKey: "live:native:upstox:U1",
      brokerType: "upstox",
      accountId: "U1",
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/upstox/cancel");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      broker: "upstox",
      account_id: "U1",
      orderid: "UP-7",
      strategy: "OrderLadder",
    });
  });

  const runtimeInvalidMutationPins = [
    {
      pinName: "undefined",
      authority: undefined as unknown as OrderAuthorityPin,
    },
    {
      pinName: "mode-only",
      authority: { mode: "live" } as unknown as OrderAuthorityPin,
    },
    {
      pinName: "malformed",
      authority: {
        mode: "live",
        scopeKey: "live:dhan:7d290c41e91d8f71",
        brokerType: "dhan",
      } as unknown as OrderAuthorityPin,
    },
    {
      pinName: "unsupported-source",
      authority: {
        mode: "explore",
        scopeKey: "explore:mock",
        brokerType: "mock",
        accountId: "default",
      } as unknown as OrderAuthorityPin,
      configure: () => {
        mockModeState.mode = "explore";
      },
    },
  ];

  const runtimeGuardedMutations = [
    {
      mutationName: "cancelOrder",
      mutate: (authority: OrderAuthorityPin) => cancelOrder("A-ORDER", "Orders", authority),
    },
    {
      mutationName: "modifyOrder",
      mutate: (authority: OrderAuthorityPin) => modifyOrder(
        {
          orderId: "A-ORDER",
          symbol: "RELIANCE",
          exchange: "NSE",
          action: "BUY",
          quantity: 1,
          price: 101,
          product: "MIS",
          orderType: "LIMIT",
          strategy: "Orders",
        },
        authority,
      ),
    },
  ];

  it.each(runtimeGuardedMutations.flatMap((mutation) => (
    runtimeInvalidMutationPins.map((invalidPin) => ({ ...mutation, ...invalidPin }))
  )))(
    "$mutationName rejects a runtime $pinName authority before transport",
    async ({ authority, configure, mutate }) => {
      configure?.();
      fetchSpy.mockResolvedValue(
        jsonResponse({ status: "success", data: { orderId: "DEFAULT-FALLBACK" } }),
      );

      await expect(mutate(authority)).rejects.toThrow(/exact.*authority|authority.*exact/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "cancel",
      () => cancelOrder("A-ORDER", "Orders", {
        mode: "live",
        scopeKey: "live:native:dhan:ACCOUNT-A",
        brokerType: "dhan",
        accountId: "ACCOUNT-A",
      }),
    ],
    [
      "modify",
      () => modifyOrder(
        {
          orderId: "A-ORDER",
          symbol: "RELIANCE",
          exchange: "NSE",
          action: "BUY",
          quantity: 1,
          price: 101,
          product: "MIS",
          orderType: "LIMIT",
          strategy: "Orders",
        },
        {
          mode: "live",
          scopeKey: "live:native:dhan:ACCOUNT-A",
          brokerType: "dhan",
          accountId: "ACCOUNT-A",
        },
      ),
    ],
  ])("refuses a stale account-A %s pin after the imperative stores switch to B", async (_kind, mutate) => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "ACCOUNT-A", broker: "dhan", source: "native", status: "connected" },
      { account_id: "ACCOUNT-B", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:ACCOUNT-B";
    fetchSpy.mockResolvedValue(
      jsonResponse({ status: "success", data: { orderId: "WRONG-ACCOUNT" } }),
    );

    await expect(mutate()).rejects.toThrow(/authority|account|scope/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends native broker/account selectors for live cancelAllOrders", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: {} }),
    );

    await cancelAllOrders();

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/cancel-all");
    expect(url).not.toContain("/api/v1/orders/upstox/cancel-all");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      broker: "upstox",
      account_id: "U1",
    });
    expect(body).not.toHaveProperty("strategy");
  });

  it("maps basketOrder params onto the backend legs contract", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    // The backend basket route reads a `legs` array with snake_case per-leg
    // fields; the terminal-facing params keep camelCase `orders`. Pin the wire
    // mapping field by field.
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "success",
        strategy: "FlintLegBuilder",
        placed_count: 2,
        failed_count: 0,
        rolled_back: false,
        order_ids: ["B1", "B2"],
        legs: [],
      }, 201),
    );

    await basketOrder({
      strategy: "FlintLegBuilder",
      orders: [
        {
          symbol: "NIFTY10APR2622000CE",
          exchange: "NFO",
          action: "SELL",
          quantity: 50,
          orderType: "MARKET",
          product: "MIS",
        },
        {
          symbol: "NIFTY10APR2622100CE",
          exchange: "NFO",
          action: "BUY",
          quantity: 50,
          orderType: "LIMIT",
          product: "MIS",
          price: 42.5,
          triggerPrice: 41,
        },
      ],
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/basket");
    const body = JSON.parse(init.body as string);
    expect(body.strategy).toBe("FlintLegBuilder");
    expect(body).not.toHaveProperty("orders");
    expect(body.legs).toEqual([
      {
        symbol: "NIFTY10APR2622000CE",
        exchange: "NFO",
        action: "SELL",
        quantity: 50,
        order_type: "MARKET",
        product: "MIS",
      },
      {
        symbol: "NIFTY10APR2622100CE",
        exchange: "NFO",
        action: "BUY",
        quantity: 50,
        order_type: "LIMIT",
        product: "MIS",
        price: 42.5,
        trigger_price: 41,
      },
    ]);
    // MARKET leg must NOT carry price/trigger_price keys — the backend parses
    // an absent key as None, and a present key as a float.
    expect(body.legs[0]).not.toHaveProperty("price");
    expect(body.legs[0]).not.toHaveProperty("trigger_price");
  });

  it("sends native broker/account selectors for live basketOrder", async () => {
    // The basket route has no /<broker>/ path variant — the principal comes
    // from `broker` / `account_id` in the body. Without them the backend would
    // resolve brokers.execution.default, silently retargeting the basket.
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", placed_count: 1, failed_count: 0, order_ids: ["B1"], legs: [] }, 201),
    );

    await basketOrder({
      orders: [
        { symbol: "NIFTY10APR2622000CE", exchange: "NFO", action: "SELL", quantity: 50, orderType: "MARKET", product: "MIS" },
      ],
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/basket");
    expect(url).not.toContain("/api/v1/orders/upstox/basket");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ broker: "upstox", account_id: "U1", strategy: "basket" });
    expect(body.legs).toHaveLength(1);
  });

  it("fails closed for basketOrder when the active native account is not connected", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "disconnected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";

    await expect(
      basketOrder({
        orders: [
          { symbol: "NIFTY10APR2622000CE", exchange: "NFO", action: "SELL", quantity: 50, orderType: "MARKET", product: "MIS" },
        ],
      }),
    ).rejects.toThrow(/not available for live writes/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends native broker/account selectors for live splitOrder", async () => {
    // The split route has no /<broker>/ path variant either — order_routes
    // `place_split` resolves its principal from `broker` / `account_id` in the
    // body (`_request_principal` → `_resolve_target`). Without them the whole
    // split would silently retarget to brokers.execution.default.
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", placed_count: 4, failed_count: 0, order_ids: [] }, 201),
    );

    await splitOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      totalQuantity: 100,
      chunkSize: 25,
      orderType: "MARKET",
      product: "MIS",
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/split");
    expect(url).not.toContain("/api/v1/orders/upstox/split");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ broker: "upstox", account_id: "U1" });
    // The wire body must carry the snake_case contract place_split requires —
    // pinning the injection against a body the route would 400 on is useless.
    expect(body).toMatchObject({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      total_qty: 100,
      chunk_size: 25,
      order_type: "MARKET",
      product: "MIS",
    });
    expect(body).not.toHaveProperty("totalQuantity");
    expect(body).not.toHaveProperty("chunkSize");
  });

  it("throws an OrderApiError carrying the HTTP status and the 422 BasketOrderResult body", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    // place_basket answers 422 with the full per-leg truth on partial failure
    // (order_routes.py). The client must attach that body + status to the
    // thrown error so callers (LegBuilder) can surface placed/failed counts
    // and unconfirmed rollbacks instead of only the first error string.
    const failureBody = {
      status: "error",
      strategy: "FlintLegBuilder",
      timestamp: "2026-07-20T10:15:00+05:30",
      placed_count: 2,
      failed_count: 1,
      rolled_back: true,
      order_ids: ["B1", "B2"],
      legs: [
        { leg_index: 0, symbol: "NIFTY10APR2621900PE", action: "SELL", quantity: 50, success: true, order_id: "B1", error: "", rolled_back: true, rollback_order_id: "" },
        { leg_index: 1, symbol: "NIFTY10APR2622100CE", action: "SELL", quantity: 50, success: true, order_id: "B2", error: "", rolled_back: true, rollback_order_id: "RB2" },
        { leg_index: 2, symbol: "NIFTY10APR2622200CE", action: "BUY", quantity: 50, success: false, order_id: "", error: "Broker 'dhan' is not connected", rolled_back: false, rollback_order_id: "" },
      ],
      message: "Leg 3 failed: Broker 'dhan' is not connected",
      failed_leg_index: 2,
    };
    fetchSpy.mockResolvedValueOnce(jsonResponse(failureBody, 422));

    const err: unknown = await basketOrder({
      orders: [
        { symbol: "NIFTY10APR2621900PE", exchange: "NFO", action: "SELL", quantity: 50, orderType: "MARKET", product: "MIS" },
      ],
    }).then(
      () => { throw new Error("expected basketOrder to reject"); },
      (e: unknown) => e,
    );

    // Backward compatible: still an Error with the server message as .message.
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(OrderApiError);
    const apiErr = err as OrderApiError;
    expect(apiErr.message).toBe("Leg 3 failed: Broker 'dhan' is not connected");
    expect(apiErr.status).toBe(422);
    expect(apiErr.body).toEqual(failureBody);
  });

  it("pins Practice on every exit-all leg and stops when the mode changes", async () => {
    mockConnectionState.apiKey = "";
    mockBrokerState.accounts = [];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    mockModeState.mode = "practice";
    const positions = [
      { symbol: "INFY", exchange: "NSE", product: "MIS", net_qty: 2, avg_price: 100, unrealised_pnl: 0 },
      { symbol: "TCS", exchange: "NSE", product: "MIS", net_qty: -1, avg_price: 200, unrealised_pnl: 0 },
    ];
    fetchSpy.mockImplementation(async (input: string | URL | Request) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("/v1/sandbox/positions")) {
        return jsonResponse({ status: "success", data: { positions } });
      }
      return jsonResponse({ status: "success", orderid: "P1" });
    });

    await exitAllPositions();

    const placeCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes("/api/v1/orders/place"));
    expect(placeCalls).toHaveLength(2);
    for (const [, init] of placeCalls) {
      expect(new Headers((init as RequestInit).headers).get("X-FlintTrade-Mode")).toBe("practice");
    }

    fetchSpy.mockReset();
    mockModeState.mode = "practice";
    fetchSpy.mockImplementation(async (input: string | URL | Request) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("/v1/sandbox/positions")) {
        mockModeState.mode = "live";
        return jsonResponse({ status: "success", data: { positions } });
      }
      return jsonResponse({ status: "success", orderid: "LIVE" });
    });
    await expect(exitAllPositions()).rejects.toThrow(/mode changed from practice to live/);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/api/v1/orders/place"))).toBe(false);
  });

  describe("Practice exit-all failures", () => {
    const positions = [
      { symbol: "INFY", exchange: "NSE", product: "MIS", net_qty: 2, avg_price: 100, unrealised_pnl: 0 },
      { symbol: "TCS", exchange: "NSE", product: "MIS", net_qty: -1, avg_price: 200, unrealised_pnl: 0 },
    ];

    function failPlacesWith(place: (symbol: string) => Response | Promise<Response>, rows = positions): void {
      mockConnectionState.apiKey = "";
      mockBrokerState.accounts = [];
      mockBrokerState.activeAccountId = "native:upstox:U1";
      mockModeState.mode = "practice";
      fetchSpy.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
        const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (target.includes("/v1/sandbox/positions")) return jsonResponse({ status: "success", data: { positions: rows } });
        const symbol = (JSON.parse(String(init?.body ?? "{}")) as { symbol?: string }).symbol ?? "";
        return place(symbol);
      });
    }

    async function failure(): Promise<unknown> {
      return exitAllPositions().then(
        () => { throw new Error("expected exitAllPositions to reject"); },
        (error: unknown) => error,
      );
    }

    it("reports a lost reply as unknown, not as a refusal with a symbol", async () => {
      failPlacesWith(() => { throw new TypeError("Failed to fetch"); });

      const error = await failure();

      expect(presentSubmitError(error)).toEqual({ kind: "unknown", message: ORDER_STATUS_UNKNOWN });
      expect((error as Error).message).not.toMatch(/INFY|TCS|\n/);
    });

    it("carries a refusal in Core's words with no symbol prefix", async () => {
      failPlacesWith(() => jsonResponse({ status: "error", message: "Not placed. Practice margin is exhausted." }, 422), positions.slice(0, 1));

      const error = await failure();

      expect(presentSubmitError(error)).toEqual({ kind: "rejected", message: "Not placed. Practice margin is exhausted." });
    });

    it("gives one sentence when two positions fail, whether they match or differ", async () => {
      failPlacesWith(() => jsonResponse({ status: "error", message: "Not placed. Practice margin is exhausted." }, 422));
      const matching = await failure();
      expect(presentSubmitError(matching)).toEqual({ kind: "rejected", message: "Not placed. Practice margin is exhausted." });

      failPlacesWith((symbol) => jsonResponse({ status: "error", message: `Not placed. ${symbol} is halted.` }, 422));
      const differing = await failure();
      const presented = presentSubmitError(differing);
      expect(presented.kind).toBe("rejected");
      expect(presented.message).toBe("Not placed. 2 positions were not closed. Check Positions, then retry.");
      expect(presented.message).not.toMatch(/INFY|TCS|\n/);
    });

    describe("decision-model denial", () => {
      const one = positions.slice(0, 1);
      const denied = (body: Record<string, unknown>) =>
        jsonResponse({ status: "error", code: "decision_model_denied", ...body }, 403);

      it("shows a reason that already starts with Not placed. as Core sent it", async () => {
        failPlacesWith(() => denied({ reason: "Not placed. Order is outside today's plan." }), one);
        expect(presentSubmitError(await failure()).message).toBe("Not placed. Order is outside today's plan.");
      });

      it("shows a bare reason as it is, with no prefix", async () => {
        failPlacesWith(() => denied({ reason: "Order is outside today's plan." }), one);
        expect(presentSubmitError(await failure()).message).toBe("Order is outside today's plan.");
      });

      it("falls back to Core's message, then to the fixed sentence", async () => {
        failPlacesWith(() => denied({ message: "Plan check refused this order." }), one);
        expect(presentSubmitError(await failure()).message).toBe("Plan check refused this order.");

        failPlacesWith(() => denied({}), one);
        expect(presentSubmitError(await failure()).message).toBe("Not placed. Decision model denied this order.");
      });

      it("adds Max quantity when Core sends a limit", async () => {
        failPlacesWith(() => denied({ reason: "Quantity is above the limit.", limits: { max_quantity: 5 } }), one);
        expect(presentSubmitError(await failure()).message).toBe("Quantity is above the limit. Max quantity 5.");

        failPlacesWith(() => denied({ reason: "Not placed. Quantity is above the limit.", limits: { max_quantity: 5 } }), one);
        expect(presentSubmitError(await failure()).message).toBe("Not placed. Quantity is above the limit. Max quantity 5.");

        failPlacesWith(() => denied({ reason: "Quantity is above the limit.", limits: { max_quantity: 0 } }), one);
        expect(presentSubmitError(await failure()).message).toBe("Quantity is above the limit.");
      });
    });

    it("reports a lost reply when it is mixed with a refusal, because the book may hold that exit", async () => {
      failPlacesWith((symbol) => {
        if (symbol === "INFY") throw new TypeError("Failed to fetch");
        return jsonResponse({ status: "error", message: "Not placed. TCS is halted." }, 422);
      });

      expect(presentSubmitError(await failure()).kind).toBe("unknown");
    });
  });

  it("routes live exit-all through the confirmed account-scoped safety endpoint", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data: {} }));

    await exitAllPositions();

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/positions/exit-all");
    expect(JSON.parse(init.body as string)).toEqual({
      confirm: true,
      broker: "upstox",
      account_id: "U1",
    });
    expect(new Headers(init.headers).get("X-FlintTrade-Mode")).toBe("live");
  });



  it("routes legacy GTT helpers through the gated forever-order endpoints", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "live";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: { order_id: "GTT-1" } }))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: { order_id: "GTT-1" } }))
      .mockResolvedValueOnce(jsonResponse({ status: "success", data: { order_id: "GTT-1" } }))
      .mockResolvedValueOnce(
        jsonResponse({ status: "success", data: [{ trigger_id: "GTT-1", symbol: "RELIANCE" }] }),
      );

    await placeGtt({
      trigger_type: "OCO",
      entry_trigger_type: "BELOW",
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      product: "CNC",
      quantity: 1,
      pricetype: "LIMIT",
      price: 100,
      triggerprice_sl: 95,
      triggerprice_tg: 110,
      stoploss: 94,
      target: 111,
    });

    const [placeUrl, placeInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(placeUrl).toContain("/api/v1/orders/place");
    expect(placeInit.method).toBe("POST");
    const placeBody = JSON.parse(placeInit.body as string);
    expect(placeBody).toMatchObject({
      broker: "upstox",
      account_id: "U1",
      variety: "gtt",
      entry_trigger_type: "BELOW",
      trigger_price: 95,
      price: 94,
      trigger_price1: 110,
      price1: 111,
      quantity1: 1,
    });

    await modifyGtt({
      trigger_id: "GTT-1",
      trigger_type: "SINGLE",
      entry_trigger_type: "IMMEDIATE",
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      product: "CNC",
      quantity: 2,
      price: 101,
      triggerprice_sl: 96,
    });

    const [modifyUrl, modifyInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(modifyUrl).toContain("/api/v1/orders/forever/GTT-1");
    expect(modifyInit.method).toBe("PUT");
    expect(JSON.parse(modifyInit.body as string)).toMatchObject({
      broker: "upstox",
      account_id: "U1",
      changes: { quantity: 2, trigger_price: 96, price: 101, entry_trigger_type: "IMMEDIATE" },
    });

    await cancelGtt({ trigger_id: "GTT-1" });
    const [cancelUrl, cancelInit] = fetchSpy.mock.calls[2] as [string, RequestInit];
    expect(cancelUrl).toContain("/api/v1/orders/forever/GTT-1");
    expect(cancelUrl).toContain("broker=upstox");
    expect(cancelUrl).toContain("account_id=U1");
    expect(cancelInit.method).toBe("DELETE");

    const rows = await getGttOrderbook();
    const [listUrl, listInit] = fetchSpy.mock.calls[3] as [string, RequestInit];
    expect(listUrl).toContain("/api/v1/orders/forever");
    expect(listUrl).toContain("broker=upstox");
    expect(listUrl).toContain("account_id=U1");
    expect(listInit.method).toBe("GET");
    expect(rows).toStrictEqual([{ trigger_id: "GTT-1", symbol: "RELIANCE" }]);
  });

  it("keeps Practice placeOrder on the safety proxy and never targets a native broker API", async () => {
    mockConnectionState.apiKey = "";
    mockModeState.mode = "practice";
    mockBrokerState.accounts = [
      { account_id: "U1", broker: "upstox", source: "native", status: "connected" },
    ];
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "SIM-1" } }),
    );

    await placeOrder({
      symbol: "RELIANCE",
      exchange: "NSE",
      action: "BUY",
      quantity: 1,
      price_type: "MARKET",
      product: "MIS",
      orderType: "MARKET",
    } as unknown as Parameters<typeof placeOrder>[0]);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/orders/place");
    expect(url).not.toContain("/api/v1/orders/upstox/place");
    expect(new Headers(init.headers).get("X-FlintTrade-Mode")).toBe("practice");
    const body = JSON.parse(init.body as string);
    expect(body).not.toHaveProperty("broker");
    expect(body).not.toHaveProperty("account_id");
  });

  it("postOrder does NOT include apikey in the body (backend injects it)", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ status: "success", data: { orderId: "ORD-2" } }),
    );

    await cancelAllOrders();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0] as [string, RequestInit])[1].body as string,
    );
    expect(body).not.toHaveProperty("apikey");
    expect(body).not.toHaveProperty("strategy");
  });

  // ---- Response unwrapping ----

  it.each([
    { name: "missing rows", data: {} },
    { name: "null rows", data: { positions: null } },
    { name: "text rows", data: { positions: "unreadable" } },
    { name: "object rows", data: { positions: {} } },
    { name: "null response", data: null },
  ])("refuses a malformed captured native position book: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getPositionbook(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/position book.*unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/positions");
  });

  it.each([
    { name: "direct", data: [] },
    { name: "wrapped", data: { positions: [] } },
  ])("preserves a genuinely empty $name captured native position book", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getPositionbook(nativeReadContext("upstox", "U1"))).resolves.toEqual([]);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });








  it.each([
    { name: "missing rows", data: {} },
    { name: "null rows", data: { holdings: null } },
    { name: "text rows", data: { holdings: "unreadable" } },
    { name: "object rows", data: { holdings: {} } },
    { name: "null response", data: null },
  ])("refuses malformed captured native holdings: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getHoldings(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/holdings.*unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/holdings");
  });

  it.each([
    { name: "direct", data: [] },
    { name: "wrapped", data: { holdings: [] } },
  ])("preserves genuinely empty $name captured native holdings", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getHoldings(nativeReadContext("upstox", "U1"))).resolves.toEqual([]);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "missing rows", data: {} },
    { name: "null rows", data: { trades: null } },
    { name: "text rows", data: { trades: "unreadable" } },
    { name: "object rows", data: { trades: {} } },
    { name: "null response", data: null },
  ])("refuses a malformed captured native trade book: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getTradebook(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/trade book.*unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/trades");
  });

  it.each([
    { name: "direct", data: [] },
    { name: "wrapped", data: { trades: [] } },
  ])("preserves a genuinely empty $name captured native trade book", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getTradebook(nativeReadContext("upstox", "U1"))).resolves.toEqual([]);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "direct null row", data: [null] },
    { name: "wrapped null row", data: { orders: [null] } },
    { name: "direct primitive row", data: ["unreadable"] },
    { name: "wrapped primitive row", data: { orders: [false] } },
    { name: "nested array row", data: { orders: [[]] } },
    { name: "partially malformed rows", data: { orders: [{ symbol: "INFY", quantity: 1 }, null] } },
  ])("refuses malformed captured native order rows without treating the prefix as complete: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getOrderbook(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/order book.*unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "direct null row", data: [null] },
    { name: "wrapped null row", data: { positions: [null] } },
    { name: "direct primitive row", data: ["unreadable"] },
    { name: "wrapped primitive row", data: { positions: [false] } },
    { name: "nested array row", data: { positions: [[]] } },
    { name: "partially malformed rows", data: { positions: [{ symbol: "INFY", quantity: 1 }, null] } },
  ])("refuses malformed captured native positions rows without claiming a complete prefix: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getPositionbook(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/positions");
  });

  it.each([
    { name: "direct null row", data: [null] },
    { name: "wrapped null row", data: { trades: [null] } },
    { name: "direct primitive row", data: ["unreadable"] },
    { name: "wrapped primitive row", data: { trades: [false] } },
    { name: "nested array row", data: { trades: [[]] } },
    { name: "partially malformed rows", data: { trades: [{ symbol: "INFY", quantity: 1 }, null] } },
  ])("refuses malformed captured native trades rows without claiming a complete prefix: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getTradebook(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/trades");
  });

  it.each([
    { name: "direct null row", data: [null] },
    { name: "wrapped null row", data: { holdings: [null] } },
    { name: "direct primitive row", data: ["unreadable"] },
    { name: "wrapped primitive row", data: { holdings: [false] } },
    { name: "nested array row", data: { holdings: [[]] } },
    { name: "partially malformed rows", data: { holdings: [{ symbol: "INFY", quantity: 1 }, null] } },
  ])("refuses malformed captured native holdings rows without claiming a complete prefix: $name", async ({ data }) => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ status: "success", data }));

    await expect(getHoldings(nativeReadContext("upstox", "U1")))
      .rejects.toThrow(/unavailable|malformed/i);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/native/accounts/upstox/U1/holdings");
  });

  // ---- Error responses ----









  // ---- Network errors ----



  it("throws descriptive error on network failure (postOrder)", async () => {
    mockBrokerState.activeAccountId = "native:upstox:U1";
    fetchSpy.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(placeOrder({} as Parameters<typeof placeOrder>[0])).rejects.toThrow(
      "Order status unknown. Check Orders before trying again.",
    );
  });

  // ---- Rate limiting ----



  it("throws when order rate limiter is exhausted (postOrder)", async () => {
    vi.mocked(orderLimiter.tryConsume).mockReturnValue(false);

    await expect(
      placeOrder({} as Parameters<typeof placeOrder>[0]),
    ).rejects.toThrow("Rate limit exceeded");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // ---- Input sanitisation ----


});
