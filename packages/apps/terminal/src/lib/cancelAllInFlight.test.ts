import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetOrderbook = vi.hoisted(() => vi.fn());
vi.mock("@/services/api", () => ({ getOrderbook: mockGetOrderbook }));

import { isCancelAllInFlight, sendCancelAllOnce } from "@/lib/cancelAllInFlight";
import { ORDER_READ_TIMEOUT_MS, registerOrderCache } from "@/lib/cancelAllPendingOrders";
import { clearPersistedAuthSession, writePersistedAuthSession } from "@/lib/homeEntry";
import { pendingCancelStore } from "@/lib/pendingOrderCancels";
import { clearPendingOrderOutcomes } from "@/lib/pendingOrderStore";
import { queryKeys } from "@/services/queryKeys";
import { useBrokerStore } from "@/stores/brokerStore";
import { useModeStore } from "@/stores/modeStore";
import { SESSION_EXPIRES_AT } from "@/test-utils/sessionExpiry";
import type { BrokerAccount } from "@/types/broker";

describe("cancel-all in-flight flag", () => {
  it("sends one request at a time and releases on success", async () => {
    let release!: (value: string) => void;
    const send = () => new Promise<string>((resolve) => { release = resolve; });
    const first = sendCancelAllOnce(send);

    expect(isCancelAllInFlight()).toBe(true);
    expect(sendCancelAllOnce(send)).toBeNull();
    release("done");
    await expect(first).resolves.toBe("done");
    expect(isCancelAllInFlight()).toBe(false);
  });

  it("releases when the request rejects", async () => {
    await expect(sendCancelAllOnce(() => Promise.reject(new Error("Gateway Timeout")))).rejects.toThrow("Gateway Timeout");
    expect(isCancelAllInFlight()).toBe(false);
  });

  it("releases when sending throws", async () => {
    await expect(sendCancelAllOnce(() => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(isCancelAllInFlight()).toBe(false);
  });
});

describe("cancel-all orders noted at send", () => {
  const SCOPE = "live:native:dhan:A1";
  const STORE_SCOPE = "live:dhan:A1";
  const open = (orderid: string) => ({ orderid, order_status: "open" });
  const done = (orderid: string) => ({ orderid, order_status: "complete" });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let client: QueryClient;
  let unregister: () => void;

  function account(account_id: string, status: BrokerAccount["status"] = "connected"): BrokerAccount {
    return {
      account_id, broker: "dhan", label: "Dhan", status, connected_at: null,
      error_message: null, is_primary: true, source: "native",
    };
  }

  function cache(accountId: string, orders: unknown[]) {
    client.setQueryData(queryKeys.orders.list(`live:native:dhan:${accountId}`), orders);
  }

  const stored = (scope = STORE_SCOPE) => pendingCancelStore.read(scope).map((record) => record.orderId);
  const success = () => Promise.resolve({ status: "success" });
  const queryKey = queryKeys.orders.list(SCOPE);

  beforeEach(() => {
    mockGetOrderbook.mockReset();
    mockGetOrderbook.mockRejectedValue(new Error("Orders unavailable"));
    clearPendingOrderOutcomes();
    writePersistedAuthSession({ token: "token", username: "operator", expiresAt: SESSION_EXPIRES_AT });
    useModeStore.setState({ mode: "live" });
    useBrokerStore.setState({ accounts: [account("A1")], activeAccountId: null });
    client = new QueryClient();
    unregister = registerOrderCache(client);
  });

  afterEach(() => {
    unregister();
    clearPendingOrderOutcomes();
    clearPersistedAuthSession();
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  describe("the send-time read", () => {
    it("starts for the account the request is sent for, with or without a cache, and holds up nothing", async () => {
      const send = vi.fn(success);
      mockGetOrderbook.mockImplementation(() => new Promise(() => undefined));

      void sendCancelAllOnce(send);

      expect(send).toHaveBeenCalledTimes(1);
      expect(mockGetOrderbook).toHaveBeenCalledTimes(1);
      expect(mockGetOrderbook.mock.calls[0][0].identity.scopeKey).toBe(SCOPE);
      await flush();
    });

    it("marks the open orders of a read that succeeds with no cache", async () => {
      mockGetOrderbook.mockResolvedValue([open("1"), done("2")]);

      await sendCancelAllOnce(() => Promise.resolve({ order_outcome: "cancel_requested" }));
      await flush();

      expect(stored()).toEqual(["1"]);
      expect(client.getQueryData(queryKeys.orders.list(SCOPE))).toBeUndefined();
    });

    it("marks an order that opened after the last cached read but before the send", async () => {
      cache("A1", [open("1")]);
      mockGetOrderbook.mockResolvedValue([open("1"), open("2")]);

      await sendCancelAllOnce(success);
      await flush();

      expect(stored()).toEqual(["1", "2"]);
    });

    it("does not mark an order that opened after the send", async () => {
      cache("A1", [open("1")]);
      mockGetOrderbook.mockResolvedValueOnce([open("1")]).mockResolvedValue([open("1"), open("3")]);
      const request = sendCancelAllOnce(() => new Promise((resolve) => setTimeout(() => resolve({ status: "success" }), 5)));
      await client.fetchQuery({ queryKey: queryKeys.orders.list(SCOPE), queryFn: () => mockGetOrderbook(), staleTime: 0 });

      await request;
      await flush();

      expect(stored()).toEqual(["1"]);
    });

    it("starts its own read while an Orders read is in flight, and leaves that read and the cache alone", async () => {
      let landInFlight!: (orders: unknown[]) => void;
      const inFlight = client.fetchQuery({
        queryKey: queryKeys.orders.list(SCOPE),
        queryFn: () => new Promise<unknown[]>((resolve) => { landInFlight = resolve; }),
      });
      mockGetOrderbook.mockResolvedValue([open("1"), open("2")]);

      await sendCancelAllOnce(success);
      await flush();

      expect(mockGetOrderbook).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual(["1", "2"]);
      expect(client.getQueryState(queryKeys.orders.list(SCOPE))?.fetchStatus).toBe("fetching");
      landInFlight([open("1")]);
      await inFlight;
      expect(client.getQueryData(queryKeys.orders.list(SCOPE))).toEqual([open("1")]);
      expect(stored()).toEqual(["1", "2"]);
    });

    it("falls back to the ids cached at send when its own read fails during an Orders read", async () => {
      cache("A1", [open("1")]);
      void client.fetchQuery({ queryKey: queryKeys.orders.list(SCOPE), staleTime: 0, queryFn: () => new Promise(() => undefined) });

      await sendCancelAllOnce(success);
      await flush();

      expect(stored()).toEqual(["1"]);
    });

    it("falls back to the cached ids when the read fails", async () => {
      cache("A1", [open("1"), done("2")]);

      await sendCancelAllOnce(success);
      await flush();

      expect(stored()).toEqual(["1"]);
    });

    it("falls back to the cached ids when the read times out, and stops waiting for it", async () => {
      vi.useFakeTimers();
      try {
        cache("A1", [open("1")]);
        let signal: AbortSignal | undefined;
        mockGetOrderbook.mockImplementation((_context, readSignal: AbortSignal) => {
          signal = readSignal;
          return new Promise(() => undefined);
        });

        await sendCancelAllOnce(success);
        expect(stored()).toEqual([]);
        await vi.advanceTimersByTimeAsync(ORDER_READ_TIMEOUT_MS + 1);

        expect(stored()).toEqual(["1"]);
        expect(signal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("aborts only its own call on timeout and leaves an Orders read in flight alone", async () => {
      vi.useFakeTimers();
      try {
        cache("A1", [open("1")]);
        let landInFlight!: (orders: unknown[]) => void;
        let inFlightSignal: AbortSignal | undefined;
        const inFlight = client.fetchQuery({
          queryKey: queryKeys.orders.list(SCOPE),
          staleTime: 0,
          queryFn: ({ signal }) => new Promise<unknown[]>((resolve) => { inFlightSignal = signal; landInFlight = resolve; }),
        });
        let sendSignal: AbortSignal | undefined;
        mockGetOrderbook.mockImplementation((_context, readSignal: AbortSignal) => {
          sendSignal = readSignal;
          return new Promise(() => undefined);
        });

        await sendCancelAllOnce(success);
        await vi.advanceTimersByTimeAsync(ORDER_READ_TIMEOUT_MS + 1);

        expect(sendSignal?.aborted).toBe(true);
        expect(inFlightSignal?.aborted).toBe(false);
        expect(client.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
        landInFlight([open("1"), open("2")]);
        await inFlight;
        expect(client.getQueryData(queryKey)).toEqual([open("1"), open("2")]);
        expect(stored()).toEqual(["1"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("marks nothing when the read fails and there is no cache", async () => {
      await sendCancelAllOnce(success);
      await flush();

      expect(stored()).toEqual([]);
    });

    it("marks nothing when the read times out and there is no cache", async () => {
      vi.useFakeTimers();
      try {
        mockGetOrderbook.mockImplementation(() => new Promise(() => undefined));

        await sendCancelAllOnce(success);
        await vi.advanceTimersByTimeAsync(ORDER_READ_TIMEOUT_MS + 1);

        expect(stored()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("marks once the read lands after the reply, and sends one cancel-all", async () => {
      cache("A1", [open("1")]);
      let land!: (orders: unknown[]) => void;
      mockGetOrderbook.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
      const send = vi.fn(success);

      await sendCancelAllOnce(send);
      await flush();
      expect(stored()).toEqual([]);
      land([open("1"), open("2")]);
      await flush();

      expect(stored()).toEqual(["1", "2"]);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("does not read when the account cannot read orders", async () => {
      useBrokerStore.setState({ accounts: [account("A1", "disconnected")] });
      cache("A1", [open("1")]);

      await sendCancelAllOnce(success);
      await flush();

      expect(mockGetOrderbook).not.toHaveBeenCalled();
      expect(stored()).toEqual(["1"]);
    });
  });

  it("records when the list was read, so only a newer read settles the mark", async () => {
    mockGetOrderbook.mockResolvedValue([open("1")]);
    const before = Date.now();

    await sendCancelAllOnce(success);
    await flush();

    expect(pendingCancelStore.read(STORE_SCOPE)).toEqual([
      {
        orderId: "1",
        receivedAt: expect.any(Number),
        listUpdatedAt: expect.any(Number),
        sentAt: expect.any(Number),
      },
    ]);
    expect(pendingCancelStore.read(STORE_SCOPE)[0].listUpdatedAt).toBeGreaterThanOrEqual(before);
    expect(pendingCancelStore.read(STORE_SCOPE)[0].sentAt).toBeGreaterThanOrEqual(before);
  });

  it("records the cached read's time when it falls back to the cache", async () => {
    cache("A1", [open("1")]);
    const cachedAt = client.getQueryState(queryKeys.orders.list(SCOPE))?.dataUpdatedAt;

    await sendCancelAllOnce(success);
    await flush();

    expect(pendingCancelStore.read(STORE_SCOPE)[0].listUpdatedAt).toBe(cachedAt);
  });

  it("marks them when the reply is lost", async () => {
    mockGetOrderbook.mockResolvedValue([open("1")]);

    await expect(sendCancelAllOnce(() => Promise.reject(new Error("Request timed out")))).rejects.toThrow();
    await flush();

    expect(stored()).toEqual(["1"]);
  });

  it.each([
    ["a confirmed cancel", () => Promise.resolve({ order_outcome: "cancelled" })],
    ["a refusal", () => Promise.reject(Object.assign(new Error("Not cancelled."), { status: 422, body: { message: "Not cancelled." } }))],
  ])("writes nothing after %s", async (_name, send) => {
    cache("A1", [open("1")]);
    mockGetOrderbook.mockResolvedValue([open("1")]);

    await Promise.resolve(sendCancelAllOnce(send)).catch(() => undefined);
    await flush();

    expect(stored()).toEqual([]);
  });

  it("marks the account the request was sent for after the account changes", async () => {
    mockGetOrderbook.mockResolvedValue([open("1")]);
    cache("A2", [open("9")]);
    let release!: (value: unknown) => void;
    const request = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    useBrokerStore.setState({ accounts: [account("A1"), account("A2")], activeAccountId: "native:dhan:A2" });

    release({ status: "success" });
    await request;
    await flush();

    expect(stored()).toEqual(["1"]);
    expect(stored("live:dhan:A2")).toEqual([]);
  });

  it("marks nothing when no order cache is registered", async () => {
    cache("A1", [open("1")]);
    unregister();

    await sendCancelAllOnce(success);
    await flush();

    expect(mockGetOrderbook).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it("notes nothing for a request that was not sent", async () => {
    mockGetOrderbook.mockResolvedValue([open("1")]);
    let release!: (value: unknown) => void;
    const first = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    expect(sendCancelAllOnce(success)).toBeNull();

    release({ status: "success" });
    await first;
    await flush();

    expect(mockGetOrderbook).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual(["1"]);
  });
});
