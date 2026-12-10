import { describe, expect, it } from "vitest";
import { ltpMarker, normalisePosition } from "../positionBook";

const base = { symbol: "SBIN", exchange: "NSE", product: "MIS", quantity: 1, averagePrice: 100, ltp: 100 };

describe("position LTP source", () => {
  it("shows no stored-close tag for a row that arrives marked last_close", () => {
    const row = normalisePosition({
      ...base,
      ltpBasis: "last_close",
      priceSource: "last_close",
      priceAgeS: 7_200,
    });

    expect(row).not.toHaveProperty("ltpBasis");
    expect(row).not.toHaveProperty("priceSource");
    expect(row).not.toHaveProperty("priceAgeS");
    expect(ltpMarker(row)).toBeNull();
  });

  it("keeps the fill price tag", () => {
    const row = normalisePosition({ ...base, ltpBasis: "fill_price" });

    expect(ltpMarker(row)).toEqual({ label: "Fill price", title: "Source: fill price" });
  });
});
