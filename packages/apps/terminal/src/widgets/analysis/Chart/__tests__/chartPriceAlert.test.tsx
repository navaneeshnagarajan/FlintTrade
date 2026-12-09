import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

vi.mock("@/hooks/useTrackBehavior", () => ({
  useTrackBehavior: () => vi.fn(),
}));

vi.mock("@/services/api", () => ({
  searchSymbol: vi.fn().mockResolvedValue([]),
  getTicker: vi.fn().mockResolvedValue({ ltp: 142.5 }),
}));

vi.mock("@/lib/market", () => ({
  isMarketHours: vi.fn().mockReturnValue(false),
}));

import AlertsWidget from "@/widgets/utility/Alerts/AlertsWidget";
import { addChartPriceAlert } from "../chartOrderDispatch";

describe("chart price alert", () => {
  beforeEach(() => {
    localStorage.removeItem("flinttrade:alerts");
  });

  it("shows the chart alert in the Alerts widget", () => {
    addChartPriceAlert({
      symbol: "NIFTY 25900 CE",
      exchange: "NFO",
      price: 137.5,
      ltp: 142.5,
    });
    render(<AlertsWidget />);
    expect(screen.getByText("NIFTY 25900 CE")).toBeInTheDocument();
    expect(screen.getByLabelText("Target price: 137.50")).toBeInTheDocument();
  });
});
