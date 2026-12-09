import {
  expect,
  mountWidget,
  positionSurface,
  registerAccountBooks,
  registerDeskReads,
  test,
  tickUntil,
} from "./order-flow-fixtures";

const PLACE = "/ft-api/api/v1/orders/dhan/place";
const DENIAL = "Order is outside today's plan.";

test.use({
  benignConsoleErrors: [{
    text: "Failed to load resource: the server responded with a status of 403 (Forbidden)",
    url: `http://localhost:5173${PLACE}`,
    expectedCalls: 1,
  }],
});

type Rgb = [number, number, number];

function parseRgb(value: string): Rgb {
  const parts = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!parts || parts.length < 3) throw new Error(`Cannot read colour ${value}`);
  return parts as Rgb;
}

function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

for (const mode of ["light", "dark"] as const) {
  test(`Positions square-off dialog card and its text in ${mode} theme`, async ({ page, syntheticApi }) => {
    await page.addInitScript((m) => {
      localStorage.setItem("flinttrade-theme", JSON.stringify({
        state: { activeThemeId: "graphite", mode: m, customThemes: [], glass: true, reduceMotion: false },
        version: 4,
      }));
    }, mode);
    registerDeskReads(syntheticApi);
    registerAccountBooks(syntheticApi, { positionCalls: { minimum: 1, maximum: 20 }, orderCalls: { minimum: 1, maximum: 20 } });
    await page.route(`**${PLACE}`, (route) => route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ status: "error", code: "decision_model_denied", reason: DENIAL }),
    }));

    await mountWidget(page, "positions");
    const squareOff = positionSurface(page).getByRole("button", { name: "Square off SYNTHETIC-ALPHA", exact: true });
    await tickUntil(page, squareOff);
    await squareOff.click();
    const dialog = page.getByRole("dialog", { name: "Square off position?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Confirm square off SYNTHETIC-ALPHA", exact: true }).click();
    const denial = dialog.getByTestId("laya-denied").locator("p");
    await expect(denial).toHaveText(DENIAL);
    await expect(dialog).toHaveCSS("opacity", "1");

    const card = parseRgb(await dialog.evaluate((el) => getComputedStyle(el).backgroundColor));
    const lines = {
      denial: denial,
      title: dialog.getByRole("heading", { name: "Square off position?" }),
      warning: dialog.locator("p.text-warning"),
    };
    const ratios: Record<string, number> = {};
    for (const [name, line] of Object.entries(lines)) {
      const colour = parseRgb(await line.evaluate((el) => getComputedStyle(el).color));
      ratios[name] = contrast(colour, card);
    }

    const png = (await dialog.screenshot()).toString("base64");
    const painted = parseRgb(await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const [r, g, b] = context.getImageData(Math.round(image.width / 2), 8, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    }, png));

    expect(painted).toEqual(card);
    if (mode === "light") {
      expect(card).toEqual([255, 255, 255]);
      for (const ratio of Object.values(ratios)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    } else {
      expect(card).toEqual([9, 9, 11]);
    }
  });
}
