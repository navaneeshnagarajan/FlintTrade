import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useChangeFits } from "../useChangeFits";

const resizeCallbacks: ResizeObserverCallback[] = [];

function Line({ lineWidth }: { lineWidth: number }) {
  const { lineRef, groupRef, changeRef, fits } = useChangeFits([lineWidth]);
  return (
    <div ref={lineRef} data-width={lineWidth} data-testid="line">
      <div data-width="100">search</div>
      <div ref={groupRef} style={{ columnGap: "8px" }}>
        <span data-width="60">instrument</span>
        <span data-width="50">ltp</span>
        <span ref={changeRef} data-width="70" data-testid="change" aria-hidden={fits ? undefined : true}>change</span>
      </div>
    </div>
  );
}

describe("useChangeFits", () => {
  beforeEach(() => {
    resizeCallbacks.length = 0;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback); }
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    });
    const width = function (this: HTMLElement) { return Number(this.dataset.width ?? 0); };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: width });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: width });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  // search 100 + gap 8 + instrument 60 + gap 8 + ltp 50 + gap 8 + change 70
  it("keeps the change when the line holds the symbol, price and change", () => {
    render(<Line lineWidth={304} />);
    expect(screen.getByTestId("change")).not.toHaveAttribute("aria-hidden");
  });

  it("drops the change when the line is one pixel short", () => {
    render(<Line lineWidth={303} />);
    expect(screen.getByTestId("change")).toHaveAttribute("aria-hidden", "true");
  });

  it("brings the change back when the line widens", () => {
    const { rerender } = render(<Line lineWidth={200} />);
    expect(screen.getByTestId("change")).toHaveAttribute("aria-hidden", "true");
    rerender(<Line lineWidth={400} />);
    expect(screen.getByTestId("change")).not.toHaveAttribute("aria-hidden");
  });

  it("measures again when the line is resized", () => {
    render(<Line lineWidth={400} />);
    const line = screen.getByTestId("line");
    line.dataset.width = "150";
    act(() => {
      for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
    });
    expect(screen.getByTestId("change")).toHaveAttribute("aria-hidden", "true");
  });
});
