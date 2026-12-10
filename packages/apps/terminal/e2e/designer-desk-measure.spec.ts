import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixture-registry";
import { seedExploreDemoSession } from "./helpers";
import { registerExampleDeskReads, registerPracticeOrderPadReads } from "./visual/desk-mocks";

const WORKSPACE_GLOBAL = {
  tabEnableRename: false,
  tabSetEnableSingleTabStretch: true,
  tabSetMinWidth: 100,
  tabSetMinHeight: 80,
};

function persistLayout(): string {
  const layout = {
    global: WORKSPACE_GLOBAL,
    borders: [],
    layout: {
      type: "row",
      weight: 100,
      children: [
        { type: "tabset", weight: 50, children: [{ type: "tab", id: "d-chart", component: "chart", name: "Chart" }] },
        { type: "tabset", weight: 25, children: [{ type: "tab", id: "d-pad", component: "orderpad", name: "Order Pad" }] },
        { type: "tabset", weight: 25, children: [{ type: "tab", id: "d-pos", component: "positions", name: "Positions" }] },
      ],
    },
  };
  return JSON.stringify({ Current: layout });
}

async function seed(page: Page, theme: "dark" | "light"): Promise<void> {
  await seedExploreDemoSession(page);
  await page.addInitScript((payload) => {
    localStorage.setItem("flinttrade:app-layouts:v1:terminal", payload.layout);
    localStorage.setItem("flinttrade-theme", JSON.stringify({
      state: {
        activeThemeId: "graphite",
        mode: payload.theme,
        customThemes: [],
        glass: true,
        reduceMotion: true,
      },
      version: 4,
    }));
    localStorage.removeItem("flinttrade:practice-later");
  }, { layout: persistLayout(), theme });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const banned = /\b(Paper|Sandbox|Explore|Explorer)\b/;
    const bodyText = document.body.innerText;
    const bannedHits = bodyText.split("\n").map(line => line.trim()).filter(line => banned.test(line)).slice(0, 40);

    const swatch = document.createElement("canvas");
    swatch.width = swatch.height = 1;
    const paint = swatch.getContext("2d", { willReadFrequently: true });
    function channels(color: string): [number, number, number] {
      if (!paint) return [0, 0, 0];
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    }
    function opaqueBg(el: Element | null): string {
      let node: Element | null = el;
      while (node) {
        const bg = getComputedStyle(node).backgroundColor;
        const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (match && (match[4] === undefined || Number(match[4]) >= 0.95)) return bg;
        node = node.parentElement;
      }
      return "rgb(10, 10, 15)";
    }
    function lin(c: number): number {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }
    function ratio(fg: string, bg: string): number {
      const [fr, fgG, fb] = channels(fg);
      const [br, bgG, bb] = channels(bg);
      const L1 = 0.2126 * lin(fr) + 0.7152 * lin(fgG) + 0.0722 * lin(fb);
      const L2 = 0.2126 * lin(br) + 0.7152 * lin(bgG) + 0.0722 * lin(bb);
      const lighter = Math.max(L1, L2);
      const darker = Math.min(L1, L2);
      return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
    }

    const ticker = document.querySelector("[data-testid='ticker-strip']");
    const tickerText: { text: string; fontSize: number; ratio: number; color: string; bg: string }[] = [];
    if (ticker) {
      const seen = new Set<Element>();
      for (const el of ticker.querySelectorAll("*")) {
        if (seen.has(el)) continue;
        const direct = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim());
        if (!direct) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only")) continue;
        const bg = opaqueBg(el);
        tickerText.push({
          text: (el.textContent ?? "").trim().slice(0, 40),
          fontSize: Number.parseFloat(cs.fontSize),
          ratio: ratio(cs.color, bg),
          color: cs.color,
          bg,
        });
      }
    }

    function panel(name: string) {
      const tab = [...document.querySelectorAll("[role='tab']")].find(el => (el.textContent ?? "").includes(name));
      const panelEl = [...document.querySelectorAll("[role='tabpanel']")].find(el => (el.getAttribute("aria-label") ?? el.textContent ?? "").includes(name) || (tab && tab.getAttribute("aria-controls") === el.id));
      const target = panelEl ?? tab?.closest(".flexlayout__tabset") ?? null;
      if (!target) return { name, present: false };
      const box = target.getBoundingClientRect();
      const points = [
        [box.x + box.width / 2, box.y + box.height / 2],
        [box.x + 12, box.y + 28],
        [box.x + box.width - 12, box.y + box.height - 12],
      ];
      const hits = points.map(([x, y]) => {
        const top = document.elementFromPoint(x, y);
        const covered = Boolean(top && !target.contains(top));
        return {
          x: Math.round(x),
          y: Math.round(y),
          covered,
          top: covered ? `${top?.tagName}.${(top?.className ?? "").toString().slice(0, 80)} ${(top?.textContent ?? "").trim().slice(0, 40)}` : "",
        };
      });
      return {
        name,
        present: true,
        w: Math.round(box.width),
        h: Math.round(box.height),
        covered: hits.some(hit => hit.covered),
        hits,
      };
    }

    const doc = document.documentElement;
    const clipped = [...document.querySelectorAll("button, a, input, select, summary")].filter(el => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) return false;
      if (box.right > window.innerWidth + 1 || box.left < -1) return true;
      let parent = el.parentElement;
      while (parent) {
        const pcs = getComputedStyle(parent);
        if (/(auto|hidden|scroll|clip)/.test(pcs.overflowX + pcs.overflow)) {
          const pb = parent.getBoundingClientRect();
          if (box.right > pb.right + 1 || box.left < pb.left - 1) return true;
        }
        parent = parent.parentElement;
      }
      return false;
    }).slice(0, 20).map(el => ({
      text: (el.textContent ?? el.getAttribute("aria-label") ?? "").trim().slice(0, 40),
      box: (() => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width) }; })(),
    }));

    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      overflow: doc.scrollWidth > doc.clientWidth + 1,
      bannedHits,
      tickerText,
      clipped,
      panels: ["Chart", "Order Pad", "Positions"].map(panel),
      compact: Boolean(document.querySelector("[aria-label='Compact panel']")),
      help: (() => {
        const button = document.querySelector("[aria-label='Open local help']");
        const footer = document.querySelector("[data-testid='system-status-bar']");
        if (!button) return { present: false, inFooter: true, fixed: false };
        return {
          present: true,
          inFooter: Boolean(footer?.contains(button)),
          fixed: getComputedStyle(button).position === "fixed",
        };
      })(),
      niftyLabels: [...document.querySelectorAll("[aria-label^='NIFTY 50:']")].map(el => el.getAttribute("aria-label") ?? ""),
      exampleChip: document.querySelector("[data-testid='feed-freshness-chip']")?.textContent?.trim() ?? "",
      devicePixelRatio: window.devicePixelRatio,
      candleFill: (() => {
        const workspace = document.querySelector("[data-tour-target='chart']");
        const canvases = [...(workspace?.querySelectorAll("canvas") ?? [])];
        const canvas = canvases.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
        if (!canvas) return { ratio: 0, span: 0, width: 0 };
        const ctx = canvas.getContext("2d");
        if (!ctx || canvas.width < 8 || canvas.height < 8) return { ratio: 0, span: 0, width: canvas.width };
        const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const columns = new Uint16Array(width);
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            const r = data[i] ?? 0;
            const g = data[i + 1] ?? 0;
            const b = data[i + 2] ?? 0;
            const green = g > r + 25 && g > b + 15 && g > 70;
            const red = r > g + 25 && r > b + 15 && r > 80;
            if (green || red) columns[x] += 1;
          }
        }
        let min = -1;
        let max = -1;
        for (let x = 0; x < width; x += 1) {
          if ((columns[x] ?? 0) < 2) continue;
          if (min < 0) min = x;
          max = x;
        }
        const span = min < 0 ? 0 : max - min + 1;
        return { ratio: width > 0 ? span / width : 0, span, width };
      })(),
      bodySmall: (() => {
        const root = document.querySelector("[data-testid='app-layout']") ?? document.body;
        const small: { text: string; fontSize: number; className: string }[] = [];
        for (const el of root.querySelectorAll("*")) {
          if (el.closest("[data-testid='ticker-strip'], [data-testid='feed-freshness-chip'], .ft-text-overline, .text-xxs, .sr-only, svg")) continue;
          const direct = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim());
          if (!direct) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const fontSize = Number.parseFloat(cs.fontSize);
          if (fontSize >= 12) continue;
          small.push({
            text: (el.textContent ?? "").trim().slice(0, 40),
            fontSize,
            className: typeof el.className === "string" ? el.className.slice(0, 80) : "",
          });
          if (small.length >= 30) break;
        }
        return small;
      })(),
      host: (() => {
        const host = document.querySelector("[data-testid='app-layout']");
        const box = host?.getBoundingClientRect();
        return box ? { w: Math.round(box.width), h: Math.round(box.height) } : null;
      })(),
    };
  });
}

