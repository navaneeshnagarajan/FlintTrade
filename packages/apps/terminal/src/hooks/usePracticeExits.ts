/**
 * Practice exits for the Positions widget: the active list, plus a relay that
 * reports the terminal's own live prices for watched instruments to the
 * server, so exits fire while the terminal is open even without tick capture
 * or the server price feed.
 *
 * The relay reads the same tick atoms the Order Pad fills at. It never sends
 * the Practice book's own mark back: that price comes from the server and
 * would prove nothing.
 */

import { createElement, Fragment, useEffect, useMemo, useRef, type ReactElement } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { tickAtomFamily } from "@/atoms/marketAtoms";
import { useTickSubscription } from "@/hooks/useWsBridge";
import { tickKeyFor } from "@/lib/market";
import { emitNotification } from "@/components/NotificationCentre/useNotificationFeed";
import { firedExitMessage } from "@/lib/practiceExits";
import { listPracticeExits, postPracticeExitMarks, type PracticeExit } from "@/services/practiceExits";

export const PRACTICE_EXITS_KEY = ["practice", "exits"] as const;
const EMPTY: PracticeExit[] = [];
/** One report per instrument at most this often. */
const RELAY_INTERVAL_MS = 1_000;

export function usePracticeExits(enabled: boolean) {
  const query = useQuery<PracticeExit[]>({
    queryKey: PRACTICE_EXITS_KEY,
    queryFn: ({ signal }) => listPracticeExits(signal),
    enabled,
    retry: false,
    staleTime: 2_000,
    refetchInterval: enabled ? 5_000 : false,
  });
  return { ...query, exits: query.data ?? EMPTY };
}

/** Distinct `EXCHANGE:SYMBOL` instruments the active exits watch. */
export function watchedInstruments(exits: readonly PracticeExit[]): { exchange: string; symbol: string }[] {
  const seen = new Map<string, { exchange: string; symbol: string }>();
  for (const exit of exits) {
    if (exit.status !== "ACTIVE") continue;
    for (const leg of exit.legs) {
      const exchange = leg.exchange.toUpperCase();
      const symbol = leg.symbol.toUpperCase();
      seen.set(`${exchange}:${symbol}`, { exchange, symbol });
    }
  }
  return [...seen.values()];
}

function MarkSource({ exchange, symbol, onFired }: { exchange: string; symbol: string; onFired: () => void }) {
  useTickSubscription(symbol, exchange, "ltp");
  const tick = useAtomValue(tickAtomFamily(tickKeyFor(symbol, exchange)));
  const ltp = tick?.ltp ?? 0;
  const lastSent = useRef(0);
  useEffect(() => {
    if (!Number.isFinite(ltp) || ltp <= 0) return;
    const now = Date.now();
    if (now - lastSent.current < RELAY_INTERVAL_MS) return;
    lastSent.current = now;
    postPracticeExitMarks({ [`${exchange}:${symbol}`]: ltp })
      .then((placed) => {
        if (placed.length > 0) onFired();
      })
      .catch(() => {
        // The next tick retries. A refusal here changes nothing on the server.
      });
  }, [exchange, symbol, ltp, onFired]);
  return null;
}

/**
 * Renders one invisible price source per watched instrument. Mount it only in
 * Practice. When an exit fires it refreshes the book and says so.
 */
export function PracticeExitPriceRelay({ exits, onFired }: { exits: readonly PracticeExit[]; onFired: () => void }): ReactElement {
  const instruments = useMemo(() => watchedInstruments(exits), [exits]);
  return createElement(
    Fragment,
    null,
    instruments.map((item) =>
      createElement(MarkSource, { key: `${item.exchange}:${item.symbol}`, ...item, onFired }),
    ),
  );
}

/** Notify once for each exit that fired since the last poll, then refresh. */
export function useFiredExitNotices(enabled: boolean, onFired: () => void): void {
  const queryClient = useQueryClient();
  const seen = useRef<Set<string> | null>(null);
  const history = useQuery<PracticeExit[]>({
    queryKey: [...PRACTICE_EXITS_KEY, "history"],
    queryFn: ({ signal }) => listPracticeExits(signal, true),
    enabled,
    retry: false,
    refetchInterval: enabled ? 5_000 : false,
  });
  useEffect(() => {
    const rows = history.data;
    if (!rows) return;
    const fired = rows.filter((exit) => exit.status === "TRIGGERED");
    if (seen.current === null) {
      seen.current = new Set(fired.map((exit) => exit.exit_id));
      return;
    }
    let any = false;
    for (const exit of fired) {
      if (seen.current.has(exit.exit_id)) continue;
      seen.current.add(exit.exit_id);
      any = true;
      emitNotification({ category: "order", title: "Practice exit filled", body: firedExitMessage(exit) });
    }
    if (any) {
      void queryClient.invalidateQueries({ queryKey: PRACTICE_EXITS_KEY });
      onFired();
    }
  }, [history.data, onFired, queryClient]);
}
