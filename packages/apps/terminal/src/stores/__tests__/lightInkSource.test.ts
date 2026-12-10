import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CINEMATIC_THEMES } from "@/lib/cinematicThemes";

const tokensCss = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../../../../core/design-system/src/tokens.css"),
  "utf8",
);

const graphite = CINEMATIC_THEMES.find((theme) => theme.id === "graphite");
if (!graphite) throw new Error("graphite theme missing");

function block(start: string, end: string): string {
  const from = tokensCss.indexOf(start);
  const to = tokensCss.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error("block not found: " + start);
  return tokensCss.slice(from, to);
}

function declared(css: string, name: string): string | null {
  const match = css.match(new RegExp(name + ":\\s*([^;]+);"));
  return match?.[1]?.trim().toLowerCase() ?? null;
}

const lightBlocks = {
  "prefers-color-scheme: light": block("@media (prefers-color-scheme: light)", "html.theme-light {"),
  "html.theme-light": block("html.theme-light {", ":root:not(.dark)"),
};

describe("light first-paint ink follows the Graphite light theme", () => {
  for (const [label, css] of Object.entries(lightBlocks)) {
    it("keeps the light accent in " + label + " equal to the theme accent", () => {
      expect(declared(css, "--color-accent")).toBe(graphite.light.colors.accent.toLowerCase());
    });

    it("keeps any light profit copy in " + label + " equal to the theme profit ink", () => {
      const profit = declared(css, "--color-profit");
      if (profit !== null) {
        expect(profit).toBe(graphite.light.trading.profitText.toLowerCase());
      }
    });
  }

  it("declares the light profit copy in the prefers-color-scheme block", () => {
    expect(declared(lightBlocks["prefers-color-scheme: light"], "--color-profit")).not.toBeNull();
  });
});
