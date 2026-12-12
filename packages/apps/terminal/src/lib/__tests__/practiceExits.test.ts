import { describe, expect, it } from "vitest";
import {
  describeExit,
  exitMarks,
  firedExitMessage,
  legExitFor,
  parseExitLevels,
  positionExitFor,
} from "@/lib/practiceExits";
import type { PracticeExit } from "@/services/practiceExits";

function exit(overrides: Partial<PracticeExit> = {}): PracticeExit {
  return {
    exit_id: "E1",
    scope: "leg",
    legs: [{ symbol: "INFY", exchange: "NSE", product: "MIS" }],
    stop: 95,
    target: null,
    trail: null,
    status: "ACTIVE",
    reason: null,
    trigger_value: null,
    exit_order_ids: [],
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

describe("parseExitLevels", () => {
  it("reads empty fields as not set", () => {
    expect(parseExitLevels({ stop: "95", target: "", trail: " 2.5 " })).toEqual({ stop: 95, target: null, trail: 2.5 });
  });

  it("needs at least one level", () => {
    expect(parseExitLevels({ stop: "", target: "", trail: "" })).toBe("Set a stop loss, a target or a trailing stop.");
  });

  it.each(["0", "-1", "abc", "Infinity"])("refuses %s in a sentence", (value) => {
    expect(parseExitLevels({ stop: value, target: "", trail: "" })).toBe("Stop loss must be a number above 0.");
  });
});

describe("describeExit", () => {
  it("names leg levels as prices with the live trailing stop", () => {
    expect(describeExit(exit({ target: 120, trail: 5, effective_stop: 103 }))).toBe(
      "SL 95.00 · Target 120.00 · Trail 5.00 (stop now 103.00)",
    );
  });

  it("names position levels in rupees", () => {
    expect(describeExit(exit({ scope: "position", stop: 2000, target: 5000, trail: null }))).toBe(
      "Max loss ₹2,000 · Target ₹5,000",
    );
  });
});

describe("finding exits", () => {
  it("matches a leg case-insensitively and only while active", () => {
    const leg = { symbol: "infy", exchange: "nse", product: "mis" };
    expect(legExitFor([exit()], leg)?.exit_id).toBe("E1");
    expect(legExitFor([exit({ status: "TRIGGERED" })], leg)).toBeUndefined();
  });

  it("matches a position exit on the same legs in any order", () => {
    const legs = [
      { symbol: "TCS", exchange: "NSE", product: "MIS" },
      { symbol: "INFY", exchange: "NSE", product: "MIS" },
    ];
    const found = positionExitFor([exit({ scope: "position", legs: [...legs].reverse() })], legs);
    expect(found?.exit_id).toBe("E1");
  });
});

describe("exitMarks", () => {
  it("reports live prices only for watched instruments", () => {
    const marks = exitMarks([exit()], [
      { symbol: "INFY", exchange: "NSE", ltp: 101 },
      { symbol: "TCS", exchange: "NSE", ltp: 200 },
      { symbol: "INFY", exchange: "BSE", ltp: 0 },
    ]);
    expect(marks).toEqual({ "NSE:INFY": 101 });
  });
});

describe("firedExitMessage", () => {
  it("says which level closed the position", () => {
    expect(firedExitMessage(exit({ status: "TRIGGERED", reason: "trail" }))).toBe(
      "Practice · INFY closed on its trailing stop.",
    );
  });
});
