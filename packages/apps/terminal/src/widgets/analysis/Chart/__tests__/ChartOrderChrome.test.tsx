import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ChartOrderChrome } from "../ChartOrderChrome";

describe("ChartOrderChrome", () => {
  it("keeps sell and buy visible and disabled on an index", () => {
    render(
      <ChartOrderChrome
        symbol="NIFTY"
        exchange="NSE_INDEX"
        ltp={null}
        bid={null}
        ask={null}
        lotSize={null}
        lotVerified={false}
        viewportWidth={2560}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    expect(screen.getByText("NIFTY is an index. Chart a contract to trade.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SELL" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "BUY" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "+" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("radio", { name: "Review" })).toHaveAttribute("data-state", "on");
  });

  it("shows the empty rail and a confirmed lot on a tradable contract", () => {
    render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={142.5}
        bid={120.5}
        ask={121}
        lotSize={65}
        lotVerified
        viewportWidth={2560}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "SELL 120.50" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("button", { name: "BUY 121.00" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByText("1 × 65")).toBeInTheDocument();
    expect(screen.getByText("No chart orders.")).toBeInTheDocument();
    expect(screen.getByText("Press B or S, or click + on the price scale.")).toBeInTheDocument();
    expect(screen.getByRole("complementary")).toHaveStyle({ width: "380px" });
  });

  it("shows quantity only and a 320px rail between 1400 and 1999px", () => {
    render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={142.5}
        bid={120.5}
        ask={121}
        lotSize={65}
        lotVerified
        viewportWidth={1440}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    expect(screen.getByText("65")).toBeInTheDocument();
    expect(screen.queryByText("1 × 65")).not.toBeInTheDocument();
    expect(screen.getByRole("complementary")).toHaveStyle({ width: "320px" });
  });

  it("opens the rail as a sheet under 1400px", () => {
    render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={142.5}
        bid={null}
        ask={null}
        lotSize={65}
        lotVerified
        viewportWidth={1280}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "Chart orders" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SELL" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "BUY" })).toBeInTheDocument();
  });

  it("shows the orders failure and loading lines", () => {
    const { rerender } = render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={null}
        bid={null}
        ask={null}
        lotSize={65}
        lotVerified
        viewportWidth={2560}
        ordersState="loading"
        onReloadOrders={() => undefined}
      />,
    );
    expect(screen.getByText("Loading orders…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SELL" })).toHaveAttribute("aria-disabled", "true");

    rerender(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={null}
        bid={null}
        ask={null}
        lotSize={65}
        lotVerified
        viewportWidth={2560}
        ordersState="error"
        onReloadOrders={() => undefined}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Orders not loaded. Order lines hidden.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });
});
