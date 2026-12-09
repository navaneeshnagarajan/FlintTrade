import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { tabTo } from "@/test-utils/tabTo";
import { ChartOrderStageControls } from "../ChartOrderStageControls";

describe("ChartOrderStageControls", () => {
  it("disables priced controls when tick capture is off and keeps the reason on the tooltip", async () => {
    const user = userEvent.setup();
    const onStageLimit = vi.fn();
    render(
      <ChartOrderStageControls
        tickCaptureOff
        onStageLimit={onStageLimit}
        onStageStop={vi.fn()}
      />,
    );

    const limit = screen.getByRole("button", { name: "Stage LMT" });
    expect(limit).toHaveAttribute("aria-disabled", "true");
    await user.click(limit);
    expect(onStageLimit).not.toHaveBeenCalled();
    await tabTo(user, limit);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Tick capture off. Limit and stop orders need it in Practice.",
    );
  });
});
