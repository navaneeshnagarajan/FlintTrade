import type { Locator, Page } from "@playwright/test";
import {
  expect,
  mountWidget,
  nativePath,
  registerAccountBooks,
  registerDeskReads,
  registerRead,
  expectReasonTooltip,
  test,
  tabStopNames,
  tickUntil,
} from "./order-flow-fixtures";

const UNKNOWN = "Order status unknown. Check Orders before trying again.";
const CE = "NIFTY27AUG26100CE";
const PE = "NIFTY27AUG26100PE";
const PLACE = "/ft-api/api/v1/orders/dhan/place";
const CANCEL_ALL = "/ft-api/api/v1/orders/cancel-all";

function historyPath(symbol: string, exchange: string): string {
  // Frozen clock is 2026-08-11. The chart's 5m history request on this
  // runtime asks for the window that starts on 2026-07-12.
  return `${nativePath("history")}?symbol=${symbol}&exchange=${exchange}&interval=5m&start_date=2026-07-12&end_date=2026-08-11`;
}

type LostSubmit = {
  name: string;
  consoleError: string;
  lose: (route: import("@playwright/test").Route) => Promise<void>;
};

// The three ways a place reply goes missing after the request left the browser.
const LOST_SUBMITS: LostSubmit[] = [
  {
    name: "dropped connection",
    consoleError: "Failed to load resource: net::ERR_CONNECTION_RESET",
    lose: (route) => route.abort("connectionreset"),
  },
  {
    name: "hang until timeout",
    consoleError: "Failed to load resource: net::ERR_TIMED_OUT",
    lose: (route) => route.abort("timedout"),
  },
  {
    name: "HTTP 500 after the broker accepted",
    consoleError: "Failed to load resource: the server responded with a status of 500 (Internal Server Error)",
    lose: (route) => route.fulfill({ status: 500, contentType: "text/plain", body: "upstream error" }),
  },
];

function registerScalperReads(syntheticApi: Parameters<typeof registerDeskReads>[0]): void {
  registerDeskReads(syntheticApi, false, { marketScopeVisits: 12 });
  registerAccountBooks(syntheticApi, {
    positionCalls: { minimum: 0, maximum: 2 },
    // A lost submit keeps the order book polling until a read settles it.
    orderCalls: { minimum: 0, maximum: 8 },
  });
  registerRead(syntheticApi, "/ft-api/api/v1/broker/capabilities?broker=dhan", {
    json: { status: "success", data: { capabilities: { historical_intervals: ["5m", "1D"] } } },
  }, { minimum: 0, maximum: 8 });
  registerRead(syntheticApi, `${nativePath("symbol")}?query=${CE}&exchange=NFO`, {
    json: { status: "success", data: [{ symbol: CE, exchange: "NFO", lotsize: 65, tick_size: 0.05, name: CE }] },
  }, { minimum: 0, maximum: 4 });
  registerRead(syntheticApi, `${nativePath("search")}?query=${CE}&exchange=NFO`, {
    json: { status: "success", data: [{ symbol: CE, exchange: "NFO", lotsize: 65, tick_size: 0.05, name: CE }] },
  }, { minimum: 0, maximum: 4 });
  registerRead(syntheticApi, `/ft-api/api/v1/safety/config?broker=dhan&account_id=${"SYNTHETIC-A"}`, {
    json: { status: "success", data: { l1_order: {}, l2_position: {}, l3_portfolio: {}, l4_pnl: {}, l5_kill: {} } },
  }, { minimum: 0, maximum: 2 });
  for (const symbol of [CE, PE]) {
    registerRead(syntheticApi, `${nativePath("quotes")}?symbol=${symbol}&exchange=NFO`, {
      json: { status: "success", data: { symbol, exchange: "NFO", ltp: 12, prev_close: 12 } },
    }, { minimum: 0, maximum: 8 });
    registerRead(syntheticApi, historyPath(symbol, "NFO"), {
      json: { status: "success", data: [] },
    }, { minimum: 0, maximum: 4 });
  }
  registerRead(syntheticApi, historyPath("NIFTY", "NSE_INDEX"), {
    json: { status: "success", data: [] },
  }, { minimum: 0, maximum: 4 });
  registerRead(syntheticApi, "/ft-api/api/v1/screener/lot-size?symbol=NIFTY&exchange=NFO", {
    json: { symbol: "NIFTY", exchange: "NFO", lot_size: 65, is_sample_data: false },
  }, { minimum: 0, maximum: 4 });
}

