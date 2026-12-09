import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  DERIVATIVE_EXCHANGES,
  orderSymbolLabel,
  isDerivativeExchange,
  checkOrderEntryMode,
  checkLotSizeVerified,
  checkLotMultiple,
  resolveLotQuantity,
  checkFreezeQuantity,
  maxPlaceableQuantity,
  quantityAdmissionRefusal,
  quantityCapLabel,
  sliceOrderQuantities,
  NSE_INDEX_FREEZE_QUANTITY,
  resolveFreezeQuantity,
  quantityFreezeWarning,
  bseFreezeQuantity,
  checkOrderQuantityLimit,
  checkPriceForOrderType,
  orderQuantityLimit,
  parseWholeNumber,
  parsePriceValue,
  extractBrokerOrderId,
  isTerminalOrderStatus,
  isOpenOrderStatus,
  needsLargeOrderConfirmation,
  LARGE_ORDER_LOTS,
  EXAMPLE_ORDERS_REFUSAL,
  decisionModelMaxLotsReason,
  lotSizeNotConfirmedReason,
  strikeNotInChainReason,
} from "../orderGuards";

describe("derivative exchange classification", () => {
  it("covers every derivative segment the terminal can trade", () => {
    // The union of the per-widget copies this module replaced. BCD came from
    // Quick Trade only — dropping it would let a currency-derivative order be
    // sized in units instead of lots.
    for (const ex of ["NFO", "BFO", "MCX", "CDS", "BCD"]) {
      expect(isDerivativeExchange(ex)).toBe(true);
      expect(DERIVATIVE_EXCHANGES.has(ex)).toBe(true);
    }
  });

  it("treats cash segments as unconstrained", () => {
    expect(isDerivativeExchange("NSE")).toBe(false);
    expect(isDerivativeExchange("BSE")).toBe(false);
    expect(isDerivativeExchange("NSE_INDEX")).toBe(false);
  });
});

describe("checkOrderEntryMode", () => {
  it("refuses order entry in explore mode", () => {
    expect(checkOrderEntryMode("explore")).toBe("Connect a broker to place orders.");
  });

  it("allows practice and live", () => {
    expect(checkOrderEntryMode("practice")).toBeNull();
    expect(checkOrderEntryMode("live")).toBeNull();
  });
});

describe("checkLotSizeVerified", () => {
  it("fails closed on a derivative with an unverified lot size", () => {
    expect(
      checkLotSizeVerified("NFO", { lotSize: 75, verified: false }, "NIFTY25JUL22000CE"),
    ).toBe("Not placed. The lot size for NIFTY isn't verified.");
  });

  it("fails closed when the lot size is missing entirely", () => {
    expect(checkLotSizeVerified("NFO", { lotSize: null, verified: true }, "X")).toBe(
      "Not placed. The lot size for X isn't verified.",
    );
    expect(checkLotSizeVerified("NFO", { lotSize: 0, verified: true }, "X")).toBe(
      "Not placed. The lot size for X isn't verified.",
    );
  });

  it("passes a verified derivative lot size", () => {
    expect(checkLotSizeVerified("NFO", { lotSize: 75, verified: true }, "X")).toBeNull();
  });

  it("imposes no lot constraint on equities", () => {
    expect(checkLotSizeVerified("NSE", { lotSize: null, verified: false }, "RELIANCE")).toBeNull();
  });
});

describe("checkLotMultiple", () => {
  const verified = { lotSize: 75, verified: true };

  it("accepts exact multiples", () => {
    expect(checkLotMultiple("NFO", 75, verified, "X")).toBeNull();
    expect(checkLotMultiple("NFO", 150, verified, "X")).toBeNull();
  });

  it("rejects a non-multiple", () => {
    expect(checkLotMultiple("NFO", 100, verified, "X")).toBe(
      "Quantity must be a multiple of the lot size (75).",
    );
  });

  it("rejects a zero or negative quantity", () => {
    expect(checkLotMultiple("NFO", 0, verified, "X")).not.toBeNull();
    expect(checkLotMultiple("NFO", -75, verified, "X")).not.toBeNull();
  });

  it("reports the unverified lot size before the multiple check", () => {
    expect(checkLotMultiple("NFO", 100, { lotSize: 75, verified: false }, "X")).toBe(
      "Not placed. The lot size for X isn't verified.",
    );
  });

  it("leaves equity quantities alone", () => {
    expect(checkLotMultiple("NSE", 7, { lotSize: null, verified: false }, "X")).toBeNull();
  });
});

