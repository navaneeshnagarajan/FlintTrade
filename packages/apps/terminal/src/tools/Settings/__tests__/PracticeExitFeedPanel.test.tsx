import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PracticeExitFeedPanel } from "../PracticeExitFeedPanel";

const api = vi.hoisted(() => ({
  getExitFeed: vi.fn(),
  grantExitFeed: vi.fn(),
  revokeExitFeed: vi.fn(),
}));
vi.mock("@/services/practiceExits", () => api);

const accounts = vi.hoisted(() => ({
  rows: [{ broker: "dhan", account_id: "A1", label: "Dhan main", status: "connected" }],
}));
vi.mock("@/stores/brokerStore", () => ({
  useBrokerStore: (select: (state: { accounts: unknown[] }) => unknown) => select({ accounts: accounts.rows }),
}));

const OFF = { revision: 0, active: false, policy: null, reads: 0, revoked: false, last_read_at: null, last_error: "" };

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PracticeExitFeedPanel />
    </QueryClientProvider>,
  );
}

describe("PracticeExitFeedPanel", () => {
  beforeEach(() => {
    api.getExitFeed.mockReset();
    api.grantExitFeed.mockReset();
    api.revokeExitFeed.mockReset();
  });

  it("turns the feed on for the connected account with bounded values", async () => {
    api.getExitFeed.mockResolvedValue(OFF);
    api.grantExitFeed.mockResolvedValue({ ...OFF, active: true });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(api.grantExitFeed).toHaveBeenCalledTimes(1));
    const [policy, revision] = api.grantExitFeed.mock.calls[0];
    expect(revision).toBe(0);
    expect(policy).toMatchObject({ selector: "dhan:A1", max_reads: 20000, interval_seconds: 5 });
    expect(policy.valid_until).toBeGreaterThan(Date.now() / 1000 + 5 * 3600);
    expect(policy.valid_until).toBeLessThanOrEqual(Date.now() / 1000 + 6 * 3600 + 1);
  });

  it("refuses an out-of-range duration without calling the server", async () => {
    api.getExitFeed.mockResolvedValue(OFF);
    renderPanel();
    await screen.findByRole("button", { name: "Turn on" });
    fireEvent.change(screen.getByLabelText("For (hours)"), { target: { value: "48" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose between 1 and 24 hours.");
    expect(api.grantExitFeed).not.toHaveBeenCalled();
  });

  it("shows an active feed and turns it off at its revision", async () => {
    api.getExitFeed.mockResolvedValue({
      ...OFF,
      revision: 3,
      active: true,
      reads: 12,
      policy: { selector: "dhan:A1", valid_until: Date.now() / 1000 + 3600, max_reads: 100, interval_seconds: 5 },
    });
    api.revokeExitFeed.mockResolvedValue(OFF);
    renderPanel();
    expect(await screen.findByTestId("exit-feed-on")).toHaveTextContent("12 of 100 reads used · every 5s");
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(api.revokeExitFeed).toHaveBeenCalledWith(3));
  });

  it("shows the server's sentence when the operator must sign in again", async () => {
    api.getExitFeed.mockRejectedValue(new Error("Sign in again on this computer to change the price feed."));
    renderPanel();
    expect(await screen.findByText("Sign in again on this computer to change the price feed.")).toBeInTheDocument();
  });
});