const ORDER_CONTROLS = [
  { name: "Review", locator: (page: Page) => page.getByRole("radio", { name: "Review", exact: true }) },
  { name: "One-click", locator: (page: Page) => page.getByRole("radio", { name: "One-click", exact: true }) },
  { name: "Decrease lots", locator: (page: Page) => page.getByRole("button", { name: "Decrease lots" }) },
  { name: "Lots", locator: (page: Page) => page.getByRole("textbox", { name: "Lots", exact: true }) },
  { name: "Increase lots", locator: (page: Page) => page.getByRole("button", { name: "Increase lots" }) },
  { name: "SELL", locator: (page: Page) => page.getByRole("button", { name: /^SELL\b/ }) },
  { name: "BUY", locator: (page: Page) => page.getByRole("button", { name: /^BUY\b/ }) },
  { name: "Reason", locator: (page: Page) => page.getByRole("button", { name: /Chart a contract to trade\./ }) },
  { name: "Chart orders", locator: (page: Page) => page.locator("aside[aria-label='Chart orders'], button:has-text('Chart orders')") },
] as const;

async function hitTest(page: Page, control: (typeof ORDER_CONTROLS)[number]) {
  const target = control.locator(page).first();
  await expect(target, `${control.name} is rendered`).toBeAttached();
  return target.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      x: Math.round(x),
      y: Math.round(y),
      inViewport: x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight,
      hit: Boolean(top && (top === el || el.contains(top))),
      top: top ? `${top.tagName}.${(top.className ?? "").toString().slice(0, 60)}` : "none",
    };
  });
}

