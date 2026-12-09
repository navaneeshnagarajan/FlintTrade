import { describe, expect, it } from "vitest";
import { signInNotice } from "@/lib/brokerAccountRules";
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

  it("asks for a fresh sign-in when the broker cannot be reconnected", () => {
    expect(signInNotice(account("unconfirmed"), "Upstox", false)).toEqual({
      status: "Sign-in unconfirmed",
      line: "No reply from Upstox. Connect again.",
      disconnectBlocked: "Disconnect unavailable until sign-in is confirmed. Connect again first.",
    });
  });

  it("adds nothing to an account with no sign-in problem", () => {
    expect(signInNotice(account(), "Dhan")).toBeNull();
  });
});
