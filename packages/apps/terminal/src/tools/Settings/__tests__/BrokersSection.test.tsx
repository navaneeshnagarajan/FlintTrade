/**
 * BrokersSection.test.tsx — the native broker connect UI (Phase 1 G4).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BrokerAccount } from "@/types/broker";

vi.mock("@/services/ftApi.native", () => ({
  listNativeBrokers: vi.fn(),
  listBrokerMcpCatalogue: vi.fn(),
  connectNativeAccount: vi.fn(),
  oauthStartNativeAccount: vi.fn(),
}));

vi.mock("@/services/brokerAccountsApi", () => ({
  listBrokerAccounts: vi.fn(),
  listNativeBrokerAccounts: vi.fn(),
  removeBrokerAccount: vi.fn(),
  reconnectBrokerAccount: vi.fn(),
  setPrimaryBrokerAccount: vi.fn(),
}));

import {
  listNativeBrokers,
  listBrokerMcpCatalogue,
  connectNativeAccount,
  oauthStartNativeAccount,
} from "@/services/ftApi.native";
import {
  listBrokerAccounts,
  listNativeBrokerAccounts,
  removeBrokerAccount,
  reconnectBrokerAccount,
  setPrimaryBrokerAccount,
} from "@/services/brokerAccountsApi";
import { useBrokerStore } from "@/stores/brokerStore";
import { useAuthStore } from "@/stores/authStore";
import { BrokersSection } from "../BrokersSection";
import { NativeCredentialsRequired } from "@/services/nativeAccountResult";
import { FtApiError } from "@/services/ftApi.helpers";

const BROKERS = [
  {
    adapter_id: "dhan",
    display_name: "Dhan",
    connectable: true,
    requires_static_ip: true,
    native_connect_blockers: [],
    sdk_pin: "dhanhq",
    sdk_attestation: {
      pin: "dhanhq",
      pinned_version: "2.2.0",
      installed_version: "2.2.0",
      status: "ok" as const,
    },
    oauth_redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
    postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    auth_methods: [
      {
        id: "oauth",
        label: "Log in with Dhan (OAuth)",
        kind: "oauth" as const,
        description: (
          "Approve a DhanHQ app-consent login. Register the shown redirect URL in your DhanHQ app; " +
          "Dhan redirects back with a tokenId that FlintTrade consumes for a 24h access token."
        ),
        fields: [
          { name: "api_key", label: "App ID", secret: false, required: true, help: "" },
          { name: "api_secret", label: "App secret", secret: true, required: true, help: "" },
        ],
      },
      {
        id: "access_token",
        label: "Access token",
        kind: "direct" as const,
        description: "Paste a token.",
        fields: [
          { name: "client_id", label: "Dhan client ID", secret: false, required: true, help: "" },
          { name: "access_token", label: "Access token", secret: true, required: true, help: "" },
        ],
      },
      {
        id: "pin_totp",
        label: "PIN + TOTP",
        kind: "direct" as const,
        description: "Mint a fresh 24h token from your PIN and authenticator code.",
        fields: [
          { name: "client_id", label: "Dhan client ID", secret: false, required: true, help: "" },
          { name: "pin", label: "PIN", secret: true, required: true, help: "" },
          { name: "totp", label: "6-digit TOTP", secret: false, required: true, help: "" },
        ],
      },
    ],
  },
  {
    adapter_id: "upstox",
    display_name: "Upstox",
    connectable: true,
    requires_static_ip: true,
    native_connect_blockers: [],
    sdk_pin: "upstox-python-sdk",
    sdk_attestation: {
      pin: "upstox-python-sdk",
      pinned_version: "2.28.0",
      installed_version: "2.28.0",
      status: "ok" as const,
    },
    oauth_redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
    postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/upstox",
    auth_methods: [
      {
        id: "oauth",
        label: "Log in with Upstox (OAuth)",
        kind: "oauth" as const,
        description: (
          "Approve on upstox.com. Add your outbound public IP under Primary/Secondary IP before using order APIs; " +
          "changing those IPs invalidates Upstox access tokens. Leave Notifier blank."
        ),
        fields: [
          { name: "api_key", label: "API key", secret: false, required: true, help: "" },
          { name: "api_secret", label: "API secret", secret: true, required: true, help: "" },
        ],
      },
      {
        id: "analytics_access_token",
        label: "Analytics access token (read-only)",
        kind: "direct" as const,
        description:
          "Paste the one-year Analytics Access Token from Upstox Developer → Apps. FlintTrade blocks writes.",
        fields: [
          { name: "client_id", label: "Client ID", secret: false, required: false, help: "" },
          { name: "access_token", label: "Analytics access token", secret: true, required: true, help: "" },
        ],
        credential_defaults: { read_only: "true", token_scope: "analytics" },
      },
    ],
  },
  {
    adapter_id: "kotakneo",
    display_name: "Kotak Neo",
    connectable: true,
    requires_static_ip: true,
    native_connect_blockers: [],
    sdk_pin: "kotakneoapi",
    sdk_attestation: {
      pin: "kotakneoapi",
      pinned_version: "3.0.7",
      installed_version: "3.0.7",
      status: "ok" as const,
    },
    auth_methods: [
      {
        id: "totp_mpin",
        label: "TOTP + MPIN",
        kind: "direct" as const,
        description: "Kotak NEO two-step 2FA.",
        fields: [
          {
            name: "access_token",
            label: "Trade API access token",
            secret: true,
            required: true,
            help: "Maps to the SDK consumer_key internally.",
          },
          { name: "mobile_number", label: "Mobile number", secret: false, required: true, help: "" },
          { name: "ucc", label: "UCC", secret: false, required: true, help: "" },
          { name: "totp", label: "TOTP", secret: false, required: true, help: "" },
          { name: "mpin", label: "MPIN", secret: true, required: true, help: "" },
        ],
      },
    ],
  },
  {
    adapter_id: "indmoney",
    display_name: "INDmoney",
    connectable: false,
    requires_static_ip: true,
    native_connect_blockers: [
      "Authoritative smart-parent cancellation discriminator",
      "Broker-native atomic reduce-only close primitive",
      "Live order-safety proof",
    ],
    auth_methods: [
      {
        id: "access_token",
        label: "Access token",
        kind: "direct" as const,
        description: (
          "Generate an access token on the INDstocks API dashboard and paste it here. Save your static " +
          "outbound IP before live algo orders; INDstocks resets tokens daily at 06:00 IST and allows " +
          "up to five active tokens."
        ),
        fields: [
          { name: "user_id", label: "User ID", secret: false, required: false, help: "" },
          {
            name: "access_token",
            label: "Access token",
            secret: true,
            required: true,
            help: "Generate a fresh INDstocks token after the daily 06:00 IST reset.",
          },
        ],
      },
    ],
  },
  {
    adapter_id: "groww",
    display_name: "Groww",
    connectable: false,
    requires_static_ip: true,
    native_connect_blockers: ["Broker-side market-data/API permission", "Live order-safety proof"],
    auth_methods: [
      {
        id: "api_key_totp",
        label: "API key + TOTP",
        kind: "direct" as const,
        description: "Enter the Groww Trade API key and current TOTP code.",
        fields: [
          { name: "user_id", label: "User ID", secret: false, required: false, help: "" },
          { name: "api_key", label: "API key", secret: true, required: true, help: "" },
          { name: "totp", label: "6-digit TOTP", secret: false, required: true, help: "" },
        ],
      },
      {
        id: "api_key_secret",
        label: "API key + secret",
        kind: "direct" as const,
        description: (
          "Enter the Groww Trade API key and secret from Groww Cloud/API Keys. Live order placement still " +
          "requires static outbound IP setup."
        ),
        fields: [
          { name: "api_key", label: "Groww Trade API key", secret: true, required: true, help: "" },
          { name: "api_secret", label: "Groww Trade API secret", secret: true, required: true, help: "" },
        ],
      },
    ],
  },
];

const MCP_BROKERS = [
  {
    adapter_id: "dhan",
    display_name: "Dhan",
    native: true,
    connectable: true,
    requires_static_ip: true,
    native_connect_blockers: [],
    mcp: {
      remote_url: "https://mcp.dhan.co/mcp",
      docs_url: "https://docs.dhanhq.co/mcp/",
      auth_mode: "Authorize through Dhan's hosted MCP flow from the client.",
      reauth: "Re-authorize in the MCP client when Dhan prompts for a fresh session.",
      read_only: false,
      trading_supported: true,
      login_steps: [
        "Add the Dhan remote MCP URL to a supported MCP client.",
        "Complete the Dhan browser authorisation and explicit consent flow opened by that client.",
        "Keep FlintTrade live orders on the gated native/native broker path.",
      ],
      use_cases: [
        "Portfolio and account review",
        "Market data, historical OHLC, option chain with Greeks, and live-feed lookup",
      ],
      cautions: [
        "Broker MCP trade tools are outside FlintTrade's in-process safety gate.",
        "Dhan's agent skill pack is reference/setup help; it does not establish a FlintTrade broker session.",
        "Dhan's documented skill guardrails require explicit confirmation before place/modify/cancel, use LIMIT defaults, and validate F&O lot sizes.",
      ],
      client_configs: [
        { id: "remote_url", label: "Claude / ChatGPT / custom connector", url: "https://mcp.dhan.co/mcp" },
        {
          id: "claude_code",
          label: "Claude Code CLI",
          command: "claude",
          args: ["mcp", "add", "--transport", "http", "dhan", "https://mcp.dhan.co/mcp"],
        },
        {
          id: "codex_cli",
          label: "Codex CLI",
          command: "codex",
          args: ["mcp", "add", "dhan", "--url", "https://mcp.dhan.co/mcp"],
        },
        {
          id: "cursor",
          label: "Cursor direct URL",
          url: "https://mcp.dhan.co/mcp",
          config: {
            mcpServers: {
              dhan: { url: "https://mcp.dhan.co/mcp" },
            },
          },
        },
        {
          id: "vscode_copilot",
          label: "VS Code direct URL",
          url: "https://mcp.dhan.co/mcp",
          config: {
            mcp: {
              servers: {
                dhan: { url: "https://mcp.dhan.co/mcp" },
              },
            },
          },
        },
        {
          id: "kiro",
          label: "Kiro direct URL",
          url: "https://mcp.dhan.co/mcp",
          config: {
            mcpServers: {
              dhan: { url: "https://mcp.dhan.co/mcp" },
            },
          },
        },
        {
          id: "opencode",
          label: "OpenCode remote OAuth",
          url: "https://mcp.dhan.co/mcp",
          config: {
            name: "dhan",
            type: "remote",
            url: "https://mcp.dhan.co/mcp",
            oauth: true,
          },
        },
        {
          id: "dhanhq_skill_pack",
          label: "DhanHQ agent skill pack",
          command: "skills",
          args: ["add", "dhan-oss/dhanhq-skills", "--skill", "dhanhq"],
        },
      ],
    },
  },
  {
    adapter_id: "upstox",
    display_name: "Upstox",
    native: true,
    connectable: true,
    requires_static_ip: true,
    native_connect_blockers: [],
    mcp: {
      remote_url: "https://mcp.upstox.com/mcp",
      docs_url: "https://upstox.com/developer/api-documentation/mcp-integration/",
      auth_mode: "Authorize through Upstox's hosted MCP flow from the client.",
      reauth: "Daily re-authorisation is required.",
      read_only: true,
      trading_supported: false,
      daily_reauthorization: true,
      login_steps: [
        "Install Node.js, then add the Upstox MCP configuration to Claude Desktop, ChatGPT, Cursor, or VS Code.",
        "Use an active, non-dormant Upstox account; dormant accounts cannot complete MCP authorisation.",
        "Complete the OAuth authorisation opened by that client.",
        "Repeat authorisation daily before relying on account context.",
        "Keep FlintTrade live orders on the gated native/native broker path.",
      ],
      use_cases: [
        "Read-only holdings, orders, positions, mutual funds, funds, and profile lookup",
        "Account-scoped portfolio composition, performance, risk, and buying-power analysis",
        "Individual stock research in the context of current holdings",
        "Technical indicator, chart, trend, market-quote, and market-context analysis",
        "Activity summaries, margins, historical trading information, and P&L overviews",
        "Portfolio beta and correlation studies against NIFTY over multi-year windows",
        "Professional investment-model reviews over the operator's current portfolio",
        "Board-meeting, AGM/EGM, corporate-governance, and hold-or-sell context checks",
      ],
      cautions: [
        "Upstox MCP cannot place, modify, or cancel orders.",
        "Treat AI-generated analysis as research support; verify critical data directly on Upstox before acting.",
        "Do not treat the hosted MCP as a FlintTrade live order path.",
        "If the MCP client starts the wrong Node.js/npx binary, configure full node and npx paths instead of relying on PATH.",
      ],
      client_configs: [
        {
          id: "remote_url",
          label: "ChatGPT / custom connector URL",
          url: "https://mcp.upstox.com/mcp",
          config: { name: "Upstox MCP", url: "https://mcp.upstox.com/mcp", developer_mode: true },
        },
        {
          id: "claude_cursor_mcp_remote",
          label: "Claude Desktop / Cursor mcp-remote",
          command: "npx",
          args: ["mcp-remote", "https://mcp.upstox.com/mcp"],
          config: {
            mcpServers: {
              "Upstox MCP": { command: "npx", args: ["mcp-remote", "https://mcp.upstox.com/mcp"] },
            },
          },
        },
        {
          id: "vscode_copilot",
          label: "VS Code GitHub Copilot",
          url: "https://mcp.upstox.com/mcp",
          config: { mcp: { inputs: [], servers: { "Upstox MCP": { url: "https://mcp.upstox.com/mcp" } } } },
        },
      ],
    },
  },
  {
    adapter_id: "groww",
    display_name: "Groww",
    native: true,
    connectable: false,
    requires_static_ip: true,
    native_connect_blockers: ["Broker-side market-data/API permission", "Live order-safety proof"],
    mcp: {
      remote_url: "https://mcp.groww.in/mcp",
      docs_url: "https://groww.in/updates/groww-mcp",
      auth_mode: "Authorize through Groww's hosted MCP flow from the client with explicit account permission.",
      reauth: "Grant access when the MCP client asks; Groww documents explicit permission rather than background sync.",
      read_only: false,
      trading_supported: true,
      login_steps: [
        "For Claude Pro, add a custom connector named GrowwMCP with the Groww MCP URL.",
        "For Cursor, VS Code, or Windsurf, add the mcp-remote configuration and install Node.js if needed.",
        "Confirm DDPI status before sell-order workflows.",
      ],
      use_cases: [
        "Portfolio performance, exposure, benchmark, and market-fall analysis",
        "F&O position, candle, expiry, and P&L analysis",
        "Smart order management in the external MCP client",
        "Market context and holdings near 52-week highs",
        "Stocks and F&O today; mutual funds, IPOs, bonds, and fundamental analysis are future broker scope",
      ],
      cautions: [
        "Sell orders through Groww MCP require DDPI authorisation.",
        "Groww describes MCP as early-stage and not investment advice; verify outputs before trading.",
        "Groww documents explicit permission, no background syncing, and no AI-server data storage for MCP access.",
        "Groww native token minting may require approving the API-key session in Groww Cloud before FlintTrade can log in.",
        "Groww native account reads and margin checks have passed with an approved key, but native connect stays disabled until market-data/API permissions, static IP setup, and order-safety verification pass.",
      ],
      client_configs: [
        {
          id: "remote_url",
          label: "Claude Pro custom connector",
          url: "https://mcp.groww.in/mcp",
          config: { name: "GrowwMCP", url: "https://mcp.groww.in/mcp" },
        },
        {
          id: "mcp_remote_cursor_vscode",
          label: "Cursor / VS Code / Windsurf mcp-remote",
          command: "npx",
          args: ["mcp-remote@0.1.18", "https://mcp.groww.in/mcp", "52155"],
          config: {
            mcpServers: {
              growwmcp: {
                command: "npx",
                args: ["mcp-remote@0.1.18", "https://mcp.groww.in/mcp", "52155"],
              },
            },
          },
        },
      ],
    },
  },
];

function renderSection(pollAccounts?: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    ...render(
      <QueryClientProvider client={qc}>
        <BrokersSection pollAccounts={pollAccounts} />
      </QueryClientProvider>,
    ),
    queryClient: qc,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function submitDhanAccessToken(accountId: string, accountLabel = "") {
  fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
  fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
  fireEvent.click(screen.getByRole("combobox", { name: /login method/i }));
  fireEvent.click(await screen.findByRole("option", { name: "Access token" }));
  fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: accountId } });
  if (accountLabel) {
    fireEvent.change(screen.getByLabelText(/account label/i), { target: { value: accountLabel } });
  }
  fireEvent.change(screen.getByLabelText("Dhan client ID"), { target: { value: accountId } });
  fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "TOK" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
}

function makeNativeAccount(overrides: Partial<BrokerAccount> = {}): BrokerAccount {
  return {
    account_id: "D1",
    broker: "dhan",
    label: "Dhan",
    status: "connected",
    connected_at: null,
    error_message: null,
    is_primary: false,
    source: "native",
    read_smoke_ok: true,
    ...overrides,
  };
}

function makeGatewayAccount(overrides: Partial<BrokerAccount> = {}): BrokerAccount {
  return {
    account_id: "GW1",
    broker: "zerodha",
    label: "Zerodha Main",
    status: "connected",
    connected_at: null,
    error_message: null,
    is_primary: false,
    source: "gateway",
    ...overrides,
  };
}

function setClipboard(writeText?: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
}

describe("BrokersSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setClipboard();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue(MCP_BROKERS);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue([]);
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue([]);
    // The broker store is a module singleton; reset it so a seeded gateway
    // account from one test never leaks into the next.
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
    useAuthStore.setState({
      status: "logged-in",
      token: "settings-session",
      reauthToken: null,
      username: "settings-user",
      sessionGeneration: 1,
    });
  });

  it("can consume AppLayout's account snapshot without mounting another poll", async () => {
    renderSection(false);

    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());
    expect(listBrokerAccounts).not.toHaveBeenCalled();
  });

  it("polls accounts by default for setup callers outside AppLayout", async () => {
    renderSection();

    await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(1));
  });

  it("shows Connected (read) for Dhan and Neo — never a live-order claim", async () => {
    useBrokerStore.setState({
      accounts: [
        makeNativeAccount({ account_id: "D1", broker: "dhan", label: "Dhan" }),
        makeNativeAccount({ account_id: "N1", broker: "kotakneo", label: "Neo" }),
      ],
    });
    renderSection(false);
    expect(await screen.findAllByText(/Connected \(read\)/)).not.toHaveLength(0);
    expect(screen.getByText("Dhan · Connected (read)")).toBeInTheDocument();
    expect(screen.getByText(/Kotak Neo · Connected \(read\)/)).not.toHaveTextContent(/API smoke/i);
    expect(screen.getByText("Kotak Neo · Connected (read) · Read only. Live orders can't be sent to the broker.")).toBeInTheDocument();
    expect(screen.getByText("Dhan · Connected (read)")).toBeInTheDocument();
    expect(screen.queryByText(/ · connected$/)).not.toBeInTheDocument();
  });

  it("shows the section heading and empty connected-accounts state", async () => {
    renderSection();
    expect(screen.getByRole("heading", { name: "Brokers" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/No broker accounts connected/i)).toBeInTheDocument());
    expect(screen.getByText("No connected broker accounts are listed.")).toBeInTheDocument();
    expect(screen.getByText(/Connecting an account does not enable live orders/i)).toBeInTheDocument();
    expect(screen.queryByText(/native-session support/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Native connection options/i)).not.toBeInTheDocument();
  });

  it("does not expose retired account snapshots as managed native accounts", async () => {
    useBrokerStore.setState({ accounts: [makeGatewayAccount()], activeAccountId: "gateway:zerodha:GW1" });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());
    expect(screen.queryByText("Gateway accounts")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /disconnect zerodha main/i })).not.toBeInTheDocument();
    expect(screen.getByText("No connected broker accounts are listed.")).toBeInTheDocument();
    expect(setPrimaryBrokerAccount).not.toHaveBeenCalled();
    expect(removeBrokerAccount).not.toHaveBeenCalled();
  });

  it("shows SDK readiness for the selected native broker", async () => {
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));

    expect(screen.getByTestId("native-broker-sdk-status")).toHaveTextContent("SDK readiness");
    expect(screen.getByTestId("native-broker-sdk-status")).toHaveTextContent("dhanhq 2.2.0 OK");
  });

  it("blocks native connect when the selected broker SDK is not attested", async () => {
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ...BROKERS[0],
        sdk_attestation: {
          pin: "dhanhq",
          pinned_version: "2.2.0",
          installed_version: null,
          status: "missing" as const,
        },
      },
    ]);
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));

    expect(screen.getByTestId("native-broker-sdk-status")).toHaveTextContent("dhanhq 2.2.0 missing");
    expect(screen.getByText(/sync dependencies before connecting/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /log in with dhan/i })).toBeDisabled();
  });









  it("optimistically drops a removed native account from the store (finding #2 — no resurrection)", async () => {
    // A removed native account must leave the write-target store immediately so
    // the next account poll's last-good preservation cannot resurrect it as a
    // live write target while its source route refreshes.
    const nativeAccount = makeNativeAccount({ account_id: "D1", broker: "dhan", label: "Dhan" });
    (listBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([nativeAccount])
      .mockResolvedValue([]);
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    useBrokerStore.setState({
      accounts: [nativeAccount],
      activeAccountId: "native:dhan:D1",
    });

    renderSection();

    const disconnect = await screen.findByRole("button", { name: /disconnect dhan d1/i });
    fireEvent.click(disconnect);

    await waitFor(() =>
      expect(removeBrokerAccount).toHaveBeenCalledWith(
        expect.objectContaining({ source: "native", broker: "dhan", account_id: "D1" }),
        expect.any(String),
      ),
    );
    await waitFor(() => expect(useBrokerStore.getState().accounts).toHaveLength(0));
    expect(useBrokerStore.getState().activeAccountId).toBeNull();
  });

  it("shows hosted MCP setup without promoting Groww to native connect", async () => {
    renderSection();
    await waitFor(() => expect(listBrokerMcpCatalogue).toHaveBeenCalled());

    expect(await screen.findByText("Broker MCP assistants")).toBeInTheDocument();
    expect(screen.queryByTestId("native-connect-blockers")).not.toBeInTheDocument();
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("Read-only");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("Static IP for live API orders");
    expect(screen.getByText(/active, non-dormant Upstox account/)).toBeInTheDocument();
    expect(screen.getByText("Repeat authorisation daily before relying on account context.")).toBeInTheDocument();
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent(
      "Upstox MCP cannot place, modify, or cancel orders.",
    );
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent(
      "gated native/native broker path",
    );
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent(
      "not treat the hosted MCP as a FlintTrade live order path",
    );
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("verify critical data");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("full node and npx paths");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("market-quote");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("historical trading information");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("Portfolio beta");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("Professional investment-model");
    expect(screen.getByTestId("broker-mcp-upstox")).toHaveTextContent("corporate-governance");
    expect(screen.getByText("Add the Dhan remote MCP URL to a supported MCP client.")).toBeInTheDocument();
    expect(screen.getByTestId("broker-mcp-dhan-claude_code")).toHaveTextContent(
      "claude mcp add --transport http dhan https://mcp.dhan.co/mcp",
    );
    expect(screen.getByTestId("broker-mcp-dhan-codex_cli")).toHaveTextContent(
      "codex mcp add dhan --url https://mcp.dhan.co/mcp",
    );
    expect(screen.getByTestId("broker-mcp-dhan-cursor")).toHaveTextContent("mcpServers");
    expect(screen.getByTestId("broker-mcp-dhan-vscode_copilot")).toHaveTextContent("VS Code direct URL");
    expect(screen.getByTestId("broker-mcp-dhan-vscode_copilot")).toHaveTextContent("mcp");
    expect(screen.getByTestId("broker-mcp-dhan-kiro")).toHaveTextContent("Kiro direct URL");
    expect(screen.getByTestId("broker-mcp-dhan-opencode")).toHaveTextContent("OpenCode remote OAuth");
    expect(screen.getByTestId("broker-mcp-dhan-opencode")).toHaveTextContent("oauth");
    expect(screen.getByTestId("broker-mcp-dhan-dhanhq_skill_pack")).toHaveTextContent(
      "skills add dhan-oss/dhanhq-skills --skill dhanhq",
    );
    expect(screen.getByTestId("broker-mcp-dhan")).toHaveTextContent("LIMIT defaults");
    expect(screen.getByTestId("broker-mcp-dhan")).toHaveTextContent("F&O lot sizes");
    expect(screen.getByTestId("broker-mcp-dhan")).toHaveTextContent("Static IP for live API orders");
    expect(screen.getByTestId("broker-mcp-upstox-vscode_copilot")).toHaveTextContent("VS Code GitHub Copilot");
    expect(screen.getAllByText("https://mcp.groww.in/mcp").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("broker-mcp-groww-remote_url")).toHaveTextContent("GrowwMCP");
    expect(screen.getByText("npx mcp-remote@0.1.18 https://mcp.groww.in/mcp 52155")).toBeInTheDocument();
    expect(screen.getByTestId("broker-mcp-groww-mcp_remote_cursor_vscode")).toHaveTextContent("mcpServers");
    expect(screen.getByTestId("broker-mcp-groww-mcp_remote_cursor_vscode")).toHaveTextContent("growwmcp");
    expect(screen.getByTestId("broker-mcp-groww-mcp_remote_cursor_vscode")).toHaveTextContent("Windsurf");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("Native unavailable");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent(
      "Native blockers: Broker-side market-data/API permission and Live order-safety proof",
    );
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("Static IP for live API orders");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("early-stage");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("no background syncing");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("no AI-server data storage");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("API-key session in Groww Cloud");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("market-data/API permissions");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("static IP setup");
    expect(screen.getByTestId("broker-mcp-groww")).toHaveTextContent("future broker scope");
    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    expect(await screen.findByRole("option", { name: "Dhan" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Groww/ })).not.toBeInTheDocument();
  });

  it("reports MCP setup copy success only after the clipboard write succeeds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard(writeText);

    renderSection();
    await screen.findByText("Broker MCP assistants");

    fireEvent.click(screen.getByRole("button", { name: "Copy Upstox MCP URL" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://mcp.upstox.com/mcp"));
    expect(await screen.findByText("Upstox MCP URL copied.")).toBeInTheDocument();
  });

  it("does not claim MCP setup copy success when the clipboard write fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
    setClipboard(writeText);

    renderSection();
    await screen.findByText("Broker MCP assistants");

    fireEvent.click(screen.getByRole("button", { name: "Copy Upstox MCP URL" }));

    expect(
      await screen.findByText("Upstox MCP URL could not be copied. Select and copy it manually."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Upstox MCP URL copied.")).not.toBeInTheDocument();
  });

  it("shows retry-later broker login failures without asking for fresh login", async () => {
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeNativeAccount({
        account_id: "D1",
        broker: "dhan",
        label: "Dhan",
        status: "disconnected",
        login_retryable: true,
        error_message: "Broker login is temporarily unavailable; retry later.",
      }),
    ]);

    renderSection();

    await waitFor(() => expect(screen.getByText(/dhan.*retry later/i)).toBeInTheDocument());
    expect(screen.getByText(/temporarily unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/needs fresh login/i)).not.toBeInTheDocument();
  });

  it("labels connected read-only native sessions", async () => {
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeNativeAccount({
        account_id: "DHRO",
        broker: "dhan",
        label: "Dhan Analytics",
        read_only: true,
      }),
    ]);

    renderSection();

    await waitFor(() => expect(screen.getByText(/dhan.*read-only.*connected/i)).toBeInTheDocument());
  });

  it("connects a direct-credential account (Dhan access token)", async () => {
    (connectNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({ connected: true, login: "ok" });
    const refreshedAccount = makeNativeAccount({ account_id: "1234567890" });
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([refreshedAccount]);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());
    expect(listBrokerAccounts).not.toHaveBeenCalled();

    await submitDhanAccessToken("1234567890", "Dhan swing");

    await waitFor(() =>
      expect(connectNativeAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          adapter_id: "dhan",
          account_id: "1234567890",
          label: "Dhan swing",
          credentials: { client_id: "1234567890", access_token: "TOK" },
        }),
        expect.any(String),
      ),
    );
    expect(await screen.findByText(/Dhan account 1234567890 connected/i)).toBeInTheDocument();
    await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([refreshedAccount]));
  });

  it.each(["unmount", "retire-session"] as const)(
    "does not apply a manual account refresh after %s",
    async (boundary) => {
      const refresh = deferred<BrokerAccount[]>();
      (connectNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({ connected: true, login: "ok" });
      (listBrokerAccounts as ReturnType<typeof vi.fn>).mockReturnValue(refresh.promise);
      const view = renderSection(false);
      await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

      await submitDhanAccessToken("STALE1");
      await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(1));

      if (boundary === "unmount") {
        view.unmount();
      } else {
        act(() => useAuthStore.getState().setPinRequired());
      }

      await act(async () => {
        refresh.resolve([makeNativeAccount({ account_id: "STALE1" })]);
        await refresh.promise;
        await Promise.resolve();
      });

      expect(useBrokerStore.getState().accounts).toEqual([]);
      if (boundary === "unmount") {
        expect(view.queryClient.getQueryData(["broker", "accounts"])).not.toEqual([
          expect.objectContaining({ account_id: "STALE1" }),
        ]);
      }
    },
  );

  it("does not let a cancelled AppLayout poll resurrect a disconnected account", async () => {
    const account = makeNativeAccount({ account_id: "STALE-POLL", broker: "dhan", is_primary: false });
    const stalePoll = deferred<BrokerAccount[]>();
    (listBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(stalePoll.promise)
      .mockResolvedValueOnce([]);
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    useBrokerStore.setState({ accounts: [account], activeAccountId: "native:dhan:STALE-POLL" });
    const { queryClient } = renderSection(false);
    await waitFor(() => expect(screen.getByLabelText(/disconnect dhan STALE-POLL/i)).toBeInTheDocument());

    const staleResult = queryClient.fetchQuery({
      queryKey: ["broker", "accounts"],
      queryFn: ({ signal }) => listBrokerAccounts([account], signal),
      retry: false,
    }).catch(() => undefined);
    await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByLabelText(/disconnect dhan STALE-POLL/i));
    await waitFor(() => expect(removeBrokerAccount).toHaveBeenCalled());
    await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([]));

    await act(async () => {
      stalePoll.resolve([account]);
      await stalePoll.promise;
      await staleResult;
      await Promise.resolve();
    });
    expect(useBrokerStore.getState().accounts).toEqual([]);
    expect(queryClient.getQueryData(["broker", "accounts"])).toEqual([]);
  });

  it("launches OAuth for Dhan app-consent logins", async () => {
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    expect(screen.getByDisplayValue("http://127.0.0.1:5100/api/v1/native/oauth/callback")).toBeInTheDocument();
    expect(screen.getByDisplayValue("http://127.0.0.1:5100/api/v1/native/postbacks/dhan")).toBeInTheDocument();
    expect(screen.getByText(/Dhan redirects back with a tokenId/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHANCLIENT1" } });
    fireEvent.change(screen.getByLabelText(/account label/i), { target: { value: "Dhan OAuth" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });
    fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));

    await waitFor(() =>
      expect(oauthStartNativeAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          adapter_id: "dhan",
          account_id: "DHANCLIENT1",
          label: "Dhan OAuth",
          api_key: "APPID",
          api_secret: "SECRET",
        }),
        expect.any(String),
      ),
    );
    expect(openSpy).toHaveBeenCalledWith(expect.stringContaining("auth.dhan.co"), "_blank", "noopener");
    expect(screen.getByText(/Postback .* is optional/i)).toBeInTheDocument();
  });

  it("does not open or poll an OAuth approval after its auth session retires", async () => {
    const started = deferred<{
      auth_url: string;
      state: string;
      redirect_uri: string;
      postback_uri: string;
    }>();
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockReturnValue(started.promise);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-OLD" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });
    fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
    await waitFor(() => expect(oauthStartNativeAccount).toHaveBeenCalledTimes(1));

    useAuthStore.setState({
      status: "logged-in",
      token: "replacement-session",
      reauthToken: null,
      username: "replacement-user",
      sessionGeneration: 2,
    });
    await act(async () => {
      started.resolve({
        auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=OLD",
        state: "OLD",
        redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
        postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
      });
      await started.promise;
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByRole("button", { name: /log in with dhan/i })).not.toBeDisabled());
    expect(openSpy).not.toHaveBeenCalled();
    expect(listNativeBrokerAccounts).not.toHaveBeenCalled();
    expect(useBrokerStore.getState().accounts).toEqual([]);
  });

  it("bounds a Settings OAuth completion poll until the connected account appears", async () => {
    const connectedAccount = makeNativeAccount({ account_id: "DHAN-LATE" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([connectedAccount]);
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-LATE" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(2));
      expect(useBrokerStore.getState().accounts).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(3));
      expect(useBrokerStore.getState().accounts).toEqual([connectedAccount]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(3);
      expect(listBrokerAccounts).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a pending OAuth handshake alive across an unrelated account mutation", async () => {
    const existingAccount = makeNativeAccount({
      account_id: "EXISTING",
      broker: "dhan",
      is_primary: false,
    });
    const oauthAccount = makeNativeAccount({ account_id: "DHAN-LATE", broker: "dhan" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([existingAccount])
      .mockResolvedValueOnce([existingAccount, oauthAccount]);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([existingAccount]);
    (setPrimaryBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    useBrokerStore.setState({ accounts: [existingAccount], activeAccountId: null });
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-LATE" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByLabelText(/set dhan EXISTING as primary/i));
      await waitFor(() => expect(setPrimaryBrokerAccount).toHaveBeenCalled());
      await waitFor(() => expect(listBrokerAccounts).toHaveBeenCalledTimes(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([existingAccount, oauthAccount]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps every pending OAuth target alive when a second approval starts", async () => {
    const dhanAccount = makeNativeAccount({ account_id: "DHAN-LATE", broker: "dhan" });
    const firstAccount = makeNativeAccount({ account_id: "DHAN-FIRST", broker: "dhan" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
        state: "DHAN-STATE",
        redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
        postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
      })
      .mockResolvedValueOnce({
        auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C2",
        state: "DHAN-FIRST-STATE",
        redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
        postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
      });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([firstAccount])
      .mockResolvedValueOnce([firstAccount, dhanAccount]);
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-LATE" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-FIRST" } });
      fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
      fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));

      // A second approval joins the existing sequential coordinator. It must
      // not abort or overlap the in-flight/next scheduled native-source read.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([firstAccount]));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([firstAccount, dhanAccount]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not publish an old-session OAuth refresh into a replacement session", async () => {
    const oldRefresh = deferred<BrokerAccount[]>();
    const oldAccount = makeNativeAccount({ account_id: "DHAN-OLD", broker: "dhan" });
    const replacementAccount = makeNativeAccount({ account_id: "DHAN-NEW", broker: "dhan" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=OLD",
        state: "OLD",
        redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
        postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
      })
      .mockResolvedValueOnce({
        auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=NEW",
        state: "NEW",
        redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
        postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
      });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(oldRefresh.promise)
      .mockResolvedValueOnce([replacementAccount]);
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-OLD" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      useAuthStore.setState({
        status: "logged-in",
        token: "replacement-session",
        reauthToken: null,
        username: "replacement-user",
        sessionGeneration: 2,
      });
      fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-NEW" } });
      fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
      fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(oauthStartNativeAccount).toHaveBeenCalledTimes(2));

      await act(async () => {
        oldRefresh.resolve([oldAccount]);
        await oldRefresh.promise;
        await Promise.resolve();
      });
      expect(useBrokerStore.getState().accounts).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([replacementAccount]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("scrubs retired snapshots from both canonical cache and store when native OAuth publishes", async () => {
    const staleGateway = makeGatewayAccount({ account_id: "REMOVED-GATEWAY" });
    const currentGateway = makeGatewayAccount({ account_id: "CURRENT-GATEWAY" });
    const oauthAccount = makeNativeAccount({ account_id: "DHAN-LATE", broker: "dhan" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([oauthAccount]);
    useBrokerStore.setState({ accounts: [staleGateway], activeAccountId: null });
    vi.spyOn(window, "open").mockReturnValue(null);
    const { queryClient } = renderSection(false);
    queryClient.setQueryData(["broker", "accounts"], [currentGateway]);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-LATE" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });
    fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));

    await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([oauthAccount]));
    expect(queryClient.getQueryData(["broker", "accounts"])).toEqual([oauthAccount]);
  });

  it("waits for a slow OAuth refresh before starting the next sequential read", async () => {
    const firstRefresh = deferred<BrokerAccount[]>();
    const connectedAccount = makeNativeAccount({ account_id: "DHAN-LATE" });
    const refreshSignals: AbortSignal[] = [];
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mockImplementation(
      (signal?: AbortSignal) => {
        if (signal) refreshSignals.push(signal);
        return refreshSignals.length === 1
          ? firstRefresh.promise
          : Promise.resolve([connectedAccount]);
      },
    );
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-LATE" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1);
      expect(refreshSignals[0]?.aborted).toBe(false);

      await act(async () => {
        firstRefresh.resolve([]);
        await firstRefresh.promise;
        await Promise.resolve();
      });
      expect(useBrokerStore.getState().accounts).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([connectedAccount]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops failed Settings OAuth reads at the absolute approval-window boundary", async () => {
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("approval pending"));
    useBrokerStore.setState({
      accounts: [makeNativeAccount({ account_id: "DHAN-PENDING", broker: "dhan" })],
      activeAccountId: "native:dhan:DHAN-PENDING",
    });
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-PENDING" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(15);
      for (const [signal] of (listNativeBrokerAccounts as ReturnType<typeof vi.fn>).mock.calls) {
        expect(signal).toBeInstanceOf(AbortSignal);
        expect((signal as AbortSignal).aborted).toBe(false);
      }

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(15);
      expect(listBrokerAccounts).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts an OAuth account found by the final allowed refresh", async () => {
    const connectedAccount = makeNativeAccount({ account_id: "DHAN-FINAL", broker: "dhan" });
    (oauthStartNativeAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth_url: "https://auth.dhan.co/login/consentApp-login?consentAppId=C1",
      state: "S",
      redirect_uri: "http://127.0.0.1:5100/api/v1/native/oauth/callback",
      postback_uri: "http://127.0.0.1:5100/api/v1/native/postbacks/dhan",
    });
    (listNativeBrokerAccounts as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([connectedAccount]);
    vi.spyOn(window, "open").mockReturnValue(null);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    fireEvent.click(await screen.findByRole("option", { name: "Dhan" }));
    fireEvent.change(screen.getByLabelText(/account id/i), { target: { value: "DHAN-FINAL" } });
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "APPID" } });
    fireEvent.change(screen.getByLabelText("App secret"), { target: { value: "SECRET" } });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: /log in with dhan/i }));
      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(56_000);
      });

      await waitFor(() => expect(listNativeBrokerAccounts).toHaveBeenCalledTimes(15));
      await waitFor(() => expect(useBrokerStore.getState().accounts).toEqual([connectedAccount]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("cannot switch broker or login method while a connection is in flight", async () => {
    const pending = deferred<{ connected: boolean; login: string }>();
    (connectNativeAccount as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending.promise);
    renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());
    await submitDhanAccessToken("PENDING-FIXTURE");
    await waitFor(() => expect(connectNativeAccount).toHaveBeenCalled());
    try {
      expect(screen.getByRole("combobox", { name: /^Broker$/i })).toBeDisabled();
      expect(screen.getByRole("combobox", { name: /login method/i })).toBeDisabled();
      expect(screen.getByLabelText("Access token")).toHaveValue("TOK");
    } finally {
      await act(async () => { pending.resolve({ connected: true, login: "ok" }); });
    }
  });

  it("reuses the logical connect key after a lost response and component remount", async () => {
    const connect = connectNativeAccount as ReturnType<typeof vi.fn>;
    connect.mockRejectedValueOnce(new TypeError("Lost connection response"))
      .mockResolvedValueOnce({ connected: true, login: "ok" });
    const first = renderSection(false);
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());
    await submitDhanAccessToken("RETRY-FIXTURE");
    expect(await screen.findByText("Lost connection response")).toBeInTheDocument();
    const originalKey = connect.mock.calls[0][1];
    first.unmount();
    renderSection(false);
    await waitFor(() => expect(screen.getByRole("combobox", { name: /broker/i })).toBeInTheDocument());
    await submitDhanAccessToken("RETRY-FIXTURE");
    expect(await screen.findByText(/RETRY-FIXTURE connected/)).toBeInTheDocument();
    expect(connect.mock.calls).toHaveLength(2);
    expect(connect.mock.calls[1][1]).toBe(originalKey);
  });

  it("lists exactly Dhan and Kotak Neo, with no Coming soon tag", async () => {
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Dhan", "Kotak Neo"]);
    for (const option of options) expect(option).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it("keeps Kotak Neo selectable for Connected (read) when the catalogue marks it unconnectable", async () => {
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(
      BROKERS.map((broker) =>
        broker.adapter_id === "kotakneo" ? { ...broker, connectable: false } : broker,
      ),
    );
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    const kotak = await screen.findByRole("option", { name: "Kotak Neo" });
    expect(kotak).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("option", { name: /Kotak Neo.*Coming soon/i })).not.toBeInTheDocument();
    fireEvent.click(kotak);
    expect(screen.getByRole("combobox", { name: /broker/i })).toHaveTextContent("Kotak Neo");
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it("hides brokers that cannot connect, even when the catalogue marks them connectable", async () => {
    renderSection();
    await waitFor(() => expect(listNativeBrokers).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("combobox", { name: /broker/i }));
    await screen.findByRole("option", { name: "Dhan" });
    for (const name of ["Upstox", "INDmoney", "Groww"]) {
      expect(screen.queryByRole("option", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId("native-connect-blockers")).not.toBeInTheDocument();
  });
});

describe("BrokersSection — re-authentication (G5/G7)", () => {
  const STALE_ACCOUNT = makeNativeAccount({
    account_id: "1234567890",
    broker: "dhan",
    label: "Dhan",
    status: "token_expired",
    needs_relogin: true,
    error_message: "login-failed: Dhan login requires an access_token",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockResolvedValue(MCP_BROKERS);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([STALE_ACCOUNT]);
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  it("shows the needs-fresh-login state with the actionable reason", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText(/needs fresh login/i)).toBeInTheDocument());
    expect(screen.getByText(/login-failed: Dhan login requires an access_token/i)).toBeInTheDocument();
  });

  it("one-click re-authenticate replays the stored credentials", async () => {
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue({ has_session: true });
    renderSection();
    await waitFor(() => expect(screen.getByLabelText(/re-authenticate dhan/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/re-authenticate dhan/i));
    await waitFor(() =>
      expect(reconnectBrokerAccount).toHaveBeenCalledWith(
        expect.objectContaining({ source: "native", broker: "dhan", account_id: "1234567890" }),
        expect.any(String),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText(/Signed in to dhan/i)).toBeInTheDocument(),
    );
  });

  it("prefills the connect form when the stored material is stale", async () => {
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockRejectedValue(
      new NativeCredentialsRequired("Sign-in failed. Enter your credentials again."),
    );
    renderSection();
    await waitFor(() => expect(screen.getByLabelText(/re-authenticate dhan/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/re-authenticate dhan/i));
    await waitFor(() =>
      expect(screen.getByText(/Enter your credentials again below/)).toBeInTheDocument(),
    );
    // Broker + account id are prefilled so the operator only types the fresh secret.
    expect((screen.getByLabelText(/account id/i) as HTMLInputElement).value).toBe("1234567890");
  });
});

describe("BrokersSection — primary account selection", () => {
  const CONNECTED_NON_PRIMARY = makeNativeAccount({
    account_id: "UPX1",
    broker: "dhan",
    label: "Dhan",
    status: "connected",
    is_primary: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockResolvedValue(MCP_BROKERS);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([CONNECTED_NON_PRIMARY]);
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  it("can set a connected native account as primary", async () => {
    (setPrimaryBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderSection();
    await waitFor(() => expect(screen.getByLabelText(/set dhan UPX1 as primary/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/set dhan UPX1 as primary/i));

    await waitFor(() =>
      expect(setPrimaryBrokerAccount).toHaveBeenCalledWith(
        expect.objectContaining({ source: "native", broker: "dhan", account_id: "UPX1" }),
        expect.any(String),
      ),
    );
    await waitFor(() => expect(screen.getByText(/set as primary/i)).toBeInTheDocument());
  });

  it("does not offer primary selection for read-only native sessions", async () => {
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...CONNECTED_NON_PRIMARY, broker: "dhan", read_only: true },
    ]);
    renderSection();

    await waitFor(() => expect(screen.getByText(/dhan.*read-only.*connected/i)).toBeInTheDocument());

    expect(screen.queryByLabelText(/set dhan UPX1 as primary/i)).not.toBeInTheDocument();
    expect(setPrimaryBrokerAccount).not.toHaveBeenCalled();
  });
});

describe("BrokersSection — disconnect feedback", () => {
  const CONNECTED_ACCOUNT = makeNativeAccount({
    account_id: "UPX1",
    broker: "upstox",
    label: "Upstox",
    status: "connected",
    needs_relogin: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockResolvedValue(MCP_BROKERS);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([CONNECTED_ACCOUNT]);
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  it("shows a confirmation after disconnecting an account", async () => {
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderSection();
    await waitFor(() => expect(screen.getByLabelText(/disconnect upstox UPX1/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/disconnect upstox UPX1/i));

    await waitFor(() =>
      expect(removeBrokerAccount).toHaveBeenCalledWith(
        expect.objectContaining({ source: "native", broker: "upstox", account_id: "UPX1" }),
        expect.any(String),
      ),
    );
    expect(await screen.findByText(/upstox account UPX1 disconnected/i)).toBeInTheDocument();
  });

  it("surfaces disconnect failures instead of failing silently", async () => {
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("Vault is locked"));
    renderSection();
    await waitFor(() => expect(screen.getByLabelText(/disconnect upstox UPX1/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/disconnect upstox UPX1/i));

    expect(await screen.findByRole("alert")).toHaveTextContent("Vault is locked");
  });
});

describe("BrokersSection — brokers that can no longer be connected", () => {
  const UPSTOX_ACCOUNT = makeNativeAccount({
    account_id: "UPX1",
    broker: "upstox",
    label: "Upstox swing",
    status: "token_expired",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockResolvedValue(MCP_BROKERS);
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([UPSTOX_ACCOUNT]);
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  it("keeps the account row with the broker name and Connected (read) only", async () => {
    renderSection();

    expect(await screen.findByText("Upstox swing · UPX1")).toBeInTheDocument();
    expect(screen.getByText("Upstox · No live session")).toBeInTheDocument();
    expect(screen.queryByText(/can't be reconnected/)).not.toBeInTheDocument();
  });

  it("uses the catalogue display name rather than a fixed broker name", async () => {
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(
      BROKERS.map((broker) =>
        broker.adapter_id === "upstox" ? { ...broker, display_name: "Upstox Pro" } : broker,
      ),
    );
    renderSection();

    expect(await screen.findByText("Upstox Pro · No live session")).toBeInTheDocument();
  });

  it("offers Disconnect and nothing else for the row", async () => {
    renderSection();
    await screen.findByText("Upstox swing · UPX1");

    expect(screen.queryByLabelText(/re-authenticate upstox/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reconnect upstox/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect again upstox/i })).not.toBeInTheDocument();
    const disconnect = screen.getByLabelText(/disconnect upstox UPX1/i);
    expect(disconnect).toBeEnabled();
    expect(disconnect).not.toHaveAttribute("aria-disabled");
  });

  it("keeps Disconnect working for the row", async () => {
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderSection();

    fireEvent.click(await screen.findByLabelText(/disconnect upstox UPX1/i));

    await waitFor(() =>
      expect(removeBrokerAccount).toHaveBeenCalledWith(
        expect.objectContaining({ source: "native", broker: "upstox", account_id: "UPX1" }),
        expect.any(String),
      ),
    );
  });

  it("keeps the normal sub-line on accounts that can still connect", async () => {
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeNativeAccount({ account_id: "D1", broker: "dhan", status: "token_expired" }),
    ]);
    renderSection();

    expect(await screen.findByLabelText(/re-authenticate dhan/i)).toBeInTheDocument();
    expect(screen.queryByText(/Connected \(read\)/)).not.toBeInTheDocument();
  });
});

describe("BrokersSection — rejected and unconfirmed sign-in", () => {
  const UNCONFIRMED = "Disconnect unavailable until sign-in is confirmed. Reconnect first.";

  function listed(...accounts: BrokerAccount[]) {
    (listBrokerAccounts as ReturnType<typeof vi.fn>).mockResolvedValue(accounts);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    (listNativeBrokers as ReturnType<typeof vi.fn>).mockResolvedValue(BROKERS);
    (listBrokerMcpCatalogue as ReturnType<typeof vi.fn>).mockResolvedValue(MCP_BROKERS);
    useBrokerStore.setState({ accounts: [], activeAccountId: null });
  });

  it("names a rejected token in red, offers Connect again and keeps Disconnect working", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "rejected" }));
    (removeBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderSection();

    expect(await screen.findByText(/Sign-in rejected/)).toBeInTheDocument();
    const line = screen.getByText("Dhan rejected the token. Connect again.");
    expect(line).toHaveClass("text-loss");
    expect(screen.queryByLabelText(/re-authenticate dhan/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect again dhan D1/i })).toHaveTextContent("Connect again");
    fireEvent.click(screen.getByLabelText(/disconnect dhan D1/i));
    await waitFor(() => expect(removeBrokerAccount).toHaveBeenCalled());
  });

  it("opens the connect form for a rejected account without replaying the token", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "rejected" }));
    renderSection();

    fireEvent.click(await screen.findByRole("button", { name: /connect again dhan D1/i }));

    expect(await screen.findByLabelText("Account ID / client code")).toHaveValue("D1");
    expect(screen.getByLabelText("App ID")).toHaveValue("");
    expect(screen.getByLabelText("App secret")).toHaveValue("");
    expect(reconnectBrokerAccount).not.toHaveBeenCalled();
    expect(connectNativeAccount).not.toHaveBeenCalled();
  });

  it("shows an unconfirmed sign-in in amber with a visible Reconnect button", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }));
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockResolvedValue({ has_session: true });
    renderSection();

    expect(await screen.findByText(/Sign-in unconfirmed/)).toBeInTheDocument();
    expect(screen.getByText("No reply from Dhan. Reconnect to retry.")).toHaveClass("text-warning");
    const reconnect = screen.getByRole("button", { name: /reconnect dhan D1/i });
    expect(reconnect).toHaveTextContent("Reconnect");
    fireEvent.click(reconnect);
    await waitFor(() =>
      expect(reconnectBrokerAccount).toHaveBeenCalledWith(
        { source: "native", broker: "dhan", account_id: "D1" },
        expect.any(String),
      ),
    );
  });

  it("keeps Disconnect focusable while an unconfirmed sign-in blocks it, and says why on focus", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }));
    renderSection();

    const disconnect = await screen.findByLabelText(/disconnect dhan D1/i);
    expect(disconnect).toHaveAttribute("aria-disabled", "true");
    expect(disconnect).not.toBeDisabled();
    expect(disconnect).not.toHaveAttribute("title");
    disconnect.focus();
    expect(disconnect).toHaveFocus();
    expect((await screen.findAllByText(UNCONFIRMED)).length).toBeGreaterThan(0);
    fireEvent.click(disconnect);
    expect(removeBrokerAccount).not.toHaveBeenCalled();
  });

  it("shows the Reconnect action on a connected row whose latest sign-in is unconfirmed", async () => {
    listed(makeNativeAccount({ status: "connected", sign_in: "unconfirmed" }));
    renderSection();

    expect(await screen.findByRole("button", { name: /reconnect dhan D1/i })).toBeInTheDocument();
    expect(screen.getByText(/Sign-in unconfirmed/)).toBeInTheDocument();
    expect(screen.queryByText(/ · connected/)).not.toBeInTheDocument();
  });

  it("shows Connect again on a connected row whose latest sign-in was rejected", async () => {
    listed(makeNativeAccount({ status: "connected", sign_in: "rejected" }));
    renderSection();

    expect(await screen.findByRole("button", { name: /connect again dhan D1/i })).toBeInTheDocument();
    expect(screen.getByText(/Sign-in rejected/)).toBeInTheDocument();
  });

  it("shows a driverless broker as Disconnect only", async () => {
    listed(makeNativeAccount({
      account_id: "UPX1", broker: "upstox", label: "Upstox swing", status: "token_expired",
    }));
    renderSection();

    expect(await screen.findByText("Upstox · No live session")).toBeInTheDocument();
    expect(screen.queryByText(/No reply from/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reconnect upstox|connect again upstox/i })).not.toBeInTheDocument();
    const disconnect = screen.getByLabelText(/disconnect upstox UPX1/i);
    expect(disconnect).not.toHaveAttribute("aria-disabled");
  });

  function cooldownRefusal(seconds: number) {
    return new FtApiError("account_reconnect_cooldown", 429, undefined, {
      error: "account_reconnect_cooldown",
      retry_after: seconds,
    });
  }

  it("counts down a server cooldown on the Reconnect button and says so in a tooltip", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }));
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockRejectedValue(cooldownRefusal(2));
    renderSection();

    fireEvent.click(await screen.findByRole("button", { name: /reconnect dhan D1/i }));

    const counting = await screen.findByRole("button", { name: /reconnect dhan D1/i });
    await waitFor(() => expect(counting).toHaveTextContent(/^Reconnect [12]s$/));
    expect(counting).toHaveAttribute("aria-disabled", "true");
    expect(counting).not.toBeDisabled();
    expect(counting).toHaveClass("tabular-nums");
    expect(screen.getByText(/^Not sent\. Retry in [12]s\.$/)).toHaveClass("text-warning");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    counting.focus();
    expect((await screen.findAllByText(/^Not sent\. Retry in [12]s\.$/)).length).toBeGreaterThan(0);
    fireEvent.click(counting);
    expect(reconnectBrokerAccount).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(screen.getByRole("button", { name: /reconnect dhan D1/i })).toHaveTextContent(/^Reconnect$/), {
      timeout: 4000,
    });
    expect(screen.getByRole("button", { name: /reconnect dhan D1/i })).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByText(/Not sent\./)).not.toBeInTheDocument();
  });

  it("shows the cooldown line on a row that has no Reconnect button", async () => {
    listed(makeNativeAccount({ status: "token_expired" }));
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockRejectedValue(cooldownRefusal(30));
    renderSection();

    fireEvent.click(await screen.findByLabelText(/re-authenticate dhan D1/i));

    expect(await screen.findByText(/^Not sent\. Retry in (30|29)s\.$/)).toHaveClass("text-warning");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("names the broker on the row, not its id", async () => {
    listed(makeNativeAccount({ account_id: "KN1", broker: "kotakneo", label: "Kotak main", status: "disconnected" }));
    renderSection();

    expect(await screen.findByText("Kotak main · KN1")).toBeInTheDocument();
    expect(screen.getByText(/^Kotak Neo · /)).toBeInTheDocument();
    expect(screen.queryByText(/kotakneo/)).not.toBeInTheDocument();
  });

  it.each([
    ["healthy", makeNativeAccount({ status: "connected" }), /disconnect dhan D1/i],
    ["needs a fresh login", makeNativeAccount({ status: "token_expired" }), /re-authenticate dhan D1/i],
    ["rejected", makeNativeAccount({ status: "disconnected", sign_in: "rejected" }), /connect again dhan D1/i],
    ["unconfirmed", makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }), /reconnect dhan D1/i],
    ["driverless", makeNativeAccount({ account_id: "UPX1", broker: "upstox", status: "token_expired" }), /disconnect upstox UPX1/i],
  ])("leaves a %s row with an enabled action", async (_state, account, action) => {
    listed(account);
    renderSection();

    const button = await screen.findByRole("button", { name: action });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-disabled", "true");
  });

  it("shows Connected (read) on a driverless row only while it is connected", async () => {
    listed(
      makeNativeAccount({ account_id: "GRW-1", broker: "groww", status: "connected" }),
      makeNativeAccount({ account_id: "UP-DOWN", broker: "upstox", status: "token_expired" }),
    );
    renderSection();

    expect(await screen.findByText("Groww · Connected (read)")).toBeInTheDocument();
    expect(screen.getByText("Upstox · No live session")).toBeInTheDocument();
    expect(screen.queryByText("Upstox · Connected (read)")).not.toBeInTheDocument();
  });

  it("does not offer Set primary on a driverless row", async () => {
    listed(makeNativeAccount({ account_id: "GRW-1", broker: "groww", status: "connected", is_primary: false }));
    renderSection();

    await screen.findByText("Groww · Connected (read)");
    expect(screen.queryByLabelText(/as primary/i)).not.toBeInTheDocument();
  });

  it("names the broker by its display name on the Disconnect button", async () => {
    listed(makeNativeAccount({ status: "connected" }));
    renderSection();

    expect(await screen.findByRole("button", { name: "Disconnect Dhan D1" })).toBeInTheDocument();
  });

  it("keeps the Reconnect button width fixed and names the retry wait while counting", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }));
    (reconnectBrokerAccount as ReturnType<typeof vi.fn>).mockRejectedValue(cooldownRefusal(5));
    renderSection();

    const before = await screen.findByRole("button", { name: "Reconnect Dhan D1" });
    expect(before).toHaveClass("min-w-40");
    fireEvent.click(before);

    const counting = await screen.findByRole("button", { name: /^Reconnect Dhan D1, retry in [1-5]s$/ });
    expect(counting).toHaveClass("min-w-40");
    expect(counting).toHaveClass("text-text-muted");
    expect(counting).not.toHaveClass("opacity-70");
    expect(counting).toHaveAttribute("aria-disabled", "true");
    const lines = screen.getAllByText(/^Not sent\. Retry in [1-5]s\.$/);
    expect(lines).toHaveLength(1);
    expect(screen.queryByText("No reply from Dhan. Reconnect to retry.")).not.toBeInTheDocument();
    counting.focus();
    await waitFor(() => expect(screen.getAllByText(/^Not sent\. Retry in [1-5]s\.$/).length).toBeGreaterThan(1));
  });

  it("keeps Set primary focusable and muted while the request runs, and sends it once", async () => {
    listed(makeNativeAccount({ account_id: "UPX1", status: "connected", is_primary: false }));
    (setPrimaryBrokerAccount as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    renderSection();

    const star = await screen.findByLabelText(/set dhan UPX1 as primary/i);
    fireEvent.click(star);

    await waitFor(() => expect(star).toHaveAttribute("aria-disabled", "true"));
    expect(star).toHaveClass("text-text-muted");
    expect(star).not.toBeDisabled();
    fireEvent.click(star);
    expect(setPrimaryBrokerAccount).toHaveBeenCalledTimes(1);
  });

  it("keeps a held Disconnect focusable and muted without dimming", async () => {
    listed(makeNativeAccount({ status: "disconnected", sign_in: "unconfirmed" }));
    renderSection();

    const disconnect = await screen.findByRole("button", { name: "Disconnect Dhan D1" });
    expect(disconnect).toHaveAttribute("aria-disabled", "true");
    expect(disconnect).toHaveClass("text-text-muted");
    expect(disconnect).not.toHaveClass("opacity-70");
    expect(disconnect).not.toBeDisabled();
  });
});
