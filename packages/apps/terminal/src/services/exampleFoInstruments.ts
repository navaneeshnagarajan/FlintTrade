/**
 * Offline F&O contracts for Example and Practice.
 *
 * Lot sizes follow the screener fallback table. Freeze quantities follow
 * NSE/FAOP/77683 for NSE indices and the BSE notices for SENSEX, BANKEX and
 * SENSEX50. The order pad can then refuse both a quantity that is not a whole
 * lot and a lot multiple above the freeze, without a broker instrument master.
 */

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
  futureFreeze: number;
  /** Absent when the index has no listed options. */
  option?: { freeze: number; strike: number };
}

const EXAMPLE_INDICES: readonly ExampleIndex[] = [
  { name: "NIFTY", exchange: "NFO", lotsize: 65, futureFreeze: 1800, option: { freeze: 1800, strike: 24500 } },
  { name: "BANKNIFTY", exchange: "NFO", lotsize: 30, futureFreeze: 600, option: { freeze: 600, strike: 52000 } },
  { name: "FINNIFTY", exchange: "NFO", lotsize: 60, futureFreeze: 1200, option: { freeze: 1200, strike: 24000 } },
  { name: "MIDCPNIFTY", exchange: "NFO", lotsize: 120, futureFreeze: 2800, option: { freeze: 2800, strike: 12000 } },
  { name: "NIFTYNXT50", exchange: "NFO", lotsize: 25, futureFreeze: 600, option: { freeze: 600, strike: 68000 } },
  { name: "NIFTYFPI", exchange: "NFO", lotsize: 1100, futureFreeze: 8500 },
  { name: "SENSEX", exchange: "BFO", lotsize: 20, futureFreeze: 500, option: { freeze: 1000, strike: 80000 } },
  { name: "BANKEX", exchange: "BFO", lotsize: 30, futureFreeze: 600, option: { freeze: 900, strike: 60000 } },
  { name: "SENSEX50", exchange: "BFO", lotsize: 75, futureFreeze: 1800, option: { freeze: 1800, strike: 30000 } },
];

/** Lot size changes by underlying, as an IST calendar date. */
const LOT_CHANGES: Readonly<Record<string, { from: string; lotsize: number }>> = {
  SENSEX: { from: "2027-01-07", lotsize: 25 },
};

function istDate(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Lot size of an Example underlying on the given day. */
function lotSizeOn(index: ExampleIndex, now: Date): number {
  const change = LOT_CHANGES[index.name];
  return change && istDate(now) >= change.from ? change.lotsize : index.lotsize;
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
    freezeQty: index.futureFreeze,
  };
  const { option } = index;
  if (!option) return [future];
  const legs = (["CE", "PE"] as const).map((side): ExampleFoInstrument => ({
    ...base,
    symbol: `${index.name} ${option.strike} ${side}`,
    name: `${index.name} ${option.strike} ${side}`,
    instrumenttype: "OPTIDX",
    freezeQty: option.freeze,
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
