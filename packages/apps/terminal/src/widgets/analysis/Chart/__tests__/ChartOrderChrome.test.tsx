import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

    expect(screen.getByRole("button", { name: "NIFTY is an index. Chart a contract to trade." })).toBeInTheDocument();
    expect(screen.queryByText("NIFTY is an index. Chart a contract to trade.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SELL" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "BUY" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "+" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("radio", { name: "Review" })).toHaveAttribute("data-state", "on");
  });

  it("shows the reason as an icon button whose tooltip repeats its label", async () => {
    const user = userEvent.setup();
    render(
      <ChartOrderChrome
        symbol="NIFTY"
        exchange="NSE_INDEX"
        ltp={null}
        bid={null}
        ask={null}
        lotSize={null}
        lotVerified={false}
        viewportWidth={1280}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    const reason = "NIFTY is an index. Chart a contract to trade.";
    await user.hover(screen.getByRole("button", { name: reason }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(reason);
  });

  it("omits the reason button on a tradable contract", () => {
    render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={142.5}
        bid={120.5}
        ask={121}
        lotSize={65}
        lotVerified
        viewportWidth={1280}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    expect(screen.queryByRole("button", { name: /Chart a contract to trade|lot size/i })).not.toBeInTheDocument();
  });

  it("gives a disabled chip the same sentence as the reason button", async () => {
    const user = userEvent.setup();
    render(
      <ChartOrderChrome
        symbol="NIFTY"
        exchange="NSE_INDEX"
        ltp={24150}
        bid={null}
        ask={null}
        lotSize={null}
        lotVerified={false}
        viewportWidth={2560}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    const reason = "NIFTY is an index. Chart a contract to trade.";
    await user.hover(screen.getByRole("button", { name: "SELL" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(reason);
    expect(screen.queryByText(/No bid or ask/)).not.toBeInTheDocument();
  });

  it("keeps the limit-at-LTP tooltip for an enabled chip with no quote", async () => {
    const user = userEvent.setup();
    render(
      <ChartOrderChrome
        symbol="NIFTY 25900 CE"
        exchange="NFO"
        ltp={142.5}
        bid={null}
        ask={null}
        lotSize={65}
        lotVerified
        viewportWidth={2560}
        ordersState="empty"
        onReloadOrders={() => undefined}
      />,
    );

    await user.hover(screen.getByRole("button", { name: "BUY" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("No bid or ask. Stages a limit at LTP 142.50.");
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
    expect(screen.queryByText(/Press B or S/)).not.toBeInTheDocument();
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