async function chartHeader(page: Page) {
  return page.evaluate(() => {
    const workspace = document.querySelector("[data-tour-target='chart']");
    const canvas = [...(workspace?.querySelectorAll("canvas") ?? [])]
      .sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
    const chrome = workspace?.querySelector(".ft-chart-chrome")?.getBoundingClientRect();
    const workspaceTop = workspace?.getBoundingClientRect().top ?? 0;
    const row = workspace?.querySelector(".ft-chart-order-row")?.getBoundingClientRect();
    const toolbar = workspace?.querySelector(".ft-chart-toolbar")?.getBoundingClientRect();
    const interval = workspace?.querySelector(".ft-chart-interval-line")?.getBoundingClientRect();
    return {
      orderRowHeight: row ? Math.round(row.height) : null,
      toolbarHeight: toolbar ? Math.round(toolbar.height) : null,
      intervalBottom: interval ? Math.round(interval.bottom - workspaceTop) : null,
      orderRowTop: row ? Math.round(row.top - workspaceTop) : null,
      chromeHeight: chrome ? Math.round(chrome.height) : null,
      canvasTop: canvas ? Math.round(canvas.getBoundingClientRect().top) : null,
      canvasTopInPane: canvas ? Math.round(canvas.getBoundingClientRect().top - workspaceTop) : null,
    };
  });
}

async function orderRowLines(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector("[data-tour-target='chart'] .ft-chart-order-row");
    const controls = [...(row?.querySelectorAll("button, input, [role='radio'], p, [data-slot='badge']") ?? [])]
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    const top = Math.min(...controls.map((box) => box.top));
    const bottom = Math.max(...controls.map((box) => box.bottom));
    const tallest = Math.max(...controls.map((box) => box.height));
    const rowBox = row?.getBoundingClientRect();
    return {
      controls: controls.length,
      span: Math.round(bottom - top),
      tallest: Math.round(tallest),
      rowRight: rowBox ? Math.round(rowBox.right) : 0,
      controlsRight: Math.round(Math.max(...controls.map((box) => box.right))),
    };
  });
}

