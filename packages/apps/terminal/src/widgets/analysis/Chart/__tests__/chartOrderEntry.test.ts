import { describe, expect, it } from "vitest";
import { BRAND_PRACTICE_FILL_LINE as corePracticeFillLine } from "@flinttrade/design-system/brand";
import { stopLossLimitPrice } from "@/lib/orderRules";
import type { BrokerAccount } from "@/types/broker";
import {
  BRAND_PRACTICE_FILL_LINE,
  bestAsk,
  bestBid,
  chartLiveRefusal,
  chipQuote,
  exitCapRefusal,
  exitStage,
  freshnessBadge,
  indexChartReason,
  limitFromDepth,
  nudgedPrice,
  oneClickBlockReason,
  optionStopMarketRefusal,
  orderNeedsTickCapture,
  orderTypeAtPrice,
  railMode,
  studiesPlacement,
  ROLLBACK_STATUS_UNKNOWN,
  shiftRightLabels,
  snapToTick,
  stageGuards,
  stageMenuHeader,
  stageMenuItems,
  stagedChecks,
  stopLineLabel,
  tradableContract,
  workingDragRefusal,
} from "../chartOrderEntry";

const NIFTY_CE = {
  symbol: "NIFTY 25900 CE",
  exchange: "NFO",
  lotSize: 65,
  lotVerified: true,
};

