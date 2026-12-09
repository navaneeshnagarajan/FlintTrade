import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const terminalSrc = join(dirname(fileURLToPath(import.meta.url)), "..");
const designSystemSrc = join(terminalSrc, "../../../core/design-system/src");

const SOURCE_ROOTS = [terminalSrc, designSystemSrc];
const SOURCE_EXT = new Set([".css", ".ts", ".tsx"]);

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "__tests__") continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      walk(path, out);
      continue;
    }
    if (entry.endsWith(".test.ts") || entry.endsWith(".test.tsx") || entry.endsWith(".spec.ts")) continue;
    const ext = entry.slice(entry.lastIndexOf("."));
    if (SOURCE_EXT.has(ext)) out.push(path);
  }
}

/** Positive sizes under 12px. Zero is a visibility reset, not a text step. */
function declaredUnder12(value: string): number | null {
  const size = value.trim().replace(/!important$/, "").trim();
  if (size.startsWith("max(") && size.includes("12px")) return null;
  const px = size.match(/^(\d+(?:\.\d+)?)px$/);
  if (px) {
    const n = Number(px[1]);
    return n > 0 && n < 12 ? n : null;
  }
  const rem = size.match(/^(\d+(?:\.\d+)?)rem$/);
  if (rem) {
    const n = Number(rem[1]) * 16;
    return n > 0 && n < 12 ? n : null;
  }
  return null;
}

function violationsIn(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const found: string[] = [];
  const rel = relative(join(terminalSrc, "../../.."), path);

  for (const match of text.matchAll(/(?<![-])font-size:\s*([^;}\n]+)/g)) {
    const px = declaredUnder12(match[1] ?? "");
    if (px != null) found.push(`${rel}: font-size ${px}px`);
  }
  for (const match of text.matchAll(/fontSize:\s*(\d+)(?!\d)/g)) {
    const px = Number(match[1]);
    if (px > 0 && px < 12) found.push(`${rel}: fontSize ${px}`);
  }
  for (const match of text.matchAll(/fontSize:\s*["'](\d+(?:\.\d+)?)px["']/g)) {
    const px = Number(match[1]);
    if (px > 0 && px < 12) found.push(`${rel}: fontSize "${px}px"`);
  }
  for (const match of text.matchAll(/text-\[(9|10|11)px\]/g)) {
    found.push(`${rel}: text-[${match[1]}px]`);
  }
  return found;
}

describe("desk type floor", () => {
  it("rejects font-size under 12px and text-[9px|10px|11px]", () => {
    const files: string[] = [];
    for (const root of SOURCE_ROOTS) walk(root, files);
    const violations = files.flatMap(violationsIn);
    expect(violations).toEqual([]);
  });
});