for (const lost of LOST_SUBMITS) {
  test.describe(`lost Scalper submit: ${lost.name}`, () => {
    test.use({
      benignConsoleErrors: [{
        text: lost.consoleError,
        url: `http://localhost:5173${PLACE}`,
        expectedCalls: 1,
      }],
    });

    test("shows the unknown sentence beside locked Buy/Sell, has no Retry, and sends one order POST", async ({ page, syntheticApi }) => {
      test.setTimeout(60_000);
      registerScalperReads(syntheticApi);

      let posts = 0;
      await page.route(`**${PLACE}`, async (route) => {
        posts += 1;
        await lost.lose(route);
      });

      await mountWidget(page, "scalper");
      // The ticker poll is armed after Scalper subscribes. One interval publishes
      // the synthetic NIFTY quote that resolves the strike.
      await page.clock.runFor(5_000);
      const lot = page.getByText("1 (65)", { exact: true });
      await expect(lot).toBeAttached({ timeout: 15_000 });
      await page.getByRole("spinbutton", { name: "Limit ₹" }).fill("12");
      // The CE buttons sit under the chart. Opening the folded note moves focus
      // into the Scalper so Shift+ArrowUp takes the same Buy CE path as the button.
      await page.getByRole("button", { name: "Add a reason (optional)" }).click();
      await expect(page.getByRole("textbox", { name: "Add a reason (optional)" })).toBeFocused();
      await page.keyboard.press("Shift+ArrowUp");
      const confirm = page.getByRole("button", { name: "Confirm BUY", exact: true });
      await expect(confirm).toBeVisible();
      await confirm.click();

      const outcome = page.getByRole("status").filter({ hasText: UNKNOWN });
      await tickUntil(page, outcome);
      await expect(outcome).toBeVisible();
      await expect(outcome.getByRole("button", { name: "Open Orders", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Buy CE/ }).first()).toBeDisabled();
      await expect(page.getByRole("button", { name: /^Sell CE/ }).first()).toBeDisabled();
      await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
      await expectReasonTooltip(page, page.getByRole("button", { name: /^Buy CE/ }).first(), UNKNOWN);

      // The hotkey on a locked contract opens nothing and sends nothing.
      // The folded note is already open from the first submit.
      await page.getByRole("textbox", { name: "Add a reason (optional)" }).click();
      await expect(page.getByRole("textbox", { name: "Add a reason (optional)" })).toBeFocused();
      await page.keyboard.press("Shift+ArrowUp");
      await page.keyboard.press("Shift+ArrowUp");
      await expect(confirm).toHaveCount(0);

      // No focusable control named Retry anywhere Tab reaches.
      const names = await tabStopNames(page);
      expect(names.filter((name) => /retry/i.test(name))).toEqual([]);
      const quantities = await page.evaluate(() => Object.keys(sessionStorage)
        .filter((key) => key.startsWith("flinttrade:order-unknown-submits:"))
        .flatMap((key) => JSON.parse(sessionStorage.getItem(key) ?? "[]") as { quantity?: number }[])
        .map((record) => record.quantity));
      expect(quantities).toEqual([65]);
      expect(posts).toBe(1);
    });
  });
}

const BRACKET = "/ft-api/api/v1/orders/bracket";

