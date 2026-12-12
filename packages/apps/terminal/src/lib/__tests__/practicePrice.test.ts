import { describe, expect, it } from "vitest";
import { practiceRefusal } from "@/lib/orderRules";
import {
  RAW_MISSING_LTP_MESSAGE,
  practicePriceUnavailable,
  visiblePracticeFill,
  visiblePracticeRefusal,
} from "../practicePrice";

describe("practicePrice", () => {
  it("refuses a missing price in the core sentence", () => {
    expect(practicePriceUnavailable("SBIN")).toBe(practiceRefusal("practice_price_unavailable", "SBIN"));
  });

  it("does not show the raw missing-LTP sentence", () => {
    expect(visiblePracticeRefusal(RAW_MISSING_LTP_MESSAGE, "sbin")).toBe(
      practiceRefusal("practice_price_unavailable", "SBIN"),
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
