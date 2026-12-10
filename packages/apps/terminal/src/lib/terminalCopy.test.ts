import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import table from "@flinttrade/terminal-copy";
import { terminalCopy, type TerminalCopyKey } from "./terminalCopy";

const GUIDE = resolve(process.cwd(), "../../../docs/USER_GUIDE.md");

describe("terminal copy table", () => {
  it("pins the shared sentences", () => {
    expect(table.messages).toEqual({
      sign_in_rejected_status: "Sign-in rejected",
      sign_in_rejected_line: "{broker} rejected the token. Connect again.",
      sign_in_unconfirmed_status: "Sign-in unconfirmed",
      sign_in_unconfirmed_line: "No reply from {broker}. Reconnect to retry.",
      sign_in_disconnect_blocked: "Disconnect unavailable until sign-in is confirmed. Reconnect first.",
      reconnect_retry_in: "Not sent. Retry in {n}s.",
      broker_detail_connected: "Connected",
      broker_detail_needs_fresh_login: "Needs fresh login",
      broker_detail_retry_later: "Retry later",
      broker_detail_no_live_session: "No live session",
      broker_detail_primary: "Primary",
      broker_detail_read_only: "Read-only",
      chart_stock_orders_off: "Chart order entry is off. Use the order ticket.",
      chart_one_click_unavailable_example: "One-click is unavailable in Example.",
      chart_no_bid_ask: "No bid or ask.",
      chart_combined_premium_unavailable: "Combined premium is not available yet.",
      chart_market_profile_unavailable: "Market profile is not available yet.",
      chart_shortcuts: "Shortcuts",
      chart_add_order_at_price: "Add order at price",
      chart_studies_active: "Studies, {n} active",
      chart_value_missing: "{field}, no value",
    });
  });

  it("fills every placeholder it is given", () => {
    expect(terminalCopy("reconnect_retry_in", { n: 12 })).toBe("Not sent. Retry in 12s.");
    expect(terminalCopy("sign_in_rejected_line", { broker: "Dhan" })).toBe("Dhan rejected the token. Connect again.");
    expect(terminalCopy("chart_value_missing", { field: "Bid" })).toBe("Bid, no value");
  });

  it("leaves no placeholder unfilled for a key that takes none", () => {
    const keys = Object.keys(table.messages) as TerminalCopyKey[];
    for (const key of keys) {
      if (!table.messages[key].includes("{")) expect(terminalCopy(key)).toBe(table.messages[key]);
    }
  });

  it("quotes the One-click sentence in the user guide word for word", () => {
    expect(readFileSync(GUIDE, "utf8")).toContain(terminalCopy("chart_one_click_unavailable_example"));
  });
});
