import { useState } from "react";
import { terminalCopy } from "@/lib/terminalCopy";
import { Info, Minus, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  formatOrderPrice,
  railMode,
  tradableContract,
  type RailMode,
} from "./chartOrderEntry";

export interface ChartOrderChromeProps {
  symbol: string;
  exchange: string;
  ltp: number | null;
  bid: number | null;
  ask: number | null;
  lotSize: number | null;
  lotVerified: boolean;
  viewportWidth: number;
  ordersState: "empty" | "loading" | "error";
  onReloadOrders: () => void;
  freshnessLabel?: string;
  /** Why One-click cannot be selected, or null when it can. */
  oneClickBlock?: string | null;
}

const RAIL_SECTIONS = ["Staged", "Working", "Position", "Shortcuts"] as const;

export function ChartOrderChrome(props: ChartOrderChromeProps) {
  return (
    <>
      <ChartOrderEntryGroup {...props} />
      <ChartScalePlus {...props} />
      <ChartOrdersRail {...props} />
    </>
  );
}

export function UnbuiltStudyItems() {
  return (
    <>
      <UnbuiltStudyItem label="Combined premium…" reason={terminalCopy("chart_combined_premium_unavailable")} />
      <UnbuiltStudyItem label="Market profile (TPO)" reason={terminalCopy("chart_market_profile_unavailable")} />
    </>
  );
}

function UnbuiltStudyItem({ label, reason }: { label: string; reason: string }) {
  return (
    <DropdownMenuItem disabled className="flex-col items-start gap-0">
      <span>{label}</span>
      <span className="text-xxs text-text-muted">{reason}</span>
    </DropdownMenuItem>
  );
}

export function ChartStudiesMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" className="h-7 px-2 text-xs">
          Studies
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <UnbuiltStudyItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ChartOrderEntryGroup(props: ChartOrderChromeProps) {
  const model = chromeModel(props);
  const [lots, setLots] = useState(1);
  const [lotsText, setLotsText] = useState("1");
  const [entry, setEntry] = useState<"review" | "one-click">("review");
  const oneClickBlock = props.oneClickBlock ?? null;
  const applyLots = (next: number) => {
    setLots(next);
    setLotsText(String(next));
  };
  return (
    <TooltipProvider>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          value={entry}
          onValueChange={(next) => {
            if (next === "review" || (next === "one-click" && !oneClickBlock)) setEntry(next);
          }}
          aria-label="Order entry"
          className="h-7 gap-1"
        >
          <ToggleGroupItem value="review" className="text-xs">Review</ToggleGroupItem>
          <OneClickItem reason={oneClickBlock} />
        </ToggleGroup>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            aria-label="Decrease lots"
            className="size-7 p-0"
            onClick={() => applyLots(Math.max(1, lots - 1))}
          >
            <Minus className="size-3" />
          </Button>
          <Input
            aria-label="Lots"
            inputMode="numeric"
            value={lotsText}
            onChange={(event) => {
              const text = event.target.value;
              if (!/^\d*$/.test(text)) return;
              setLotsText(text);
              const next = Number(text);
              if (text !== "" && next >= 1) setLots(next);
            }}
            onBlur={() => setLotsText(String(lots))}
            className="h-7 w-12 px-1 text-right font-mono text-xs tabular-nums"
          />
          <Button
            type="button"
            variant="outline"
            aria-label="Increase lots"
            className="size-7 p-0"
            onClick={() => applyLots(lots + 1)}
          >
            <Plus className="size-3" />
          </Button>
        </div>
        <LotHelper lots={lots} lotSize={props.lotSize} mode={model.mode} />
        <OrderChip side="SELL" label={model.sellLabel} disabled={model.chipsDisabled} tooltip={model.sellTooltip} />
        <OrderChip side="BUY" label={model.buyLabel} disabled={model.chipsDisabled} tooltip={model.buyTooltip} />
        {model.reason ? <ReasonButton reason={model.reason} /> : null}
        <FreshnessBadge label={props.freshnessLabel ?? "—"} mode={model.mode} />
        {model.mode === "sheet" ? <ChartOrdersSheet {...props} /> : null}
      </div>
    </TooltipProvider>
  );
}

