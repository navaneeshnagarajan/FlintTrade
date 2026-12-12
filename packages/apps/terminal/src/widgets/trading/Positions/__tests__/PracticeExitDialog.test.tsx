import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { getDefaultStore } from "jotai";
import { tickAtomFamily } from "@/atoms/marketAtoms";
import { tickKeyFor } from "@/lib/market";
import { PracticeExitDialog } from "../PracticeExitDialog";

const api = vi.hoisted(() => ({
  setPracticeLegExit: vi.fn(),
  setPracticePositionExit: vi.fn(),
  removePracticeExit: vi.fn(),
}));
vi.mock("@/services/practiceExits", () => api);
vi.mock("@/hooks/useWsBridge", () => ({ useTickSubscription: () => undefined }));

const leg = { symbol: "INFY", exchange: "NSE", product: "MIS" };

function setTick(symbol: string, ltp: number) {
  act(() => {
    getDefaultStore().set(tickAtomFamily(tickKeyFor(symbol, "NSE")), { ltp } as never);
  });
}

describe("PracticeExitDialog", () => {
  beforeEach(() => {
    api.setPracticeLegExit.mockReset();
    api.setPracticePositionExit.mockReset();
    api.removePracticeExit.mockReset();
  });

  it("sends the levels with the terminal's live price", async () => {
    api.setPracticeLegExit.mockResolvedValue({});
    const onChanged = vi.fn();
    const onClose = vi.fn();
    render(<PracticeExitDialog target={{ scope: "leg", leg, quantity: 10 }} existing={undefined} onClose={onClose} onChanged={onChanged} />);
    setTick("INFY", 100.5);
    expect(await screen.findByTestId("practice-exit-ltp")).toHaveTextContent("Live price 100.50");
    fireEvent.change(screen.getByLabelText("Stop loss"), { target: { value: "95" } });
    fireEvent.change(screen.getByLabelText("Trailing stop (points)"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Set exits" }));
    await waitFor(() => expect(api.setPracticeLegExit).toHaveBeenCalledWith(leg, { stop: 95, target: null, trail: 3 }, 100.5));
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the server's refusal and stays open", async () => {
    api.setPracticeLegExit.mockRejectedValue(new Error("Stop loss must be below the live price 100.00 for a long position."));
    const onClose = vi.fn();
    render(<PracticeExitDialog target={{ scope: "leg", leg, quantity: 10 }} existing={undefined} onClose={onClose} onChanged={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Stop loss"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Set exits" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Stop loss must be below the live price 100.00 for a long position.");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("checks the fields before sending", () => {
    render(<PracticeExitDialog target={{ scope: "leg", leg, quantity: 10 }} existing={undefined} onClose={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set exits" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Set a stop loss, a target or a trailing stop.");
    expect(api.setPracticeLegExit).not.toHaveBeenCalled();
  });

  it("sets a combined P&L exit in rupees with every leg's live price", async () => {
    api.setPracticePositionExit.mockResolvedValue({});
    const legs = [leg, { symbol: "TCS", exchange: "NSE", product: "MIS" }];
    render(<PracticeExitDialog target={{ scope: "position", legs }} existing={undefined} onClose={vi.fn()} onChanged={vi.fn()} />);
    setTick("INFY", 101);
    setTick("TCS", 202);
    fireEvent.change(screen.getByLabelText("Max loss (₹)"), { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "Set exits" }));
    await waitFor(() => expect(api.setPracticePositionExit).toHaveBeenCalledWith(
      legs,
      { stop: 2000, target: null, trail: null },
      { "NSE:INFY": 101, "NSE:TCS": 202 },
    ));
  });

  it("removes an existing exit", async () => {
    api.removePracticeExit.mockResolvedValue({});
    const existing = {
      exit_id: "E1", scope: "leg" as const, legs: [leg], stop: 95, target: null, trail: null,
      status: "ACTIVE" as const, reason: null, trigger_value: null, exit_order_ids: [], created_at: "", updated_at: "",
    };
    render(<PracticeExitDialog target={{ scope: "leg", leg, quantity: 10 }} existing={existing} onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.getByTestId("practice-exit-current")).toHaveTextContent("Now: SL 95.00");
    fireEvent.click(screen.getByRole("button", { name: "Remove exits" }));
    await waitFor(() => expect(api.removePracticeExit).toHaveBeenCalledWith("E1"));
  });
});
