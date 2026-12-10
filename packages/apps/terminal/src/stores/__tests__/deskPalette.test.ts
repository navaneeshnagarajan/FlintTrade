import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { CINEMATIC_THEMES } from "@/lib/cinematicThemes";
import { useThemeStore } from "../themeStore";

const here = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(join(here, "../../../../../core/design-system/src/tokens.css"), "utf8");
const terminalCss = readFileSync(join(here, "../../terminal.css"), "utf8");
const workspaceCss = readFileSync(join(here, "../../styles/trading-workspace.css"), "utf8");
const themeStoreSrc = readFileSync(join(here, "../themeStore.ts"), "utf8");

const graphite = CINEMATIC_THEMES.find((theme) => theme.id === "graphite");
const midnight = CINEMATIC_THEMES.find((theme) => theme.id === "midnight");
const ember = CINEMATIC_THEMES.find((theme) => theme.id === "ember");

function cssVar(name: string): string {
  return document.documentElement.style.getPropertyValue(name).trim();
}

describe("desk palette source", () => {
  it("defaults glass off", () => {
    expect(useThemeStore.getState().glass).toBe(false);
    expect(themeStoreSrc).toMatch(/glass:\s+false,/);
  });

  it("keeps Midnight and Ember accents", () => {
    expect(midnight?.dark.colors.accent).toBe("#38bdf8");
    expect(ember?.dark.colors.accent).toBe("#f59e0b");
  });

  it("sets the Graphite dark desk palette", () => {
    expect(graphite?.dark.colors).toMatchObject({
      base: "#0a0c0f",
      card: "#0f1216",
      cardHover: "#1c2127",
      borderSubtle: "#232a31",
      border: "#2f3842",
      text: "#e7eaee",
      textSecondary: "#aab2bb",
      textMuted: "#8a939d",
      textDisabled: "#8a939d",
      accent: "#5aa9ff",
    });
    expect(graphite?.dark.colors.elevated).toBe("#161a1f");
    expect(graphite?.dark.trading).toMatchObject({
      profit: "#3ecf8e",
      profitText: "#3ecf8e",
      loss: "#ff6b6b",
      lossText: "#ff6b6b",
      warning: "#f5b041",
      warningText: "#f5b041",
      lossAction: "#c93838",
      profitForeground: "#ffffff",
      candleUp: "#2fb57a",
      candleDown: "#e5534b",
    });
  });

  it("sets the Graphite light desk palette", () => {
    expect(graphite?.light.colors).toMatchObject({
      base: "#f3f4f6",
      card: "#ffffff",
      cardHover: "#eef0f3",
      borderSubtle: "#e1e4e8",
      border: "#cdd2d8",
      text: "#111418",
      textSecondary: "#3d4550",
      textMuted: "#5b6470",
      textDisabled: "#5b6470",
      accent: "#1859ac",
    });
    expect(graphite?.light.colors.elevated).toBe("#f7f8fa");
    expect(graphite?.light.trading).toMatchObject({
      profit: "#0e6e3d",
      profitText: "#0e6e3d",
      loss: "#c62828",
      lossText: "#c62828",
      warning: "#8a5a00",
      warningText: "#8a5a00",
      lossAction: "#c93838",
      profitForeground: "#ffffff",
      candleUp: "#13985a",
      candleDown: "#d64541",
    });
  });

  it("publishes one token set, the type floor, and desk geometry", () => {
    expect(tokensCss).toContain("--radius: 0.25rem;");
    expect(tokensCss).toContain("--text-2xl: 20px;");
    expect(tokensCss).toContain("--text-lg: 15px;");
    expect(tokensCss).toContain("--text-xs: max(12px, calc(0.75rem * var(--ft-font-scale, 1)));");
    expect(tokensCss).toContain("--text-sm: max(12px, calc(0.8125rem * var(--ft-font-scale, 1)));");
    expect(tokensCss).toContain("--text-base: calc(0.9375rem * var(--ft-font-scale, 1));");
    expect(tokensCss).toContain("--data-hero: calc(1.25rem * var(--ft-font-scale, 1));");
    expect(tokensCss).toContain("--title-route: 1.25rem;");
    expect(tokensCss).toContain("--title-section: 0.9375rem;");
    expect(tokensCss).toContain("--ft-topbar-height: 36px;");
    expect(tokensCss).toContain("--ft-shell-h: 36px;");
    expect(tokensCss).toContain("--ft-status-h: 24px;");
    expect(tokensCss).toContain("--ft-tabbar-h: 28px;");
    expect(tokensCss).toContain("--ft-toolbar-h: 32px;");
    expect(tokensCss).toContain("--ft-row-h: 28px;");
    expect(tokensCss).toContain("--ft-row-h-compact: 24px;");
    expect(tokensCss).toContain("--ft-control-h: 28px;");
    expect(tokensCss).toContain("@utility ft-num");
    expect(tokensCss).toContain("font-family: var(--font-mono);");
    expect(tokensCss).toContain("font-variant-numeric: tabular-nums;");
    expect(tokensCss).toContain("--color-border-control: #5b6672;");
    expect(tokensCss).toContain("--color-buy: #167a47;");
    expect(tokensCss).toContain("--color-buy-foreground: #ffffff;");
    expect(tokensCss).toContain("--color-sell: #c93838;");
    expect(tokensCss).toContain("--color-sell-foreground: #ffffff;");
    expect(tokensCss).toContain("--color-profit-action: var(--color-buy);");
    expect(tokensCss).toContain("--color-loss-action: var(--color-sell);");
    expect(tokensCss).toContain("--color-mode-example: #aab2bb;");
    expect(tokensCss).toContain("--color-mode-practice: #f5b041;");
    expect(tokensCss).toContain("--color-mode-live: #ff5c5c;");
    expect(tokensCss).toContain("--color-practice-chip: var(--color-mode-practice);");
    expect(tokensCss).toContain("--color-live-chip: var(--color-mode-live);");
    expect(tokensCss).toContain("--color-atm-bg: #1a2027;");
    expect(tokensCss).toContain("--color-itm-bg: #12171c;");
    expect(tokensCss).toContain("--shadow-raised: none;");
    expect(tokensCss).not.toContain("--shadow-raised: 0 1px 3px");
    const light = tokensCss.slice(
      tokensCss.indexOf("@media (prefers-color-scheme: light)"),
      tokensCss.indexOf("html.theme-light"),
    );
    expect(light).toContain("--color-border-control: #858e99;");
    expect(light).toContain("--color-mode-live: #b3261e;");
    expect(light).toContain("--color-atm-bg: #eaf1fb;");
    expect(light).toContain("--color-itm-bg: #f6f8fb;");
    expect(light).toContain("--chart-grid: #eef0f3;");
    expect(light).toContain("--chart-up: #13985a;");
    expect(light).toContain("--chart-down: #d64541;");
  });

  it("drops the extra workspace palettes and the ticker sans override", () => {
    expect(terminalCss).not.toContain("#151819");
    expect(workspaceCss).not.toContain("#111b1d");
    expect(workspaceCss).not.toContain("#9bc5c0");
    expect(workspaceCss).not.toContain(".font-mono { font-family: var(--font-sans); }");
    expect(workspaceCss).toContain("font-size: var(--text-sm);");
    expect(workspaceCss).toContain("line-height: calc(18 / 13);");
    expect(workspaceCss).toContain(".flexlayout__tabset { border-radius: 0;");
    expect(terminalCss).toContain("--glass-blur: 0px;");
    expect(terminalCss).toContain("--glass-tint: var(--color-surface-card);");
    expect(terminalCss).toContain("--glass-border-alpha: 0;");
    expect(terminalCss).toContain("--glass-radius-card: 0;");
    expect(terminalCss).toContain("--glass-radius-inner: 2px;");
    expect(terminalCss).toContain("--glass-radius-control: 2px;");
    expect(terminalCss).toContain("backdrop-filter: none;");
  });
});

