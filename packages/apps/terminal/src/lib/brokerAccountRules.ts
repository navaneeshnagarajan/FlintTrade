/**
 * brokerAccountRules — the ONE primary-eligibility rule for broker accounts.
 *
 * `brokers.execution.default` (the live write target) may only be pointed at
 * an account that is connected, not already primary, and not read-only —
 * regardless of source (native / gateway / broker). A stale or read-only
 * row promoted to write default is the exact silent-retarget failure class
 * the "native write-target fail-closed" rule exists to prevent.
 *
 * Consumed by the Settings surface (`components/account/BrokerConnect`).
 */

import type { BrokerAccount } from "@/types/broker";

/** True when `account` may be promoted to the primary / live write default. */
export function canPromotePrimaryAccount(account: BrokerAccount): boolean {
  return account.status === "connected" && !account.is_primary && account.read_only !== true;
}

export interface SignInNotice {
  status: string;
  line: string;
  /** Why Disconnect is unavailable, or null when it works. */
  disconnectBlocked: string | null;
}

/** Operator copy for a rejected or unconfirmed sign-in; null when the account has neither. */
export function signInNotice(
  account: BrokerAccount,
  brokerName: string,
  canReconnect = true,
): SignInNotice | null {
  if (account.sign_in === "rejected") {
    return {
      status: "Sign-in rejected",
      line: `${brokerName} rejected the token. Connect again.`,
      disconnectBlocked: null,
    };
  }
  if (account.sign_in === "unconfirmed") {
    return {
      status: "Sign-in unconfirmed",
      line: canReconnect
        ? `No reply from ${brokerName}. Reconnect to retry.`
        : `No reply from ${brokerName}. Connect again.`,
      disconnectBlocked: canReconnect
        ? "Disconnect unavailable until sign-in is confirmed. Reconnect first."
        : "Disconnect unavailable until sign-in is confirmed. Connect again first.",
    };
  }
  return null;
}