describe("resolveLotQuantity", () => {
  it("multiplies lots by a verified derivative lot size", () => {
    expect(resolveLotQuantity("NFO", 2, { lotSize: 75, verified: true })).toBe(150);
  });

  it("returns null for a derivative with an unverified lot size", () => {
    expect(resolveLotQuantity("NFO", 2, { lotSize: 75, verified: false })).toBeNull();
    expect(resolveLotQuantity("NFO", 2, { lotSize: null, verified: true })).toBeNull();
  });

  it("never silently falls back to a lot size of one on a derivative", () => {
    // The fallback would send 2 units where the operator asked for 2 lots.
    expect(resolveLotQuantity("MCX", 2, { lotSize: 0, verified: false })).toBeNull();
  });

  it("treats an equity lot count as the quantity", () => {
    expect(resolveLotQuantity("NSE", 5, { lotSize: null, verified: false })).toBe(5);
    expect(resolveLotQuantity("NSE", 5, { lotSize: 1, verified: true })).toBe(5);
  });
});

describe("checkPriceForOrderType", () => {
  it("refuses a zero-price LIMIT order", () => {
    expect(checkPriceForOrderType("LIMIT", 0)).toContain("price above zero");
  });

  it("refuses a missing or non-finite LIMIT price", () => {
    expect(checkPriceForOrderType("LIMIT", null)).not.toBeNull();
    expect(checkPriceForOrderType("LIMIT", Number.NaN)).not.toBeNull();
    expect(checkPriceForOrderType("LIMIT", undefined)).not.toBeNull();
  });

  it("accepts a real LIMIT price", () => {
    expect(checkPriceForOrderType("LIMIT", 145.5)).toBeNull();
  });

  it("requires both price and trigger for SL", () => {
    expect(checkPriceForOrderType("SL", 100, 0)).toContain("trigger price");
    expect(checkPriceForOrderType("SL", 0, 99)).toContain("price above zero");
    expect(checkPriceForOrderType("SL", 100, 99)).toBeNull();
  });

  it("requires only a trigger for SL-M", () => {
    expect(checkPriceForOrderType("SL-M", 0, 99)).toBeNull();
    expect(checkPriceForOrderType("SL-M", 0, 0)).toContain("trigger price");
  });

  it("imposes no price rule on MARKET orders", () => {
    expect(checkPriceForOrderType("MARKET", 0, 0)).toBeNull();
  });
});

describe("checkOrderQuantityLimit", () => {
  it("matches the L1 ceilings", () => {
    expect(orderQuantityLimit("NSE")).toBe(50_000);
    expect(orderQuantityLimit("nse")).toBe(50_000);
    expect(orderQuantityLimit("MCX")).toBe(1_000);
    expect(orderQuantityLimit("NFO")).toBe(5_000);
    expect(orderQuantityLimit("UNKNOWN")).toBe(50_000);
  });

  it("refuses a quantity above the exchange ceiling", () => {
    expect(checkOrderQuantityLimit("NSE", 9999999)).toBe(
      "Quantity 9999999 exceeds NSE limit of 50000",
    );
    expect(checkOrderQuantityLimit("MCX", 1001)).toBe(
      "Quantity 1001 exceeds MCX limit of 1000",
    );
  });

  it("accepts a quantity on the ceiling and leaves minimum checks alone", () => {
    expect(checkOrderQuantityLimit("NSE", 50_000)).toBeNull();
    expect(checkOrderQuantityLimit("NSE", 1)).toBeNull();
    expect(checkOrderQuantityLimit("NSE", 0)).toBeNull();
  });
});

