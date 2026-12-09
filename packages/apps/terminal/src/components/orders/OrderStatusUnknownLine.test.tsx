import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import { tabTo } from "@/test-utils/tabTo";
import { OrderStatusUnknownLine } from "./OrderStatusUnknownLine";

describe("OrderStatusUnknownLine clipped", () => {
  it("truncates the sentence on one row and carries it in a tooltip the keyboard reaches", async () => {
    const user = userEvent.setup();
    render(<OrderStatusUnknownLine clip />);
    const sentence = screen.getByText(ORDER_STATUS_UNKNOWN);

    expect(sentence).toHaveClass("truncate");
    expect(screen.getByRole("button", { name: "Open Orders" })).toHaveClass("shrink-0");
    await tabTo(user, sentence);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(ORDER_STATUS_UNKNOWN);
  });

  it("keeps the sentence unclipped by default", () => {
    render(<OrderStatusUnknownLine />);

    expect(screen.getByText(ORDER_STATUS_UNKNOWN)).not.toHaveClass("truncate");
    expect(screen.getByText(ORDER_STATUS_UNKNOWN)).not.toHaveAttribute("tabindex");
  });
});
