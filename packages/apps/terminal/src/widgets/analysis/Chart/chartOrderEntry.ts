import { BRAND_PRACTICE_FILL_LINE } from "@flinttrade/design-system/brand";
import { UNAVAILABLE_ONE_CLICK_TITLE } from "@/widgets/trading/Scalper/exploreGate";
import { FEED_STALE_AFTER_MS } from "@/lib/feedFreshness";
import { terminalCopy } from "@/lib/terminalCopy";
import { resolveNativeDataAccount } from "@/lib/marketDataScope";
import {
  formatIndianQuantity,
  lotSizeNotConfirmedReason,
  maxPlaceableQuantity,
  quantityAdmissionRefusal,
} from "@/lib/orderGuards";
import { brokerDisplayName, evaluateOrderRules, instrumentKind, stopLossLimitPrice } from "@/lib/orderRules";
import type { BrokerAccount } from "@/types/broker";

export type ChartSide = "BUY" | "SELL";
export type ChartOrderType = "LMT" | "SL" | "SL-M";
export type ChartSessionMode = "practice" | "explore" | "live" | "unavailable";
export type RailMode = "wide" | "medium" | "sheet";

const priceFormat = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const istFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export { BRAND_PRACTICE_FILL_LINE };

export const REPLAY_ORDERS_OFF = "Replay is on. Orders are off until replay ends.";
export const STATUS_UNKNOWN_REASON = "Order status unknown. Check Orders before trying again.";
export const UNAVAILABLE_ORDERS = "Unavailable. No order was sent.";

export function indexChartReason(symbol: string): string {
  return `${symbol} is an index. Chart a contract to trade.`;
}

export const TICK_CAPTURE_OFF = "Tick capture off. Limit and stop orders need it in Practice.";
export const TICK_CAPTURE_NOT_PLACED = "Not placed. Tick capture off. Start it to place limit and stop orders.";
export const NO_EXECUTION_ACCOUNT = "Not placed. No execution account set.";
export const NO_DEPTH_HELPER = "No depth. Limit set at LTP {price}.";
export const ROLLBACK_STATUS_UNKNOWN = "Rollback status unknown. Check Positions.";

export function chartLiveRefusal(
  accounts: readonly BrokerAccount[],
  activeAccountId: string | null,
): string {
  const account = resolveNativeDataAccount([...accounts], activeAccountId);
  const name = account ? brokerDisplayName(account.broker) : "";
  if (!account || !name || name === "Broker") return NO_EXECUTION_ACCOUNT;
  return `Not placed. Live orders can't be sent to ${name}. Use Practice.`;
}

export function feedIsStale(ageMs: number): boolean {
  return ageMs > FEED_STALE_AFTER_MS;
}

export function orderNeedsTickCapture(orderType: "MARKET" | "LIMIT" | "SL" | "SL-M"): boolean {
  return orderType !== "MARKET";
}

export function formatOrderPrice(value: number): string {
  return priceFormat.format(value);
}

export function tradableContract(input: {
  symbol: string;
  exchange: string;
  lotSize: number | null;
  lotVerified: boolean;
}): { enabled: boolean; reason: string | null } {
  const exchange = input.exchange.toUpperCase();
  if (exchange.includes("INDEX")) {
    return { enabled: false, reason: indexChartReason(input.symbol) };
  }
  const derivative = (exchange === "NFO" || exchange === "BFO") && instrumentKind(input.symbol, exchange) !== "equity";
  if (!derivative) return { enabled: false, reason: terminalCopy("chart_stock_orders_off") };
  if (!input.lotVerified || input.lotSize == null || input.lotSize <= 0) {
    return { enabled: false, reason: lotSizeNotConfirmedReason(input.symbol) };
  }
  return { enabled: true, reason: null };
}

export function orderTypeAtPrice(side: ChartSide, price: number, ltp: number): ChartOrderType {
  if (price === ltp) return "LMT";
  if (price < ltp) return side === "BUY" ? "LMT" : "SL";
  return side === "BUY" ? "SL" : "LMT";
}

export function snapToTick(price: number, tick: number): number {
  if (!(tick > 0) || !Number.isFinite(price)) return price;
  const decimals = (tick.toString().split(".")[1] ?? "").length;
  return Number((Math.round(price / tick) * tick).toFixed(decimals));
}

export function stageMenuHeader(price: number, lots: number): string {
  const unit = lots === 1 ? "lot" : "lots";
  return `Stage at ${formatOrderPrice(price)} · ${lots} ${unit}`;
}

