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

import { FtApiError } from "@/services/ftApi.helpers";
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
export function signInNotice(account: BrokerAccount, brokerName: string): SignInNotice | null {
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
      line: `No reply from ${brokerName}. Reconnect to retry.`,
      disconnectBlocked: "Disconnect unavailable until sign-in is confirmed. Reconnect first.",
    };
  }
  return null;
}

/** Seconds the server asks the operator to wait before another Reconnect, or null for any other error. */
export function reconnectCooldownSeconds(error: unknown): number | null {
  if (!(error instanceof FtApiError) || error.status !== 429) return null;
  const body = error.body as { error?: unknown; retry_after?: unknown } | null;
  const seconds = body?.retry_after;
  if (body?.error !== "account_reconnect_cooldown" || typeof seconds !== "number") return null;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}
