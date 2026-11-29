// ─── Scalper — 3-panel chart area (CE / Spot / PE) ───────────────────────────

import { RefreshCw, TrendingDown, TrendingUp, X } from "lucide-react";
import Chart from "@/components/Chart";
import { NO_STRIKE_SELECTED } from "@/lib/orderGuards";
import { CANCEL_ALL_SENT_WAITING, ORDER_SENT_WAITING, ORDER_STATUS_UNKNOWN } from "@/lib/operatorIncident";
import { ActionButton, LtpBlock } from "./ScalperPrimitives";
import { ScalperStatusOverlay } from "./ScalperStatusOverlay";
import { fmtInt } from "./helpers";
import type { IntervalValue, OrderAction, TickMap } from "./types";

export interface ScalperChartPanelProps {
  symbol: string;
  spotExch: string;
  optExch: string;
  ceSymbol: string | null;
  peSymbol: string | null;
  ceStrike: number | null;
  peStrike: number | null;
  atmStrike: number | null;
  lots: number;
  interval: IntervalValue;
  ticks: TickMap;
  onOrder: (sym: string | null, exch: string, action: OrderAction) => void;
  onCloseAll: () => void;
  onCancelAll: () => void;
  /** A cancel-all request is in flight. */
  cancelAllBusy?: boolean;
  /** Explore: Buy/Sell stay disabled and never open Confirm. */
  ordersArmed: boolean;
  /** Why orders stay blocked. Null when Practice or Live may place. */
  orderBlockCopy: string | null;
  /** A place request is in flight, or a lost one is not settled yet. */
  ceLocked?: boolean;
  peLocked?: boolean;
  /** A lost place request for this contract is not settled yet. */
  ceStatusUnknown?: boolean;
  peStatusUnknown?: boolean;
}

function contractReason(
  ordersArmed: boolean,
  orderBlockCopy: string | null,
  contractSymbol: string | null,
  locked: boolean,
  statusUnknown: boolean,
): string | null {
  if (!ordersArmed) return orderBlockCopy;
  if (!contractSymbol) return NO_STRIKE_SELECTED;
  if (statusUnknown) return ORDER_STATUS_UNKNOWN;
  return locked ? ORDER_SENT_WAITING : null;
}

