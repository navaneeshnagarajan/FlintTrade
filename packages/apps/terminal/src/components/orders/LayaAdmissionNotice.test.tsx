import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it } from "vitest";

import { LayaAdmissionNotice } from "./LayaAdmissionNotice";

describe("LayaAdmissionNotice", () => {
  it("names the server reason once inside the denial alert", () => {
    render(
      <LayaAdmissionNotice
        notice={{
          kind: "deny",
          reason: "Not placed. Decision model is down. Start it from Status.",
          limitsLine: null,
          appliedQuantity: null,
        }}
      />,
    );
    const reason = "Not placed. Decision model is down. Start it from Status.";
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(reason);
    expect(alert.querySelector("p")).not.toHaveAttribute("aria-label");
    expect(alert.querySelector("p")).toHaveTextContent(reason);
  });

  it("is one 12px line holding the reason and Max quantity, with no headline row", () => {
    render(
      <LayaAdmissionNotice
        notice={{ kind: "deny", reason: "Quantity is above the limit.", limitsLine: "Max quantity 5.", appliedQuantity: null }}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.querySelectorAll("p")).toHaveLength(1);
    expect(alert.querySelector("p")).toHaveClass("text-xs", "text-loss");
    expect(alert.querySelector("p")).not.toHaveClass("text-text-secondary");
    expect(alert.textContent).toBe("Quantity is above the limit. Max quantity 5.");
    expect(alert).not.toHaveTextContent("Denied by decision model");
    expect(alert.querySelector(".font-semibold")).toBeNull();
    expect(alert.querySelector("[aria-label]")).toBeNull();
  });
});