test.describe("lost Scalper Bracket exit leg", () => {
  test.use({
    benignConsoleErrors: [{
      text: "Failed to load resource: the server responded with a status of 502 (Bad Gateway)",
      url: `http://localhost:5173${BRACKET}`,
      expectedCalls: 1,
    }],
  });

  test("locks the contract with the unknown sentence and keeps each leg's outcome", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    registerScalperReads(syntheticApi);

    let posts = 0;
    await page.route(`**${BRACKET}`, async (route) => {
      posts += 1;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          status: "error",
          message: UNKNOWN,
          error: UNKNOWN,
          order_outcome: "unknown",
          reason: "response_unconfirmed",
          dispatch_outcome: "unknown_after_dispatch",
          retry_safe: false,
          leg_outcomes: { entry: "confirmed", stop_loss: "unknown" },
          data: { bracket_id: "synthetic-bracket", status: "partial", symbol: CE, action: "BUY", quantity: 65 },
        }),
      });
    });

    await mountWidget(page, "scalper");
    await page.clock.runFor(5_000);
    const lot = page.getByText("1 (65)", { exact: true });
    await expect(lot).toBeAttached({ timeout: 15_000 });
    // Option orders go as limits; this run has no streamed premium to price from.
    await page.getByRole("spinbutton", { name: "Limit ₹" }).fill("12");
    await page.getByLabel("Stop-loss points").fill("2");
    // The CE buttons sit under the chart. Opening the folded note moves focus
    // into the Scalper so Shift+ArrowUp takes the same Buy CE path as the button.
    await page.getByRole("button", { name: "Add a reason (optional)" }).click();
    await expect(page.getByRole("textbox", { name: "Add a reason (optional)" })).toBeFocused();
    await page.keyboard.press("Shift+ArrowUp");
    await page.getByRole("button", { name: "Confirm BUY", exact: true }).click();

    const outcome = page.getByRole("status").filter({ hasText: UNKNOWN });
    await tickUntil(page, outcome);
    await expect(outcome.getByRole("button", { name: "Open Orders", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Buy CE/ }).first()).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Sell CE/ }).first()).toBeDisabled();
    await expect(page.getByText(/protective exit leg failed/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);

    const legs = await page.evaluate(() => Object.keys(sessionStorage)
      .filter((key) => key.startsWith("flinttrade:order-unknown-submits:"))
      .flatMap((key) => JSON.parse(sessionStorage.getItem(key) ?? "[]") as { legs: unknown }[])
      .map((record) => record.legs));
    expect(legs).toEqual([{ entry: "confirmed", stop_loss: "unknown" }]);
    expect(posts).toBe(1);
  });
});

