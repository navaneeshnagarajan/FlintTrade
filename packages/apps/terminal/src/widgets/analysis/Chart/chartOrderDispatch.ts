import { placeOrder } from "@/services/api";
import { extractBrokerOrderId } from "@/lib/orderGuards";
import {
  instrumentOrderKey,
  readUnknownOrderSubmits,
  submitOrderOnce,
} from "@/lib/orderSubmitGuard";
import { presentSubmitError } from "@/lib/orderOutcome";
import { orderReviewDescription, orderSuccessToast } from "@/lib/modeVocabulary";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import type { PlaceOrderParams } from "@/types/api";
import {
  orderNeedsTickCapture,
  stageGuards,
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
  if (orderType !== "LIMIT") return null;
  return {
    symbol: input.symbol,
    exchange: input.exchange,
    action: input.side,
    orderType,
    product: "MIS",
    quantity: input.quantity,
    price: input.price,
    triggerPrice: 0,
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
  if (input.mode === "live") return { outcome: "refused", reason: null };
  if (input.type === "SL" || input.type === "SL-M") return { outcome: "unbuilt" };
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

