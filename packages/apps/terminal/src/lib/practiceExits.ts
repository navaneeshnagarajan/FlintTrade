/**
 * Pure helpers for Practice exits: parsing inputs, describing an exit and
 * choosing which live prices the open terminal reports to the server.
 */

import type { PracticeExit, PracticeExitLeg, PracticeExitLevels } from "@/services/practiceExits";

export const EXIT_FEED_HINT =
  "Exits fire on live prices while FlintTrade is open. To keep them working when it's closed, turn on the server price feed in Settings → Practice.";

export type LevelInput = { stop: string; target: string; trail: string };

/** Parse the three exit fields. Empty means not set. Returns a sentence when one is not a positive number. */
export function parseExitLevels(input: LevelInput): PracticeExitLevels | string {
  const read = (raw: string, label: string): number | null | string => {
    const text = raw.trim();
    if (text === "") return null;
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) return `${label} must be a number above 0.`;
    return value;
  };
  const stop = read(input.stop, "Stop loss");
  if (typeof stop === "string") return stop;
  const target = read(input.target, "Target");
  if (typeof target === "string") return target;
  const trail = read(input.trail, "Trailing stop");
  if (typeof trail === "string") return trail;
  if (stop === null && target === null && trail === null) return "Set a stop loss, a target or a trailing stop.";
  return { stop, target, trail };
}

export function levelInput(exit: PracticeExit | undefined): LevelInput {
  const text = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  return { stop: text(exit?.stop), target: text(exit?.target), trail: text(exit?.trail) };
}

export function legKey(leg: PracticeExitLeg): string {
  return `${leg.exchange.toUpperCase()}:${leg.symbol.toUpperCase()}:${(leg.product || "MIS").toUpperCase()}`;
}

/** The active leg exit on this position, if any. */
export function legExitFor(exits: readonly PracticeExit[], leg: PracticeExitLeg): PracticeExit | undefined {
  const key = legKey(leg);
  return exits.find((exit) => exit.status === "ACTIVE" && exit.scope === "leg" && legKey(exit.legs[0]) === key);
}

/** The active position exit covering exactly these legs, if any. */
export function positionExitFor(exits: readonly PracticeExit[], legs: readonly PracticeExitLeg[]): PracticeExit | undefined {
  const wanted = legs.map(legKey).sort().join("|");
  return exits.find(
    (exit) => exit.status === "ACTIVE" && exit.scope === "position" && exit.legs.map(legKey).sort().join("|") === wanted,
  );
}

const price = (value: number) => value.toFixed(2);
const rupees = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** One short line, e.g. "SL 95.00 · Target 120.00 · Trail 5.00 (stop now 103.00)". */
export function describeExit(exit: PracticeExit): string {
  const money = exit.scope === "position" ? rupees : price;
  const parts: string[] = [];
  if (exit.stop !== null) parts.push(`${exit.scope === "position" ? "Max loss" : "SL"} ${money(exit.stop)}`);
  if (exit.target !== null) parts.push(`Target ${money(exit.target)}`);
  if (exit.trail !== null) {
    const now = exit.scope === "leg" && exit.effective_stop != null ? ` (stop now ${price(exit.effective_stop)})` : "";
    parts.push(`Trail ${money(exit.trail)}${now}`);
  }
  return parts.join(" · ");
}

const REASONS = { stop: "stop loss", target: "target", trail: "trailing stop" } as const;

/** Sentence for an exit that fired, for the notification feed. */
export function firedExitMessage(exit: PracticeExit): string {
  const what = exit.scope === "position" ? "Position exit" : `${exit.legs[0]?.symbol ?? "Exit"}`;
  const why = exit.reason ? REASONS[exit.reason] : "exit";
  return `Practice · ${what} closed on its ${why}.`;
}

/**
 * Live prices for the instruments active exits watch, keyed `EXCHANGE:SYMBOL`.
 * Rows without a positive price are left out.
 */
export function exitMarks(
  exits: readonly PracticeExit[],
  rows: readonly { symbol: string; exchange: string; ltp: number }[],
): Record<string, number> {
  const watched = new Set<string>();
  for (const exit of exits) {
    if (exit.status !== "ACTIVE") continue;
    for (const leg of exit.legs) watched.add(`${leg.exchange.toUpperCase()}:${leg.symbol.toUpperCase()}`);
  }
  const marks: Record<string, number> = {};
  for (const row of rows) {
    const key = `${row.exchange.toUpperCase()}:${row.symbol.toUpperCase()}`;
    if (watched.has(key) && Number.isFinite(row.ltp) && row.ltp > 0) marks[key] = row.ltp;
  }
  return marks;
}
