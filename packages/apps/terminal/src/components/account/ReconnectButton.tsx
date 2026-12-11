import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { terminalCopy } from "@/lib/terminalCopy";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** Whole seconds left until `until` (epoch ms), ticking once a second; 0 when it has passed. */
export function useSecondsUntil(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [until]);
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

export function retryInLine(seconds: number): string {
  return terminalCopy("reconnect_retry_in", { n: seconds });
}

interface ReconnectButtonProps {
  label: string;
  /** Epoch ms when the server cooldown ends, from its retry-after value. */
  until: number | undefined;
  pending: boolean;
  onReconnect: () => void;
}

interface RowLineProps {
  until: number | undefined;
  /** The row's own notice line, shown while no cooldown runs. */
  fallback: { text: string; className: string } | null;
}

export function RowLine({ until, fallback }: RowLineProps) {
  const seconds = useSecondsUntil(until);
  if (seconds > 0) {
    return <div className="text-xs mt-0.5 text-warning">{retryInLine(seconds)}</div>;
  }
  if (fallback === null) return null;
  return <div className={fallback.className}>{fallback.text}</div>;
}

export function ReconnectButton({ label, until, pending, onReconnect }: ReconnectButtonProps) {
  const seconds = useSecondsUntil(until);
  const counting = seconds > 0;
  const blocked = counting || pending;
  const [tipOpen, setTipOpen] = useState(false);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={counting && tipOpen} onOpenChange={setTipOpen}>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            aria-label={counting ? `${label}, retry in ${seconds}s` : label}
            aria-disabled={blocked ? "true" : undefined}
            className={`min-w-40 tabular-nums ${blocked ? "cursor-not-allowed text-text-muted" : ""}`}
            onClick={blocked ? undefined : onReconnect}
          >
            <RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} aria-hidden="true" />
            {counting ? `Reconnect ${seconds}s` : "Reconnect"}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-60 text-xs">
          {retryInLine(seconds)}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