describe("checkFreezeQuantity", () => {
  it("uses NSE/FAOP/77683 when the broker does not send a freeze quantity", () => {
    expect(checkFreezeQuantity("NIFTY 24500 CE", 1800)).toBeNull();
    expect(checkFreezeQuantity("NIFTY 24500 CE", 1820)).toBe(
      "Max 1,800 per order for NIFTY. Place smaller orders.",
    );
    expect(checkFreezeQuantity("NIFTYNXT50-OCT2026-FUT", 601)).toBe(
      "Max 600 per order for NIFTYNXT50. Place smaller orders.",
    );
    expect(checkFreezeQuantity("BANKNIFTY", 600)).toBeNull();
    expect(checkFreezeQuantity("BANKNIFTY", 601)).toBe(
      "Max 600 per order for BANKNIFTY. Place smaller orders.",
    );
    expect(checkFreezeQuantity("SBIN", 100)).toBeNull();
  });

  it("rounds the NIFTY maximum placeable quantity down to 1755 at lot 65", () => {
    expect(maxPlaceableQuantity("NIFTY", 65)).toBe(1755);
    expect(maxPlaceableQuantity("NIFTY-OCT2026-FUT", 65)).toBe(1755);
    expect(quantityCapLabel(65, 1755)).toBe("Lot 65 · Max 1,755 per order");
    expect(checkFreezeQuantity("NIFTY", 1755, null, 65)).toBeNull();
    expect(1755 % 65).toBe(0);
  });

  it("checks the lot-aligned cap before the lot multiple on both sides of the cap", () => {
    const overMax = "Max 1,755 per order for NIFTY. Place smaller orders.";
    expect(quantityAdmissionRefusal("NIFTY", 1801, 65)).toBe(overMax);
    expect(quantityAdmissionRefusal("NIFTY", 1800, 65)).toBe(overMax);
    expect(quantityAdmissionRefusal("NIFTY 24500 CE", 1800, 65)).toBe(
      "Max 1,755 per order for NIFTY. Place smaller orders.",
    );
    expect(quantityAdmissionRefusal("BANKNIFTY", 601, 30)).toBe(
      "Max 600 per order for BANKNIFTY. Place smaller orders.",
    );
    expect(quantityAdmissionRefusal("NIFTY", 100, 65)).toBe(
      "Quantity must be a multiple of the lot size (65).",
    );
    expect(quantityAdmissionRefusal("NIFTY", 1755, 65)).toBeNull();
  });

  it("slices each index at its NSE/FAOP/77683 freeze quantity", () => {
    const published: Readonly<Record<string, number>> = {
      NIFTY: 1800,
      BANKNIFTY: 600,
      FINNIFTY: 1200,
      MIDCPNIFTY: 2800,
      NIFTYNXT50: 600,
      NIFTYFPI: 8500,
    };
    expect(NSE_INDEX_FREEZE_QUANTITY).toEqual(published);
    const lot = 50;
    for (const [symbol, freeze] of Object.entries(published)) {
      expect(freeze % lot).toBe(0);
      expect(sliceOrderQuantities(symbol, freeze * 2 + lot, lot)).toEqual([
        freeze,
        freeze,
        lot,
      ]);
    }
    expect(sliceOrderQuantities("NIFTY", 1755 * 2 + 65, 65)).toEqual([1755, 1755, 65]);
    expect(sliceOrderQuantities("NIFTYNXT50-OCT2026-FUT", 1200, lot)).toEqual([600, 600]);
  });

  it.each([
    ["NIFTY", 1800],
    ["BANKNIFTY", 600],
    ["FINNIFTY", 1200],
    ["MIDCPNIFTY", 2800],
    ["NIFTYNXT50", 600],
    ["NIFTYFPI", 8500],
  ])("keeps %s at its freeze in one slice and splits one more", (symbol, freeze) => {
    expect(sliceOrderQuantities(symbol, freeze, 1)).toEqual([freeze]);
    expect(sliceOrderQuantities(symbol, freeze + 1, 1)).toEqual([freeze, 1]);
  });

  it("uses the broker freeze quantity ahead of the circular", () => {
    expect(checkFreezeQuantity("NIFTY", 130, 100)).toBe(
      "Max 100 per order for NIFTY. Place smaller orders.",
    );
    expect(quantityAdmissionRefusal("NIFTY", 130, 65, 100)).toBe(
      "Max 65 per order for NIFTY. Place smaller orders.",
    );
  });
});

