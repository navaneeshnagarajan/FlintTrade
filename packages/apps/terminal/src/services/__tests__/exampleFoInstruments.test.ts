import { describe, expect, it } from "vitest";
import fixture from "@flinttrade/instrument-lots";
import { lotSizeFromMaster, type ScripRow } from "@/lib/instrumentLots";
import { EXAMPLE_INDICES, fallbackLotSizeOn } from "@/services/exampleFoInstruments";

const rows = (fixture as { rows: ScripRow[] }).rows;

describe("Example lot fallback", () => {
  const masterIndices = EXAMPLE_INDICES.filter((index) => ["NIFTY", "BANKNIFTY", "SENSEX"].includes(index.name));

  it.each(
    masterIndices.flatMap((index) => (
      ["2026-12-09", "2026-12-31", "2027-01-01", "2027-01-06", "2027-01-20"].map((day) => [index.name, day, index] as const)
    )),
  )("matches the core instrument master for %s on %s", (_name, day, index) => {
    const now = new Date(`${day}T06:00:00Z`);
    expect(fallbackLotSizeOn(index, now)).toBe(lotSizeFromMaster(index.name, rows, day));
  });
});
