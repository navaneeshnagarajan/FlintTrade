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

describe("cancel-all orders noted from the order cache", () => {
  const SCOPE = "live:dhan:A1";
  const open = (orderid: string) => ({ orderid, order_status: "open" });
  let client: QueryClient;
  let unregister: () => void;

  beforeEach(() => {
    mockGetOrderbook.mockReset();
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

  function account(account_id: string): BrokerAccount {
    return {
      account_id, broker: "dhan", label: "Dhan", status: "connected", connected_at: null,
      error_message: null, is_primary: true, source: "native",
    };
  }

  function cache(accountId: string, orders: unknown[]) {
    client.setQueryData(queryKeys.orders.list(`live:native:dhan:${accountId}`), orders);
  }

  const stored = (scope = SCOPE) => pendingCancelStore.read(scope).map((record) => record.orderId);

  it("marks the orders that were open when the request was sent, not ones that appeared after", async () => {
    cache("A1", [open("1"), open("2"), { orderid: "3", order_status: "complete" }]);
    let release!: (value: unknown) => void;
    const request = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    cache("A1", [open("1"), open("2"), open("4")]);

    release({ order_outcome: "cancel_requested" });
    await request;

    expect(stored()).toEqual(["1", "2"]);
  });

  it("records the list's read time, so only a newer read settles the mark", async () => {
    cache("A1", [open("1")]);
    const readAt = client.getQueryState(queryKeys.orders.list("live:native:dhan:A1"))?.dataUpdatedAt;

    await sendCancelAllOnce(() => Promise.resolve({ status: "success" }));

    expect(pendingCancelStore.read(SCOPE)).toEqual([
      { orderId: "1", receivedAt: expect.any(Number), listUpdatedAt: readAt },
    ]);
  });

  it("marks them when the reply is lost", async () => {
    cache("A1", [open("1")]);

    await expect(sendCancelAllOnce(() => Promise.reject(new Error("Request timed out")))).rejects.toThrow();

    expect(stored()).toEqual(["1"]);
  });

  it.each([
    ["a confirmed cancel", () => Promise.resolve({ order_outcome: "cancelled" })],
    ["a refusal", () => Promise.reject(Object.assign(new Error("Not cancelled."), { status: 422, body: { message: "Not cancelled." } }))],
  ])("marks nothing after %s", async (_name, send) => {
    cache("A1", [open("1")]);

    await Promise.resolve(sendCancelAllOnce(send)).catch(() => undefined);

    expect(stored()).toEqual([]);
  });

  it("marks the account the request was sent for after the account changes", async () => {
    cache("A1", [open("1")]);
    cache("A2", [open("1")]);
    let release!: (value: unknown) => void;
    const request = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    useBrokerStore.setState({ accounts: [account("A1"), account("A2")], activeAccountId: "native:dhan:A2" });

    release({ status: "success" });
    await request;

    expect(stored()).toEqual(["1"]);
    expect(stored("live:dhan:A2")).toEqual([]);
  });

  describe("with no cached order read", () => {
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it("reads the account's order book at send and marks its open orders after the reply", async () => {
      mockGetOrderbook.mockResolvedValue([open("1"), { orderid: "2", order_status: "complete" }]);

      await sendCancelAllOnce(() => Promise.resolve({ order_outcome: "cancel_requested" }));
      await flush();

      expect(mockGetOrderbook).toHaveBeenCalledTimes(1);
      expect(mockGetOrderbook.mock.calls[0][0].identity.scopeKey).toBe("live:native:dhan:A1");
      expect(stored()).toEqual(["1"]);
      expect(client.getQueryData(queryKeys.orders.list("live:native:dhan:A1"))).toHaveLength(2);
    });

    it("uses the send-time list, not a later one", async () => {
      mockGetOrderbook.mockResolvedValueOnce([open("1")]).mockResolvedValue([open("1"), open("2")]);
      const request = sendCancelAllOnce(() => new Promise((resolve) => setTimeout(() => resolve({ status: "success" }), 5)));
      await flush();
      await client.fetchQuery({ queryKey: queryKeys.orders.list("live:native:dhan:A1"), queryFn: () => mockGetOrderbook(), staleTime: 0 });

      await request;
      await flush();

      expect(stored()).toEqual(["1"]);
    });

    it("sends the cancel-all at once and marks when the read lands after the reply", async () => {
      let land!: (orders: unknown[]) => void;
      mockGetOrderbook.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
      const send = vi.fn(() => Promise.resolve({ status: "success" }));

      await sendCancelAllOnce(send);
      expect(send).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual([]);
      land([open("1")]);
      await flush();

      expect(stored()).toEqual(["1"]);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("marks nothing when the read fails", async () => {
      mockGetOrderbook.mockRejectedValue(new Error("Orders unavailable"));

      await sendCancelAllOnce(() => Promise.resolve({ status: "success" }));
      await flush();

      expect(stored()).toEqual([]);
    });

    it("marks nothing when the read times out, and stops waiting for it", async () => {
      vi.useFakeTimers();
      try {
        let signal: AbortSignal | undefined;
        mockGetOrderbook.mockImplementation((_context, readSignal: AbortSignal) => {
          signal = readSignal;
          return new Promise(() => undefined);
        });

        await sendCancelAllOnce(() => Promise.resolve({ status: "success" }));
        await vi.advanceTimersByTimeAsync(ORDER_READ_TIMEOUT_MS + 1);

        expect(stored()).toEqual([]);
        expect(signal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("marks nothing for a refused cancel-all", async () => {
      mockGetOrderbook.mockResolvedValue([open("1")]);

      await Promise.resolve(sendCancelAllOnce(() => Promise.reject(Object.assign(new Error("Not cancelled."), {
        status: 422,
        body: { message: "Not cancelled." },
      })))).catch(() => undefined);
      await flush();

      expect(stored()).toEqual([]);
    });

    it("does not read when the account cannot read orders", async () => {
      useBrokerStore.setState({ accounts: [{ ...account("A1"), status: "disconnected" }] });

      await sendCancelAllOnce(() => Promise.resolve({ status: "success" }));
      await flush();

      expect(mockGetOrderbook).not.toHaveBeenCalled();
      expect(stored()).toEqual([]);
    });
  });

  it("marks nothing when no order cache is registered", async () => {
    cache("A1", [open("1")]);
    unregister();

    await sendCancelAllOnce(() => Promise.resolve({ status: "success" }));

    expect(stored()).toEqual([]);
  });

  it("notes nothing for a request that was not sent", async () => {
    cache("A1", [open("1")]);
    let release!: (value: unknown) => void;
    const first = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    expect(sendCancelAllOnce(() => Promise.resolve({ status: "success" }))).toBeNull();

    release({ status: "success" });
    await first;

    expect(stored()).toEqual(["1"]);
  });
});