for (const [width, height] of [[1280, 800], [1440, 900], [2560, 1440]] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`chart order controls sit on one line and take hits ${width} ${theme}`, async ({ page, syntheticApi }, testInfo) => {
      await page.setViewportSize({ width, height });
      await seed(page, theme);
      registerExampleDeskReads(syntheticApi);
      registerPracticeOrderPadReads(syntheticApi);
      await page.goto("/terminal");
      await expect(page.getByRole("tab", { name: "Chart" })).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => (await measure(page)).candleFill.ratio, { timeout: 15_000 }).toBeGreaterThanOrEqual(0.85);
      const header = await chartHeader(page);
      await testInfo.attach("chart-header", { body: JSON.stringify(header, null, 2), contentType: "application/json" });
      const lines = await orderRowLines(page);
      await testInfo.attach("order-row-lines", { body: JSON.stringify(lines, null, 2), contentType: "application/json" });
      expect(lines.controls, "order row has controls").toBeGreaterThan(0);
      expect(lines.span, "order row controls share one line").toBeLessThanOrEqual(lines.tallest + 1);
      expect(lines.controlsRight, "order row controls stay inside the row").toBeLessThanOrEqual(lines.rowRight);
      for (const control of ORDER_CONTROLS) {
        const hit = await hitTest(page, control);
        expect(hit.inViewport, `${control.name} is inside the viewport`).toBe(true);
        expect(hit.hit, `${control.name} at ${hit.x},${hit.y} is covered by ${hit.top}`).toBe(true);
      }
    });
  }
}

for (const width of [1440, 2560] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`desk ${width} ${theme}`, async ({ page, syntheticApi }, testInfo) => {
      const height = width === 1440 ? 900 : 1440;
      await page.setViewportSize({ width, height });
      await seed(page, theme);
      registerExampleDeskReads(syntheticApi);
      registerPracticeOrderPadReads(syntheticApi);
      await page.goto("/terminal");
      await expect(page.getByRole("tab", { name: "Chart" })).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => {
        const report = await measure(page);
        return report.candleFill.ratio;
      }, { timeout: 15_000 }).toBeGreaterThanOrEqual(0.85);
      const report = await measure(page);
      await testInfo.attach("measure", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
      await page.screenshot({ path: testInfo.outputPath(`desk-${width}-${theme}.png`), fullPage: false });
      expect(report.overflow, "page overflows horizontally").toBe(false);
      expect(report.bannedHits, "banned operator words").toEqual([]);
      expect(report.compact, "a compact overlay replaced the desk").toBe(false);
      expect(report.clipped, "controls clipped at the viewport or an overflow parent").toEqual([]);
      for (const name of ["Chart", "Order Pad", "Positions"]) {
        const panel = report.panels.find(item => item.name === name);
        expect(panel?.present, name).toBe(true);
        expect(panel && "covered" in panel ? panel.covered : true, `${name} is covered`).toBe(false);
        expect(panel && "w" in panel ? panel.w : 0, name).toBeGreaterThan(200);
      }
      const small = report.tickerText.filter(item => item.fontSize < 12);
      const faint = report.tickerText.filter(item => item.ratio < 4.5);
      expect(small, "ticker text below 12px").toEqual([]);
      expect(faint, "ticker text below 4.5:1").toEqual([]);
      expect(report.help.inFooter, "Help covers the desk instead of sitting in the footer").toBe(true);
      expect(report.help.fixed, "Help is still position fixed").toBe(false);
      expect(report.exampleChip, "Example chip").toBe("Example");
      expect(report.niftyLabels.length, "NIFTY is on the tape").toBeGreaterThan(0);
      expect(report.niftyLabels.every(label => /^NIFTY 50: \d/.test(label)), `ticker price missing: ${report.niftyLabels.join(" | ")}`).toBe(true);
      expect(report.devicePixelRatio, "desk is at 100% scaling").toBe(1);
      expect(report.candleFill.ratio, `candles fill ${report.candleFill.span}/${report.candleFill.width}`).toBeGreaterThanOrEqual(0.85);
      expect(report.bodySmall, "body text below 12px").toEqual([]);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      const axeReport = {
        theme,
        width,
        violations: axe.violations.map(violation => ({
          id: violation.id,
          impact: violation.impact,
          help: violation.help,
          nodes: violation.nodes.slice(0, 8).map(node => node.target.join(" ")),
        })),
      };
      await testInfo.attach(`axe-${width}-${theme}`, { body: JSON.stringify(axeReport, null, 2), contentType: "application/json" });
      await testInfo.attach(`axe-${width}-${theme}-raw`, { body: JSON.stringify(axe, null, 2), contentType: "application/json" });
      expect(axe.violations.filter(violation => violation.id === "color-contrast"), "desk text must meet WCAG AA contrast").toEqual([]);
    });
  }
}
