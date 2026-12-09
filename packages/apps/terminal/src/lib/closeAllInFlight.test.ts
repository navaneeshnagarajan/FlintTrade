import { describe, expect, it } from "vitest";
import { isCloseAllInFlight, onCloseAllSettled, sendCloseAllOnce } from "@/lib/closeAllInFlight";
import { isCancelAllInFlight, sendCancelAllOnce } from "@/lib/cancelAllInFlight";

describe("close-all in-flight flag", () => {
  it("sends one request at a time and releases on success", async () => {
    let release!: (value: string) => void;
    const send = () => new Promise<string>((resolve) => { release = resolve; });
    const first = sendCloseAllOnce(send);

    expect(isCloseAllInFlight()).toBe(true);
    expect(sendCloseAllOnce(send)).toBeNull();
    release("done");
    await expect(first).resolves.toBe("done");
    expect(isCloseAllInFlight()).toBe(false);
  });

  it("releases when the request rejects", async () => {
    await expect(sendCloseAllOnce(() => Promise.reject(new Error("Gateway Timeout")))).rejects.toThrow("Gateway Timeout");
    expect(isCloseAllInFlight()).toBe(false);
  });

  it("releases when sending throws", async () => {
    await expect(sendCloseAllOnce(() => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(isCloseAllInFlight()).toBe(false);
  });

  it("does not block or follow a cancel-all request", async () => {
    let release!: () => void;
    const cancel = sendCancelAllOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    expect(isCloseAllInFlight()).toBe(false);
    expect(sendCloseAllOnce(() => Promise.resolve())).not.toBeNull();
    release();
    await cancel;
    expect(isCancelAllInFlight()).toBe(false);
  });

  it("reports how each request settles, including a throw, before the flag releases", async () => {
    const seen: Array<{ ok: boolean; inFlight: boolean }> = [];
    const off = onCloseAllSettled((result) => seen.push({ ok: result.ok, inFlight: isCloseAllInFlight() }));

    await sendCloseAllOnce(() => Promise.resolve("done"));
    await expect(sendCloseAllOnce(() => Promise.reject(new Error("Gateway Timeout")))).rejects.toThrow("Gateway Timeout");
    await expect(sendCloseAllOnce(() => { throw new Error("offline"); })).rejects.toThrow("offline");
    off();
    await sendCloseAllOnce(() => Promise.resolve("later"));

    expect(seen).toEqual([
      { ok: true, inFlight: true },
      { ok: false, inFlight: true },
      { ok: false, inFlight: true },
    ]);
  });
});
