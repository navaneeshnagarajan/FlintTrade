import { describe, expect, it } from "vitest";
import { isCancelAllInFlight, sendCancelAllOnce } from "@/lib/cancelAllInFlight";
import { registerOnScreenOrders } from "@/lib/cancelAllPendingOrders";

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

describe("cancel-all orders noted for Orders", () => {
  function widget(scope = "live:dhan:A1") {
    const state = { scope, ids: ["1", "2"], marked: [] as string[] };
    const off = registerOnScreenOrders({
      scope: () => state.scope,
      openOrderIds: () => state.ids,
      markPendingCancel: (id) => state.marked.push(id),
    });
    return { state, off };
  }

  it("marks the orders that were open when the request was sent, not ones that appeared after", async () => {
    const { state, off } = widget();
    let release!: (value: unknown) => void;
    const request = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    state.ids = ["1", "2", "3"];

    release({ order_outcome: "cancel_requested" });
    await request;

    expect(state.marked).toEqual(["1", "2"]);
    off();
  });

  it("marks them when the reply is lost", async () => {
    const { state, off } = widget();

    await expect(sendCancelAllOnce(() => Promise.reject(new Error("Request timed out")))).rejects.toThrow();

    expect(state.marked).toEqual(["1", "2"]);
    off();
  });

  it.each([
    ["a confirmed cancel", () => Promise.resolve({ order_outcome: "cancelled" })],
    ["a refusal", () => Promise.reject(Object.assign(new Error("Not cancelled."), { status: 422, body: { message: "Not cancelled." } }))],
  ])("marks nothing after %s", async (_name, send) => {
    const { state, off } = widget();

    await Promise.resolve(sendCancelAllOnce(send)).catch(() => undefined);

    expect(state.marked).toEqual([]);
    off();
  });

  it("marks nothing for a widget that moved to another account or unmounted", async () => {
    const moved = widget();
    const gone = widget("live:dhan:A2");
    let release!: (value: unknown) => void;
    const request = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    moved.state.scope = "live:upstox:B2";
    gone.off();

    release({ status: "success" });
    await request;

    expect(moved.state.marked).toEqual([]);
    expect(gone.state.marked).toEqual([]);
    moved.off();
  });

  it("notes nothing for a request that was not sent", async () => {
    const { state, off } = widget();
    let release!: (value: unknown) => void;
    const first = sendCancelAllOnce(() => new Promise((resolve) => { release = resolve; }));
    expect(sendCancelAllOnce(() => Promise.resolve({ status: "success" }))).toBeNull();

    release({ status: "success" });
    await first;

    expect(state.marked).toEqual(["1", "2"]);
    off();
  });
});
