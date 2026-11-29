import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  AccountSetupError,
  completeFlintTradeSetup,
  enableFlintTradeTotp,
  fetchSetupServerState,
  openFlintTradeVault,
  resumeFlintTradeSetup,
  setupFlintTradeAccount,
} from "../setupAccountApi";
import { SESSION_EXPIRES_AT } from "@/test-utils/sessionExpiry";

describe("setupAccountApi", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns TOTP URI and backup codes on successful account setup", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: {
            totp_uri: "otpauth://totp/FlintTrade:alice",
            backup_codes: ["ABCD-1234"],
            token: "setup-session-jwt",
            expires_at: SESSION_EXPIRES_AT,
          },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      setupFlintTradeAccount({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
        pin: "",
      }),
    ).resolves.toEqual({
      totpUri: "otpauth://totp/FlintTrade:alice",
      backupCodes: ["ABCD-1234"],
      // The setup response mints a Practice session so the rest of the
      // wizard (broker connect, mode select) is authenticated.
      token: "setup-session-jwt",
      expiresAt: SESSION_EXPIRES_AT,
    });

    expect(fetch).toHaveBeenCalledWith("/ft-api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
        pin: "",
      }),
    });
  });

  it("keeps a plain conflict distinct from an operator that already exists", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "error",
          message: "Request conflicts with the current state",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      setupFlintTradeAccount({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
      }),
    ).rejects.toMatchObject({
      name: "AccountSetupError",
      kind: "server",
      status: 409,
      message: "Request conflicts with the current state",
    });
  });

  it("marks a lost setup-create as an existing operator", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "error",
          code: "operator_exists",
          message: "Request conflicts with the current state",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      setupFlintTradeAccount({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
      }),
    ).rejects.toMatchObject({
      name: "AccountSetupError",
      kind: "account-exists",
      status: 409,
      code: "operator_exists",
      message: "Request conflicts with the current state",
    });
  });

  it("does not report non-JSON backend responses as an unreachable server", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>proxy error</html>", {
        status: 502,
        statusText: "Bad Gateway",
        headers: { "Content-Type": "text/html" },
      }),
    );

    await expect(
      setupFlintTradeAccount({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
      }),
    ).rejects.toMatchObject({
      kind: "server",
      status: 502,
      message: "FlintTrade backend responded with HTTP 502 Bad Gateway.",
    });
  });

  it("reports real fetch failures as backend connectivity problems", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(
      setupFlintTradeAccount({
        username: "alice",
        email: "alice@example.com",
        password: "Secret123!",
      }),
    ).rejects.toMatchObject({
      kind: "network",
      message: "Cannot reach server. Is the FlintTrade backend running?",
    });
  });

  it("confirms authenticator enrolment with a live TOTP code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ status: "success", data: { totp_enabled: true } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(enableFlintTradeTotp("123456")).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("/ft-api/v1/auth/totp/enable", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ totp_code: "123456" }),
    });
  });

  it("opens the vault without reading the master password back", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { opened: true, already_present: false },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(openFlintTradeVault("VaultKey123!")).resolves.toEqual({
      opened: true,
      alreadyPresent: false,
    });
    expect(fetch).toHaveBeenCalledWith("/ft-api/v1/auth/setup/vault", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ master_password: "VaultKey123!" }),
    });
  });

  it("reads vault and finished flags without treating a missing flag as open", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { is_setup: true, is_locked: false, vault_open: true, setup_finished: false },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(fetchSetupServerState()).resolves.toEqual({
      isSetup: true,
      vaultOpen: true,
      vaultPresecured: null,
      setupFinished: false,
      migrationBlocked: null,
    });
  });

  it("classifies a rejecting status body as an unreadable server response", async () => {
    const response = new Response("", {
      status: 200,
      headers: { "Content-Length": "400" },
    });
    vi.spyOn(response, "text").mockRejectedValue(new TypeError("body stream truncated"));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

    try {
      await fetchSetupServerState();
      expect.fail("truncated status body should reject");
    } catch (error) {
      expect(error).toBeInstanceOf(AccountSetupError);
      expect(error).toMatchObject({ kind: "server", status: 200 });
      expect(error).not.toMatchObject({ kind: "network" });
    }
  });

  it("resumes a setup session with the operator password", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { token: "resumed-setup-jwt", username: "operator", expires_at: SESSION_EXPIRES_AT },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(resumeFlintTradeSetup("Secret123!")).resolves.toEqual({
      token: "resumed-setup-jwt",
      username: "operator",
      expiresAt: SESSION_EXPIRES_AT,
    });
    expect(fetch).toHaveBeenCalledWith("/ft-api/v1/auth/setup/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "Secret123!" }),
    });
  });

  it("records that setup has finished", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ status: "success", data: { setup_finished: true } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(completeFlintTradeSetup()).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("/ft-api/v1/auth/setup/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
  });
});