describe("strict parsers", () => {
  it("parses grouped whole numbers", () => {
    expect(parseWholeNumber("1,000")).toBe(1000);
    expect(parseWholeNumber(" 25 ")).toBe(25);
  });

  it("rejects garbage instead of truncating it", () => {
    expect(parseWholeNumber("12abc")).toBeNull();
    expect(parseWholeNumber("")).toBeNull();
    expect(parseWholeNumber("-5")).toBeNull();
    expect(parseWholeNumber("0")).toBeNull();
  });

  it("parses prices and keeps an explicit zero", () => {
    expect(parsePriceValue("123.45")).toBe(123.45);
    expect(parsePriceValue("0")).toBe(0);
    expect(parsePriceValue("-1")).toBeNull();
    expect(parsePriceValue("abc")).toBeNull();
  });
});

describe("extractBrokerOrderId", () => {
  it("reads every broker alias", () => {
    expect(extractBrokerOrderId({ orderId: "A1" })).toBe("A1");
    expect(extractBrokerOrderId({ orderid: "B2" })).toBe("B2");
    expect(extractBrokerOrderId({ order_id: "C3" })).toBe("C3");
  });

  it("accepts a bare string and a numeric id", () => {
    expect(extractBrokerOrderId("D4")).toBe("D4");
    expect(extractBrokerOrderId({ orderId: 12345 })).toBe("12345");
  });

  it("fails closed rather than fabricating an id", () => {
    expect(extractBrokerOrderId(null)).toBeNull();
    expect(extractBrokerOrderId({})).toBeNull();
    expect(extractBrokerOrderId({ orderId: "" })).toBeNull();
    expect(extractBrokerOrderId("")).toBeNull();
    expect(extractBrokerOrderId({ orderId: {} })).toBeNull();
  });
});

describe("order status classification", () => {
  it("treats fills, rejections and cancellations as terminal", () => {
    for (const s of ["COMPLETE", "filled", "EXECUTED", "REJECTED", "cancelled", "canceled"]) {
      expect(isTerminalOrderStatus(s)).toBe(true);
      expect(isOpenOrderStatus(s)).toBe(false);
    }
  });

  it("keeps pending and partial states open", () => {
    for (const s of ["open pending", "trigger pending", "cancel pending", "PARTIALLY FILLED"]) {
      expect(isTerminalOrderStatus(s)).toBe(false);
      expect(isOpenOrderStatus(s)).toBe(true);
    }
  });
});

describe("needsLargeOrderConfirmation", () => {
  it("asks for confirmation at the threshold and above", () => {
    expect(needsLargeOrderConfirmation(LARGE_ORDER_LOTS)).toBe(true);
    expect(needsLargeOrderConfirmation(LARGE_ORDER_LOTS + 5)).toBe(true);
  });

  it("stays quiet below the threshold", () => {
    expect(needsLargeOrderConfirmation(1)).toBe(false);
    expect(needsLargeOrderConfirmation(LARGE_ORDER_LOTS - 1)).toBe(false);
  });
});

const bseWarning = (name: string, freeze: string) =>
  `Max per order for ${name} may be ${freeze} qty. Split if the broker rejects.`;

