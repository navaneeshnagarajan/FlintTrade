import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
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

interface ReconnectButtonProps {
  label: string;
  /** Epoch ms when the server cooldown ends, from its retry-after value. */
  until: number | undefined;
  pending: boolean;
  onReconnect: () => void;
}

export function CooldownLine({ until }: { until: number | undefined }) {
  const seconds = useSecondsUntil(until);
  if (seconds === 0) return null;
  return <div className="text-xs mt-0.5 text-warning">Not sent. Reconnect available in {seconds}s.</div>;
}

export function ReconnectButton({ label, until, pending, onReconnect }: ReconnectButtonProps) {
  const seconds = useSecondsUntil(until);
  const counting = seconds > 0;
  const button = (
    <Button
      variant="outline"
      size="sm"
      aria-label={label}
      aria-disabled={counting ? "true" : undefined}
      className={`min-w-[7.5rem] tabular-nums ${counting ? "cursor-not-allowed opacity-70" : ""}`}
      onClick={counting ? undefined : onReconnect}
      disabled={pending}
    >
      <RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} aria-hidden="true" />
      {counting ? `Reconnect ${seconds}s` : "Reconnect"}
    </Button>
  );
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={counting ? undefined : false}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-60 text-xs">
          Reconnect available in {seconds}s.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