export interface StageMenuItem {
  id: "buy" | "sell" | "alert";
  label: string;
  shortcut: "B" | "S" | "A";
}

export function stageMenuItems(price: number, ltp: number, alerts: boolean): StageMenuItem[] {
  const shown = formatOrderPrice(price);
  const items: StageMenuItem[] = [];
  if (price < ltp) {
    items.push(
      { id: "buy", label: `Buy LMT at ${shown}`, shortcut: "B" },
      { id: "sell", label: `Sell SL at ${shown}`, shortcut: "S" },
    );
  } else if (price > ltp) {
    items.push(
      { id: "buy", label: `Buy SL at ${shown}`, shortcut: "B" },
      { id: "sell", label: `Sell LMT at ${shown}`, shortcut: "S" },
    );
  }
  if (alerts) items.push({ id: "alert", label: `Price alert at ${shown}`, shortcut: "A" });
  return items;
}

export interface StageGuardInput {
  symbol: string;
  exchange: string;
  lotSize: number | null;
  lotVerified: boolean;
  side: ChartSide;
  type: ChartOrderType;
  lots: number;
  price: number;
  ltp: number | null;
  mode: ChartSessionMode;
  broker?: string;
  replay: boolean;
  statusUnknown: boolean;
  accounts?: readonly BrokerAccount[];
  activeAccountId?: string | null;
  exit: boolean;
  openQty: number;
  workingExitQty: number;
  staleSeconds?: number | null;
}

export interface StageGuardResult {
  refusal: string | null;
  reviewEnabled: boolean;
  canStage: boolean;
  quantity: number | null;
}

export function stageGuards(input: StageGuardInput): StageGuardResult {
  const quantity = input.lotSize != null && input.lotSize > 0 ? input.lots * input.lotSize : null;
  if (input.statusUnknown) {
    return { refusal: STATUS_UNKNOWN_REASON, reviewEnabled: false, canStage: false, quantity };
  }
  if (input.replay) {
    return { refusal: REPLAY_ORDERS_OFF, reviewEnabled: false, canStage: false, quantity };
  }
  if (input.mode === "unavailable") {
    return { refusal: UNAVAILABLE_ORDERS, reviewEnabled: false, canStage: false, quantity };
  }
  const tradable = tradableContract(input);
  if (!tradable.enabled) {
    return { refusal: tradable.reason, reviewEnabled: false, canStage: false, quantity: null };
  }
  const admitted = quantity == null
    ? null
    : quantityAdmissionRefusal(input.symbol, quantity, input.lotSize);
  if (admitted) {
    return { refusal: admitted, reviewEnabled: false, canStage: true, quantity };
  }
  if (input.ltp != null && (input.type === "SL" || input.type === "SL-M")) {
    const trigger = slSideRefusal(input.side, input.price, input.ltp);
    if (trigger) return { refusal: trigger, reviewEnabled: false, canStage: true, quantity };
  }
  if (input.exit && quantity != null) {
    const cap = exitCapRefusal(input.openQty, input.workingExitQty, quantity);
    if (cap) return { refusal: cap, reviewEnabled: false, canStage: true, quantity };
  }
  if (input.mode === "live") {
    return {
      refusal: chartLiveRefusal(input.accounts ?? [], input.activeAccountId ?? null),
      reviewEnabled: false,
      canStage: true,
      quantity,
    };
  }
  if (input.mode === "explore") {
    return { refusal: null, reviewEnabled: true, canStage: true, quantity };
  }
  return { refusal: null, reviewEnabled: true, canStage: true, quantity };
}

function slSideRefusal(side: ChartSide, trigger: number, ltp: number): string | null {
  const shown = formatOrderPrice(ltp);
  if (side === "BUY" && !(trigger > ltp)) {
    return `SL trigger must be above ${shown} for a Buy. Move the line.`;
  }
  if (side === "SELL" && !(trigger < ltp)) {
    return `SL trigger must be below ${shown} for a Sell. Move the line.`;
  }
  return null;
}

export function workingDragRefusal(
  side: ChartSide,
  type: ChartOrderType,
  price: number,
  ltp: number,
): string | null {
  if (type === "LMT" && side === "BUY" && price > ltp) {
    return "Limit buy above LTP fills at once. Use Buy SL.";
  }
  if (type === "LMT" && side === "SELL" && price < ltp) {
    return "Limit sell below LTP fills at once. Use Sell SL.";
  }
  if (type === "SL" || type === "SL-M") return slSideRefusal(side, price, ltp);
  return null;
}

