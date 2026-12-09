import { describe, expect, it } from "vitest";
import { CINEMATIC_THEMES } from "../cinematicThemes";
import { contrastRatio } from "../contrastUtils";

const MODES = ["dark", "light"] as const;

describe("cinematic theme contrast", () => {
  it("keeps light-mode accents readable on light surfaces", () => {
    const failures = CINEMATIC_THEMES
      .map((theme) => ({
        id: theme.id,
        ratio: contrastRatio(theme.light.colors.accent, theme.light.colors.card),
      }))
      .filter(({ ratio }) => ratio < 4.5);

    expect(failures).toEqual([]);
  });

  it("keeps light accent text readable on a 20% accent tint", () => {
    const mix = (accent: string, surface: string) => {
      const channel = (hex: string, index: number) => Number.parseInt(hex.slice(index, index + 2), 16);
      const paint = [1, 3, 5].map((index) => Math.round(
        channel(accent, index) * 0.2 + channel(surface, index) * 0.8,
      ));
      return `#${paint.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
    };
    const failures = CINEMATIC_THEMES.filter((theme) => theme.id !== "graphite").flatMap((theme) => {
      const accent = theme.light.colors.accent;
      return [theme.light.colors.card, theme.light.colors.base].map((surface) => ({
        id: `${theme.id}.${surface}`,
        ratio: contrastRatio(accent, mix(accent, surface)),
      }));
    }).filter(({ ratio }) => ratio < 4.5);

    expect(failures).toEqual([]);
  });

  it("keeps disabled text, the muted ink, at 4.5:1 on the desk surfaces", () => {
    for (const theme of CINEMATIC_THEMES) {
      for (const mode of MODES) {
        const colors = theme[mode].colors;
        expect(colors.textDisabled).toBe(colors.textMuted);
        const surfaces = theme.id === "graphite"
          ? [colors.base, colors.card, colors.elevated, colors.cardHover]
          : [colors.card, colors.cardHover];
        for (const surface of surfaces) {
          expect(contrastRatio(colors.textDisabled, surface ?? "")).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("keeps the Graphite light accent at 4.5:1 on the desk surfaces", () => {
    const colors = CINEMATIC_THEMES.find((theme) => theme.id === "graphite")?.light.colors;
    expect(colors?.elevated).toBe("#f7f8fa");
    if (!colors?.elevated) return;
    for (const surface of [colors.base, colors.card, colors.elevated, colors.cardHover]) {
      expect(contrastRatio(colors.accent, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps secondary and muted copy at WCAG AA on page and card surfaces", () => {
    const failures = CINEMATIC_THEMES.flatMap((theme) =>
      MODES.flatMap((mode) => {
        const { base, card, textSecondary, textMuted } = theme[mode].colors;
        return [
          { role: "textSecondary", colour: textSecondary },
          { role: "textMuted", colour: textMuted },
        ].flatMap(({ role, colour }) =>
          [base, card]
            .map((surface) => ({
              id: `${theme.id}.${mode}.${role}`,
              ratio: contrastRatio(colour, surface),
            }))
            .filter(({ ratio }) => ratio < 4.5),
        );
      }),
    );

    expect(failures).toEqual([]);
  });

  it("ranks secondary copy above muted copy in every mode", () => {
    const inverted = CINEMATIC_THEMES.flatMap((theme) =>
      MODES.filter((mode) => {
        const { base, textSecondary, textMuted } = theme[mode].colors;
        return contrastRatio(textSecondary, base) <= contrastRatio(textMuted, base);
      }).map((mode) => `${theme.id}.${mode}`),
    );

    expect(inverted).toEqual([]);
  });
});
