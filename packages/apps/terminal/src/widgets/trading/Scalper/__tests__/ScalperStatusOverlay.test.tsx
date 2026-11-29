import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ScalperStatusOverlay } from "../ScalperStatusOverlay";
import { ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";

const SENTENCE_WIDTH = 330;

function stubWidths(overlay: number): void {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(overlay);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: SENTENCE_WIDTH,
    height: 16,
    top: 0,
    left: 0,
    right: SENTENCE_WIDTH,
    bottom: 16,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ScalperStatusOverlay", () => {
  it("renders nothing while the status is known", () => {
    const { container } = render(<ScalperStatusOverlay unknown={false} testId="slot" />);

    expect(container).toBeEmptyDOMElement();
  });

  it("sits on the bottom 32px of its positioned parent with a solid card surface above the chart", () => {
    render(<div className="relative"><ScalperStatusOverlay unknown testId="slot" /></div>);

    const overlay = screen.getByTestId("slot");
    for (const name of ["absolute", "inset-x-0", "bottom-0", "z-10", "h-8", "bg-surface-card", "border-t", "border-border-subtle"]) {
      expect(overlay).toHaveClass(name);
    }
    expect(overlay.className).not.toMatch(/bg-surface-card\//);
    expect(overlay.className).not.toMatch(/opacity/);
  });

  it("announces politely at 12px with the full sentence as the title", () => {
    render(<ScalperStatusOverlay unknown testId="slot" />);

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("title", ORDER_STATUS_UNKNOWN);
    expect(status).toHaveClass("text-[12px]");
    expect(screen.getByRole("button", { name: "Open Orders" })).toBeInTheDocument();
  });

  it("keeps the full sentence when the overlay has no measurable width", () => {
    render(<ScalperStatusOverlay unknown testId="slot" />);

    expect(screen.getByTestId("slot")).toHaveAttribute("data-compact", "false");
    expect(screen.getByText(ORDER_STATUS_UNKNOWN, { selector: "p span" })).toBeInTheDocument();
  });

  it.each([180, 259])("shows the compact line at %ipx", (width) => {
    stubWidths(width);
    render(<ScalperStatusOverlay unknown testId="slot" />);

    expect(screen.getByTestId("slot")).toHaveAttribute("data-compact", "true");
    const status = screen.getByRole("status");
    expect(within(status).getByText("Status unknown")).toBeVisible();
    expect(within(status).getByText("·")).toBeInTheDocument();
    expect(within(status).getByRole("button", { name: "Open Orders" })).toBeVisible();
    expect(within(status).queryByText(ORDER_STATUS_UNKNOWN, { selector: "span:not([hidden])" })).not.toBeInTheDocument();
  });

  it("drops the icon and tightens spacing below 220px and keeps the icon from 220px", () => {
    stubWidths(180);
    const narrow = render(<ScalperStatusOverlay unknown testId="slot" />);
    expect(screen.getByTestId("slot")).toHaveAttribute("data-narrow", "true");
    expect(screen.getByTestId("slot")).toHaveClass("px-1");
    expect(screen.getByRole("status").querySelector("svg")).toBeNull();
    narrow.unmount();

    vi.restoreAllMocks();
    stubWidths(240);
    render(<ScalperStatusOverlay unknown testId="slot" />);
    expect(screen.getByTestId("slot")).toHaveAttribute("data-narrow", "false");
    expect(screen.getByTestId("slot")).toHaveClass("px-2");
    expect(screen.getByRole("status").querySelector("svg")).not.toBeNull();
  });

  it("shows the compact line when 260px or more cannot hold the sentence", () => {
    stubWidths(300);
    render(<ScalperStatusOverlay unknown testId="slot" />);

    expect(screen.getByTestId("slot")).toHaveAttribute("data-compact", "true");
  });

  it.each([1280, 480])("shows the full sentence at %ipx", (width) => {
    stubWidths(width);
    render(<ScalperStatusOverlay unknown testId="slot" />);

    expect(screen.getByTestId("slot")).toHaveAttribute("data-compact", "false");
    expect(within(screen.getByRole("status")).getByText(ORDER_STATUS_UNKNOWN)).toBeVisible();
  });
});