export function exitCapRefusal(openQty: number, workingExitQty: number, nextQty: number): string | null {
  if (workingExitQty + nextQty > openQty) {
    return `Exit orders would exceed open qty ${formatIndianQuantity(openQty)}. Cancel an exit first.`;
  }
  return null;
}

export function exitStage(
  position: "long" | "short",
  kind: "SL" | "TGT",
  ltp: number,
  tick: number,
): { side: ChartSide; type: ChartOrderType | null; price: number } {
  const sell = position === "long";
  const above = (sell && kind === "TGT") || (!sell && kind === "SL");
  const raw = above ? ltp * 1.01 : ltp * 0.99;
  return {
    side: sell ? "SELL" : "BUY",
    type: kind === "SL" ? "SL" : "LMT",
    price: snapToTick(raw, tick),
  };
}

export function oneClickBlockReason(input: {
  mode: ChartSessionMode;
  accounts: readonly BrokerAccount[];
  activeAccountId: string | null;
  staleSeconds: number | null;
  replay: boolean;
  combined: boolean;
}): string | null {
  if (input.mode === "explore") return terminalCopy("chart_one_click_unavailable_example");
  if (input.mode === "unavailable") return UNAVAILABLE_ONE_CLICK_TITLE;
  if (input.mode === "live") return chartLiveRefusal(input.accounts, input.activeAccountId);
  if (input.replay) return REPLAY_ORDERS_OFF;
  if (input.combined) return "One-click is off for combined charts. Review each basket.";
  if (input.staleSeconds != null && feedIsStale(input.staleSeconds * 1000)) {
    return `One-click off. Price data is ${input.staleSeconds}s old.`;
  }
  return null;
}

export function oneClickHeld(mode: ChartSessionMode): boolean {
  return mode === "live" || mode === "explore" || mode === "unavailable";
}

export function chipQuote(
  side: ChartSide,
  bid: number | null,
  ask: number | null,
  ltp: number | null,
): { label: string; price: number | null; tooltip: string | null } {
  const quote = side === "SELL" ? bid : ask;
  if (quote != null && Number.isFinite(quote) && quote > 0) {
    return { label: `${side} ${formatOrderPrice(quote)}`, price: quote, tooltip: null };
  }
  if (ltp == null || !Number.isFinite(ltp) || ltp <= 0) {
    return { label: side, price: null, tooltip: null };
  }
  return {
    label: side,
    price: ltp,
    tooltip: NO_DEPTH_HELPER.replace("{price}", formatOrderPrice(ltp)),
  };
}

export type LineNudge = "up" | "down" | "up-10" | "down-10" | "page-up" | "page-down";

export function nudgedPrice(price: number, nudge: LineNudge, ltp: number, tick: number): number {
  const page = Math.abs(ltp) * 0.01;
  const step = nudge === "up" || nudge === "down"
    ? tick
    : nudge === "up-10" || nudge === "down-10"
      ? tick * 10
      : page;
  const down = nudge === "down" || nudge === "down-10" || nudge === "page-down";
  return snapToTick(price + (down ? -step : step), tick);
}

export function shiftRightLabels(items: { id: string; y: number; width: number }[]): Record<string, number> {
  const sorted = [...items].sort((left, right) => left.y - right.y || left.id.localeCompare(right.id));
  const shifts: Record<string, number> = {};
  for (let index = 0; index < sorted.length; index += 1) {
    const item = sorted[index];
    if (!item) continue;
    let shift = 0;
    for (let earlier = 0; earlier < index; earlier += 1) {
      const previous = sorted[earlier];
      if (!previous) continue;
      if (Math.abs(item.y - previous.y) < 26) {
        shift = Math.max(shift, (shifts[previous.id] ?? 0) + previous.width + 8);
      }
    }
    shifts[item.id] = shift;
  }
  return shifts;
}

export function stagedChecks(input: {
  lotSize: number;
  lotVerified: boolean;
  symbol: string;
  quantity: number;
  price: number;
}): string[] {
  const cap = maxPlaceableQuantity(input.symbol, input.lotSize);
  const lot = input.lotVerified ? `Lot size ${input.lotSize} · Confirmed` : lotSizeNotConfirmedReason(input.symbol);
  const max = cap == null ? "Max per order · —" : `Max per order · ${formatIndianQuantity(cap)}`;
  const value = Number.isFinite(input.price) && input.quantity > 0
    ? `Order value · ${formatOrderPrice(input.price * input.quantity)}`
    : "Order value · —";
  return [lot, max, value, "Decision model · Checked at Review"];
}

