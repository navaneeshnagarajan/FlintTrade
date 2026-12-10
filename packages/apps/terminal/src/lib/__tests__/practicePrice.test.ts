import { describe, expect, it } from "vitest";
import {
  RAW_MISSING_LTP_MESSAGE,
  practiceNoLivePrice,
  practicePriceUnavailable,
  visiblePracticeFill,
  visiblePracticeRefusal,
} from "../practicePrice";

describe("practicePrice", () => {
  it("refuses a missing price in the locked sentence", () => {
    expect(practicePriceUnavailable("SBIN")).toBe(
      "No live price for SBIN. Market orders need a live price from a connected broker.",
    );
  });

  it("does not show the raw missing-LTP sentence", () => {
    expect(visiblePracticeRefusal(RAW_MISSING_LTP_MESSAGE, "sbin")).toBe(
      "No live price for SBIN. Market orders need a live price from a connected broker.",
    );
    expect(visiblePracticeRefusal("Insufficient capital", "SBIN")).toBe("Insufficient capital");
  });

  it("shows the server fill sentence and nothing derived from a stored close", () => {
    expect(visiblePracticeFill({
      message: " Practice order filled: BUY 1 SBIN @ 812.40 ",
      price: 812.4,
      price_source: "last_close",
      price_age_s: 2 * 86_400,
    } as { message: string })).toBe("Practice order filled: BUY 1 SBIN @ 812.40");
    expect(visiblePracticeFill({})).toBe("");
  });
});

describe("Practice no-live-price copy", () => {
  it("reads the no-live-price refusal from the core order rules table", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const core = JSON.parse(
      readFileSync(resolve(process.cwd(), "../../core/core/src/flinttrade_core/data/order_rules.json"), "utf8"),
    ) as { messages: { practice_no_live_price: string; practice_price_unavailable: string } };
    expect(core.messages.practice_no_live_price).toBe("No live price for {symbol}. Connect a broker.");
    expect(practiceNoLivePrice("nifty")).toBe("No live price for NIFTY. Connect a broker.");
    expect(practiceNoLivePrice("nifty")).toBe(
      core.messages.practice_no_live_price.replace("{symbol}", "NIFTY"),
    );
    expect(practicePriceUnavailable("NIFTY")).toBe(
      core.messages.practice_price_unavailable.replace("{symbol}", "NIFTY"),
    );
  });
});