describe("chart order entry", () => {
  it("keeps an index chart visible and disabled with the index sentence", () => {
    const entry = tradableContract({ symbol: "NIFTY", exchange: "NSE_INDEX", lotSize: null, lotVerified: false });
    expect(entry.enabled).toBe(false);
    expect(entry.reason).toBe(indexChartReason("NIFTY"));
    expect(entry.reason).toBe("NIFTY is an index. Chart a contract to trade.");
  });

  it("enables an NFO option only when the lot size is confirmed", () => {
    expect(tradableContract(NIFTY_CE).enabled).toBe(true);
    expect(tradableContract({ ...NIFTY_CE, lotVerified: false, lotSize: null }).reason)
      .toBe("Lot size not confirmed for NIFTY 25900 CE. Refresh instruments.");
  });

  it("stages a limit below LTP and a stop above it", () => {
    expect(orderTypeAtPrice("BUY", 130, 142.5)).toBe("LMT");
    expect(orderTypeAtPrice("SELL", 130, 142.5)).toBe("SL");
    expect(orderTypeAtPrice("BUY", 150, 142.5)).toBe("SL");
    expect(orderTypeAtPrice("SELL", 150, 142.5)).toBe("LMT");
  });

  it("snaps an index option to the 0.05 tick", () => {
    expect(snapToTick(137.53, 0.05)).toBe(137.55);
    expect(snapToTick(137.52, 0.05)).toBe(137.5);
  });

  it("names the stage menu from the side of LTP", () => {
    expect(stageMenuHeader(137.5, 1)).toBe("Stage at 137.50 · 1 lot");
    expect(stageMenuHeader(137.5, 2)).toBe("Stage at 137.50 · 2 lots");
    expect(stageMenuItems(130, 142.5, false).map((item) => item.label)).toEqual([
      "Buy LMT at 130.00",
      "Sell SL at 130.00",
    ]);
    expect(stageMenuItems(150, 142.5, true).map((item) => item.label)).toEqual([
      "Buy SL at 150.00",
      "Sell LMT at 150.00",
      "Price alert at 150.00",
    ]);
    expect(stageMenuItems(142.5, 142.5, false)).toEqual([]);
  });

  it("refuses 30 NIFTY lots whole, with Review disabled", () => {
    const guard = stageGuards({
      ...NIFTY_CE,
      side: "BUY",
      type: "LMT",
      lots: 30,
      price: 137.5,
      ltp: 142.5,
      mode: "practice",
      replay: false,
      statusUnknown: false,
      exit: false,
      openQty: 0,
      workingExitQty: 0,
    });
    expect(guard.refusal).toBe("Max 1,755 per order for NIFTY. Place smaller orders.");
    expect(guard.reviewEnabled).toBe(false);
    expect(guard.quantity).toBe(1950);
  });

  it("refuses a working buy limit dragged above LTP and names the sell mirror", () => {
    expect(workingDragRefusal("BUY", "LMT", 150, 142.5))
      .toBe("Limit buy above LTP fills at once. Use Buy SL.");
    expect(workingDragRefusal("SELL", "LMT", 130, 142.5))
      .toBe("Limit sell below LTP fills at once. Use Sell SL.");
    expect(workingDragRefusal("BUY", "LMT", 130, 142.5)).toBeNull();
  });

  it("refuses an exit that would pass the open quantity", () => {
    expect(exitCapRefusal(130, 65, 130))
      .toBe("Exit orders would exceed open qty 130. Cancel an exit first.");
    expect(exitCapRefusal(130, 0, 130)).toBeNull();
  });

  it("stages an exit one percent from LTP on the side that can rest", () => {
    expect(exitStage("long", "SL", 100, 0.05)).toMatchObject({ side: "SELL", type: "SL", price: 99 });
    expect(exitStage("long", "TGT", 100, 0.05)).toMatchObject({ side: "SELL", type: "LMT", price: 101 });
    expect(exitStage("short", "SL", 100, 0.05)).toMatchObject({ side: "BUY", type: "SL", price: 101 });
  });

  it("blocks One-click with the mode, stale, and replay sentences", () => {
    expect(oneClickBlockReason({ mode: "explore", accounts: [], activeAccountId: null, staleSeconds: null, replay: false, combined: false }))
      .toBe("One-click is unavailable for Example");
    expect(oneClickBlockReason({ mode: "unavailable", accounts: [], activeAccountId: null, staleSeconds: null, replay: false, combined: false }))
      .toBe("One-click is unavailable because the session mode couldn't be confirmed. Sign in again or reload.");
    expect(oneClickBlockReason({
      mode: "live",
      accounts: [nativeAccount("dhan", "dhan-1", true)],
      activeAccountId: "native:dhan:dhan-1",
      staleSeconds: null,
      replay: false,
      combined: false,
    })).toBe("Not placed. Live orders can't be sent to Dhan. Use Practice.");
    expect(oneClickBlockReason({
      mode: "live",
      accounts: [],
      activeAccountId: null,
      staleSeconds: null,
      replay: false,
      combined: false,
    })).toBe("Not placed. No execution account set.");
    expect(oneClickBlockReason({ mode: "practice", accounts: [], activeAccountId: null, staleSeconds: 8, replay: false, combined: false }))
      .toBeNull();
    expect(oneClickBlockReason({ mode: "practice", accounts: [], activeAccountId: null, staleSeconds: 11, replay: false, combined: false }))
      .toBe("One-click off. Price data is 11s old.");
    expect(oneClickBlockReason({ mode: "practice", accounts: [], activeAccountId: null, staleSeconds: null, replay: true, combined: false }))
      .toBe("Replay is on. Orders are off until replay ends.");
    expect(oneClickBlockReason({ mode: "practice", accounts: [], activeAccountId: null, staleSeconds: null, replay: false, combined: true }))
      .toBe("One-click is off for combined charts. Review each basket.");
    expect(oneClickBlockReason({ mode: "practice", accounts: [], activeAccountId: null, staleSeconds: null, replay: false, combined: false }))
      .toBeNull();
  });

  it("keeps Review available on stale data and refuses Live before a request", () => {
    const stale = stageGuards({
      ...NIFTY_CE,
      side: "BUY",
      type: "LMT",
      lots: 1,
      price: 137.5,
      ltp: 142.5,
      mode: "practice",
      replay: false,
      statusUnknown: false,
      exit: false,
      openQty: 0,
      workingExitQty: 0,
      staleSeconds: 8,
    });
    expect(stale.reviewEnabled).toBe(true);
    expect(stale.refusal).toBeNull();

    const live = stageGuards({
      ...staleInput(),
      mode: "live",
      accounts: [nativeAccount("dhan", "dhan-1", true)],
      activeAccountId: "native:dhan:dhan-1",
    });
    expect(live.reviewEnabled).toBe(false);
    expect(live.canStage).toBe(true);
    expect(live.refusal).toBe("Not placed. Live orders can't be sent to Dhan. Use Practice.");
  });

  it("locks staging while the order status is unknown", () => {
    const locked = stageGuards({ ...staleInput(), statusUnknown: true });
    expect(locked.canStage).toBe(false);
    expect(locked.refusal).toBe("Order status unknown. Check Orders before trying again.");
  });

  it("reads the chip price from depth and falls back to a limit at LTP", () => {
    expect(chipQuote("SELL", 120.5, 121, 142.5)).toEqual({
      label: "SELL 120.50",
      price: 120.5,
      tooltip: null,
    });
    expect(chipQuote("BUY", null, null, 142.5)).toEqual({
      label: "BUY",
      price: 142.5,
      tooltip: "No depth. Limit set at LTP 142.50.",
    });
  });

  it("moves a focused line by one tick, ten ticks, and one percent of LTP", () => {
    expect(nudgedPrice(137.5, "up", 142.5, 0.05)).toBe(137.55);
    expect(nudgedPrice(137.5, "down-10", 142.5, 0.05)).toBe(137);
    expect(nudgedPrice(137.5, "page-up", 100, 0.05)).toBe(138.5);
  });

  it("shifts a later right-hand label clear of the one above it", () => {
    const shifts = shiftRightLabels([
      { id: "a", y: 100, width: 180 },
      { id: "b", y: 120, width: 180 },
      { id: "c", y: 200, width: 180 },
    ]);
    expect(shifts.a).toBe(0);
    expect(shifts.b).toBe(188);
    expect(shifts.c).toBe(0);
  });

  it("builds the staged checks from the guards", () => {
    expect(stagedChecks({
      lotSize: 65,
      lotVerified: true,
      symbol: "NIFTY 25900 CE",
      quantity: 65,
      price: 137.5,
    })).toEqual([
      "Lot size 65 · Confirmed",
      "Max per order · 1,755",
      "Order value · 8,937.50",
      "Decision model · Checked at Review",
    ]);
  });

  it("formats freshness from the tick, and never a price that was not read", () => {
    const tick = Date.parse("2026-12-09T09:20:00+05:30");
    expect(freshnessBadge({
      replay: false,
      sessionOpen: true,
      lastTickAt: tick,
      now: tick + 1000,
    }).label).toBe("Live · 09:20:00 IST");
    expect(freshnessBadge({
      replay: false,
      sessionOpen: true,
      lastTickAt: tick,
      now: tick + 11_000,
    }).label).toBe("Stale · last tick 09:20:00 IST · 11s");
    expect(freshnessBadge({
      replay: true,
      sessionOpen: true,
      lastTickAt: tick,
      now: tick,
    }).label).toBe("Replay");
    expect(freshnessBadge({
      replay: false,
      sessionOpen: false,
      lastTickAt: tick,
      now: tick,
    }).label).toBe("Closed · last 09 Dec 09:20 IST");
    expect(freshnessBadge({
      replay: false,
      sessionOpen: true,
      lastTickAt: null,
      now: tick,
    }).label).toBe("—");
  });

  it("names the active native account, then the primary, then the only one", () => {
    const dhan = nativeAccount("dhan", "dhan-1", false);
    const upstox = nativeAccount("upstox", "up-1", true);
    expect(chartLiveRefusal([dhan, upstox], "native:dhan:dhan-1"))
      .toBe("Not placed. Live orders can't be sent to Dhan. Use Practice.");
    expect(chartLiveRefusal([dhan, upstox], null))
      .toBe("Not placed. Live orders can't be sent to Upstox. Use Practice.");
    expect(chartLiveRefusal([dhan], null))
      .toBe("Not placed. Live orders can't be sent to Dhan. Use Practice.");
    expect(chartLiveRefusal([dhan, { ...upstox, is_primary: false }], null))
      .toBe("Not placed. No execution account set.");
    expect(chartLiveRefusal([], null)).toBe("Not placed. No execution account set.");
  });

  it("takes the best bid and ask the way the order ladder does", () => {
    const bids = [{ price: 120, quantity: 0 }, { price: 119.5, quantity: 10 }, { price: 121, quantity: 4 }];
    const asks = [{ price: 122, quantity: 3 }, { price: 121.5, quantity: 0 }, { price: 123, quantity: 8 }];
    expect(bestBid(bids)).toBe(121);
    expect(bestAsk(asks)).toBe(122);
    expect(bestBid([{ price: 10, quantity: 0 }])).toBeNull();
  });

  it("sets the limit at LTP when depth has no price", () => {
    expect(limitFromDepth("BUY", 120, null, 142.5)).toEqual({
      price: 142.5,
      helper: "No depth. Limit set at LTP 142.50.",
    });
    expect(limitFromDepth("SELL", 120.5, 121, 142.5)).toEqual({ price: 120.5, helper: null });
  });

  it("prices a stop from the dragged trigger and the rules limit", () => {
    const trigger = 137.5;
    const limit = stopLossLimitPrice({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      exitAction: "SELL",
      trigger,
    });
    expect(limit).not.toBeNull();
    expect(stopLineLabel(trigger, limit as number)).toBe(
      `SL 137.50 · Lmt ${(limit as number).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    );
  });

  it("blocks an option stop-market with the options rule", () => {
    expect(optionStopMarketRefusal("NIFTY 25900 CE", "NFO"))
      .toBe("FlintTrade · Stop-market orders aren't accepted on options. Use stop-limit.");
  });

  it("uses the core practice fill line", () => {
    expect(corePracticeFillLine).toBe("Practice fills market orders on stocks and futures only.");
    expect(BRAND_PRACTICE_FILL_LINE).toBe(corePracticeFillLine);
  });

  it("keeps the multi-leg rollback line", () => {
    expect(ROLLBACK_STATUS_UNKNOWN).toBe("Rollback status unknown. Check Positions.");
  });

  it("blocks limit and stop when tick capture is off, and leaves market alone", () => {
    expect(orderNeedsTickCapture("LIMIT")).toBe(true);
    expect(orderNeedsTickCapture("SL")).toBe(true);
    expect(orderNeedsTickCapture("MARKET")).toBe(false);
  });

  it("closes the rail into a sheet under 1400px", () => {
    expect(railMode(2560)).toBe("wide");
    expect(railMode(1440)).toBe("medium");
    expect(railMode(1280)).toBe("sheet");
  });

  it("places Studies beside Indicators, then merges, then hides the label", () => {
    expect(studiesPlacement(2560)).toBe("separate");
    expect(studiesPlacement(1440)).toBe("merged");
    expect(studiesPlacement(1280)).toBe("hidden");
  });
});

function nativeAccount(broker: string, accountId: string, primary: boolean): BrokerAccount {
  return {
    account_id: accountId,
    broker,
    label: broker,
    status: "connected",
    connected_at: null,
    error_message: null,
    is_primary: primary,
    source: "native",
  };
}

function staleInput() {
  return {
    ...NIFTY_CE,
    side: "BUY" as const,
    type: "LMT" as const,
    lots: 1,
    price: 137.5,
    ltp: 142.5,
    mode: "practice" as const,
    replay: false,
    statusUnknown: false,
    exit: false,
    openQty: 0,
    workingExitQty: 0,
  };
}