function istParts(ms: number): { day: string; month: string; hour: string; minute: string; second: string } {
  const parts = istFormat.formatToParts(new Date(ms));
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    day: read("day"),
    month: read("month"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

export function freshnessBadge(input: {
  replay: boolean;
  sessionOpen: boolean;
  lastTickAt: number | null;
  now: number;
  delayMinutes?: number | null;
}): { label: string | null } {
  if (input.replay) return { label: "Replay" };
  if (input.delayMinutes != null && input.delayMinutes > 0) {
    return { label: `Delayed · ${input.delayMinutes} min` };
  }
  if (!input.sessionOpen) {
    if (input.lastTickAt == null) return { label: "Closed" };
    const parts = istParts(input.lastTickAt);
    return { label: `Closed · last ${parts.day} ${parts.month} ${parts.hour}:${parts.minute} IST` };
  }
  if (input.lastTickAt == null) return { label: "—" };
  const ageMs = input.now - input.lastTickAt;
  const age = Math.floor(ageMs / 1000);
  const parts = istParts(input.lastTickAt);
  const clock = `${parts.hour}:${parts.minute}:${parts.second} IST`;
  if (feedIsStale(ageMs)) return { label: `Stale · last tick ${clock} · ${age}s` };
  return { label: `Live · ${clock}` };
}

export const CHART_WIDE_MIN_WIDTH = 2000;
export const CHART_MEDIUM_MIN_WIDTH = 1400;

export function railMode(viewportWidth: number): RailMode {
  if (viewportWidth >= CHART_WIDE_MIN_WIDTH) return "wide";
  if (viewportWidth >= CHART_MEDIUM_MIN_WIDTH) return "medium";
  return "sheet";
}

export type StudiesPlacement = "separate" | "merged" | "hidden";

export function studiesPlacement(viewportWidth: number): StudiesPlacement {
  if (viewportWidth >= CHART_WIDE_MIN_WIDTH) return "separate";
  if (viewportWidth >= CHART_MEDIUM_MIN_WIDTH) return "merged";
  return "hidden";
}

export function bestBid(levels: readonly { price: number; quantity: number }[]): number | null {
  const prices = levels.filter((level) => level.quantity > 0 && level.price > 0).map((level) => level.price);
  return prices.length > 0 ? Math.max(...prices) : null;
}

export function bestAsk(levels: readonly { price: number; quantity: number }[]): number | null {
  const prices = levels.filter((level) => level.quantity > 0 && level.price > 0).map((level) => level.price);
  return prices.length > 0 ? Math.min(...prices) : null;
}

export function limitFromDepth(
  side: ChartSide,
  bid: number | null,
  ask: number | null,
  ltp: number | null,
): { price: number | null; helper: string | null } {
  const quote = side === "SELL" ? bid : ask;
  if (quote != null && Number.isFinite(quote) && quote > 0) return { price: quote, helper: null };
  if (ltp == null || !Number.isFinite(ltp) || ltp <= 0) return { price: null, helper: null };
  return { price: ltp, helper: NO_DEPTH_HELPER.replace("{price}", formatOrderPrice(ltp)) };
}

export function stopLimitForTrigger(input: {
  symbol: string;
  exchange: string;
  side: ChartSide;
  trigger: number;
  brokerType?: string | null;
}): { trigger: number; limit: number } | null {
  const limit = stopLossLimitPrice({
    symbol: input.symbol,
    exchange: input.exchange,
    exitAction: input.side,
    trigger: input.trigger,
    broker: input.brokerType,
    product: "MIS",
  });
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return null;
  return { trigger: input.trigger, limit };
}

export function stopLineLabel(trigger: number, limit: number): string {
  return `SL ${formatOrderPrice(trigger)} · Lmt ${formatOrderPrice(limit)}`;
}

export function optionStopMarketRefusal(symbol: string, exchange: string): string | null {
  const hit = evaluateOrderRules({
    symbol,
    exchange,
    orderType: "SL-M",
    action: "SELL",
  }).find((row) => row.rule_id === "options-stop-market-not-sent" && row.level === "block");
  return hit ? `${hit.source} · ${hit.message}` : null;
}
