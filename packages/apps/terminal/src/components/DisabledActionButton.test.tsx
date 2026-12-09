import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DisabledActionButton, DisabledReason } from "./DisabledActionButton";

describe("DisabledReason", () => {
  it("puts the reason on a span that Tab reaches, and shows it on focus", async () => {
    const user = userEvent.setup();
    render(
      <DisabledReason reason="Order sent. Waiting for reply.">
        <button type="button" disabled>Buy</button>
      </DisabledReason>,
    );

    await user.tab();

    const trigger = screen.getByText("Buy").parentElement as HTMLElement;
    expect(trigger).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Order sent. Waiting for reply.");
  });

  it("keeps the reason open while the span has focus and an ancestor scrolls", async () => {
    const user = userEvent.setup();
    render(
      <div data-testid="panel" style={{ overflow: "auto" }}>
        <DisabledReason reason="Order sent. Waiting for reply.">
          <button type="button" disabled>Buy</button>
        </DisabledReason>
      </div>,
    );
    await user.tab();
    await screen.findByRole("tooltip");

    act(() => { fireEvent.scroll(screen.getByTestId("panel")); });
    act(() => { fireEvent.scroll(document); });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Order sent. Waiting for reply.");
  });

  it("closes the reason on Escape and on blur while focused", async () => {
    const user = userEvent.setup();
    render(
      <>
        <DisabledReason reason="Order sent. Waiting for reply.">
          <button type="button" disabled>Buy</button>
        </DisabledReason>
        <button type="button">Next</button>
      </>,
    );
    await user.tab();
    await screen.findByRole("tooltip");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());

    await user.tab();
    await user.tab({ shift: true });
    await screen.findByRole("tooltip");
    await user.tab();
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });

  it("adds no tab stop and no tooltip without a reason", async () => {
    const user = userEvent.setup();
    render(
      <DisabledReason reason={null}>
        <button type="button">Buy</button>
      </DisabledReason>,
    );

    await user.tab();

    expect(screen.getByRole("button", { name: "Buy" })).toHaveFocus();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps the same button element when the reason appears and clears", () => {
    const { rerender } = render(
      <DisabledReason reason={null}>
        <button type="button">Buy</button>
      </DisabledReason>,
    );
    const button = screen.getByRole("button", { name: "Buy" });

    rerender(
      <DisabledReason reason="Order sent. Waiting for reply.">
        <button type="button">Buy</button>
      </DisabledReason>,
    );

    expect(screen.getByRole("button", { name: "Buy" })).toBe(button);
  });
});

describe("DisabledActionButton", () => {
  it("shows its tooltip when the span takes focus", async () => {
    const user = userEvent.setup();
    render(<DisabledActionButton label="Add SIP" tooltip="Connect a broker first." />);

    await user.tab();

    expect(await screen.findByRole("tooltip")).toHaveTextContent("Connect a broker first.");
    expect(screen.getByRole("button", { name: "Add SIP" })).toBeDisabled();
  });
});
