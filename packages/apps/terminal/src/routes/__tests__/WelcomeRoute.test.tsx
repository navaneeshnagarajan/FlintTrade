/**
 * WelcomeRoute.test.tsx
 *
 * Smoke tests for the cinematic welcome screen.
 * Mocks framer-motion, stores, Magic UI, and Aceternity UI.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockNavigate,
  mockSetMode,
  mockAdoptSessionToken,
  mockSetLoggedIn,
  mockSetSetupRequired,
  mockSetLoggedOut,
  authState,
  settingsPersona,
  motionFlags,
} = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockSetMode: vi.fn(),
  mockAdoptSessionToken: vi.fn(),
  mockSetLoggedIn: vi.fn(),
  mockSetSetupRequired: vi.fn(),
  mockSetLoggedOut: vi.fn(),
  authState: { status: "setup-required" as string },
  settingsPersona: { value: "trader" as string },
  motionFlags: { reduced: true },
}));

vi.mock("react-router", () => ({
  useNavigate: () => mockNavigate,
  Link: ({ children, to, ...props }: Record<string, unknown>) => (
    <a href={String(to)} {...props}>{children as React.ReactNode}</a>
  ),
}));

vi.mock("framer-motion", () => ({
  motion: {
    div: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, variants: _v, transition: _t, whileHover: _w, layout: _l, ...rest } = props;
      return <div {...rest}>{children as React.ReactNode}</div>;
    },
    span: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <span {...rest}>{children as React.ReactNode}</span>;
    },
    button: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <button {...rest}>{children as React.ReactNode}</button>;
    },
    p: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <p {...rest}>{children as React.ReactNode}</p>;
    },
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/motion", () => ({
  motionConfig: {
    prefersReducedMotion: () => motionFlags.reduced,
    duration: { fast: 0.1, normal: 0.2, slow: 0.3 },
    ease: { enter: [0, 0, 1, 1], exit: [0, 0, 1, 1] },
    transitions: { fade: { duration: 0.2 } },
  },
}));

vi.mock("@/stores/themeStore", () => ({
  useThemeStore: vi.fn((selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      activeThemeId: "default",
      mode: "dark",
      setMode: vi.fn(),
    }),
  ),
}));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: Object.assign(
    vi.fn((selector: (state: Record<string, unknown>) => unknown) =>
      selector({ status: authState.status }),
    ),
    {
      getState: () => ({
        status: authState.status,
        setSetupRequired: mockSetSetupRequired,
        setLoggedOut: mockSetLoggedOut,
        setLoggedIn: mockSetLoggedIn,
      }),
      setState: vi.fn(),
    },
  ),
}));

vi.mock("@/stores/modeStore", () => ({
  useModeStore: Object.assign(() => ({}), {
    getState: () => ({ setMode: mockSetMode, adoptSessionToken: mockAdoptSessionToken }),
    setState: vi.fn(),
  }),
}));

vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: Object.assign(
    vi.fn((selector: (state: Record<string, unknown>) => unknown) =>
      selector({ persona: settingsPersona.value, name: "Trader" }),
    ),
    {
      getState: () => ({ persona: settingsPersona.value, name: "Trader" }),
      setState: vi.fn(),
    },
  ),
}));

vi.mock("@/components/brand/Logo", () => ({
  LogoIcon: ({ size }: { size: number }) => (
    <svg data-testid="logo-icon" width={size} height={size} />
  ),
}));

vi.mock("@/components/magicui/particles", () => ({
  Particles: () => <div data-testid="particles" />,
}));

vi.mock("@/components/magicui/shimmer-button", () => ({
  ShimmerButton: ({ children, ...props }: Record<string, unknown>) => (
    <button {...props}>{children as React.ReactNode}</button>
  ),
}));

vi.mock("@/components/aceternity/meteors", () => ({
  Meteors: () => <div data-testid="meteors" />,
}));

vi.mock("@/routes/LoginRoute", () => ({
  default: ({
    onUnfinishedSetup,
    totpRequired,
  }: {
    onUnfinishedSetup?: () => void;
    totpRequired?: boolean;
  }) => (
    <div data-testid="login-route" data-totp-required={String(totpRequired)}>
      {onUnfinishedSetup ? (
        <button type="button" aria-label="Start over unfinished setup" onClick={onUnfinishedSetup}>
          Unfinished setup — start over
        </button>
      ) : null}
    </div>
  ),
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { waitFor } from "@testing-library/react";
import { BRAND_REVEAL_TIMELINE, BRAND_SLOGAN_WORDS } from "@flinttrade/design-system/brand";

import { writePersistedAuthSession } from "@/lib/homeEntry";

import WelcomeRoute, { CINEMATIC_STEP_SCHEDULE, SLOGAN } from "../WelcomeRoute";

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("WelcomeRoute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    authState.status = "setup-required";
    settingsPersona.value = "trader";
    motionFlags.reduced = true;
  });

  it("renders the welcome heading", () => {
    render(<WelcomeRoute />);

    expect(screen.getByRole("heading", { name: "FlintTrade" })).toBeInTheDocument();
  });

  it("offers unfinished-setup start over on Welcome sign-in after a hatch bounce", async () => {
    authState.status = "logged-out";
    sessionStorage.setItem("flinttrade:greeted-today", new Date().toDateString());
    localStorage.setItem(
      "flinttrade:setup-progress",
      JSON.stringify({ accountCreated: true, currentStep: 1 }),
    );

    render(<WelcomeRoute />);

    await waitFor(() => {
      fireEvent.click(screen.getByLabelText("Start over unfinished setup"));
    });
    expect(mockNavigate).toHaveBeenCalledWith("/setup");
    localStorage.removeItem("flinttrade:setup-progress");
  });

  it("does not redirect incomplete setup back to /setup from Welcome", () => {
    authState.status = "logged-out";
    localStorage.setItem(
      "flinttrade:setup-progress",
      JSON.stringify({ accountCreated: true, currentStep: 1 }),
    );

    render(<WelcomeRoute />);

    expect(mockNavigate).not.toHaveBeenCalledWith("/setup", { replace: true });
    localStorage.removeItem("flinttrade:setup-progress");
  });

  it("restores a tab-scoped signed-in session when the update is not paused", async () => {
    authState.status = "unknown";
    writePersistedAuthSession({
      token: "jwt-alice",
      username: "alice",
      expiresAt: "2099-01-01T02:30:00Z",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { is_setup: true, migration_blocked: null },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<WelcomeRoute />);

    await waitFor(() =>
      expect(mockSetLoggedIn).toHaveBeenCalledWith(
        "jwt-alice",
        "alice",
        "2099-01-01T02:30:00Z",
      ),
    );
    expect(mockSetLoggedOut).not.toHaveBeenCalled();
    expect(mockAdoptSessionToken).toHaveBeenCalledWith("jwt-alice");
    expect(fetchSpy).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("shows the two-operator screen instead of starting the desk", async () => {
    authState.status = "unknown";
    writePersistedAuthSession({
      token: "jwt-alice",
      username: "alice",
      expiresAt: "2099-01-01T02:30:00Z",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { is_setup: true, migration_blocked: "two_operators" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<WelcomeRoute />);

    expect(await screen.findByRole("heading", { name: "FlintTrade couldn't finish updating" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open troubleshooting" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(mockSetLoggedIn).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps the migration block until a later status check succeeds", async () => {
    authState.status = "unknown";
    writePersistedAuthSession({
      token: "jwt-alice",
      username: "alice",
      expiresAt: "2099-01-01T02:30:00Z",
    });
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            status: "success",
            data: { is_setup: true, migration_blocked: "two_operators" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (calls === 2) {
        throw new Error("status unavailable");
      }
      return new Response(
        JSON.stringify({
          status: "success",
          data: { is_setup: true, migration_blocked: null },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    render(<WelcomeRoute />);

    expect(
      await screen.findByRole("heading", { name: "FlintTrade couldn't finish updating" }),
    ).toBeInTheDocument();
    expect(mockSetLoggedIn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("heading", { name: "FlintTrade couldn't finish updating" }),
    ).toBeInTheDocument();
    expect(mockSetLoggedIn).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(mockSetLoggedIn).toHaveBeenCalledWith(
        "jwt-alice",
        "alice",
        "2099-01-01T02:30:00Z",
      ),
    );
    expect(
      screen.queryByRole("heading", { name: "FlintTrade couldn't finish updating" }),
    ).not.toBeInTheDocument();
    fetchSpy.mockRestore();
  });

  it("restores sample-data Explore on Welcome remount when the hatch session is active", async () => {
    authState.status = "unknown";
    localStorage.setItem("flinttrade:demo-session", "active");
    localStorage.setItem(
      "flinttrade:mode",
      JSON.stringify({ state: { mode: "explore" }, version: 2 }),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    render(<WelcomeRoute />);

    await waitFor(() =>
      expect(mockSetLoggedIn).toHaveBeenCalledWith("demo-user", "Guest", ""),
    );
    expect(mockSetLoggedOut).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    localStorage.removeItem("flinttrade:demo-session");
    localStorage.removeItem("flinttrade:mode");
  });

  it("shows Get Started and Explore CTAs for setup-required users", () => {
    render(<WelcomeRoute />);

    expect(screen.getByText("Get Started")).toBeInTheDocument();
    expect(screen.getByLabelText("Try with example data without creating an account")).toBeInTheDocument();
  });

  it("Try with sample data enters Home in Explore mode (not ExploreRoute landing)", () => {
      render(<WelcomeRoute />);

      fireEvent.click(screen.getByLabelText("Try with example data without creating an account"));

      expect(mockSetMode).toHaveBeenCalledWith("explore");
      expect(mockSetLoggedIn).toHaveBeenCalledWith("demo-user", "Guest", "");
      expect(mockNavigate).toHaveBeenCalledWith("/home");
      expect(mockNavigate).not.toHaveBeenCalledWith("/explore");
    });

  it("degrades gracefully when the backend auth probe fails (no infinite 'Checking workspace…')", async () => {
    // Regression: previously the .catch only recovered in DEV, so a production
    // build with an unreachable backend hung on "Checking workspace…" forever
    // with no path to Explore. The probe must now surface the setup/Explore
    // actions in every build on failure.
    authState.status = "unknown";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("backend unreachable"));

    render(<WelcomeRoute />);

    await waitFor(() => expect(mockSetSetupRequired).toHaveBeenCalled());
    expect(fetchSpy).toHaveBeenCalledWith(
      "/ft-api/v1/auth/status",
      expect.objectContaining({ signal: expect.anything() }),
    );

    fetchSpy.mockRestore();
  });

  it("ignores an auth probe aborted by effect cleanup", async () => {
    authState.status = "unknown";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      }),
    );

    const { unmount } = render(<WelcomeRoute />);
    unmount();
    await Promise.resolve();
    await Promise.resolve();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(mockSetSetupRequired).not.toHaveBeenCalled();
    expect(mockSetLoggedOut).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("does not re-run logout for an operator who is already signed out", async () => {
    authState.status = "logged-out";
    sessionStorage.setItem("flinttrade:greeted-today", new Date().toDateString());
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "success", data: { is_setup: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<WelcomeRoute />);

    expect(await screen.findByTestId("login-route")).toBeInTheDocument();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await Promise.resolve();
    // setLoggedOut purges the query cache and remounts the app; calling it for
    // an already logged-out visitor looped the status probe.
    expect(mockSetLoggedOut).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps the daily greeting before sign-in for a returning operator", async () => {
    authState.status = "logged-out";
    sessionStorage.removeItem("flinttrade:greeted-today");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "success", data: { is_setup: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<WelcomeRoute />);

    fireEvent.click(await screen.findByRole("button", { name: "Welcome back" }));
    expect(await screen.findByTestId("login-route")).toBeInTheDocument();
    fetchSpy.mockRestore();
  });

  it("offers Skip intro while the intro plays and still plays it on the next visit", () => {
    motionFlags.reduced = false;

    const first = render(<WelcomeRoute />);
    expect(screen.queryByText("Get Started")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(screen.getByText("Get Started")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip intro" })).not.toBeInTheDocument();
    first.unmount();

    render(<WelcomeRoute />);
    expect(screen.queryByText("Get Started")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip intro" })).toBeInTheDocument();
  });

  it("logged-in trader continues to Terminal through its compatibility entry", async () => {
    authState.status = "logged-in";
    settingsPersona.value = "trader";
    render(<WelcomeRoute />);
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith("/trade", { replace: true });
    });
  });

  it("logged-in beginner continues to Terminal through its compatibility entry", async () => {
    authState.status = "logged-in";
    settingsPersona.value = "beginner";
    render(<WelcomeRoute />);
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith("/trade", { replace: true });
    });
  });

  it("logged-in investor continues to Terminal through its compatibility entry", async () => {
    authState.status = "logged-in";
    settingsPersona.value = "investor";
    render(<WelcomeRoute />);
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith("/trade", { replace: true });
    });
  });
});

describe("WelcomeRoute brand parity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.status = "setup-required";
    settingsPersona.value = "trader";
  });

  it("derives the slogan words from the design-system brand copy", () => {
    expect(SLOGAN.map((word) => word.text)).toEqual([...BRAND_SLOGAN_WORDS]);
  });

  it("renders every brand slogan word in the cinematic reveal", () => {
    render(<WelcomeRoute />);

    for (const word of BRAND_SLOGAN_WORDS) {
      expect(
        screen.getByText(
          (_, element) =>
            element?.tagName === "SPAN" &&
            (element.textContent === word || element.textContent === `${word}.`),
        ),
      ).toBeInTheDocument();
    }
  });

  it("renders the core value line and modes line", () => {
    render(<WelcomeRoute />);
    expect(
      screen.getByText(
        /Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Example runs on sample data without a broker\. Practice fills market orders on stocks and futures at the live price from a connected broker\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/sandbox testing/i)).not.toBeInTheDocument();
  });

  it("derives the step machine schedule from the shared reveal timeline", () => {
    expect(CINEMATIC_STEP_SCHEDULE).toEqual([
      [1, BRAND_REVEAL_TIMELINE.sequenceStartMs],
      [2, BRAND_REVEAL_TIMELINE.logoMs],
      [3, BRAND_REVEAL_TIMELINE.wordmarkMs],
      [4, BRAND_REVEAL_TIMELINE.sloganMs],
      [5, BRAND_REVEAL_TIMELINE.contentMs],
    ]);
    // Pin the millisecond values so a design-system timing change is a
    // conscious, reviewed decision on both surfaces.
    expect(CINEMATIC_STEP_SCHEDULE.map(([, ms]) => ms)).toEqual([1000, 2200, 3280, 4200, 5080]);
  });

  it("schedules the cinematic step timers with the timeline delays", () => {
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");

    render(<WelcomeRoute />);

    const delays = timeoutSpy.mock.calls.map((call) => call[1]);
    for (const [, ms] of CINEMATIC_STEP_SCHEDULE) {
      expect(delays).toContain(ms);
    }
    timeoutSpy.mockRestore();
  });
});
