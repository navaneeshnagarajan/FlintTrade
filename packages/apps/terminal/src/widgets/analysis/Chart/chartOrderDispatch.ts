import { cancelOrder, modifyOrder, placeOrder } from "@/services/api";
import { extractBrokerOrderId } from "@/lib/orderGuards";
import {
  instrumentOrderKey,
  readUnknownOrderSubmits,
  submitOrderOnce,
} from "@/lib/orderSubmitGuard";
import { presentCancelResult, presentSubmitError } from "@/lib/orderOutcome";
import { orderReviewDescription, orderSuccessToast } from "@/lib/modeVocabulary";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import { addPendingCancels } from "@/lib/pendingOrderCancels";
import type { AccountAuthorityIdentity } from "@/hooks/useDataScope";
import type { ModifyOrderParams, PlaceOrderParams } from "@/types/api";
import type { BrokerAccount } from "@/types/broker";
import {
  chartLiveRefusal,
  formatOrderPrice,
  optionStopMarketRefusal,
  orderNeedsTickCapture,
  stageGuards,
  stopLimitForTrigger,
  TICK_CAPTURE_NOT_PLACED,
  type ChartOrderType,
  type StageGuardInput,
} from "./chartOrderEntry";

export const CHART_ORDER_SOURCE = "Chart";

export type ChartDispatchInput = StageGuardInput & {
  broker: string;
  scope: string;
  tickCaptureOff?: boolean;
};

export type ChartDispatchResult =
  | { outcome: "accepted"; toast: string }
  | { outcome: "example"; helper: string }
  | { outcome: "refused"; reason: string | null }
  | { outcome: "rejected"; reason: string }
  | { outcome: "unknown"; reason: string }
  | { outcome: "unbuilt" };

function apiOrderType(type: ChartOrderType): PlaceOrderParams["orderType"] {
  if (type === "LMT") return "LIMIT";
  return type;
}

export function chartPlaceParams(input: StageGuardInput & { quantity: number }): PlaceOrderParams | null {
  const orderType = apiOrderType(input.type);
  if (orderType === "SL-M") return null;
  const stop = orderType === "SL"
    ? stopLimitForTrigger({
      symbol: input.symbol,
      exchange: input.exchange,
      side: input.side,
      trigger: input.price,
      brokerType: input.broker,
    })
    : null;
  if (orderType === "SL" && stop == null) return null;
  return {
    symbol: input.symbol,
    exchange: input.exchange,
    action: input.side,
    orderType,
    product: "MIS",
    quantity: input.quantity,
    price: orderType === "SL" ? stop?.limit ?? 0 : input.price,
    triggerPrice: orderType === "SL" ? input.price : 0,
    strategy: CHART_ORDER_SOURCE,
    ...(input.lotVerified && input.lotSize != null ? { lotSize: input.lotSize } : {}),
    ...(input.exit ? { exitOnly: true } : {}),
  };
}

function tickCaptureServerRefusal(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const status = "status" in error && typeof error.status === "number" ? error.status : null;
  const body = "body" in error && error.body && typeof error.body === "object"
    ? error.body as { message?: unknown }
    : null;
  const message = body && typeof body.message === "string"
    ? body.message
    : error instanceof Error ? error.message : "";
  if (status === 503 && /tick capture/i.test(message)) return TICK_CAPTURE_NOT_PLACED;
  return null;
}

export async function dispatchChartOrder(input: ChartDispatchInput): Promise<ChartDispatchResult> {
  if (input.mode === "explore") {
    return { outcome: "example", helper: orderReviewDescription("explore") };
  }
  if (input.mode === "live") {
    return {
      outcome: "refused",
      reason: chartLiveRefusal(input.accounts ?? [], input.activeAccountId ?? null),
    };
  }
  if (input.type === "SL-M") {
    const blocked = optionStopMarketRefusal(input.symbol, input.exchange);
    if (blocked) return { outcome: "refused", reason: blocked };
  }
  const guard = stageGuards(input);
  if (!guard.reviewEnabled || guard.refusal || guard.quantity == null) {
    return {
      outcome: "refused",
      reason: guard.refusal,
    };
  }
  const orderType = apiOrderType(input.type);
  if (input.mode === "practice" && input.tickCaptureOff && orderNeedsTickCapture(orderType)) {
    return { outcome: "refused", reason: TICK_CAPTURE_NOT_PLACED };
  }
  const key = instrumentOrderKey(input.exchange, input.symbol);
  const unknown = readUnknownOrderSubmits(input.scope).some((record) => record.key === key);
  if (unknown) return { outcome: "unknown", reason: ORDER_STATUS_UNKNOWN };
  const params = chartPlaceParams({ ...input, quantity: guard.quantity });
  if (params == null) return { outcome: "unbuilt" };
  try {
    const submitted = await submitOrderOnce(
      input.scope,
      {
        key,
        symbol: input.symbol,
        exchange: input.exchange,
        action: input.side,
        quantity: guard.quantity,
      },
      () => placeOrder(params, { mode: "practice" }),
    );
    if (!submitted.sent) return { outcome: "unknown", reason: ORDER_STATUS_UNKNOWN };
    const orderId = extractBrokerOrderId(submitted.value) ?? undefined;
    return { outcome: "accepted", toast: orderSuccessToast("practice", orderId) };
  } catch (error) {
    const tickCapture = tickCaptureServerRefusal(error);
    if (tickCapture) return { outcome: "rejected", reason: tickCapture };
    const presented = presentSubmitError(error);
    if (presented.kind === "unknown") {
      return { outcome: "unknown", reason: ORDER_STATUS_UNKNOWN };
    }
    return { outcome: "rejected", reason: presented.message };
  }
}

