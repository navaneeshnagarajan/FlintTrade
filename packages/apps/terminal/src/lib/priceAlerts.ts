import { z } from "zod";
import { safeParse } from "@/lib/safeParse";

export const PRICE_ALERTS_KEY = "flinttrade:alerts";

export interface PriceAlert {
  id: string;
  symbol: string;
  exchange: string;
  condition: "above" | "below" | "crosses_above" | "crosses_below";
  targetPrice: number;
  createdAt: string;
  triggeredAt?: string;
  status: "armed" | "triggered" | "expired";
}

const priceAlertSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  exchange: z.string(),
  condition: z.enum(["above", "below", "crosses_above", "crosses_below"]),
  targetPrice: z.number(),
  createdAt: z.string(),
  triggeredAt: z.string().optional(),
  status: z.enum(["armed", "triggered", "expired"]),
}) satisfies z.ZodType<PriceAlert>;

export function loadPriceAlerts(): PriceAlert[] {
  return safeParse(localStorage.getItem(PRICE_ALERTS_KEY), z.array(priceAlertSchema)) ?? [];
}

export function savePriceAlerts(alerts: PriceAlert[]): void {
  try {
    localStorage.setItem(PRICE_ALERTS_KEY, JSON.stringify(alerts));
  } catch {
    // localStorage unavailable
  }
}
