/**
 * PracticeExitFeedPanel — let the server read live prices for Practice exits.
 *
 * Without this, a Practice exit fires only on prices that reach the server
 * while FlintTrade is open. Turning the feed on grants the server a bounded,
 * read-only quote allowance on one connected account: it ends by itself, it
 * spends at most the chosen number of reads, and it reads only the
 * instruments an active Practice exit watches, during market hours. It can
 * never place a broker order. Turning it on or off needs a fresh sign-in on
 * this computer.
 */

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBrokerStore } from "@/stores/brokerStore";
import { getExitFeed, grantExitFeed, revokeExitFeed, type ExitFeedState } from "@/services/practiceExits";

const FEED_KEY = ["practice", "exit-feed"] as const;

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "The price feed could not be changed.";
}

function untilText(state: ExitFeedState): string {
  if (!state.policy) return "";
  const until = new Date(state.policy.valid_until * 1000);
  return until.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

export function PracticeExitFeedPanel() {
  const queryClient = useQueryClient();
  const accounts = useBrokerStore((s) => s.accounts);
  const connected = useMemo(
    () => accounts.filter((account) => account.status === "connected"),
    [accounts],
  );
  const feed = useQuery<ExitFeedState>({
    queryKey: FEED_KEY,
    queryFn: ({ signal }) => getExitFeed(signal),
    retry: false,
    refetchInterval: 15_000,
  });
  const [selector, setSelector] = useState("");
  const [hours, setHours] = useState("6");
  const [interval, setIntervalSeconds] = useState("5");
  const [maxReads, setMaxReads] = useState("20000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const state = feed.data;
  const chosen = selector || (connected[0] ? `${connected[0].broker}:${connected[0].account_id}` : "");

  const turnOn = async () => {
    const h = Number(hours);
    const s = Number(interval);
    const reads = Number(maxReads);
    if (!chosen) return setError("Connect a broker account first.");
    if (!(h > 0 && h <= 24)) return setError("Choose between 1 and 24 hours.");
    if (!(s >= 1 && s <= 60)) return setError("Choose every 1 to 60 seconds.");
    if (!(Number.isInteger(reads) && reads > 0 && reads <= 100_000)) return setError("Choose up to 100,000 reads.");
    setBusy(true);
    setError(null);
    try {
      await grantExitFeed(
        { selector: chosen, valid_until: Date.now() / 1000 + h * 3600, max_reads: reads, interval_seconds: s },
        state?.revision ?? 0,
      );
      await queryClient.invalidateQueries({ queryKey: FEED_KEY });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      await revokeExitFeed(state.revision);
      await queryClient.invalidateQueries({ queryKey: FEED_KEY });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="p-4 rounded-lg border border-border-default bg-surface-card space-y-3" aria-labelledby="exit-feed-title">
      <div>
        <h3 id="exit-feed-title" className="text-sm font-semibold text-text-primary">Server price feed for exits</h3>
        <p className="text-xs text-text-muted">
          Lets Practice stop losses, targets and trailing stops fire while FlintTrade is closed. The server reads
          live prices for those positions only, during market hours, from the account you choose. It never places a
          broker order.
        </p>
      </div>

      {feed.isPending ? (
        <p className="text-xs text-text-muted flex items-center gap-1">
          <Loader2 size={11} className="animate-spin" aria-hidden="true" /> Checking the price feed…
        </p>
      ) : feed.isError ? (
        <p className="text-xs text-loss">{errorText(feed.error)}</p>
      ) : state?.active ? (
        <div className="space-y-2" data-testid="exit-feed-on">
          <p className="text-xs text-text-primary">
            On until {untilText(state)} · {state.reads.toLocaleString("en-IN")} of{" "}
            {state.policy?.max_reads.toLocaleString("en-IN")} reads used · every {state.policy?.interval_seconds}s
          </p>
          {state.last_error && (
            <p className="text-xs text-warning">The last price read failed. Exits wait for the next price.</p>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void turnOff()}>
            {busy ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : null}
            Turn off
          </Button>
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            void turnOn();
          }}
        >
          <div className="grid gap-1 sm:col-span-2">
            <Label htmlFor="exit-feed-account" className="text-xs">Account</Label>
            <Select value={chosen} onValueChange={setSelector} disabled={connected.length === 0}>
              <SelectTrigger id="exit-feed-account" className="h-7 text-xs">
                <SelectValue placeholder="No connected account" />
              </SelectTrigger>
              <SelectContent>
                {connected.map((account) => (
                  <SelectItem key={`${account.broker}:${account.account_id}`} value={`${account.broker}:${account.account_id}`} className="text-xs">
                    {account.label || account.account_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="exit-feed-hours" className="text-xs">For (hours)</Label>
            <Input id="exit-feed-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} className="h-7 text-xs" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="exit-feed-interval" className="text-xs">Every (seconds)</Label>
            <Input id="exit-feed-interval" inputMode="numeric" value={interval} onChange={(e) => setIntervalSeconds(e.target.value)} className="h-7 text-xs" />
          </div>
          <div className="grid gap-1 sm:col-span-2">
            <Label htmlFor="exit-feed-reads" className="text-xs">Most reads</Label>
            <Input id="exit-feed-reads" inputMode="numeric" value={maxReads} onChange={(e) => setMaxReads(e.target.value)} className="h-7 text-xs" />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" disabled={busy || connected.length === 0}>
              {busy ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : null}
              Turn on
            </Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-loss">{error}</p>}
    </section>
  );
}
