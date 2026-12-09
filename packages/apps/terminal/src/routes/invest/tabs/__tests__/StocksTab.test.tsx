import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const refetch = vi.fn();

vi.mock("@/hooks/useStockScan", () => ({
  useStockScan: () => ({ data: undefined, isLoading: false, isError: true, refetch }),
}));

import { StocksTab } from "../StocksTab";

describe("StocksTab error state", () => {
  it("states that Core is not reachable and offers a retry", () => {
    render(<StocksTab />);

    expect(screen.getByText("Failed to load stock data.")).toBeInTheDocument();
    expect(screen.getByText("Core not reachable. Start Core, then retry.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/FlintTrade backend|port 5100/i);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