export function ScalperChartPanel({
  symbol,
  spotExch,
  optExch,
  ceSymbol,
  peSymbol,
  ceStrike,
  peStrike,
  atmStrike,
  lots,
  interval,
  ticks,
  onOrder,
  onCloseAll,
  onCancelAll,
  cancelAllBusy = false,
  ordersArmed,
  orderBlockCopy,
  ceLocked = false,
  peLocked = false,
  ceStatusUnknown = false,
  peStatusUnknown = false,
}: ScalperChartPanelProps) {
  const chartHeight = 120;
  const ceReason = contractReason(ordersArmed, orderBlockCopy, ceSymbol, ceLocked, ceStatusUnknown);
  const peReason = contractReason(ordersArmed, orderBlockCopy, peSymbol, peLocked, peStatusUnknown);

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden">
      {/* CE PANEL */}
      <div
        className="flex flex-col border-r border-border-default"
        data-scalper-panel
        style={{ width: "28%", minWidth: 0 }}
      >
        {/* CE header */}
        <div className="shrink-0 px-3 py-2 bg-surface-card border-b border-border-subtle">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-mono text-profit font-bold uppercase tracking-wider">
              {ceSymbol ?? `${symbol} CE`}
            </span>
            <span className="text-xxs text-text-muted font-sans uppercase">Call</span>
          </div>
          <LtpBlock
            label="LTP"
            symbol={ceSymbol ?? ""}
            exchange={optExch}
            ticks={ticks}
          />
        </div>

        {/* CE chart */}
        <div className="relative flex-1 overflow-hidden min-h-0">
          {ceSymbol ? (
            <Chart
              symbol={ceSymbol}
              exchange={optExch}
              interval={interval}
              height={chartHeight}
              className="h-full"
            />
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-text-muted font-sans">
              Select expiry
            </div>
          )}
          <ScalperStatusOverlay unknown={ceStatusUnknown} testId="scalper-ce-status-slot" />
        </div>

        {/* CE action buttons */}
        <div className="shrink-0 flex border-t border-border-default">
          <ActionButton
            onClick={() => onOrder(ceSymbol, optExch, "SELL")}
            disabled={!ordersArmed || !ceSymbol || ceLocked}
            title={ordersArmed ? "Sell CE (Shift+←)" : orderBlockCopy ?? ""}
            reason={ceReason}
            variant="sell"
            icon={<TrendingDown size={14} />}
            label="Sell CE"
            shortcut="Shift + ←"
            aria-label={`Sell CE ${ceSymbol ?? symbol} ${ceStrike ?? ""} ${lots} lot${lots > 1 ? "s" : ""}`}
          />
          <ActionButton
            onClick={() => onOrder(ceSymbol, optExch, "BUY")}
            disabled={!ordersArmed || !ceSymbol || ceLocked}
            title={ordersArmed ? "Buy CE (Shift+↑)" : orderBlockCopy ?? ""}
            reason={ceReason}
            variant="buy"
            icon={<TrendingUp size={14} />}
            label="Buy CE"
            shortcut="Shift + ↑"
            aria-label={`Buy CE ${ceSymbol ?? symbol} ${ceStrike ?? ""} ${lots} lot${lots > 1 ? "s" : ""}`}
          />
        </div>
      </div>

      {/* SPOT PANEL */}
      <div className="flex flex-col" style={{ width: "44%", minWidth: 0 }}>
        {/* Spot header */}
        <div className="shrink-0 px-3 py-2 bg-surface-card border-b border-border-subtle">
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-heading font-bold text-text-primary">
                {symbol}
              </span>
              <span className="text-xxs text-text-muted font-sans uppercase">{spotExch}</span>
            </div>
            <span className="text-xs font-mono text-text-primary uppercase">Spot</span>
          </div>
          <div className="flex items-center gap-4">
            <LtpBlock label="LTP" symbol={symbol} exchange={spotExch} ticks={ticks} />
            {atmStrike != null && (
              <div className="flex items-baseline gap-1">
                <span className="text-xxs text-text-muted uppercase tracking-wider font-sans">ATM</span>
                <span className="font-mono text-sm font-bold text-accent">{fmtInt(atmStrike)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Spot chart */}
        <div className="flex-1 overflow-hidden min-h-0">
          <Chart
            symbol={symbol}
            exchange={spotExch}
            interval={interval}
            height={chartHeight}
            className="h-full"
          />
        </div>

        {/* Center action buttons: Close All / Cancel All */}
        <div className="shrink-0 flex border-t border-border-default">
          <ActionButton
            onClick={onCloseAll}
            title="Close all positions (F6)"
            variant="warning"
            icon={<X size={14} />}
            label="Close All"
            keyHint="F6"
          />
          <ActionButton
            onClick={onCancelAll}
            disabled={cancelAllBusy}
            title="Cancel all orders (F7)"
            reason={cancelAllBusy ? CANCEL_ALL_SENT_WAITING : null}
            variant="neutral"
            icon={<RefreshCw size={14} />}
            label="Cancel All"
            keyHint="F7"
          />
        </div>
      </div>

      {/* PE PANEL */}
      <div
        className="flex flex-col border-l border-border-default"
        data-scalper-panel
        style={{ width: "28%", minWidth: 0 }}
      >
        {/* PE header */}
        <div className="shrink-0 px-3 py-2 bg-surface-card border-b border-border-subtle">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-mono text-loss font-bold uppercase tracking-wider">
              {peSymbol ?? `${symbol} PE`}
            </span>
            <span className="text-xxs text-text-muted font-sans uppercase">Put</span>
          </div>
          <LtpBlock
            label="LTP"
            symbol={peSymbol ?? ""}
            exchange={optExch}
            ticks={ticks}
          />
        </div>

        {/* PE chart */}
        <div className="relative flex-1 overflow-hidden min-h-0">
          {peSymbol ? (
            <Chart
              symbol={peSymbol}
              exchange={optExch}
              interval={interval}
              height={chartHeight}
              className="h-full"
            />
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-text-muted font-sans">
              Select expiry
            </div>
          )}
          <ScalperStatusOverlay unknown={peStatusUnknown} testId="scalper-pe-status-slot" />
        </div>

        {/* PE action buttons */}
        <div className="shrink-0 flex border-t border-border-default">
          <ActionButton
            onClick={() => onOrder(peSymbol, optExch, "BUY")}
            disabled={!ordersArmed || !peSymbol || peLocked}
            title={ordersArmed ? "Buy Put (Shift+↓)" : orderBlockCopy ?? ""}
            reason={peReason}
            variant="buy"
            icon={<TrendingUp size={14} />}
            label="Buy PE"
            shortcut="Shift + ↓"
            aria-label={`Buy PE ${peSymbol ?? symbol} ${peStrike ?? ""} ${lots} lot${lots > 1 ? "s" : ""}`}
          />
          <ActionButton
            onClick={() => onOrder(peSymbol, optExch, "SELL")}
            disabled={!ordersArmed || !peSymbol || peLocked}
            title={ordersArmed ? "Sell Put (Shift+→)" : orderBlockCopy ?? ""}
            reason={peReason}
            variant="sell"
            icon={<TrendingDown size={14} />}
            label="Sell PE"
            shortcut="Shift + →"
            aria-label={`Sell PE ${peSymbol ?? symbol} ${peStrike ?? ""} ${lots} lot${lots > 1 ? "s" : ""}`}
          />
        </div>
      </div>
    </div>
  );
}
