import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { PracticeOrderReviewStage } from "./PracticeOrderReviewStage";
import { createPracticeOrderReviewSnapshot } from "./practiceOrderReview";

const review = createPracticeOrderReviewSnapshot(
  {
    symbol: "RELIANCE",
    exchange: "NSE",
    action: "BUY",
    orderType: "LIMIT",
    product: "CNC",
    qty: 2,
    price: 1_250.5,
    trigPrice: undefined,
    discQty: undefined,
  },
  {
    symbol: "RELIANCE",
    exchange: "NSE",
    action: "BUY",
    orderType: "LIMIT",
    product: "CNC",
    quantity: 2,
    price: 1_250.5,
    triggerPrice: 0,
    strategy: "FlintOrderPad",
  },
);

describe("PracticeOrderReviewStage", () => {
  it("exposes a labelled modal dialog and supports keyboard-only confirmation", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <PracticeOrderReviewStage
        mode="practice"
        review={review}
        confirming={false}
        onBack={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Review Practice order" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Confirm places this simulated order.");
    expect(screen.queryByText(/Explore records a sample fill/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Example only/i)).not.toBeInTheDocument();

    const back = screen.getByRole("button", { name: "Back to edit" });
    const confirm = screen.getByRole("button", { name: "Confirm simulated Practice order" });
    expect(confirm).toHaveTextContent("Confirm simulation");
    expect(confirm).not.toHaveTextContent("Continue");
    expect(back).toHaveFocus();

    await user.tab();
    expect(confirm).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await user.tab();
    expect(back).toHaveFocus();
  });

  it("treats Escape as Back and never as confirmation", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onConfirm = vi.fn();
    render(
      <PracticeOrderReviewStage
        mode="practice"
        review={review}
        confirming={false}
        onBack={onBack}
        onConfirm={onConfirm}
      />,
    );

    await user.keyboard("{Escape}");

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disables both actions while one confirmation is in flight", () => {
    render(
      <PracticeOrderReviewStage
        mode="practice"
        review={review}
        confirming
        onBack={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Back to edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm simulated Practice order" }))
      .toHaveAttribute("aria-busy", "true");
  });

  it("uses sample wording under Explore, not Practice Buy or Live", () => {
    render(
      <PracticeOrderReviewStage
        mode="explore"
        review={review}
        confirming={false}
        onBack={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Review Example order" })).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "Confirm Example order" });
    expect(confirm).toHaveTextContent("Continue");
    expect(confirm).not.toHaveTextContent("Confirm simulation");
    expect(screen.queryByText("Confirm simulation")).not.toBeInTheDocument();
    expect(screen.getByText(
      "Example only. Nothing is sent to a broker and no order is placed.",
    )).toBeInTheDocument();
    expect(screen.queryByText(/Explore records a sample fill/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /practice/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Live/i)).not.toBeInTheDocument();
  });

  it("adds a Source row when the order came from the chart", () => {
    render(
      <PracticeOrderReviewStage
        mode="practice"
        review={review}
        confirming={false}
        source="Chart"
        onBack={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("Source")).toBeInTheDocument();
    expect(screen.getByText("Chart")).toBeInTheDocument();
  });

  it("shows a refusal inside the dialog and keeps the buttons usable", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    render(
      <PracticeOrderReviewStage
        mode="practice"
        review={review}
        confirming={false}
        refusal="No live price for RELIANCE. Use a limit exit."
        onBack={onBack}
        onConfirm={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Review Practice order" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("No live price for RELIANCE. Use a limit exit.");
    await user.click(screen.getByRole("button", { name: "Back to edit" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders no alert without a refusal", () => {
    render(
      <PracticeOrderReviewStage mode="practice" review={review} confirming={false} onBack={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