async function mountGatedCancelAll(page: Page, syntheticApi: Parameters<typeof registerScalperReads>[0]) {
  registerScalperReads(syntheticApi);
  const counter = { posts: 0 };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${CANCEL_ALL}`, async (route) => {
    counter.posts += 1;
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "success", order_outcome: "cancelled" }),
    });
  });
  await mountWidget(page, "scalper");
  await page.clock.runFor(5_000);
  await expect(page.getByText("1 (65)", { exact: true })).toBeAttached({ timeout: 15_000 });
  return { counter, release, cancelAll: page.getByRole("button", { name: /^Cancel All/ }).first() };
}

async function pressC(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("c");
}

test.describe("Scalper Cancel all", () => {
  test("sends one request while the first is in flight and enables the button after it settles", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);

    await cancelAll.click();
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: "Cancel All Orders", exact: true });
    await confirm.dblclick();
    await expect(cancelAll).toBeDisabled();
    await expect.poll(() => counter.posts).toBe(1);
    await expect(dialog).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByText("Cancel all sent. Waiting for reply.")).toBeVisible();
    await dialog.getByRole("button", { name: "Keep Orders", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectReasonTooltip(page, cancelAll, "Cancel all sent. Waiting for reply.");

    release();
    await tickUntil(page, page.getByText("Order cancelled", { exact: true }));
    await expect(cancelAll).toBeEnabled();
    expect(counter.posts).toBe(1);
  });

  test("the dialog keeps its size while the request is in flight and after it closes", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);

    await cancelAll.click();
    const dialog = page.getByRole("alertdialog");
    const before = await dialog.boundingBox();
    const message = dialog.getByTestId("cancel-all-dialog-message");
    const lineBefore = await message.boundingBox();
    await dialog.getByRole("button", { name: "Cancel All Orders", exact: true }).click();
    await expect(message).toHaveText("Cancel all sent. Waiting for reply.");
    await expect.poll(() => counter.posts).toBe(1);
    const during = await dialog.boundingBox();
    const lineDuring = await message.boundingBox();

    expect(during).toEqual(before);
    expect(lineDuring).toEqual(lineBefore);

    release();
    await expect(dialog).toHaveCount(0);
  });

  test("C opens no confirm and sends nothing while the button's request is pending", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });

    await cancelAll.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel All Orders", exact: true }).click();
    await expect(cancelAll).toBeDisabled();
    await expect.poll(() => counter.posts).toBe(1);
    await page.getByRole("alertdialog").getByRole("button", { name: "Keep Orders", exact: true }).click();
    await pressC(page);
    await page.clock.runFor(250);

    expect(dialogs).toEqual([]);
    expect(counter.posts).toBe(1);
    await expect(cancelAll).toBeDisabled();

    release();
    await tickUntil(page, page.getByText("Order cancelled", { exact: true }));
    await expect(cancelAll).toBeEnabled();
    expect(counter.posts).toBe(1);
  });

  test("the button stays disabled with its reason while C's request is pending", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });

    await pressC(page);
    await expect.poll(() => counter.posts).toBe(1);
    expect(dialogs).toHaveLength(1);
    await expect(cancelAll).toBeDisabled();
    await expectReasonTooltip(page, cancelAll, "Cancel all sent. Waiting for reply.");
    await pressC(page);
    await page.clock.runFor(250);

    expect(dialogs).toHaveLength(1);
    expect(counter.posts).toBe(1);

    release();
    await expect(cancelAll).toBeEnabled({ timeout: 15_000 });
    expect(counter.posts).toBe(1);
  });
});

async function focusScalper(cancelAll: Locator): Promise<void> {
  await cancelAll.evaluate((node) => {
    const root = node.closest<HTMLElement>('div[tabindex="0"]');
    if (!root) throw new Error("Scalper root not found");
    root.focus();
  });
}

test.describe("Scalper F6 and F7", () => {
  test("F7 opens the dialog, Confirm sends once, and reopening it with F7 shows the in-flight state without another POST", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
    await focusScalper(cancelAll);

    await page.keyboard.press("F7");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Cancel all pending orders?")).toBeVisible();
    expect(counter.posts).toBe(0);
    await dialog.getByRole("button", { name: "Cancel All Orders", exact: true }).click();
    await expect(cancelAll).toBeDisabled();
    await expect.poll(() => counter.posts).toBe(1);

    await expect(dialog.getByText("Cancel all sent. Waiting for reply.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel All Orders", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "Keep Orders", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await focusScalper(cancelAll);
    await page.keyboard.press("F7");
    await expect(dialog.getByText("Cancel all sent. Waiting for reply.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel All Orders", exact: true })).toBeDisabled();
    expect(counter.posts).toBe(1);
    expect(dialogs).toEqual([]);

    await page.keyboard.press("Escape");
    release();
    await tickUntil(page, page.getByText("Order cancelled", { exact: true }));
    await expect(cancelAll).toBeEnabled();
    expect(counter.posts).toBe(1);
  });

  test("F6 opens the Close All dialog and sends nothing", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    let exitAllPosts = 0;
    await page.route("**/ft-api/api/v1/positions/exit-all", async (route) => {
      exitAllPosts += 1;
      await route.abort();
    });
    await focusScalper(cancelAll);

    await page.keyboard.press("F6");

    await expect(page.getByRole("alertdialog").getByText("Close all open positions?")).toBeVisible();
    await page.clock.runFor(250);
    expect(exitAllPosts).toBe(0);
    expect(counter.posts).toBe(0);
  });

  test("an open Cancel All dialog follows a cancel-all started by C, with one POST", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, release, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
    await focusScalper(cancelAll);
    await page.keyboard.press("F7");
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: "Cancel All Orders", exact: true });
    await expect(confirm).toBeEnabled();

    await pressC(page);

    await expect.poll(() => counter.posts).toBe(1);
    expect(dialogs).toHaveLength(1);
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByText("Cancel all sent. Waiting for reply.")).toBeVisible();

    release();
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    expect(counter.posts).toBe(1);
  });

  test("F6, Confirm, then a second F6 shows the waiting state with one exit-all POST", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    let exitAllPosts = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/ft-api/api/v1/positions/exit-all", async (route) => {
      exitAllPosts += 1;
      await gate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "success" }) });
    });
    await focusScalper(cancelAll);

    await page.keyboard.press("F6");
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: "Close All Positions", exact: true });
    await confirm.click();
    await expect.poll(() => exitAllPosts).toBe(1);
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByText("Close all sent. Waiting for reply.")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await focusScalper(cancelAll);
    await page.keyboard.press("F6");
    await expect(dialog.getByText("Close all sent. Waiting for reply.")).toBeVisible();
    await expect(confirm).toBeDisabled();
    expect(exitAllPosts).toBe(1);

    release();
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    expect(exitAllPosts).toBe(1);
  });

  const LONG_REFUSAL =
    "Not placed. Positions cannot be squared while the ledger is reconciling after a corporate action on several holdings in this account.";
  const LONG_CANCEL_REFUSAL =
    "Not cancelled. Orders cannot be cancelled while the ledger is reconciling after a corporate action on several holdings in this account.";
  const DIALOGS = [
    { name: "Close All", key: "F6", url: "/ft-api/api/v1/positions/exit-all", confirm: "Close All Positions", testId: "close-all-dialog-message", message: LONG_REFUSAL },
    { name: "Cancel All", key: "F7", url: CANCEL_ALL, confirm: "Cancel All Orders", testId: "cancel-all-dialog-message", message: LONG_CANCEL_REFUSAL },
  ];

  for (const dlg of DIALOGS) {
    test.describe(`a long ${dlg.name} refusal`, () => {
      test.use({
        benignConsoleErrors: [{
          text: "Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)",
          url: `http://localhost:5173${dlg.url}`,
          expectedCalls: 1,
        }],
      });

      test("keeps the dialog 512 wide and the same size on one 20px line with the full text in the title", async ({ page, syntheticApi }) => {
        test.setTimeout(60_000);
        await page.setViewportSize({ width: 1280, height: 800 });
        const { cancelAll } = await mountGatedCancelAll(page, syntheticApi);
        await page.route(`**${dlg.url}`, (route) =>
          route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ status: "error", message: dlg.message }) }));
        await focusScalper(cancelAll);

        await page.keyboard.press(dlg.key);
        const dialog = page.getByRole("alertdialog");
        const message = dialog.getByTestId(dlg.testId);
        const before = await dialog.boundingBox();
        const lineBefore = await message.boundingBox();
        await dialog.getByRole("button", { name: dlg.confirm, exact: true }).click();
        await expect(message).toHaveText(dlg.message);
        const after = await dialog.boundingBox();
        const lineAfter = await message.boundingBox();

        expect(before?.width).toBe(512);
        expect(before?.height).toBeGreaterThanOrEqual(188);
        expect(before?.height).toBeLessThanOrEqual(196);
        expect(after).toEqual(before);
        expect(lineBefore && lineBefore.height).toBe(20);
        expect(lineAfter).toEqual(lineBefore);
        await expect(message).toHaveAttribute("title", dlg.message);
      });
    });
  }

  test("F6 and F7 do nothing while focus is in a field", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { counter, cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    await focusScalper(cancelAll);
    const field = page.locator('[tabindex="0"] input').first();
    await field.focus();

    await page.keyboard.press("F6");
    await page.keyboard.press("F7");

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(counter.posts).toBe(0);
  });

  for (const width of [220, 360, 640]) {
    test(`the key hints never change a button's width at a ${width}px Scalper`, async ({ page, syntheticApi }) => {
      test.setTimeout(60_000);
      const { cancelAll } = await mountGatedCancelAll(page, syntheticApi);
      const closeAll = page.getByRole("button", { name: /^Close All/ }).first();
      await cancelAll.evaluate((node, widthPx) => {
        const root = node.closest<HTMLElement>('div[tabindex="0"]');
        if (!root) throw new Error("Scalper root not found");
        root.style.width = `${widthPx}px`;
        root.style.maxWidth = `${widthPx}px`;
        root.style.flex = `0 0 ${widthPx}px`;
      }, width);

      const widths = async () => [closeAll, cancelAll].map((button) => button.evaluate((node) => Math.round(node.getBoundingClientRect().width)));
      const heights = async () => [closeAll, cancelAll].map((button) => button.evaluate((node) => Math.round(node.getBoundingClientRect().height)));
      const withHints = { widths: await Promise.all(await widths()), heights: await Promise.all(await heights()) };
      await page.addStyleTag({ content: '[data-testid="scalper-key-hint"] { display: none !important; }' });
      const withoutHints = { widths: await Promise.all(await widths()), heights: await Promise.all(await heights()) };

      expect(withHints.widths).toEqual(withoutHints.widths);
      expect(withHints.heights.every((height) => height > 0)).toBe(true);
    });
  }

  test("a hint is visible only on a button wide enough to hold it", async ({ page, syntheticApi }) => {
    test.setTimeout(60_000);
    const { cancelAll } = await mountGatedCancelAll(page, syntheticApi);
    const hint = cancelAll.getByTestId("scalper-key-hint");
    const buttonWidth = await cancelAll.evaluate((node) => node.getBoundingClientRect().width);

    if (buttonWidth >= 96) await expect(hint).toBeVisible();
    else await expect(hint).toBeHidden();
    const size = await hint.evaluate((node) => getComputedStyle(node).fontSize);
    expect(size).toBe("12px");
  });
});