type ChartLiveAccounts = {
  accounts: readonly BrokerAccount[];
  activeAccountId: string | null;
};

function liveRefusal(
  authority: AccountAuthorityIdentity,
  live: ChartLiveAccounts,
): ChartDispatchResult | null {
  if (authority.mode !== "live") return null;
  return { outcome: "refused", reason: chartLiveRefusal(live.accounts, live.activeAccountId) };
}

export async function dispatchChartModify(input: ChartLiveAccounts & {
  tickCaptureOff: boolean;
  orderType: ModifyOrderParams["orderType"];
  authority: AccountAuthorityIdentity;
  params: ModifyOrderParams;
}): Promise<ChartDispatchResult> {
  const refused = liveRefusal(input.authority, input);
  if (refused) return refused;
  if (input.tickCaptureOff && orderNeedsTickCapture(input.orderType)) {
    return { outcome: "refused", reason: TICK_CAPTURE_NOT_PLACED };
  }
  try {
    await modifyOrder(input.params, input.authority);
    return { outcome: "accepted", toast: "Modify requested" };
  } catch (error) {
    const tickCapture = tickCaptureServerRefusal(error);
    if (tickCapture) return { outcome: "rejected", reason: tickCapture };
    const presented = presentSubmitError(error);
    if (presented.kind === "unknown") return { outcome: "unknown", reason: ORDER_STATUS_UNKNOWN };
    return { outcome: "rejected", reason: `Not modified. ${presented.message}.` };
  }
}

export async function dispatchChartCancel(input: ChartLiveAccounts & {
  scope: string;
  orderId: string;
  strategy: string;
  authority: AccountAuthorityIdentity;
  listUpdatedAt: number;
}): Promise<ChartDispatchResult> {
  const refused = liveRefusal(input.authority, input);
  if (refused) return refused;
  try {
    const result = await cancelOrder(input.orderId, input.strategy, input.authority);
    const presented = presentCancelResult(result);
    if (presented.kind === "cancelled") return { outcome: "accepted", toast: "Order cancelled" };
    if (presented.kind === "rejected") {
      return { outcome: "rejected", reason: `Not cancelled. ${presented.message}. Check Orders.` };
    }
    addPendingCancels(input.scope, [input.orderId], Date.now(), input.listUpdatedAt);
    return { outcome: "accepted", toast: "Cancellation requested" };
  } catch (error) {
    const presented = presentCancelResult(undefined, error);
    if (presented.kind === "unknown" || presented.kind === "cancel_requested") {
      addPendingCancels(input.scope, [input.orderId], Date.now(), input.listUpdatedAt);
      return { outcome: "unknown", reason: ORDER_STATUS_UNKNOWN };
    }
    return { outcome: "rejected", reason: `Not cancelled. ${presented.message}. Check Orders.` };
  }
}

const ALERTS_KEY = "flinttrade:alerts";

export function addChartPriceAlert(input: {
  symbol: string;
  exchange: string;
  price: number;
  ltp: number | null;
}): string {
  const raw = localStorage.getItem(ALERTS_KEY);
  let current: unknown[] = [];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) current = parsed;
    } catch {
      current = [];
    }
  }
  const alert = {
    id: `chart-${crypto.randomUUID()}`,
    symbol: input.symbol,
    exchange: input.exchange,
    condition: input.ltp != null && input.price < input.ltp ? "below" as const : "above" as const,
    targetPrice: input.price,
    createdAt: new Date().toISOString(),
    status: "armed" as const,
  };
  localStorage.setItem(ALERTS_KEY, JSON.stringify([alert, ...current]));
  return `Alert at ${formatOrderPrice(input.price)} added.`;
}

