import { describe, expect, it } from "vitest";
import { OrderApiError } from "@/services/api";
import { LAYA_DEGRADED_LIMITS, layaDenialText, layaNoticeFromOrderError } from "@/lib/layaAdmission";

function deny(body: Record<string, unknown>) {
  return layaNoticeFromOrderError(new OrderApiError("", 403, { code: "decision_model_denied", ...body }));
}

describe("layaNoticeFromOrderError", () => {
  it("keeps the server reason and the limits line, with no headline", () => {
    const notice = layaNoticeFromOrderError(new OrderApiError("Quantity refused.", 403, {
      code: "decision_model_denied",
      reason: "Quantity refused.",
      message: "Quantity refused.",
      limits: { max_quantity: 1 },
    }));
    expect(notice).toEqual({
      kind: "deny",
      reason: "Quantity refused.",
      limitsLine: "Max quantity 1.",
      appliedQuantity: null,
    });
  });

  it("states the refusal when the server gives no deny reason", () => {
    const notice = layaNoticeFromOrderError(new OrderApiError("", 403, {
      code: "decision_model_denied",
    }));
    expect(notice).toEqual({
      kind: "deny",
      reason: "Not placed. Decision model denied this order.",
      limitsLine: null,
      appliedQuantity: null,
    });
  });

  it("uses the server clamp sentence and does not invent a denial", () => {
    const notice = layaNoticeFromOrderError(new OrderApiError(
      "Not placed. Decision model allows up to 4.",
      409,
      {
        code: "decision_model_clamp",
        message: "Not placed. Decision model allows up to 4.",
        applied_quantity: 4,
        limits: { max_quantity: 4 },
      },
    ));
    expect(notice).toEqual({
      kind: "clamp",
      headline: "Not placed. Decision model allows up to 4.",
      appliedQuantity: 4,
    });
  });

  it("refuses one unverified decision without saying Down or offering a quantity", () => {
    const sentence = "Not placed. Decision model not verified. Try again.";
    const notice = layaNoticeFromOrderError(new OrderApiError(sentence, 409, {
      code: "decision_model_unverified",
      message: sentence,
      reason: sentence,
      limits: { max_quantity: 4 },
      applied_quantity: 4,
    }));
    expect(notice).toEqual({
      kind: "deny",
      reason: sentence,
      limitsLine: null,
      appliedQuantity: null,
    });
    expect(layaDenialText(notice!)).not.toMatch(/Down|allows up to/);
  });

  it("hides a quantity ceiling when Laya is Down", () => {
    const notice = layaNoticeFromOrderError(new OrderApiError(
      "Not placed. Decision model is down. Start it from Status.",
      403,
      {
        code: "decision_model_denied",
        reason: "Not placed. Decision model is down. Start it from Status.",
        message: "Not placed. Decision model is down. Start it from Status.",
        limits: { max_quantity: 100 },
      },
    ));
    expect(notice).toEqual({
      kind: "deny",
      reason: "Not placed. Decision model is down. Start it from Status.",
      limitsLine: null,
      appliedQuantity: null,
    });
  });

  describe("deny text", () => {
    it("is a bare reason as it is, with no prefix", () => {
      expect(layaDenialText(deny({ reason: "Order is outside today's plan." })!)).toBe("Order is outside today's plan.");
    });

    it("keeps a reason that starts with Not placed. as sent, once", () => {
      expect(layaDenialText(deny({ reason: "Not placed. Order is outside today's plan." })!))
        .toBe("Not placed. Order is outside today's plan.");
    });

    it("falls back to the message, then to the fixed sentence", () => {
      expect(layaDenialText(deny({ message: "Plan check refused this order." })!)).toBe("Plan check refused this order.");
      expect(layaDenialText(deny({})!)).toBe("Not placed. Decision model denied this order.");
    });

    it("adds Max quantity after the reason only for a limit of 1 or more", () => {
      expect(layaDenialText(deny({ reason: "Quantity is above the limit.", limits: { max_quantity: 5 } })!))
        .toBe("Quantity is above the limit. Max quantity 5.");
      expect(layaDenialText(deny({ reason: "Quantity is above the limit.", limits: { max_quantity: 1 } })!))
        .toBe("Quantity is above the limit. Max quantity 1.");
      expect(layaDenialText(deny({ reason: "Quantity is above the limit.", limits: { max_quantity: 0 } })!))
        .toBe("Quantity is above the limit.");
    });

    it("never carries the old headline", () => {
      expect(deny({ reason: "Order is outside today's plan." })).not.toHaveProperty("headline");
      expect(layaDenialText(deny({ reason: "Order is outside today's plan." })!)).not.toContain("Denied by decision model");
    });
  });

  it("does not turn a Live Down mute into a deny", () => {
    const muted = new Error(
      "Not placed. Decision model is down. Start it from Status.",
    );
    expect(layaNoticeFromOrderError(muted)).toBeNull();
    const downReason = "Not placed. Decision model is down. Start it from Status.";
    const denied = new OrderApiError(downReason, 403, {
      code: "decision_model_denied",
      reason: downReason,      limits: { max_quantity: 100 },
    });
    expect(layaNoticeFromOrderError(denied, { suppressDeny: true })).toBeNull();
  });

  it("names Degraded limits without Blocked chrome", () => {
    expect(LAYA_DEGRADED_LIMITS).toBe("Decision model degraded. Tighter limits apply.");
    expect(LAYA_DEGRADED_LIMITS).not.toMatch(/Blocked/);
    expect(LAYA_DEGRADED_LIMITS).not.toMatch(/llm/i);
  });
});