function OneClickItem({ reason }: { reason: string | null }) {
  const item = (
    <ToggleGroupItem
      value="one-click"
      aria-disabled={reason ? true : undefined}
      className={cn("text-xs", reason && "text-text-muted")}
    >
      One-click
    </ToggleGroupItem>
  );
  if (!reason) return item;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{item}</TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

export function ChartScalePlus(props: ChartOrderChromeProps) {
  const disabled = !chromeModel(props).tradable;
  const name = terminalCopy("chart_add_order_at_price");
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-label={name}
            aria-disabled={disabled || undefined}
            className={cn("absolute right-1 top-2 z-10 size-6 p-0 text-xs", disabled && "text-text-muted")}
            onClick={(event) => {
              if (disabled) event.preventDefault();
            }}
          >
            +
          </Button>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function MissingValue({ field }: { field: string }) {
  return (
    <span
      role="img"
      aria-label={terminalCopy("chart_value_missing", { field })}
      className="font-mono text-xs tabular-nums text-text-secondary"
    >
      —
    </span>
  );
}

export function ChartOrdersRail(props: ChartOrderChromeProps) {
  const model = chromeModel(props);
  if (model.mode === "sheet") return null;
  return (
    <aside
      aria-label="Chart orders"
      className="flex h-full min-h-0 shrink-0 flex-col border-l border-border-default bg-surface-base"
      style={{ width: model.mode === "wide" ? 380 : 320 }}
    >
      <RailBody {...props} />
    </aside>
  );
}

function ChartOrdersSheet(props: ChartOrderChromeProps) {
  return (
    <Sheet>
      <div className="flex items-center gap-1">
        <SheetTrigger asChild>
          <Button type="button" variant="outline" className="h-7 px-2 text-xs">
            Chart orders
          </Button>
        </SheetTrigger>
        <Badge variant="secondary" aria-hidden className="h-5 min-w-5 px-1 text-xxs tabular-nums">0</Badge>
      </div>
      <SheetContent side="right" aria-label="Chart orders">
        <RailBody {...props} />
      </SheetContent>
    </Sheet>
  );
}

function RailBody(props: ChartOrderChromeProps) {
  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-2 p-3">
        <RailStatus {...props} />
        {RAIL_SECTIONS.map((section) => (
          <Card key={section} className="gap-0 p-0">
            <CardHeader className="px-3 py-2.5">
              <CardTitle className="text-xs">{section}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>
    </ScrollArea>
  );
}

function RailStatus({ ordersState, onReloadOrders }: ChartOrderChromeProps) {
  switch (ordersState) {
    case "loading":
      return (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-full" />
          <LoadingState label="Loading orders…" className="px-3 py-2" />
        </div>
      );
    case "error":
      return (
        <ErrorState
          alert
          title="Orders not loaded. Order lines hidden."
          className="px-3 py-2"
          action={(
            <Button type="button" variant="outline" className="h-7 px-2 text-xs" onClick={onReloadOrders}>
              Reload
            </Button>
          )}
        />
      );
    case "empty":
      return (
        <EmptyState
          size="sm"
          className="px-3 py-2"
          title="No chart orders."
        />
      );
    default: {
      const unreachable: never = ordersState;
      return unreachable;
    }
  }
}

function LotHelper({ lots, lotSize, mode }: { lots: number; lotSize: number | null; mode: RailMode }) {
  if (lotSize == null || lotSize <= 0) {
    return <MissingValue field="Lot size" />;
  }
  const quantity = lots * lotSize;
  const text = mode === "medium" ? String(quantity) : `${lots} × ${lotSize}`;
  return <span className="font-mono text-xs tabular-nums text-text-secondary">{text}</span>;
}

function OrderChip({
  side,
  label,
  disabled,
  tooltip,
}: {
  side: "SELL" | "BUY";
  label: string;
  disabled: boolean;
  tooltip: string | null;
}) {
  const button = (
    <Button
      type="button"
      variant={disabled ? "ghost" : side === "SELL" ? "sell" : "buy"}
      aria-disabled={disabled || undefined}
      className={cn("h-7 px-2 font-mono text-xs tabular-nums", disabled && "text-text-muted")}
      onClick={(event) => {
        if (disabled) event.preventDefault();
      }}
    >
      {label}
    </Button>
  );
  if (!tooltip) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

function ReasonButton({ reason }: { reason: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={reason}
          className="size-7 p-0 text-text-muted"
        >
          <Info className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

function FreshnessBadge({ label, mode }: { label: string; mode: RailMode }) {
  if (label === "—") {
    return (
      <Badge variant="outline" className="h-7 px-2 font-mono text-xxs tabular-nums">
        <MissingValue field="Freshness" />
      </Badge>
    );
  }
  const shown = mode === "medium" ? (label.split(" · ")[0] ?? label) : label;
  const badge = (
    <Badge variant="outline" className="h-7 px-2 font-mono text-xxs tabular-nums">
      {shown}
    </Badge>
  );
  if (mode !== "medium" || shown === label) return badge;
  const time = label.slice(shown.length).replace(/^ · /, "");
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent>{time}</TooltipContent>
    </Tooltip>
  );
}

function chromeModel(props: ChartOrderChromeProps) {
  const contract = tradableContract(props);
  const mode = railMode(props.viewportWidth);
  const chipsDisabled = !contract.enabled || props.ordersState === "loading";
  return {
    mode,
    tradable: contract.enabled,
    chipsDisabled,
    reason: contract.reason,
    sellLabel: chipLabel("SELL", props.bid),
    buyLabel: chipLabel("BUY", props.ask),
    sellTooltip: chipTooltip(props.bid, chipsDisabled, contract.reason),
    buyTooltip: chipTooltip(props.ask, chipsDisabled, contract.reason),
  };
}

function chipLabel(side: "SELL" | "BUY", quote: number | null): string {
  if (quote != null && Number.isFinite(quote) && quote > 0) {
    return `${side} ${formatOrderPrice(quote)}`;
  }
  return side;
}

function chipTooltip(quote: number | null, disabled: boolean, reason: string | null): string | null {
  if (disabled) return reason;
  if (quote != null && Number.isFinite(quote) && quote > 0) return null;
  return terminalCopy("chart_no_bid_ask");
}
