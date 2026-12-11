import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ChartOrderChrome, type ChartOrderChromeProps } from "../ChartOrderChrome";
import { terminalCopy } from "@/lib/terminalCopy";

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
    expect(screen.getByRole("button", { name: terminalCopy("chart_add_order_at_price") })).toHaveAttribute("aria-disabled", "true");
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

  it("says only that there is no bid or ask for an enabled chip with no quote", async () => {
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
    expect(await screen.findByRole("tooltip")).toHaveTextContent(terminalCopy("chart_no_bid_ask"));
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

  describe("chart order entry details", () => {
    const contract: ChartOrderChromeProps = {
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      ltp: 142.5,
      bid: 120.5,
      ask: 121,
      lotSize: 65,
      lotVerified: true,
      viewportWidth: 2560,
      ordersState: "empty",
      onReloadOrders: () => undefined,
    };

    it("disables Buy and Sell on a stock chart with the core reason", async () => {
      const user = userEvent.setup();
      render(<ChartOrderChrome {...contract} symbol="RELIANCE" exchange="NSE" bid={null} ask={null} />);

      const sell = screen.getByRole("button", { name: "SELL" });
      expect(sell).toHaveAttribute("aria-disabled", "true");
      await user.hover(sell);
      const tip = await screen.findByRole("tooltip");
      expect(tip).toHaveTextContent(terminalCopy("chart_stock_orders_off"));
      expect(tip).not.toHaveTextContent(terminalCopy("chart_no_bid_ask"));
    });

    it("names the rail section Shortcuts", () => {
      render(<ChartOrderChrome {...contract} />);
      expect(screen.getAllByText(terminalCopy("chart_shortcuts")).length).toBeGreaterThan(0);
      expect(screen.queryByText("Keys")).not.toBeInTheDocument();
    });

    it("selects One-click when nothing blocks it and keeps Review otherwise", () => {
      const { rerender } = render(<ChartOrderChrome {...contract} oneClickBlock={null} />);
      fireEvent.click(screen.getByRole("radio", { name: "One-click" }));
      expect(screen.getByRole("radio", { name: "One-click" })).toHaveAttribute("data-state", "on");

      rerender(<ChartOrderChrome {...contract} oneClickBlock={terminalCopy("chart_one_click_unavailable_example")} />);
      fireEvent.click(screen.getByRole("radio", { name: "Review" }));
      fireEvent.click(screen.getByRole("radio", { name: "One-click" }));
      expect(screen.getByRole("radio", { name: "One-click" })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("radio", { name: "Review" })).toHaveAttribute("data-state", "on");
    });

    it("explains a blocked One-click in a tooltip", async () => {
      const user = userEvent.setup();
      const reason = terminalCopy("chart_one_click_unavailable_example");
      render(<ChartOrderChrome {...contract} oneClickBlock={reason} />);
      await user.hover(screen.getByRole("radio", { name: "One-click" }));
      expect(await screen.findByRole("tooltip")).toHaveTextContent(reason);
    });

    it("shows a tooltip on the add-order control", async () => {
      const user = userEvent.setup();
      render(<ChartOrderChrome {...contract} />);
      await user.hover(screen.getByRole("button", { name: terminalCopy("chart_add_order_at_price") }));
      expect(await screen.findByRole("tooltip")).toHaveTextContent(terminalCopy("chart_add_order_at_price"));
    });

    it("labels the placeholders that stand for a missing value", () => {
      render(<ChartOrderChrome {...contract} lotSize={null} lotVerified={false} />);
      expect(screen.getByRole("img", { name: terminalCopy("chart_value_missing", { field: "Lot size" }) })).toBeInTheDocument();
    });

    it("lets the lots field be cleared and restores it on blur", async () => {
      const user = userEvent.setup();
      render(<ChartOrderChrome {...contract} />);
      const field = screen.getByRole("textbox", { name: "Lots" });
      await user.clear(field);
      expect(field).toHaveValue("");
      await user.type(field, "3");
      expect(field).toHaveValue("3");
      await user.clear(field);
      await user.tab();
      expect(field).toHaveValue("3");
    });
  });
});

