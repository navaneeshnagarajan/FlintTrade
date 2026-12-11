/**
 * PracticeExitDialog — set, edit or remove a server-side exit in Practice.
 *
 * Two scopes share one form:
 *   • one position: stop loss and target are prices, the trailing stop is a
 *     distance in points from the best price since it was set;
 *   • every open position together: stop loss is the most the combined open
 *     P&L may lose, target the combined open P&L to take, and the trailing
 *     stop a rupee give-back from the best combined P&L, all in rupees.
 *
 * The server checks the levels against the live price, stores the exit and
 * closes the position when one is hit, once, even after a restart. The dialog
 * only sends the terminal's own live price for that check.
 */

import { useCallback, useEffect, useId, useState } from "react";
import { useAtomValue } from "jotai";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { tickAtomFamily } from "@/atoms/marketAtoms";
import { useTickSubscription } from "@/hooks/useWsBridge";
import { tickKeyFor } from "@/lib/market";
import {
  EXIT_FEED_HINT,
  describeExit,
  levelInput,
  parseExitLevels,
  type LevelInput,
} from "@/lib/practiceExits";
import {
  removePracticeExit,
  setPracticeLegExit,
  setPracticePositionExit,
  type PracticeExit,
  type PracticeExitLeg,
} from "@/services/practiceExits";

export type PracticeExitTarget =
  | { scope: "leg"; leg: PracticeExitLeg; quantity: number }
  | { scope: "position"; legs: PracticeExitLeg[] };

function useLiveLtp(leg: PracticeExitLeg): number {
  useTickSubscription(leg.symbol, leg.exchange, "ltp");
  const tick = useAtomValue(tickAtomFamily(tickKeyFor(leg.symbol, leg.exchange)));
  const ltp = tick?.ltp ?? 0;
  return Number.isFinite(ltp) && ltp > 0 ? ltp : 0;
}

/** Reports one leg's live price upward; renders nothing. */
function LegPrice({ leg, onPrice }: { leg: PracticeExitLeg; onPrice: (key: string, ltp: number) => void }) {
  const ltp = useLiveLtp(leg);
  const key = `${leg.exchange.toUpperCase()}:${leg.symbol.toUpperCase()}`;
  useEffect(() => {
    if (ltp > 0) onPrice(key, ltp);
  }, [key, ltp, onPrice]);
  return null;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "The exit was not saved. Try again.";
}

export function PracticeExitDialog({
  target,
  existing,
  onClose,
  onChanged,
}: {
  target: PracticeExitTarget;
  existing: PracticeExit | undefined;
  onClose: () => void;
  onChanged: () => void;
}) {
  const formId = useId();
  const [values, setValues] = useState<LevelInput>(() => levelInput(existing));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [marks, setMarks] = useState<Record<string, number>>({});
  const onPrice = useCallback((key: string, ltp: number) => {
    setMarks((current) => (current[key] === ltp ? current : { ...current, [key]: ltp }));
  }, []);

  const legs = target.scope === "leg" ? [target.leg] : target.legs;
  const singleKey = `${legs[0].exchange.toUpperCase()}:${legs[0].symbol.toUpperCase()}`;
  const singleLtp = marks[singleKey] ?? 0;
  const rupees = target.scope === "position";
  const title = target.scope === "leg" ? `Exits for ${target.leg.symbol}` : "Exit on combined P&L";
  const description = target.scope === "leg"
    ? "Close this position at a stop loss, a target or a trailing stop. Leave a field empty to skip it."
    : `Close all ${legs.length} open positions together when their combined open P&L reaches a level. Amounts are in rupees.`;

  const save = async () => {
    const parsed = parseExitLevels(values);
    if (typeof parsed === "string") {
      setError(parsed);
      return;
    }
    setBusy("save");
    setError(null);
    try {
      if (target.scope === "leg") {
        await setPracticeLegExit(target.leg, parsed, singleLtp > 0 ? singleLtp : null);
      } else {
        await setPracticePositionExit(target.legs, parsed, marks);
      }
      onChanged();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!existing) return;
    setBusy("remove");
    setError(null);
    try {
      await removePracticeExit(existing.exit_id);
      onChanged();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const field = (name: keyof LevelInput, label: string, hint: string) => (
    <div className="grid gap-1">
      <Label htmlFor={`${formId}-${name}`} className="text-xs text-text-primary">
        {label}
      </Label>
      <Input
        id={`${formId}-${name}`}
        inputMode="decimal"
        value={values[name]}
        onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
        aria-describedby={`${formId}-${name}-hint`}
        className="h-7 text-xs tabular-nums"
      />
      <span id={`${formId}-${name}-hint`} className="text-xxs text-text-muted">
        {hint}
      </span>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy === null) onClose(); }}>
      <DialogContent className="bg-surface-card border-border-default max-w-sm">
        {legs.map((leg) => (
          <LegPrice key={`${leg.exchange}:${leg.symbol}`} leg={leg} onPrice={onPrice} />
        ))}
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {target.scope === "leg" && (
            <p className="text-xs text-text-muted tabular-nums" data-testid="practice-exit-ltp">
              {singleLtp > 0 ? `Live price ${singleLtp.toFixed(2)}` : "Waiting for a live price…"}
            </p>
          )}
          {field("stop", rupees ? "Max loss (₹)" : "Stop loss", rupees ? "Close all when open P&L falls to minus this." : "Close when the price reaches this.")}
          {field("target", rupees ? "Target (₹)" : "Target", rupees ? "Close all when open P&L reaches this." : "Close when the price reaches this.")}
          {field(
            "trail",
            rupees ? "Trailing stop (₹)" : "Trailing stop (points)",
            rupees ? "Close all when open P&L falls this much from its best." : "Follows the best price by this distance.",
          )}
          {existing && (
            <p className="text-xxs text-text-muted" data-testid="practice-exit-current">
              Now: {describeExit(existing)}
            </p>
          )}
          <p className="text-xxs text-text-muted">{EXIT_FEED_HINT}</p>
          {error && (
            <p role="alert" className="text-xs text-loss">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            {existing && (
              <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void remove()}>
                {busy === "remove" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : null}
                Remove exits
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy !== null}>
              {busy === "save" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : null}
              {existing ? "Save exits" : "Set exits"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
