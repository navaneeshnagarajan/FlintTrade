/**
 * Offline F&O contracts for Example and Practice.
 *
 * NIFTY, BANKNIFTY and SENSEX lots come from the core instrument master once it
 * has loaded; the table below is the offline fallback and is pinned to that
 * master by tests. Other lots follow the screener fallback table. Freeze
 * quantities are read from the order guards, which are pinned to the engine.
 */

import { lotSizeFromMaster } from "@/lib/instrumentLots";
import {
  BSE_FUTURE_FREEZE_QUANTITY,
  BSE_OPTION_FREEZE_QUANTITY,
  NSE_INDEX_FREEZE_QUANTITY,
} from "@/lib/orderGuards";

export interface ExampleFoInstrument {
  symbol: string;
  name: string;
  exchange: "NFO" | "BFO";
  instrumenttype: "FUTIDX" | "OPTIDX";
  lotsize: number;
  /** Freeze quantity for this underlying and contract type. */
  freezeQty: number;
  tick_size: number;
}

interface ExampleIndex {
  name: string;
  exchange: "NFO" | "BFO";
  lotsize: number;
  /** Example strike; absent when the index has no listed options. */
  strike?: number;
}

export const EXAMPLE_INDICES: readonly ExampleIndex[] = [
  { name: "NIFTY", exchange: "NFO", lotsize: 65, strike: 24500 },
  { name: "BANKNIFTY", exchange: "NFO", lotsize: 30, strike: 52000 },
  { name: "FINNIFTY", exchange: "NFO", lotsize: 60, strike: 24000 },
  { name: "MIDCPNIFTY", exchange: "NFO", lotsize: 120, strike: 12000 },
  { name: "NIFTYNXT50", exchange: "NFO", lotsize: 25, strike: 68000 },
  { name: "NIFTYFPI", exchange: "NFO", lotsize: 1100 },
  { name: "SENSEX", exchange: "BFO", lotsize: 20, strike: 80000 },
  { name: "BANKEX", exchange: "BFO", lotsize: 30, strike: 60000 },
  { name: "SENSEX50", exchange: "BFO", lotsize: 75, strike: 30000 },
];

function freezeOf(index: ExampleIndex, kind: "FUT" | "OPT"): number {
  const table = index.exchange === "NFO"
    ? NSE_INDEX_FREEZE_QUANTITY
    : kind === "FUT" ? BSE_FUTURE_FREEZE_QUANTITY : BSE_OPTION_FREEZE_QUANTITY;
  const freeze = table[index.name];
  if (freeze === undefined) throw new Error(`No freeze quantity for ${index.name}`);
  return freeze;
}

/** Lot size changes by underlying, as an IST calendar date. */
const LOT_CHANGES: Readonly<Record<string, { from: string; lotsize: number }>> = {
  SENSEX: { from: "2027-01-01", lotsize: 25 },
};

function istDate(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Offline lot size of an Example underlying on the given day. */
export function fallbackLotSizeOn(index: ExampleIndex, now: Date): number {
  const change = LOT_CHANGES[index.name];
  return change && istDate(now) >= change.from ? change.lotsize : index.lotsize;
}

/** Lot size of an Example underlying on the given day, from the master when it has the index. */
function lotSizeOn(index: ExampleIndex, now: Date): number {
  return lotSizeFromMaster(index.name, undefined, istDate(now)) ?? fallbackLotSizeOn(index, now);
}

function contractsOf(index: ExampleIndex): ExampleFoInstrument[] {
  const base = {
    exchange: index.exchange,
    lotsize: index.lotsize,
    tick_size: 0.05,
  } as const;
  const future: ExampleFoInstrument = {
    ...base,
    symbol: `${index.name}-OCT2026-FUT`,
    name: `${index.name} OCT 2026 FUT`,
    instrumenttype: "FUTIDX",
    freezeQty: freezeOf(index, "FUT"),
  };
  const { strike } = index;
  if (strike === undefined) return [future];
  const legs = (["CE", "PE"] as const).map((side): ExampleFoInstrument => ({
    ...base,
    symbol: `${index.name} ${strike} ${side}`,
    name: `${index.name} ${strike} ${side}`,
    instrumenttype: "OPTIDX",
    freezeQty: freezeOf(index, "OPT"),
  }));
  return [future, ...legs];
}

export const EXAMPLE_FO_INSTRUMENTS: readonly ExampleFoInstrument[] =
  EXAMPLE_INDICES.flatMap(contractsOf);

/** Lot size for a bare Example index name, or undefined when it is not one. */
export function exampleIndexLotSize(symbol: string, now: Date = new Date()): number | undefined {
  const name = symbol.trim().toUpperCase();
  const index = EXAMPLE_INDICES.find((row) => row.name === name);
  return index ? lotSizeOn(index, now) : undefined;
}

/** Symbol payload with both freeze spellings the pad and admission read. */
export function exampleFoSymbolPayload(
  contract: ExampleFoInstrument,
): ExampleFoInstrument & { freeze_qty: number } {
  const underlying = contract.name.split(" ")[0];
  const index = EXAMPLE_INDICES.find((row) => row.name === underlying);
  const lotsize = index ? lotSizeOn(index, new Date()) : contract.lotsize;
  return { ...contract, lotsize, freeze_qty: contract.freezeQty };
}

export function findExampleFoInstrument(
  symbol: string,
  exchange?: string,
): ExampleFoInstrument | undefined {
  const name = symbol.trim().toUpperCase();
  const venue = exchange?.trim().toUpperCase();
  if (!name) return undefined;
  return EXAMPLE_FO_INSTRUMENTS.find((row) => (
    row.symbol.toUpperCase() === name && (!venue || row.exchange === venue)
  ));
}

export function searchExampleFoInstruments(
  query: string,
  exchange?: string,
): Array<{ symbol: string; exchange: string }> {
  const needle = query.trim().toUpperCase();
  const venue = exchange?.trim().toUpperCase();
  if (!needle) return [];
  return EXAMPLE_FO_INSTRUMENTS
    .filter((row) => row.symbol.toUpperCase().includes(needle) && (!venue || row.exchange === venue))
    .map((row) => ({ symbol: row.symbol, exchange: row.exchange }));
}