describe("desk palette runtime", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style");
    useThemeStore.setState({ activeThemeId: "graphite", mode: "dark", customThemes: [], glass: false });
    useThemeStore.getState().applyTheme();
  });

  it("paints Graphite dark from the theme, including buy, sell, and candles", () => {
    expect(cssVar("--color-surface-base")).toBe("#0a0c0f");
    expect(cssVar("--color-surface-card")).toBe("#0f1216");
    expect(cssVar("--color-surface-elevated")).toBe("#161a1f");
    expect(cssVar("--color-surface-hover")).toBe("#1c2127");
    expect(cssVar("--color-border-subtle")).toBe("#232a31");
    expect(cssVar("--color-border-default")).toBe("#2f3842");
    expect(cssVar("--color-border-control")).toBe("#5b6672");
    expect(cssVar("--color-text-primary")).toBe("#e7eaee");
    expect(cssVar("--color-text-secondary")).toBe("#aab2bb");
    expect(cssVar("--color-text-muted")).toBe("#8a939d");
    expect(cssVar("--color-text-disabled")).toBe("#8a939d");
    expect(cssVar("--color-accent")).toBe("#5aa9ff");
    expect(cssVar("--color-profit")).toBe("#3ecf8e");
    expect(cssVar("--color-loss")).toBe("#ff6b6b");
    expect(cssVar("--color-warning")).toBe("#f5b041");
    expect(cssVar("--color-buy")).toBe("#167a47");
    expect(cssVar("--color-buy-foreground")).toBe("#ffffff");
    expect(cssVar("--color-sell")).toBe("#c93838");
    expect(cssVar("--color-sell-foreground")).toBe("#ffffff");
    expect(cssVar("--color-profit-action")).toBe("#167a47");
    expect(cssVar("--color-profit-foreground")).toBe("#ffffff");
    expect(cssVar("--color-loss-action")).toBe("#c93838");
    expect(cssVar("--color-loss-foreground")).toBe("#ffffff");
    expect(cssVar("--color-mode-example")).toBe("#aab2bb");
    expect(cssVar("--color-mode-practice")).toBe("#f5b041");
    expect(cssVar("--color-mode-live")).toBe("#ff5c5c");
    expect(cssVar("--color-practice-chip")).toBe("#f5b041");
    expect(cssVar("--color-live-chip")).toBe("#ff5c5c");
    expect(cssVar("--color-atm-bg")).toBe("#1a2027");
    expect(cssVar("--color-itm-bg")).toBe("#12171c");
    expect(cssVar("--chart-up")).toBe("#2fb57a");
    expect(cssVar("--chart-down")).toBe("#e5534b");
    expect(cssVar("--chart-grid")).toBe("#171c22");
    expect(cssVar("--shadow-raised")).toBe("none");
    expect(cssVar("--color-accent")).not.toBe(cssVar("--color-profit"));
  });

  it("paints Graphite light from the theme", () => {
    useThemeStore.getState().setMode("light");
    expect(cssVar("--color-surface-base")).toBe("#f3f4f6");
    expect(cssVar("--color-surface-card")).toBe("#ffffff");
    expect(cssVar("--color-surface-elevated")).toBe("#f7f8fa");
    expect(cssVar("--color-surface-hover")).toBe("#eef0f3");
    expect(cssVar("--color-border-control")).toBe("#858e99");
    expect(cssVar("--color-text-primary")).toBe("#111418");
    expect(cssVar("--color-text-secondary")).toBe("#3d4550");
    expect(cssVar("--color-text-muted")).toBe("#5b6470");
    expect(cssVar("--color-text-disabled")).toBe("#5b6470");
    expect(cssVar("--color-accent")).toBe("#1859ac");
    expect(cssVar("--color-profit")).toBe("#0e6e3d");
    expect(cssVar("--color-loss")).toBe("#c62828");
    expect(cssVar("--color-warning")).toBe("#8a5a00");
    expect(cssVar("--color-buy")).toBe("#167a47");
    expect(cssVar("--color-sell")).toBe("#c93838");
    expect(cssVar("--color-mode-example")).toBe("#3d4550");
    expect(cssVar("--color-mode-practice")).toBe("#8a5a00");
    expect(cssVar("--color-mode-live")).toBe("#b3261e");
    expect(cssVar("--color-practice-chip")).toBe("#8a5a00");
    expect(cssVar("--color-live-chip")).toBe("#b3261e");
    expect(cssVar("--color-atm-bg")).toBe("#eaf1fb");
    expect(cssVar("--color-itm-bg")).toBe("#f6f8fb");
    expect(cssVar("--chart-up")).toBe("#13985a");
    expect(cssVar("--chart-down")).toBe("#d64541");
    expect(cssVar("--chart-grid")).toBe("#eef0f3");
    expect(cssVar("--shadow-raised")).toBe("none");
    expect(cssVar("--muted-foreground")).toBe("214 10% 40%");
  });
});
