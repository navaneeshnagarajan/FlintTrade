import { describe, expect, it } from "vitest";
import { reconnectCooldownSeconds, signInNotice } from "@/lib/brokerAccountRules";
import { FtApiError } from "@/services/ftApi.helpers";
import type { BrokerAccount } from "@/types/broker";

function account(signIn?: BrokerAccount["sign_in"]): BrokerAccount {
  return {
    account_id: "D1",
    broker: "dhan",
    label: "Dhan",
    status: "disconnected",
    connected_at: null,
    error_message: null,
    is_primary: false,
    source: "native",
    ...(signIn ? { sign_in: signIn } : {}),
  };
}

describe("signInNotice", () => {
  it("says the broker rejected the token and keeps Disconnect available", () => {
    expect(signInNotice(account("rejected"), "Dhan")).toEqual({
      status: "Sign-in rejected",
      line: "Dhan rejected the token. Connect again.",
      disconnectBlocked: null,
    });
  });

  it("asks for a retry and blocks Disconnect while the sign-in is unconfirmed", () => {
    expect(signInNotice(account("unconfirmed"), "Kotak Neo")).toEqual({
      status: "Sign-in unconfirmed",
      line: "No reply from Kotak Neo. Reconnect to retry.",
      disconnectBlocked: "Disconnect unavailable until sign-in is confirmed. Reconnect first.",
    });
  });

  it.each([
    ["a 429 with the server's retry_after", new FtApiError("account_reconnect_cooldown", 429, undefined, { error: "account_reconnect_cooldown", retry_after: 7 }), 7],
    ["a 429 for another reason", new FtApiError("busy", 429, undefined, { error: "busy" }), null],
    ["a cooldown body on another status", new FtApiError("x", 409, undefined, { error: "account_reconnect_cooldown", retry_after: 7 }), null],
    ["a zero retry_after", new FtApiError("x", 429, undefined, { error: "account_reconnect_cooldown", retry_after: 0 }), null],
    ["a plain error", new Error("account_reconnect_cooldown"), null],
  ])("reads the reconnect cooldown from %s", (_name, error, seconds) => {
    expect(reconnectCooldownSeconds(error)).toBe(seconds);
  });

  it("adds nothing to an account with no sign-in problem", () => {
    expect(signInNotice(account(), "Dhan")).toBeNull();
  });
});