describe("BSE freeze values", () => {
  it.each([
    ["SENSEX25DEC85000CE", 1000],
    ["SENSEX 85000 PE", 1000],
    ["SENSEX25DECFUT", 500],
    ["BANKEX25DEC60000CE", 900],
    ["BANKEX25DECFUT", 600],
    ["SENSEX5025DEC30000CE", 1800],
    ["SENSEX5025DECFUT", 1800],
  ])("warns but never refuses %s above %i", (symbol, freeze) => {
    expect(resolveFreezeQuantity(symbol)).toBeNull();
    expect(bseFreezeQuantity(symbol)).toBe(freeze);
    expect(quantityAdmissionRefusal(symbol, freeze * 10)).toBeNull();
    expect(quantityAdmissionRefusal(symbol, freeze * 10, freeze)).toBeNull();
  });

  it.each([
    ["SENSEX25DEC85000CE", "SENSEX", 1000, "1,000"],
    ["SENSEX25DECFUT", "SENSEX", 500, "500"],
    ["BANKEX25DEC60000CE", "BANKEX", 900, "900"],
    ["BANKEX25DECFUT", "BANKEX", 600, "600"],
    ["SENSEX5025DEC30000CE", "SENSEX50", 1800, "1,800"],
    ["SENSEX5025DECFUT", "SENSEX50", 1800, "1,800"],
  ])("starts the %s warning one unit above %i", (symbol, name, freeze, shown) => {
    expect(quantityFreezeWarning(symbol, freeze)).toBeNull();
    expect(quantityFreezeWarning(symbol, freeze + 1)).toBe(bseWarning(name, shown));
  });

  it.each([
    ["SENSEX25DEC85000CE", "SENSEX", 1000, 20, "1,000"],
    ["SENSEX25DECFUT", "SENSEX", 500, 20, "500"],
    ["BANKEX25DEC60000CE", "BANKEX", 900, 30, "900"],
    ["BANKEX25DECFUT", "BANKEX", 600, 30, "600"],
    ["SENSEX5025DEC30000CE", "SENSEX50", 1800, 75, "1,800"],
    ["SENSEX5025DECFUT", "SENSEX50", 1800, 75, "1,800"],
  ])("holds %s at %i in whole lots of %i", (symbol, name, freeze, lot, shown) => {
    expect(freeze % lot).toBe(0);
    expect(quantityFreezeWarning(symbol, freeze)).toBeNull();
    expect(quantityFreezeWarning(symbol, freeze + lot)).toBe(bseWarning(name, shown));
    expect(quantityAdmissionRefusal(symbol, freeze + lot, lot)).toBeNull();
  });

  it.each([
    ["SENSEX5025DEC30000CE", 1800],
    ["SENSEX50 30000 PE", 1800],
    ["SENSEX5025DECFUT", 1800],
    ["SENSEX25DEC85000CE", 1000],
    ["SENSEX25DECFUT", 500],
  ])("reads %s against its own BSE entry", (symbol, freeze) => {
    expect(bseFreezeQuantity(symbol)).toBe(freeze);
  });

  it("compares the SENSEX value with units, not lots", () => {
    expect(quantityFreezeWarning("SENSEX25DEC85000CE", 50 * 20)).toBeNull();
    expect(quantityFreezeWarning("SENSEX25DEC85000CE", 51 * 20)).toBe(
      "Max per order for SENSEX may be 1,000 qty. Split if the broker rejects.",
    );
  });

  it("enforces a broker freeze quantity instead of warning", () => {
    expect(quantityFreezeWarning("SENSEX25DEC85000CE", 2000, 900)).toBeNull();
    expect(quantityAdmissionRefusal("SENSEX25DEC85000CE", 1000, 20, 900)).toBe(
      "Max 900 per order for SENSEX. Place smaller orders.",
    );
  });
});


describe("freeze refusal label", () => {
  it.each([
    ["NIFTY 24500 CE", "NIFTY"],
    ["NIFTY28MAR2422000CE", "NIFTY"],
    ["BANKNIFTY-OCT2026-FUT", "BANKNIFTY"],
    ["NIFTYNXT5026DECFUT", "NIFTYNXT50"],
    ["SENSEX26NOV2680000CE", "SENSEX"],
    ["RELIANCE26APRFUT", "RELIANCE"],
    ["", "this contract"],
  ])("names %s as %s", (symbol, label) => {
    expect(orderSymbolLabel(symbol)).toBe(label);
  });
});

describe("Example order refusal", () => {
  it("matches the sentence the order routes return", () => {
    const routes = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../core/core/src/flinttrade_core/order_routes.py"),
      "utf8",
    );
    expect(routes).toContain(`_EXAMPLE_ORDERS_REFUSAL = "${EXAMPLE_ORDERS_REFUSAL}"`);
  });
});

describe("disabled order reasons", () => {
  it("reads as the approved sentences", () => {
    expect(lotSizeNotConfirmedReason("NIFTY26DECFUT")).toBe("Lot size not confirmed for NIFTY26DECFUT. Refresh instruments.");
    expect(decisionModelMaxLotsReason(1)).toBe("Decision model allows max 1 lot. Reduce quantity.");
    expect(decisionModelMaxLotsReason(2)).toBe("Decision model allows max 2 lots. Reduce quantity.");
    expect(decisionModelMaxLotsReason(4)).toBe("Decision model allows max 4 lots. Reduce quantity.");
    expect(strikeNotInChainReason(22050)).toBe("Strike 22050 not in the chain. Pick a listed strike.");
  });
});
