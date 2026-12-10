import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  memo,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { WidgetProps } from "@/types/widgets";
import {
  FLINT_CHART_VIEW_STATE_STORAGE_KEY,
  FLINT_CHART_DISPLAY_SETTINGS_STORAGE_KEY,
  FLINT_CHART_INDICATOR_SETTINGS_STORAGE_KEY,
  FLINT_CHART_TWO_CLICK_TOOLS,
  FLINT_CHART_THREE_CLICK_TOOLS,
  FlintChartDrawStatus,
  FlintChartDrawingInspector,
  FlintChartDrawingList,
  FlintChartDrawingToolbar,
  FlintChartIntervalPills,
  FlintChartLegend,
  advanceFlintChartDrawingDraft,
  applyFlintCandlestickTheme,
  createFlintChartDisplaySettingsOptions,
  createFlintChartDrawingsStorageKey,
  encodeFlintChartDisplaySettings,
  encodeFlintChartDrawings,
  encodeFlintChartIndicatorSettings,
  encodeFlintChartViewState,
  getFlintChartActiveIndicatorCount,
  createFlintChartIndicatorPaneControls,
  getFlintChartDrawingStyle,
  getFlintChartKeyboardAction,
  getFlintChartSelectedDrawing,
  getFlintChartWorkspaceLayout,
  moveFlintChartDrawingByDelta,
  moveFlintChartDrawingHandleByDelta,
  parseFlintChartDisplaySettings,
  parseFlintChartDrawings,
  parseFlintChartIndicatorSettings,
  parseFlintChartViewState,
  removeFlintChartDrawingById,
  removeFlintChartUnlockedDrawings,
  resizeFlintChartIndicatorPaneStretchFactors,
  updateFlintChartDrawingStateById,
  updateFlintChartDrawingStyle,
  updateFlintChartDrawingsHidden,
  updateFlintChartDrawingsLocked,
} from "@flinttrade/design-system";
import type {
  FlintChartDrawingHandleId,
  FlintChartDrawingMoveDelta,
  FlintChartDrawingStyleInput,
  FlintChartIndicatorColor,
  FlintChartIndicatorKey,
  FlintChartIndicatorLineStyle,
  FlintChartIndicatorPaneSize,
  FlintChartIndicatorPaneStretchFactors,
  FlintChartIndicatorPaneControl,
  FlintChartLegendState as LegendState,
  FlintChartOhlcvBar as OhlcvBar,
  FlintChartVisibleLogicalRange,
} from "@flinttrade/design-system";
import {
  FLINT_CHART_INDICATOR_PANE_SIZE_LABELS,
  FLINT_CHART_INDICATOR_PANE_SIZE_OPTIONS,
  FLINT_CHART_INDICATOR_PANE_SIZE_SHORT_LABELS,
  FLINT_CHART_INDICATOR_PANE_STRETCH_FACTORS,
} from "@flinttrade/design-system";
import { useChannelInstrument, useChannelMembership } from "@/services/fdc3/hooks";
import { readOhlcvCache, writeOhlcvCache } from "@/lib/chartCache";
import { isMarketHours } from "@/lib/market";
import { publishChartSync, subscribeChartSync } from "@/lib/chartSyncBus";
import { resolveOptionLeg } from "@/lib/optionLegSymbols";
import type { OptionType } from "@/lib/optionSymbols";
import { useTrackBehavior } from "@/hooks/useTrackBehavior";
import { useMarketDataScope } from "@/hooks/useDataScope";
import type { LogicalRange, Time } from "lightweight-charts";
import { readLightweightChartTheme, useLightweightChartTheme } from "@/hooks/useChartTheme";
import { applyCandleSpan } from "./spanCandles";
import {
  Search,
  X,
  TrendingUp,
  TrendingDown,
  BarChart2,
  Trash2,
  History,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { searchSymbol, getHistory, getQuotes, getIntervals } from "@/services/api";

// Local modules
import { IndicatorSettingsModal } from "./IndicatorSettingsModal";
import { useChartInit } from "./useChartInit";
import { useDrawingTools } from "./useDrawingTools";
import { useIndicators } from "./useIndicators";
import { useChartReplay } from "./useChartReplay";
import { useOIOverlay } from "./useOIOverlay";
import { useServerIndicators } from "./useServerIndicators";
import { ReplayBar } from "./ReplayBar";
import {
  ChartOrderEntryGroup,
  ChartOrdersRail,
  ChartScalePlus,
  ChartStudiesMenu,
  UnbuiltStudyItems,
  type ChartOrderChromeProps,
} from "./ChartOrderChrome";
import { oneClickBlockReason, studiesPlacement } from "./chartOrderEntry";
import { useChangeFits } from "./useChangeFits";
import { useModeStore } from "@/stores/modeStore";
import { useBrokerStore } from "@/stores/brokerStore";
import { terminalCopy } from "@/lib/terminalCopy";
import type {
  SymbolSearchResult,
  IntervalOption,
  DrawToolType,
  DrawingPoint,
  Drawing,
  IndicatorState,
  IndicatorPeriods,
  IndicatorSeriesRefs,
} from "./types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_SYMBOL = "NIFTY";
const DEFAULT_EXCHANGE = "NSE_INDEX";
const INTERVAL_CAPABILITY_TIMEOUT_MS = 2_000;

/** The object form `getIntervals()` may return. Named rather than inlined as an
 * `as { … }` cast: see the parser note in `eslint.config.mjs`. */
interface IntervalsPayload {
  intervals?: string[];
}

const STATIC_INTERVALS: IntervalOption[] = [
  { label: "1m",  value: "1m"  },
  { label: "3m",  value: "3m"  },
  { label: "5m",  value: "5m"  },
  { label: "15m", value: "15m" },
  { label: "30m", value: "30m" },
  { label: "1h",  value: "1h"  },
  { label: "4h",  value: "4h"  },
  { label: "1D",  value: "1D"  },
  { label: "1W",  value: "1W"  },
];

const LOOKBACK_DAYS: Record<string, number> = {
  "1m": 3, "3m": 7, "5m": 10, "15m": 20, "30m": 30,
  "1h": 60, "4h": 120, "1D": 365, "1W": 730,
};

function loadSavedChartView() {
  return parseFlintChartViewState(localStorage.getItem(FLINT_CHART_VIEW_STATE_STORAGE_KEY));
}

/**
 * Scope a chart storage key to a single workspace panel.
 *
 * Indicator and display settings are per chart panel, not per workspace: a
 * layout can hold several charts (the Multi Chart preset lays out four) and
 * each must keep its own indicator set, periods, colours, pane sizing and
 * display toggles. Keying by panel id rather than symbol+exchange (the scheme
 * drawings correctly use) is deliberate — a drawing is anchored to one
 * instrument's price series, whereas an indicator set belongs to the chart:
 *   - a 1m/5m/15m/1D stack of the SAME instrument still gets four independent
 *     configurations, which symbol keying could not express;
 *   - changing a chart's symbol no longer swaps the indicator setup underneath
 *     the trader.
 * The workspace layout serialises panel ids into the persisted document, so a panel-scoped
 * key survives a reload exactly as the layout itself does.
 *
 * Charts rendered outside a workspace panel (no panel id) keep writing the
 * legacy workspace-wide key.
 */
function createFlintChartPanelStorageKey(baseKey: string, panelId: string | null): string {
  if (!panelId) return baseKey;
  return `${baseKey}:panel:${encodeURIComponent(panelId)}`;
}

/**
 * Read a panel-scoped settings payload, falling back to the workspace-wide key.
 *
 * The fallback is the migration path: a panel that has never been configured
 * inherits whatever the pre-panel-scoping (or standalone) chart saved, so
 * existing setups survive and a freshly added chart opens with familiar
 * settings instead of bare defaults.
 */
function readPanelScopedSetting(baseKey: string, panelId: string | null): string | null {
  if (!panelId) return localStorage.getItem(baseKey);
  return (
    localStorage.getItem(createFlintChartPanelStorageKey(baseKey, panelId)) ??
    localStorage.getItem(baseKey)
  );
}

function loadSavedIndicatorSettings(panelId: string | null) {
  return parseFlintChartIndicatorSettings(
    readPanelScopedSetting(FLINT_CHART_INDICATOR_SETTINGS_STORAGE_KEY, panelId),
  );
}

function loadSavedDisplaySettings(panelId: string | null) {
  return parseFlintChartDisplaySettings(
    readPanelScopedSetting(FLINT_CHART_DISPLAY_SETTINGS_STORAGE_KEY, panelId),
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function getStartDate(interval: string): string {
  const d = new Date();
  d.setDate(d.getDate() - (LOOKBACK_DAYS[interval] ?? 30));
  return formatDate(d);
}

function formatPrice(v: number | null | undefined): string {
  if (v == null) return "--";
  return Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatChange(v: number | null): string {
  if (v == null) return "--";
  return `${v >= 0 ? "+" : ""}${Number(v).toFixed(2)}`;
}

function formatChangePct(v: number | null): string {
  if (v == null) return "--";
  return `${v >= 0 ? "+" : ""}${Number(v).toFixed(2)}%`;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface SymbolSearchProps {
  dataScope: string;
  onSelect: (item: SymbolSearchResult) => void;
}

function SymbolSearch({ dataScope, onSelect }: SymbolSearchProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SymbolSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    setResults([]);
    setOpen(false);
    setActiveIdx(-1);
    setLoading(false);
  }, [dataScope]);

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    if (timerRef.current) clearTimeout(timerRef.current);
    setResults([]);
    setOpen(false);
    setActiveIdx(-1);
    setLoading(false);
    if (!query.trim() || query.length < 2) { setResults([]); setOpen(false); return; }
    timerRef.current = setTimeout(async () => {
      if (!active) return;
      const requestController = new AbortController();
      controller = requestController;
      setLoading(true);
      try {
        const raw = await searchSymbol(query.trim(), undefined, requestController.signal, dataScope);
        if (!active || requestController.signal.aborted) return;
        const list = Array.isArray(raw) ? raw : ((raw as { data?: SymbolSearchResult[] })?.data ?? []);
        setResults(list.slice(0, 12));
        setOpen(list.length > 0);
        setActiveIdx(-1);
      } catch {
        if (!active || requestController.signal.aborted) return;
        setResults([]);
        setOpen(false);
      } finally {
        if (active) setLoading(false);
      }
    }, 300);
    return () => {
      active = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      controller?.abort();
    };
  }, [query, dataScope]);

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (dropRef.current && !dropRef.current.contains(e.target as Node) &&
          inputRef.current && !inputRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => Math.min(i + 1, results.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && activeIdx >= 0) { e.preventDefault(); pick(results[activeIdx]); }
    else if (e.key === "Escape") { setOpen(false); }
  }

  function pick(item: SymbolSearchResult) { setQuery(""); setOpen(false); setResults([]); onSelect(item); }
  function clear() { setQuery(""); setOpen(false); setResults([]); inputRef.current?.focus(); }

  return (
    <div className="relative flex items-center">
      <div className="flex items-center gap-1 h-8 bg-surface-card border border-border-default rounded-md px-2 py-1 w-40 focus-within:border-accent transition-colors">
        <Search size={12} className="text-text-muted shrink-0" />
        <Input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => results.length > 0 && setOpen(true)}
          placeholder="Search symbol..."
          aria-label="Search symbol"
          className="bg-transparent text-sm text-text-primary placeholder-text-muted border-0 shadow-none p-0 h-auto w-full font-sans focus-visible:ring-0"
          spellCheck={false}
        />
        {loading && <span className="text-text-muted text-xs shrink-0 animate-pulse">...</span>}
        {query && !loading && (
          <Button variant="ghost" size="icon" onClick={clear} className="h-auto w-auto p-0 text-text-muted hover:text-text-primary transition-colors">
            <X size={11} />
          </Button>
        )}
      </div>
      {open && results.length > 0 && (
        <div ref={dropRef} className="absolute top-full left-0 mt-1 z-50 w-72 bg-surface-card border border-border-default rounded shadow-2xl overflow-hidden">
          {results.map((item, idx) => (
            <Button
              key={`${item.symbol}-${item.exchange}-${idx}`}
              variant="ghost"
              onClick={() => pick(item)}
              className={`w-full flex items-center justify-between px-3 py-2 h-auto text-left transition-colors rounded-none ${idx === activeIdx ? "bg-border-default text-text-primary" : "text-text-secondary hover:bg-surface-hover hover:text-text-primary"}`}
            >
              <span className="flex flex-col gap-0.5">
                <span className="text-xs font-mono font-semibold text-text-primary">{item.symbol}</span>
                {item.name && <span className="text-xs text-text-muted truncate max-w-40">{item.name}</span>}
              </span>
              <span className="flex flex-col items-end gap-0.5">
                <span className="text-xs font-mono text-accent">{item.exchange}</span>
                {item.instrument_type && <span className="text-xxs text-text-muted uppercase">{item.instrument_type}</span>}
              </span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

interface TextInputOverlayProps { onConfirm: (text: string) => void; onCancel: () => void }

function TextInputOverlay({ onConfirm, onCancel }: TextInputOverlayProps) {
  const [val, setVal] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 bg-surface-card border border-border-default rounded px-3 py-2 shadow-2xl">
      <Input
        ref={ref}
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && val.trim()) onConfirm(val.trim());
          if (e.key === "Escape") onCancel();
        }}
        placeholder="Enter annotation text..."
        aria-label="Annotation text"
        className="bg-transparent text-xs font-mono text-text-primary border-0 shadow-none p-0 h-auto w-48 placeholder-text-muted focus-visible:ring-0"
      />
      <Button onClick={() => val.trim() && onConfirm(val.trim())} size="sm" className="text-xs bg-accent text-accent-foreground px-2 py-0.5 h-auto rounded">Place</Button>
      <Button variant="ghost" size="icon" onClick={onCancel} className="h-auto w-auto text-xs text-text-muted hover:text-loss px-1"><X size={11} /></Button>
    </div>
  );
}

function PeriodInput({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <Input
      type="number" min={2} max={500} value={value}
      aria-label={label}
      className="w-11 h-6 text-xs font-mono text-center px-1 py-0 ml-auto bg-surface-card border-border-default rounded"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onChange={(e) => { const v = parseInt(e.target.value, 10); if (!isNaN(v) && v >= 2 && v <= 500) onChange(v); }}
    />
  );
}

interface IndicatorPaneResizeOverlayProps {
  panes: readonly FlintChartIndicatorPaneControl[];
  onResizeStart: (scaleId: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeNudge: (scaleId: string, deltaPixels: number) => void;
}

function IndicatorPaneResizeOverlay({
  panes,
  onResizeStart,
  onResizeNudge,
}: IndicatorPaneResizeOverlayProps) {
  if (panes.length === 0) return null;

  const totalStretchFactor = 4 + panes.reduce((sum, pane) => sum + pane.stretchFactor, 0);
  let accumulatedStretchFactor = 4;
  const handles = panes.map((pane) => {
    const topPercent = (accumulatedStretchFactor / totalStretchFactor) * 100;
    accumulatedStretchFactor += pane.stretchFactor;
    return { pane, topPercent };
  });

  return (
    <div
      aria-label="Indicator pane resize controls"
      className="pointer-events-none absolute inset-0 z-20"
    >
      {handles.map(({ pane, topPercent }) => (
        <div
          key={pane.scaleId}
          role="separator"
          aria-label={`Resize ${pane.label} pane`}
          aria-orientation="horizontal"
          aria-valuemin={0.5}
          aria-valuemax={2.5}
          aria-valuenow={pane.stretchFactor}
          tabIndex={0}
          title={`Drag to resize ${pane.label} pane`}
          className="group pointer-events-auto absolute left-2 right-2 h-5 -translate-y-1/2 cursor-row-resize outline-none"
          style={{ top: `${topPercent}%` }}
          onPointerDown={(event) => onResizeStart(pane.scaleId, event)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const step = event.shiftKey ? 40 : 20;
            onResizeNudge(pane.scaleId, event.key === "ArrowUp" ? -step : step);
          }}
        >
          <span className="absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 rounded bg-accent/30 opacity-30 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          <span className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-accent/30 bg-surface-card/95 px-1.5 py-0.5 text-xxs font-mono leading-none text-accent opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            {pane.label} {pane.stretchFactor.toFixed(2)}x
          </span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

// Per-panel parameters a layout/preset can pin onto a chart panel (e.g. the
// options-scalper preset pins each of its four charts to a specific instrument).
interface ChartPanelParams {
  symbol?: string;
  exchange?: string;
  interval?: string;
  /**
   * Same-window time-scale sync group (Three Panel preset). Panels sharing a
   * group name scroll and zoom together via the chart sync bus. Absent →
   * exactly the previous standalone behaviour.
   */
  syncGroup?: string;
  /**
   * Resolve-and-load an option leg instead of a fixed symbol: the nearest
   * future expiry's ATM CE/PE for `underlying` is resolved at mount via
   * resolveOptionLeg. An optionLeg chart is pinned (never follows the global
   * watchlist selection) and defers data loading until resolution completes.
   */
  optionLeg?: { underlying: string; leg: OptionType };
}

function ChartWidget(props: Partial<WidgetProps> = {}) {
  const track = useTrackBehavior();
  const dataScope = useMarketDataScope();
  useEffect(() => { track("trade", "widgetsUsed"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);

  // When a preset/layout pins a symbol onto this panel, seed from it and treat
  // the chart as "pinned": it must NOT write to (or read back) the single global
  // chart-view key, so multiple pinned charts in one workspace never clobber each
  // other or the user's default chart. Unpinned charts behave exactly as before.
  const pinnedParams = props.params as ChartPanelParams | undefined;
  // An optionLeg chart is pinned too: its instrument is the resolved contract,
  // which a watchlist click must not clobber.
  const isPinned = Boolean(pinnedParams?.symbol || pinnedParams?.optionLeg);

  // FDC3 user-channel membership (panel config). No `channel` param means the
  // default (red) channel — whose atom aliases the legacy selectedSymbolAtom,
  // so unmigrated writers keep driving this chart; `channel: "none"` means
  // joined to nothing, in which case the chart follows only its own pins and
  // local search.
  const channel = useChannelMembership(props.api?.id ?? "chart-detached", props.params);

  // Workspace panel identity — the scope for this chart's indicator and display
  // settings. Null when the chart is rendered outside a panel (tests, embeds),
  // in which case the legacy workspace-wide keys are used unchanged.
  const panelId = props.api?.id ?? null;
  const indicatorSettingsStorageKey = createFlintChartPanelStorageKey(
    FLINT_CHART_INDICATOR_SETTINGS_STORAGE_KEY,
    panelId,
  );
  const displaySettingsStorageKey = createFlintChartPanelStorageKey(
    FLINT_CHART_DISPLAY_SETTINGS_STORAGE_KEY,
    panelId,
  );

  const [initialChartView] = useState(() => (isPinned ? null : loadSavedChartView()));
  // An optionLeg chart seeds from the underlying purely as a placeholder label;
  // data loading is deferred until the leg resolves to a real contract.
  const [symbol, setSymbol] = useState(
    () => pinnedParams?.optionLeg?.underlying ?? pinnedParams?.symbol ?? initialChartView?.symbol ?? DEFAULT_SYMBOL,
  );
  const [exchange, setExchange] = useState(() => pinnedParams?.exchange ?? initialChartView?.exchange ?? DEFAULT_EXCHANGE);
  const [interval, setInterval] = useState(() => pinnedParams?.interval ?? initialChartView?.interval ?? "5m");
  const intervalRef = useRef(interval);
  intervalRef.current = interval;
  const [intervals, setIntervals] = useState<IntervalOption[]>(STATIC_INTERVALS);
  const intervalOwnerRef = useRef<AbortController | null>(null);
  const [intervalDataScope, setIntervalDataScope] = useState<{
    scope: string;
    owner: AbortController;
  } | null>(null);
  const [visibleLogicalRange, setVisibleLogicalRange] = useState<FlintChartVisibleLogicalRange | null>(
    () => initialChartView?.visibleLogicalRange ?? null,
  );

  const [ltp, setLtp] = useState<number | null>(null);
  const [change, setChange] = useState<number | null>(null);
  const [changePct, setChangePct] = useState<number | null>(null);
  const [legend, setLegend] = useState<LegendState | null>(null);

  const [drawMode, setDrawMode] = useState<DrawToolType | null>(null);

  // Drawing persistence is keyed by symbol+exchange and versioned by the core
  // chart storage contract. The parser still accepts the old raw-array format.
  const drawingsStorageKey = createFlintChartDrawingsStorageKey({ symbol, exchange });
  const [drawings, setDrawings] = useState<Drawing[]>(() => {
    const initialSymbol =
      pinnedParams?.optionLeg?.underlying ?? pinnedParams?.symbol ?? initialChartView?.symbol ?? DEFAULT_SYMBOL;
    const initialExchange = pinnedParams?.exchange ?? initialChartView?.exchange ?? DEFAULT_EXCHANGE;
    const initialKey = createFlintChartDrawingsStorageKey({
      symbol: initialSymbol,
      exchange: initialExchange,
    });
    return parseFlintChartDrawings<Time>(localStorage.getItem(initialKey));
  });
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [pendingPoint, setPendingPoint] = useState<DrawingPoint | null>(null);
  const [pendingPoints, setPendingPoints] = useState<DrawingPoint[]>([]);
  const [awaitingText, setAwaitingText] = useState<DrawingPoint | null>(null);
  const visibleLogicalRangeRef = useRef<FlintChartVisibleLogicalRange | null>(
    initialChartView?.visibleLogicalRange ?? null,
  );
  // Interval switches must fit the new series. Clearing the persisted range is
  // not enough: emptying the series fires a logical-range event that can write
  // the prior 5-minute window back into the ref before 1D bars arrive.
  const fitNewSeriesRangeRef = useRef(false);

  // ---------------------------------------------------------------------------
  // Option-leg resolution (preset-driven CE/PE panels)
  //
  // While the leg resolves, data loading is deferred (awaitingOptionLeg gates
  // the OHLCV and quote effects) so the seed placeholder never fetches the
  // wrong instrument's candles. On failure the chart stays empty with an
  // honest error badge. Charts without an optionLeg param never enter this
  // path: awaitingOptionLeg is constantly false and nothing changes.
  // ---------------------------------------------------------------------------
  const optionLegUnderlying = pinnedParams?.optionLeg?.underlying;
  const optionLegType = pinnedParams?.optionLeg?.leg;
  const [optionLegResolvedScope, setOptionLegResolvedScope] = useState<string | null>(null);
  const [optionLegError, setOptionLegError] = useState<{ message: string; scope: string } | null>(null);
  const awaitingOptionLeg = Boolean(optionLegUnderlying && optionLegType)
    && optionLegResolvedScope !== dataScope;
  const currentOptionLegError = optionLegError?.scope === dataScope
    ? optionLegError.message
    : null;
  const displayedSymbol = awaitingOptionLeg && optionLegUnderlying
    ? optionLegUnderlying
    : symbol;
  const displayedExchange = awaitingOptionLeg
    ? (pinnedParams?.exchange ?? DEFAULT_EXCHANGE)
    : exchange;

  useEffect(() => {
    if (!optionLegUnderlying || !optionLegType) return;
    const controller = new AbortController();
    setOptionLegResolvedScope(null);
    setOptionLegError(null);
    (async () => {
      try {
        const leg = await resolveOptionLeg(
          { underlying: optionLegUnderlying, leg: optionLegType },
          controller.signal,
          dataScope,
        );
        if (controller.signal.aborted) return;
        setSymbol(leg.symbol);
        setExchange(leg.exchange);
        setOptionLegResolvedScope(dataScope);
      } catch (error) {
        if (controller.signal.aborted) return;
        setOptionLegError({
          message: error instanceof Error && error.message
            ? error.message
            : `Could not resolve the ${optionLegUnderlying} ${optionLegType} leg`,
          scope: dataScope,
        });
      }
    })();
    return () => controller.abort();
  }, [optionLegUnderlying, optionLegType, dataScope]);

  const [initialIndicatorSettings] = useState(() => loadSavedIndicatorSettings(panelId));
  const [chartDisplaySettings, setChartDisplaySettings] = useState(() => loadSavedDisplaySettings(panelId));
  const [indicators, setIndicators] = useState<IndicatorState>(() => ({ ...initialIndicatorSettings.indicators }));
  const [periods, setPeriods] = useState<IndicatorPeriods>(() => ({ ...initialIndicatorSettings.periods }));
  const [indicatorColors, setIndicatorColors] = useState<Record<FlintChartIndicatorKey, FlintChartIndicatorColor>>(
    () => ({ ...initialIndicatorSettings.colors }),
  );
  const [indicatorLineStyles, setIndicatorLineStyles] = useState<Record<FlintChartIndicatorKey, FlintChartIndicatorLineStyle>>(
    () => ({ ...initialIndicatorSettings.lineStyles }),
  );
  const [indicatorPaneSizes, setIndicatorPaneSizes] = useState<Record<string, FlintChartIndicatorPaneSize>>(
    () => ({ ...initialIndicatorSettings.paneSizes }),
  );
  const [indicatorPaneStretchFactors, setIndicatorPaneStretchFactors] = useState<FlintChartIndicatorPaneStretchFactors>(
    () => ({ ...initialIndicatorSettings.paneStretchFactors }),
  );

  // Persist drawings to localStorage whenever they change.
  useEffect(() => {
    try {
      localStorage.setItem(drawingsStorageKey, encodeFlintChartDrawings(drawings));
    } catch { /* localStorage quota exceeded — ignore */ }
  }, [drawings, drawingsStorageKey]);

  // Reload drawings from localStorage when symbol/exchange changes.
  useEffect(() => {
    setDrawings(parseFlintChartDrawings<Time>(localStorage.getItem(drawingsStorageKey)));
    setSelectedDrawingId(null);
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  // drawingsStorageKey encodes symbol+exchange — run only when the key changes
   
  }, [drawingsStorageKey]);

  useEffect(() => {
    setSelectedDrawingId((current) =>
      getFlintChartSelectedDrawing(drawings, current) ? current : null,
    );
  }, [drawings]);

  useEffect(() => {
    // A pinned (preset-driven) chart must not persist its symbol as the single
    // global default — that would let one panel in a multi-chart layout clobber
    // the user's default chart and every other pinned chart.
    if (isPinned) return;
    try {
      localStorage.setItem(
        FLINT_CHART_VIEW_STATE_STORAGE_KEY,
        encodeFlintChartViewState({
          symbol,
          exchange,
          interval,
          ...(visibleLogicalRange ? { visibleLogicalRange } : {}),
        }),
      );
    } catch { /* localStorage quota exceeded — ignore */ }
  }, [symbol, exchange, interval, visibleLogicalRange, isPinned]);

  useEffect(() => {
    try {
      localStorage.setItem(
        indicatorSettingsStorageKey,
        encodeFlintChartIndicatorSettings({
          indicators,
          periods,
          colors: indicatorColors,
          lineStyles: indicatorLineStyles,
          paneSizes: indicatorPaneSizes,
          paneStretchFactors: indicatorPaneStretchFactors,
        }),
      );
    } catch { /* localStorage quota exceeded — ignore */ }
  }, [indicatorColors, indicatorLineStyles, indicatorPaneSizes, indicatorPaneStretchFactors, indicators, indicatorSettingsStorageKey, periods]);

  useEffect(() => {
    try {
      localStorage.setItem(
        displaySettingsStorageKey,
        encodeFlintChartDisplaySettings(chartDisplaySettings),
      );
    } catch { /* localStorage quota exceeded — ignore */ }
  }, [chartDisplaySettings, displaySettingsStorageKey]);

  const barsRef = useRef<OhlcvBar[]>([]);
  const timesRef = useRef<Time[]>([]);
  // Stable ref so the OHLCV async closure can read replay state without being
  // a dep of the effect (which would cause unnecessary re-fetches)
  const isReplayingRef = useRef(false);

  // Initialise chart (once)
  const { containerRef, chartRef, candleRef, volumeRef, markersPluginRef, indRef } =
    useChartInit(setLegend);

  useEffect(() => {
    const node = workspaceRef.current;
    if (!node) return;

    const updateWidth = (width?: number) => {
      const nextWidth = width ?? node.getBoundingClientRect().width;
      if (Number.isFinite(nextWidth)) {
        setWorkspaceWidth((current) =>
          Math.abs(current - nextWidth) < 1 ? current : nextWidth,
        );
      }
      const chart = chartRef.current;
      const count = barsRef.current.length;
      if (chart && count > 0) applyCandleSpan(chart.timeScale(), count);
    };

    updateWidth();

    if (typeof ResizeObserver === "undefined") {
      const handleResize = () => updateWidth();
      window.addEventListener("resize", handleResize);
      return () => window.removeEventListener("resize", handleResize);
    }

    const observer = new ResizeObserver(([entry]) => {
      updateWidth(entry?.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [chartRef]);

  useEffect(() => {
    if (fitNewSeriesRangeRef.current) {
      visibleLogicalRangeRef.current = null;
      return;
    }
    visibleLogicalRangeRef.current = visibleLogicalRange;
  }, [visibleLogicalRange]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const timeScale = chart.timeScale();
    const handleVisibleLogicalRangeChange = (range: LogicalRange | null) => {
      if (fitNewSeriesRangeRef.current) return;
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) {
        return;
      }
      setVisibleLogicalRange((prev) => {
        if (
          prev &&
          Math.abs(prev.from - range.from) < 0.001 &&
          Math.abs(prev.to - range.to) < 0.001
        ) {
          return prev;
        }
        return { from: range.from, to: range.to };
      });
    };
    timeScale.subscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
    return () => timeScale.unsubscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
  }, [chartRef]);

  // ---------------------------------------------------------------------------
  // Same-window time-scale sync (params.syncGroup)
  //
  // Publish this chart's visible-time-range changes to the group and apply
  // ranges published by other members. Time (not logical index) is the sync
  // unit: option series start later and can miss intervals, so equal bar
  // indices land on different timestamps — only a shared time window keeps
  // CE, index and PE aligned to the same market interval.
  // isApplyingSyncRangeRef guards the feedback loop: applying a received
  // range fires this chart's own range-change subscription synchronously,
  // which must not re-publish (the bus already never echoes a publication
  // back to its publisher). With no syncGroup the effect is a no-op and
  // behaviour is exactly as before.
  // ---------------------------------------------------------------------------
  const syncGroup = pinnedParams?.syncGroup;
  const [syncMemberId] = useState(() => `chart-${Math.random().toString(36).slice(2)}`);
  const isApplyingSyncRangeRef = useRef(false);

  useEffect(() => {
    if (!syncGroup) return;
    const chart = chartRef.current;
    if (!chart) return;
    const timeScale = chart.timeScale();

    const publishRange = (range: { from: Time; to: Time } | null) => {
      if (!range || isApplyingSyncRangeRef.current) return;
      const from = range.from as number;
      const to = range.to as number;
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
      publishChartSync(syncGroup, syncMemberId, { from, to });
    };
    timeScale.subscribeVisibleTimeRangeChange(publishRange);

    const unsubscribe = subscribeChartSync(syncGroup, syncMemberId, (range) => {
      isApplyingSyncRangeRef.current = true;
      try {
        timeScale.setVisibleRange({ from: range.from as Time, to: range.to as Time });
      } catch { /* chart may be disposing, or has no data yet */ }
      finally {
        isApplyingSyncRangeRef.current = false;
      }
    });

    return () => {
      timeScale.unsubscribeVisibleTimeRangeChange(publishRange);
      unsubscribe();
    };
  }, [syncGroup, syncMemberId, chartRef]);

  // Apply theme from CSS vars whenever the active theme changes
  const chartTheme = useLightweightChartTheme();
  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    if (!chart || !candle) return;
    applyFlintCandlestickTheme(
      chart,
      candle,
      readLightweightChartTheme(containerRef.current ?? undefined),
      createFlintChartDisplaySettingsOptions(chartDisplaySettings),
    );
    // Repainting must preserve the user's zoom/pan. Candle spanning belongs
    // to data/geometry initialisation, not a theme or display-settings refresh.
  }, [chartDisplaySettings, chartTheme, chartRef, candleRef, containerRef]);

  const handleDrawingCreated = useCallback((drawingId: string) => {
    setSelectedDrawingId(drawingId);
    setDrawMode(null);
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  }, []);

  const handleCanvasDrawingHit = useCallback((drawingId: string | null) => {
    setSelectedDrawingId(drawingId);
    setDrawMode(null);
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  }, []);

  const handleCanvasDrawingMove = useCallback((drawingId: string, delta: FlintChartDrawingMoveDelta) => {
    setSelectedDrawingId(drawingId);
    setDrawings((prev) => moveFlintChartDrawingByDelta(prev, drawingId, delta));
  }, []);

  const handleCanvasDrawingHandleMove = useCallback((
    drawingId: string,
    handle: FlintChartDrawingHandleId,
    delta: FlintChartDrawingMoveDelta,
  ) => {
    setSelectedDrawingId(drawingId);
    setDrawings((prev) => moveFlintChartDrawingHandleByDelta(prev, drawingId, handle, delta));
  }, []);

  // Drawing tools
  const { toggleDrawMode, undoLastDrawing } = useDrawingTools({
    containerRef, chartRef, candleRef, markersPluginRef,
    drawMode, setDrawMode,
    drawings, setDrawings,
    selectedDrawingId,
    onDrawingCreated: handleDrawingCreated,
    onDrawingHit: handleCanvasDrawingHit,
    onDrawingMove: handleCanvasDrawingMove,
    onDrawingHandleMove: handleCanvasDrawingHandleMove,
    pendingPoint, setPendingPoint,
    pendingPoints, setPendingPoints,
    setAwaitingText,
  });

  const cancelDrawingInteraction = useCallback(() => {
    setDrawMode(null);
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  }, []);

  const handleSelectDrawing = useCallback((drawingId: string) => {
    setSelectedDrawingId(drawingId);
    setDrawMode(null);
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  }, []);

  const deleteDrawingById = useCallback((drawingId: string) => {
    setDrawings((prev) => {
      const next = removeFlintChartDrawingById(prev, drawingId);
      if (next !== prev) {
        setSelectedDrawingId((current) => current === drawingId ? null : current);
      }
      return next;
    });
    setPendingPoint(null);
    setPendingPoints([]);
    setAwaitingText(null);
  }, []);

  const handleDrawingStyleChange = useCallback((style: FlintChartDrawingStyleInput) => {
    if (!selectedDrawingId) return;
    setDrawings((prev) => updateFlintChartDrawingStyle(prev, selectedDrawingId, style));
  }, [selectedDrawingId]);

  const handleSelectedDrawingHiddenChange = useCallback((drawingId: string, hidden: boolean) => {
    setSelectedDrawingId(drawingId);
    setDrawings((prev) => updateFlintChartDrawingStateById(prev, drawingId, { hidden }));
  }, []);

  const handleSelectedDrawingLockedChange = useCallback((drawingId: string, locked: boolean) => {
    setSelectedDrawingId(drawingId);
    setDrawings((prev) => updateFlintChartDrawingStateById(prev, drawingId, { locked }));
  }, []);

  const deleteSelectedDrawing = useCallback(() => {
    if (!getFlintChartSelectedDrawing(drawings, selectedDrawingId)) return false;
    deleteDrawingById(selectedDrawingId as string);
    return true;
  }, [deleteDrawingById, drawings, selectedDrawingId]);

  const handleUndoLastDrawing = useCallback(() => {
    undoLastDrawing();
    setSelectedDrawingId(null);
    setPendingPoint(null);
    setPendingPoints([]);
  }, [undoLastDrawing]);

  const handleClearAllDrawings = useCallback(() => {
    setDrawings((prev) => removeFlintChartUnlockedDrawings(prev));
    setSelectedDrawingId(null);
    setPendingPoint(null);
    setPendingPoints([]);
  }, []);

  const drawingsHidden = drawings.length > 0 && drawings.every((drawing) => drawing.hidden === true);
  const drawingsLocked = drawings.length > 0 && drawings.every((drawing) => drawing.locked === true);

  const handleToggleAllDrawingsHidden = useCallback(() => {
    setDrawings((prev) => {
      if (prev.length === 0) return prev;
      const nextHidden = !prev.every((drawing) => drawing.hidden === true);
      return updateFlintChartDrawingsHidden(prev, nextHidden);
    });
  }, []);

  const handleToggleAllDrawingsLocked = useCallback(() => {
    setDrawings((prev) => {
      if (prev.length === 0) return prev;
      const nextLocked = !prev.every((drawing) => drawing.locked === true);
      return updateFlintChartDrawingsLocked(prev, nextLocked);
    });
  }, []);

  const handleChartKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const action = getFlintChartKeyboardAction(event.nativeEvent);
    if (!action) return;
    event.preventDefault();

    if (action.kind === "set-tool") {
      if (action.tool === "cursor") {
        cancelDrawingInteraction();
        return;
      }
      toggleDrawMode(action.tool as DrawToolType);
      return;
    }

    if (action.kind === "cancel-drawing") {
      cancelDrawingInteraction();
      return;
    }

    if (action.kind === "undo-drawing") {
      handleUndoLastDrawing();
      return;
    }

    if (action.kind === "delete-last-drawing") {
      if (!deleteSelectedDrawing()) {
        handleUndoLastDrawing();
      }
      setPendingPoint(null);
      setPendingPoints([]);
      return;
    }

    if (action.kind === "clear-all-drawings") {
      handleClearAllDrawings();
    }
  }, [cancelDrawingInteraction, deleteSelectedDrawing, handleClearAllDrawings, handleUndoLastDrawing, toggleDrawMode]);

  const refreshIndicatorsRef = useRef<(() => void) | null>(null);

  // Server-computed indicator data (KAMA, ALMA, Donchian, Chandelier,
  // StochRSI, MFI, Squeeze, AO) — fetched from the backend engine and
  // rendered by useIndicators like any client indicator.
  const { serverData, refreshServerIndicators } = useServerIndicators({
    barsRef, indicators, periods,
  });
  const refreshServerIndicatorsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    refreshServerIndicatorsRef.current = refreshServerIndicators;
  }, [refreshServerIndicators]);

  // Indicator series lifecycle
  const { refresh: refreshIndicators } = useIndicators({
    chartRef, candleRef, volumeRef, indRef,
    barsRef, timesRef,
    indicators, periods,
    indicatorColors,
    indicatorLineStyles,
    indicatorPaneSizes,
    indicatorPaneStretchFactors,
    serverData,
  });

  useEffect(() => {
    refreshIndicatorsRef.current = refreshIndicators;
  }, [refreshIndicators]);

  // OI overlay — histogram on separate "oi" price scale, driven by indicators.showOI
  useOIOverlay({ chartRef, symbol, exchange, isVisible: indicators.showOI });

  // Task A: Chart replay — barsRef.current is populated by the OHLCV effect below
  const {
    isReplaying,
    isPlaying,
    replayIndex,
    replaySpeed,
    totalBars: replayTotalBars,
    play: replayPlay,
    pause: replayPause,
    reset: replayReset,
    seek: replaySeek,
    exitReplay,
    enterReplay,
    setSpeed: replaySetSpeed,
  } = useChartReplay(chartRef, candleRef, barsRef);

  // Keep the ref in sync so the OHLCV closure can gate chart writes during replay
  useEffect(() => { isReplayingRef.current = isReplaying; }, [isReplaying]);

  // When replay exits, restore the full bar set onto the chart
  useEffect(() => {
    if (!isReplaying && candleRef.current && volumeRef.current && barsRef.current.length > 0) {
      const bars = barsRef.current;
      const times = timesRef.current;
      const candles = bars.map((b, i) => ({
        time: times[i], open: b.open, high: b.high, low: b.low, close: b.close,
      }));
      const volumes = bars.map((b, i) => ({
        time: times[i], value: b.volume || 0,
        color: b.close >= b.open ? "rgba(34,197,94,0.3)" : "rgba(239,68,68,0.3)",
      }));
      try {
        candleRef.current.setData(candles);
        volumeRef.current.setData(volumes);
        refreshIndicatorsRef.current?.();
        refreshServerIndicatorsRef.current?.();
        chartRef.current?.timeScale().fitContent();
      } catch { /* ignore */ }
    }
  // Only run when isReplaying transitions to false
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReplaying]);

  // Interval capabilities belong to the active mode/account authority.
  useEffect(() => {
    const controller = new AbortController();
    intervalOwnerRef.current = controller;
    let active = true;
    setIntervalDataScope(null);
    setIntervals(STATIC_INTERVALS);
    const settle = (nextIntervals: IntervalOption[]) => {
      if (!active) return;
      setIntervals(nextIntervals);
      setInterval((current) => (
        nextIntervals.some((candidate) => candidate.value === current)
          ? current
          : (nextIntervals[0]?.value ?? current)
      ));
      setIntervalDataScope({ scope: dataScope, owner: controller });
    };
    const fallbackTimer = window.setTimeout(() => {
      controller.abort();
      settle(STATIC_INTERVALS);
    }, INTERVAL_CAPABILITY_TIMEOUT_MS);
    getIntervals(controller.signal, dataScope)
      .then((raw) => {
        if (!active || controller.signal.aborted) return;
        window.clearTimeout(fallbackTimer);
        let list: IntervalOption[] = [];
        if (Array.isArray(raw)) {
          list = raw.map((v) => typeof v === "string" ? { label: v, value: v } : (v as IntervalOption));
        } else if ((raw as IntervalsPayload).intervals && Array.isArray((raw as IntervalsPayload).intervals)) {
          list = ((raw as IntervalsPayload).intervals ?? []).map((v) =>
            typeof v === "string" ? { label: v, value: v } : { label: String(v), value: String(v) },
          );
        }
        let nextIntervals = STATIC_INTERVALS;
        if (list.length > 0) {
          const apiValues = new Set(list.map((x) => x.value));
          const filtered = STATIC_INTERVALS.filter((x) => apiValues.has(x.value));
          if (filtered.length > 0) nextIntervals = filtered;
        }
        settle(nextIntervals);
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        window.clearTimeout(fallbackTimer);
        settle(STATIC_INTERVALS);
      });
    return () => {
      active = false;
      window.clearTimeout(fallbackTimer);
      intervalOwnerRef.current = null;
      controller.abort();
    };
  }, [dataScope]);

  useLayoutEffect(() => {
    const candle = candleRef.current;
    const volume = volumeRef.current;
    // A symbol, interval, mode, account, host, or API-key change creates a new
    // data identity. Retire imperative series before the browser paints B.
    if (isReplayingRef.current) {
      exitReplay();
      isReplayingRef.current = false;
    }
    barsRef.current = [];
    timesRef.current = [];
    setLegend(null);
    try {
      candle?.setData([]);
      volume?.setData([]);
    } catch { /* chart may be disposing */ }
    refreshIndicatorsRef.current?.();
    refreshServerIndicatorsRef.current?.();
  }, [
    symbol,
    exchange,
    interval,
    dataScope,
    intervalDataScope,
    awaitingOptionLeg,
    candleRef,
    volumeRef,
    exitReplay,
  ]);

  useLayoutEffect(() => {
    setLtp(null);
    setChange(null);
    setChangePct(null);
  }, [symbol, exchange, dataScope, awaitingOptionLeg]);

  // Fetch OHLCV data with localStorage cache
  useEffect(() => {
    const candle = candleRef.current;
    const volume = volumeRef.current;

    // Activity retains state while retiring effects. A previous visit's
    // settled scope cannot authorise history for the new interval owner.
    if (intervalDataScope?.scope !== dataScope || intervalDataScope.owner !== intervalOwnerRef.current) return;
    // An unresolved option leg has no real instrument yet — fetching would
    // load the placeholder underlying's candles under the wrong identity.
    if (awaitingOptionLeg || !candle || !volume) return;
    // Capture non-null references so the async closure and applyBars can use them safely
    const candleSeries = candle;
    const volumeSeries = volume;
    const controller = new AbortController();
    let cancelled = false;
    const spanFrames: number[] = [];

    function applyBars(data: OhlcvBar[]) {
      if (cancelled) return;
      const times: Time[] = data.map((b) => b.timestamp as unknown as Time);
      barsRef.current = data;
      timesRef.current = times;
      // Task A: Don't touch the chart series while replay is active — the replay
      // hook owns the series in that mode. The barsRef update above is still needed
      // so that when replay exits it can restore all bars.
      if (isReplayingRef.current) return;
      const candles = data.map((b, i) => ({
        time: times[i], open: b.open, high: b.high, low: b.low, close: b.close,
      }));
      const volumes = data.map((b, i) => ({
        time: times[i], value: b.volume || 0,
        color: b.close >= b.open ? "rgba(34,197,94,0.3)" : "rgba(239,68,68,0.3)",
      }));
      candleSeries.setData(candles);
      volumeSeries.setData(volumes);
      const timeScale = chartRef.current?.timeScale();
      const savedRange = visibleLogicalRangeRef.current;
      if (fitNewSeriesRangeRef.current || !savedRange) {
        fitNewSeriesRangeRef.current = false;
        visibleLogicalRangeRef.current = null;
        timeScale?.fitContent();
      } else {
        timeScale?.setVisibleLogicalRange(savedRange);
      }
      // fitContent is queued. A wide plot at the 7px default still shows the
      // series in a fraction of the width until spacing is set from the plot.
      if (timeScale) applyCandleSpan(timeScale, data.length);
      const spanFrame = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const chart = chartRef.current;
        if (!chart) return;
        applyCandleSpan(chart.timeScale(), barsRef.current.length);
      });
      spanFrames.push(spanFrame);
      refreshIndicatorsRef.current?.();
      refreshServerIndicatorsRef.current?.();
    }

    (async () => {
      const FIVE_MIN = 5 * 60 * 1000;

      // Show cached data immediately while fetching
      const cached = readOhlcvCache(localStorage, dataScope, symbol, exchange, interval);
      if (cached && cached.data.length > 0) {
        applyBars(cached.data);
        // Skip network request if cache is fresh and market is closed
        if (Date.now() - cached.timestamp < FIVE_MIN && !isMarketHours()) {
          return;
        }
      }

      try {
        const endDate = formatDate(new Date());
        const startDate = getStartDate(interval);
        const data = await getHistory(
          symbol,
          exchange,
          interval,
          startDate,
          endDate,
          controller.signal,
          dataScope,
        );
        if (cancelled || !Array.isArray(data) || data.length === 0) return;

        writeOhlcvCache(localStorage, dataScope, symbol, exchange, interval, data as OhlcvBar[]);

        applyBars(data as OhlcvBar[]);
      } catch { /* API unavailable — cached data already shown */ }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      for (const frame of spanFrames) window.cancelAnimationFrame(frame);
    };
  }, [symbol, exchange, interval, dataScope, intervalDataScope, awaitingOptionLeg, candleRef, volumeRef, chartRef, exitReplay]);

  // Fetch quote (LTP / change)
  useEffect(() => {
    setLtp(null);
    setChange(null);
    setChangePct(null);
    if (awaitingOptionLeg) return;
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const q = await getQuotes(symbol, exchange, controller.signal, dataScope);
        if (cancelled || !q) return;
        const ltpVal = q.ltp ?? null;
        const prevClose = (q as unknown as { prev_close?: number }).prev_close ?? q.close ?? null;
        const chg = ltpVal != null && prevClose != null ? ltpVal - prevClose : null;
        const chgPct = chg != null && prevClose ? (chg / prevClose) * 100 : null;
        if (!cancelled) { setLtp(ltpVal); setChange(chg); setChangePct(chgPct); }
      } catch { /* quote unavailable */ }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbol, exchange, dataScope, awaitingOptionLeg]);

  // Event handlers
  const handleSymbolSelect = useCallback((item: SymbolSearchResult) => {
    if (optionLegUnderlying) {
      // The operator re-pointed an option-leg panel manually — stop treating
      // it as awaiting resolution and drop any resolution error.
      setOptionLegResolvedScope(dataScope);
      setOptionLegError(null);
    }
    setSymbol(item.symbol);
    setExchange(item.exchange);
    visibleLogicalRangeRef.current = null;
    setVisibleLogicalRange(null);
    setLtp(null); setChange(null); setChangePct(null); setLegend(null);
    setDrawings([]); setSelectedDrawingId(null); setPendingPoint(null);
    const chart = chartRef.current;
    if (chart) {
      const ind = indRef.current;
      (Object.keys(ind) as (keyof IndicatorSeriesRefs)[]).forEach((k) => {
        if (ind[k]) { try { chart.removeSeries(ind[k]!); } catch { /* ignore */ } ind[k] = null; }
      });
    }
  }, [chartRef, dataScope, indRef, optionLegUnderlying]);

  const handleIntervalChange = useCallback((v: string) => {
    if (intervalRef.current === v) return;
    fitNewSeriesRangeRef.current = true;
    visibleLogicalRangeRef.current = null;
    setVisibleLogicalRange(null);
    setInterval(v);
  }, []);

  // Standard terminal UX: a watchlist row click (or any widget that broadcasts
  // an instrument on this chart's FDC3 user channel) drives the default chart.
  // A pinned chart — one whose workspace panel params carry an explicit symbol
  // — keeps its instrument and ignores the channel, and a chart joined to no
  // channel (`channel: "none"`) reads a constant null, so multi-chart preset
  // layouts are never clobbered.
  // The current symbol/exchange are deliberately NOT in the deps: the effect
  // reacts only to channel-context changes, so a symbol picked locally through
  // the chart's own search sticks until the next broadcast.
  const selectedInstrument = useChannelInstrument(channel);
  useEffect(() => {
    if (isPinned || !selectedInstrument) return;
    if (selectedInstrument.symbol === symbol && selectedInstrument.exchange === exchange) return;
    handleSymbolSelect({
      symbol: selectedInstrument.symbol,
      exchange: selectedInstrument.exchange,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedInstrument, isPinned, handleSymbolSelect]);

  const handleTextConfirm = useCallback((text: string) => {
    if (!awaitingText) return;
    const creation = advanceFlintChartDrawingDraft<Time>({
      tool: drawMode === "callout" ? "callout" : "text",
      point: awaitingText,
      label: text,
    });
    if (!creation.drawing) return;
    setDrawings((prev) => [...prev, creation.drawing as Drawing]);
    setSelectedDrawingId(creation.drawing.id);
    setDrawMode(null);
    setAwaitingText(null);
  }, [awaitingText, drawMode]);

  const handleTextCancel = useCallback(() => { setAwaitingText(null); }, []);

  const toggleIndicator = useCallback((key: keyof IndicatorState, value: boolean) => {
    setIndicators((prev) => ({ ...prev, [key]: value }));
  }, []);

  const setIndicatorPaneSize = useCallback((scaleId: string, size: FlintChartIndicatorPaneSize) => {
    setIndicatorPaneSizes((prev) => ({ ...prev, [scaleId]: size }));
    setIndicatorPaneStretchFactors((prev) => ({
      ...prev,
      [scaleId]: FLINT_CHART_INDICATOR_PANE_STRETCH_FACTORS[size],
    }));
  }, []);

  // Indicator settings modal
  const [indicatorModalOpen, setIndicatorModalOpen] = useState(false);

  const handleIndicatorApply = useCallback(
    (
      newIndicators: IndicatorState,
      newPeriods: IndicatorPeriods,
      newColors: Record<FlintChartIndicatorKey, FlintChartIndicatorColor>,
      newLineStyles: Record<FlintChartIndicatorKey, FlintChartIndicatorLineStyle>,
    ) => {
      setIndicators(newIndicators);
      setPeriods(newPeriods);
      setIndicatorColors(newColors);
      setIndicatorLineStyles(newLineStyles);
    },
    [],
  );

  // Derived display values
  const isPositive = change == null ? null : change >= 0;
  const changeColor = change == null ? "text-text-secondary" : isPositive ? "text-profit" : "text-loss";
  const activeIndicatorCount = getFlintChartActiveIndicatorCount(indicators);
  const activePaneControls = createFlintChartIndicatorPaneControls(
    indicators,
    indicatorPaneSizes,
    indicatorPaneStretchFactors,
  );
  const drawingCount = drawings.length;
  const selectedDrawing = getFlintChartSelectedDrawing(drawings, selectedDrawingId);
  const selectedDrawingStyle = selectedDrawing ? getFlintChartDrawingStyle(selectedDrawing) : null;
  const workspaceLayout = getFlintChartWorkspaceLayout(workspaceWidth);

  const updateIndicatorPaneStretchFactor = useCallback((
    scaleId: string,
    startStretchFactor: number,
    deltaPixels: number,
  ) => {
    setIndicatorPaneStretchFactors((prev) =>
      resizeFlintChartIndicatorPaneStretchFactors({
        paneStretchFactors: prev,
        scaleId,
        startStretchFactor,
        deltaPixels,
      }),
    );
  }, []);

  const handleIndicatorPaneResizeStart = useCallback((
    scaleId: string,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const pane = activePaneControls.find((candidate) => candidate.scaleId === scaleId);
    if (!pane) return;
    event.preventDefault();
    event.stopPropagation();

    const startY = event.clientY;
    const startStretchFactor = pane.stretchFactor;
    const handlePointerMove = (moveEvent: PointerEvent) => {
      updateIndicatorPaneStretchFactor(
        scaleId,
        startStretchFactor,
        moveEvent.clientY - startY,
      );
    };
    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  }, [activePaneControls, updateIndicatorPaneStretchFactor]);

  const handleIndicatorPaneResizeNudge = useCallback((scaleId: string, deltaPixels: number) => {
    const pane = activePaneControls.find((candidate) => candidate.scaleId === scaleId);
    if (!pane) return;
    updateIndicatorPaneStretchFactor(scaleId, pane.stretchFactor, deltaPixels);
  }, [activePaneControls, updateIndicatorPaneStretchFactor]);

  const sessionMode = useModeStore((state) => state.mode);
  const brokerAccounts = useBrokerStore((state) => state.accounts);
  const activeAccountId = useBrokerStore((state) => state.activeAccountId);
  const dayChange = useChangeFits([ltp, change, changePct, displayedSymbol, displayedExchange]);

  const chartOrderChrome: ChartOrderChromeProps = {
    symbol: displayedSymbol,
    exchange: displayedExchange,
    ltp,
    bid: null,
    ask: null,
    lotSize: null,
    lotVerified: false,
    viewportWidth: workspaceWidth,
    ordersState: "empty",
    onReloadOrders: () => undefined,
    oneClickBlock: oneClickBlockReason({
      mode: sessionMode,
      accounts: brokerAccounts,
      activeAccountId,
      staleSeconds: null,
      replay: isReplaying,
      combined: false,
    }),
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div
      ref={workspaceRef}
      className="ft-chart flex flex-col h-full w-full bg-surface-base overflow-hidden focus:outline-none focus:ring-1 focus:ring-accent/30"
      data-tour-target="chart"
      data-chart-layout={workspaceLayout.compact ? "compact" : "standard"}
      tabIndex={0}
      onKeyDown={handleChartKeyDown}
      aria-label="Interactive chart workspace"
    >

      {/* Header */}
      <div className="ft-chart-chrome">
      <div className="ft-chart-header flex flex-col gap-1 px-2 py-1 bg-surface-base border-b border-border-default shrink-0">
        <div ref={dayChange.lineRef} className="ft-chart-symbol-line flex items-center gap-2 min-w-0 overflow-hidden">
          <SymbolSearch dataScope={dataScope} onSelect={handleSymbolSelect} />
          <div ref={dayChange.groupRef} className="relative flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-heading font-semibold text-text-primary leading-none whitespace-nowrap">{displayedSymbol}</span>
            <span className="text-xxs text-text-muted whitespace-nowrap">{displayedExchange}</span>
            {awaitingOptionLeg && !currentOptionLegError && (
              <span className="text-xxs text-text-muted animate-pulse whitespace-nowrap" role="status">
                Resolving {optionLegType} leg…
              </span>
            )}
            {currentOptionLegError && (
              <span className="rounded border border-loss/30 bg-loss/10 px-1.5 py-0.5 text-xxs text-loss" role="alert">
                {currentOptionLegError}
              </span>
            )}
            {ltp != null && <span className="text-base font-mono font-bold tabular-nums text-text-primary leading-5 whitespace-nowrap">{formatPrice(ltp)}</span>}
            {change != null && (
              <span
                ref={dayChange.changeRef}
                aria-hidden={dayChange.fits ? undefined : true}
                className={`flex items-center gap-0.5 text-xs font-mono whitespace-nowrap ${changeColor}${dayChange.fits ? "" : " invisible absolute"}`}
              >
                {isPositive ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                {formatChange(change)} ({formatChangePct(changePct)})
              </span>
            )}
          </div>
        </div>
        <div className="ft-chart-interval-line flex min-w-0 items-center gap-2 overflow-x-auto overflow-y-hidden pb-0.5">
          {legend && <FlintChartLegend legend={legend} />}
          <FlintChartIntervalPills
            intervals={intervals}
            active={interval}
            onSelect={handleIntervalChange}
            className="shrink-0"
          />
        </div>
      </div>

      {/* Toolbar */}
      <div className="ft-chart-toolbar flex min-h-10 min-w-0 flex-wrap items-center gap-1 px-2 bg-surface-base border-b border-border-default shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label={studiesPlacement(workspaceWidth) === "merged" && activeIndicatorCount > 0
                ? terminalCopy("chart_studies_active", { n: activeIndicatorCount })
                : undefined}
              className="h-7 px-2 text-xs font-sans gap-1 text-text-secondary hover:text-text-primary"
            >
              <BarChart2 size={11} />
              {studiesPlacement(workspaceWidth) === "merged" ? "Studies" : "Indicators"}
              {studiesPlacement(workspaceWidth) === "merged" ? (
                activeIndicatorCount > 0 ? (
                  <Badge variant="secondary" aria-hidden className="h-5 min-w-5 px-1 text-xxs tabular-nums">{activeIndicatorCount}</Badge>
                ) : null
              ) : activeIndicatorCount > 0 ? (
                <span className="bg-accent text-accent-foreground rounded-full min-w-[18px] h-[18px] flex items-center justify-center text-xxs leading-none">{activeIndicatorCount}</span>
              ) : null}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto overscroll-contain bg-surface-card border-border-default text-text-primary">
            {studiesPlacement(workspaceWidth) === "merged" && (
              <>
                <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Studies</DropdownMenuLabel>
                <UnbuiltStudyItems />
                <DropdownMenuSeparator className="bg-border-default" />
              </>
            )}
            <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Overlays</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={indicators.showEMA20} onCheckedChange={(v) => toggleIndicator("showEMA20", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-500 inline-block shrink-0" />EMA
              <PeriodInput label="EMA 1 period" value={periods.ema1} onChange={(v) => setPeriods((p) => ({ ...p, ema1: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showEMA50} onCheckedChange={(v) => toggleIndicator("showEMA50", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-500 inline-block shrink-0" />EMA
              <PeriodInput label="EMA 2 period" value={periods.ema2} onChange={(v) => setPeriods((p) => ({ ...p, ema2: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showSMA} onCheckedChange={(v) => toggleIndicator("showSMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-cyan-500 inline-block shrink-0" />SMA
              <PeriodInput label="SMA period" value={periods.sma} onChange={(v) => setPeriods((p) => ({ ...p, sma: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showWMA} onCheckedChange={(v) => toggleIndicator("showWMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-lime-500 inline-block shrink-0" />WMA
              <PeriodInput label="WMA period" value={periods.wma} onChange={(v) => setPeriods((p) => ({ ...p, wma: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showBB} onCheckedChange={(v) => toggleIndicator("showBB", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400 inline-block shrink-0" />BB
              <PeriodInput label="BB period" value={periods.bbPeriod} onChange={(v) => setPeriods((p) => ({ ...p, bbPeriod: v }))} />
              <PeriodInput label="BB multiplier" value={periods.bbMult} onChange={(v) => setPeriods((p) => ({ ...p, bbMult: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showSupertrend} onCheckedChange={(v) => toggleIndicator("showSupertrend", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-profit inline-block shrink-0" />Supertrend
              <PeriodInput label="Supertrend period" value={periods.stPeriod} onChange={(v) => setPeriods((p) => ({ ...p, stPeriod: v }))} />
              <PeriodInput label="Supertrend factor" value={periods.stFactor} onChange={(v) => setPeriods((p) => ({ ...p, stFactor: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showVWAP} onCheckedChange={(v) => toggleIndicator("showVWAP", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-fuchsia-400 inline-block shrink-0" />VWAP
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showIchimoku} onCheckedChange={(v) => toggleIndicator("showIchimoku", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-profit inline-block shrink-0" />Ichimoku Cloud
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showPivot} onCheckedChange={(v) => toggleIndicator("showPivot", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400 inline-block shrink-0" />Pivot Points
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showDEMA} onCheckedChange={(v) => toggleIndicator("showDEMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-500 inline-block shrink-0" />DEMA
              <PeriodInput label="DEMA period" value={periods.dema} onChange={(v) => setPeriods((p) => ({ ...p, dema: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showHullMA} onCheckedChange={(v) => toggleIndicator("showHullMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-purple-500 inline-block shrink-0" />Hull MA
              <PeriodInput label="Hull MA period" value={periods.hull} onChange={(v) => setPeriods((p) => ({ ...p, hull: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showParabolicSAR} onCheckedChange={(v) => toggleIndicator("showParabolicSAR", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-yellow-400 inline-block shrink-0" />Parabolic SAR
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showKeltner} onCheckedChange={(v) => toggleIndicator("showKeltner", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-500 inline-block shrink-0" />Keltner
              <PeriodInput label="Keltner period" value={periods.keltner} onChange={(v) => setPeriods((p) => ({ ...p, keltner: v }))} />
              <PeriodInput label="Keltner multiplier" value={periods.keltnerMult} onChange={(v) => setPeriods((p) => ({ ...p, keltnerMult: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showVWMA} onCheckedChange={(v) => toggleIndicator("showVWMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-teal-400 inline-block shrink-0" />VWMA
              <PeriodInput label="VWMA period" value={periods.vwma} onChange={(v) => setPeriods((p) => ({ ...p, vwma: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showKAMA} onCheckedChange={(v) => toggleIndicator("showKAMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-fuchsia-400 inline-block shrink-0" />KAMA
              <PeriodInput label="KAMA period" value={periods.kama} onChange={(v) => setPeriods((p) => ({ ...p, kama: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showALMA} onCheckedChange={(v) => toggleIndicator("showALMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-500 inline-block shrink-0" />ALMA
              <PeriodInput label="ALMA period" value={periods.alma} onChange={(v) => setPeriods((p) => ({ ...p, alma: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showDonchian} onCheckedChange={(v) => toggleIndicator("showDonchian", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-sky-400 inline-block shrink-0" />Donchian
              <PeriodInput label="Donchian period" value={periods.donchian} onChange={(v) => setPeriods((p) => ({ ...p, donchian: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showChandelier} onCheckedChange={(v) => toggleIndicator("showChandelier", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-pink-500 inline-block shrink-0" />Chandelier Exit
              <PeriodInput label="Chandelier Exit period" value={periods.chand} onChange={(v) => setPeriods((p) => ({ ...p, chand: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showTEMA} onCheckedChange={(v) => toggleIndicator("showTEMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-cyan-500 inline-block shrink-0" />TEMA
              <PeriodInput label="TEMA period" value={periods.tema} onChange={(v) => setPeriods((p) => ({ ...p, tema: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showT3} onCheckedChange={(v) => toggleIndicator("showT3", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-purple-500 inline-block shrink-0" />T3
              <PeriodInput label="T3 period" value={periods.t3} onChange={(v) => setPeriods((p) => ({ ...p, t3: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showTRIMA} onCheckedChange={(v) => toggleIndicator("showTRIMA", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-lime-500 inline-block shrink-0" />TRIMA
              <PeriodInput label="TRIMA period" value={periods.trima} onChange={(v) => setPeriods((p) => ({ ...p, trima: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showMcGinley} onCheckedChange={(v) => toggleIndicator("showMcGinley", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-500 inline-block shrink-0" />McGinley
              <PeriodInput label="McGinley period" value={periods.mcginley} onChange={(v) => setPeriods((p) => ({ ...p, mcginley: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showMAEnvelopes} onCheckedChange={(v) => toggleIndicator("showMAEnvelopes", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-sky-400 inline-block shrink-0" />MA Envelopes
              <PeriodInput label="MA Envelopes period" value={periods.mae} onChange={(v) => setPeriods((p) => ({ ...p, mae: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showSTARC} onCheckedChange={(v) => toggleIndicator("showSTARC", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-pink-500 inline-block shrink-0" />STARC Bands
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator className="bg-border-default" />
            <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Volume</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={indicators.showVolume} onCheckedChange={(v) => toggleIndicator("showVolume", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-500 inline-block shrink-0" />Volume
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showOBV} onCheckedChange={(v) => toggleIndicator("showOBV", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400 inline-block shrink-0" />OBV
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showOI} onCheckedChange={(v) => toggleIndicator("showOI", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-500 inline-block shrink-0" />OI Overlay
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator className="bg-border-default" />
            <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Oscillators</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={indicators.showRSI} onCheckedChange={(v) => toggleIndicator("showRSI", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-purple-500 inline-block shrink-0" />RSI
              <PeriodInput label="RSI period" value={periods.rsi} onChange={(v) => setPeriods((p) => ({ ...p, rsi: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showMACD} onCheckedChange={(v) => toggleIndicator("showMACD", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-500 inline-block shrink-0" />MACD
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showStoch} onCheckedChange={(v) => toggleIndicator("showStoch", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-500 inline-block shrink-0" />Stochastic
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showATR} onCheckedChange={(v) => toggleIndicator("showATR", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-400 inline-block shrink-0" />ATR
              <PeriodInput label="ATR period" value={periods.atr} onChange={(v) => setPeriods((p) => ({ ...p, atr: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showADX} onCheckedChange={(v) => toggleIndicator("showADX", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-400 inline-block shrink-0" />ADX
              <PeriodInput label="ADX period" value={periods.adx} onChange={(v) => setPeriods((p) => ({ ...p, adx: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showWilliamsR} onCheckedChange={(v) => toggleIndicator("showWilliamsR", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-pink-400 inline-block shrink-0" />Williams %R
              <PeriodInput label="Williams %R period" value={periods.wr} onChange={(v) => setPeriods((p) => ({ ...p, wr: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showCCI} onCheckedChange={(v) => toggleIndicator("showCCI", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-sky-400 inline-block shrink-0" />CCI
              <PeriodInput label="CCI period" value={periods.cci} onChange={(v) => setPeriods((p) => ({ ...p, cci: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showStochRSI} onCheckedChange={(v) => toggleIndicator("showStochRSI", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-cyan-500 inline-block shrink-0" />Stoch RSI
              <PeriodInput label="Stoch RSI period" value={periods.stochRsi} onChange={(v) => setPeriods((p) => ({ ...p, stochRsi: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showMFI} onCheckedChange={(v) => toggleIndicator("showMFI", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-lime-500 inline-block shrink-0" />MFI
              <PeriodInput label="MFI period" value={periods.mfi} onChange={(v) => setPeriods((p) => ({ ...p, mfi: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showSqueeze} onCheckedChange={(v) => toggleIndicator("showSqueeze", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400 inline-block shrink-0" />Squeeze Momentum
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showAO} onCheckedChange={(v) => toggleIndicator("showAO", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-400 inline-block shrink-0" />Awesome Oscillator
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showCMF} onCheckedChange={(v) => toggleIndicator("showCMF", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-green-500 inline-block shrink-0" />CMF
              <PeriodInput label="CMF period" value={periods.cmf} onChange={(v) => setPeriods((p) => ({ ...p, cmf: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showROC} onCheckedChange={(v) => toggleIndicator("showROC", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-500 inline-block shrink-0" />ROC
              <PeriodInput label="ROC period" value={periods.roc} onChange={(v) => setPeriods((p) => ({ ...p, roc: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showMomentum} onCheckedChange={(v) => toggleIndicator("showMomentum", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-500 inline-block shrink-0" />Momentum
              <PeriodInput label="Momentum period" value={periods.mom} onChange={(v) => setPeriods((p) => ({ ...p, mom: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showTRIX} onCheckedChange={(v) => toggleIndicator("showTRIX", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-teal-400 inline-block shrink-0" />TRIX
              <PeriodInput label="TRIX period" value={periods.trix} onChange={(v) => setPeriods((p) => ({ ...p, trix: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showChop} onCheckedChange={(v) => toggleIndicator("showChop", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400 inline-block shrink-0" />Choppiness
              <PeriodInput label="Choppiness period" value={periods.chop} onChange={(v) => setPeriods((p) => ({ ...p, chop: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showHV} onCheckedChange={(v) => toggleIndicator("showHV", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-400 inline-block shrink-0" />Historical volatility
              <PeriodInput label="Historical volatility period" value={periods.hv} onChange={(v) => setPeriods((p) => ({ ...p, hv: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showVortex} onCheckedChange={(v) => toggleIndicator("showVortex", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-green-500 inline-block shrink-0" />Vortex
              <PeriodInput label="Vortex period" value={periods.vortex} onChange={(v) => setPeriods((p) => ({ ...p, vortex: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showFisher} onCheckedChange={(v) => toggleIndicator("showFisher", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-fuchsia-400 inline-block shrink-0" />Fisher
              <PeriodInput label="Fisher period" value={periods.fisher} onChange={(v) => setPeriods((p) => ({ ...p, fisher: v }))} />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showKST} onCheckedChange={(v) => toggleIndicator("showKST", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-orange-500 inline-block shrink-0" />KST
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showCoppock} onCheckedChange={(v) => toggleIndicator("showCoppock", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-red-400 inline-block shrink-0" />Coppock
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showAD} onCheckedChange={(v) => toggleIndicator("showAD", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-lime-500 inline-block shrink-0" />A/D Line
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={indicators.showPVT} onCheckedChange={(v) => toggleIndicator("showPVT", v)} className="text-xs gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-400 inline-block shrink-0" />PVT
            </DropdownMenuCheckboxItem>
            {activePaneControls.length > 0 && (
              <>
                <DropdownMenuSeparator className="bg-border-default" />
                <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Pane size</DropdownMenuLabel>
                <div className="space-y-1 px-2 pb-1" role="group" aria-label="Indicator pane size controls">
                  {activePaneControls.map((pane) => (
                    <div key={pane.scaleId} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-xs text-text-secondary">{pane.label}</span>
                      <div className="grid grid-cols-3 rounded border border-border-default bg-surface-base p-0.5" role="group" aria-label={`${pane.label} pane size`}>
                        {FLINT_CHART_INDICATOR_PANE_SIZE_OPTIONS.map((size) => {
                          const active = pane.size === size;
                          return (
                            <button
                              key={size}
                              type="button"
                              aria-label={`Set ${pane.label} pane to ${FLINT_CHART_INDICATOR_PANE_SIZE_LABELS[size]}`}
                              aria-pressed={active}
                              title={FLINT_CHART_INDICATOR_PANE_SIZE_LABELS[size]}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                setIndicatorPaneSize(pane.scaleId, size);
                              }}
                              className={`h-5 w-6 rounded text-xxs font-semibold leading-none transition-colors ${
                                active
                                  ? "bg-accent text-accent-foreground"
                                  : "text-text-muted hover:bg-surface-hover hover:text-text-primary"
                              }`}
                            >
                              {FLINT_CHART_INDICATOR_PANE_SIZE_SHORT_LABELS[size]}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {studiesPlacement(workspaceWidth) === "separate" ? <ChartStudiesMenu /> : null}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              title="Chart display settings"
              className="flex items-center justify-center w-6 h-6 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
              aria-label="Open chart display settings"
            >
              <SlidersHorizontal size={12} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44 bg-surface-card border-border-default text-text-primary">
            <DropdownMenuLabel className="text-xs text-text-muted uppercase tracking-wider px-2 py-1">Chart display</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={chartDisplaySettings.gridVisible}
              onCheckedChange={(checked) => setChartDisplaySettings((prev) => ({ ...prev, gridVisible: checked === true }))}
              onSelect={(event) => event.preventDefault()}
              className="text-xs gap-2"
            >
              Grid
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={chartDisplaySettings.crosshairVisible}
              onCheckedChange={(checked) => setChartDisplaySettings((prev) => ({ ...prev, crosshairVisible: checked === true }))}
              onSelect={(event) => event.preventDefault()}
              className="text-xs gap-2"
            >
              Crosshair
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={chartDisplaySettings.wheelZoom}
              onCheckedChange={(checked) => setChartDisplaySettings((prev) => ({ ...prev, wheelZoom: checked === true }))}
              onSelect={(event) => event.preventDefault()}
              className="text-xs gap-2"
            >
              Wheel zoom
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={chartDisplaySettings.dragScroll}
              onCheckedChange={(checked) => setChartDisplaySettings((prev) => ({ ...prev, dragScroll: checked === true }))}
              onSelect={(event) => event.preventDefault()}
              className="text-xs gap-2"
            >
              Drag scroll
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Indicator settings modal trigger */}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIndicatorModalOpen(true)}
          title="Indicator settings"
          className="flex items-center justify-center w-6 h-6 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
          aria-label="Open indicator settings"
        >
          <Settings2 size={12} />
        </Button>

        {/* Task A: Replay toggle */}
        <Button
          variant="ghost"
          onClick={isReplaying ? exitReplay : enterReplay}
          title={isReplaying ? "Exit replay mode" : "Replay loaded OHLCV bars"}
          disabled={barsRef.current.length === 0}
          className={`flex items-center gap-1 px-2 py-1 h-auto rounded text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            isReplaying
              ? "bg-accent/15 text-accent border border-accent/40"
              : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
          }`}
        >
          <History size={11} />
          <span>Replay</span>
        </Button>

        <div className="w-px h-4 bg-border-default mx-0.5" />

        {/* Drawing count + undo/clear in the header */}
        {drawingCount > 0 && (
          <>
            <Button variant="ghost" onClick={handleUndoLastDrawing} title="Undo last drawing" className="flex items-center gap-1 px-2 py-1 h-auto rounded text-xs text-text-secondary hover:text-loss hover:bg-surface-hover transition-colors">
              <X size={10} /><span>Undo</span>
            </Button>
            {drawingCount > 1 && (
              <Button variant="ghost" onClick={handleClearAllDrawings} title="Clear all drawings" className="flex items-center gap-1 px-2 py-1 h-auto rounded text-xs text-text-secondary hover:text-loss hover:bg-surface-hover transition-colors">
                <Trash2 size={10} /><span>Clear</span>
              </Button>
            )}
          </>
        )}

        <FlintChartDrawStatus<DrawToolType>
          drawMode={drawMode}
          drawingCount={drawingCount}
          pendingPoint={pendingPoint}
          pendingPoints={pendingPoints}
          awaitingText={awaitingText}
          twoClickTools={FLINT_CHART_TWO_CLICK_TOOLS}
          threeClickTools={FLINT_CHART_THREE_CLICK_TOOLS}
          className="ml-1"
        />

        {selectedDrawing && selectedDrawingStyle && (
          <FlintChartDrawingInspector<Time>
            drawing={selectedDrawing}
            value={selectedDrawingStyle}
            onStyleChange={handleDrawingStyleChange}
            onToggleHidden={handleSelectedDrawingHiddenChange}
            onToggleLocked={handleSelectedDrawingLockedChange}
            onDeleteDrawing={deleteDrawingById}
            className="ml-auto"
          />
        )}

        <FlintChartDrawingList<Time>
          drawings={drawings}
          selectedDrawingId={selectedDrawingId}
          onSelectDrawing={handleSelectDrawing}
          onDeleteDrawing={deleteDrawingById}
          className={selectedDrawing ? "max-w-full flex-1" : "ml-auto max-w-full flex-1"}
        />
      </div>

      <div className="ft-chart-order-row flex min-h-10 min-w-0 items-center px-2 bg-surface-base border-b border-border-default shrink-0">
        <ChartOrderEntryGroup {...chartOrderChrome} />
      </div>

      {/* Chart area — DrawingToolbar on left, canvas on right */}
      </div>
      <div
        className={`flex flex-1 min-h-0 overflow-hidden ${
          workspaceLayout.compact ? "flex-col" : "flex-row"
        }`}
      >
        <FlintChartDrawingToolbar<DrawToolType>
          drawMode={drawMode}
          onToggle={toggleDrawMode}
          onClearAll={handleClearAllDrawings}
          onHideAll={handleToggleAllDrawingsHidden}
          onLockAll={handleToggleAllDrawingsLocked}
          drawingsHidden={drawingsHidden}
          drawingsLocked={drawingsLocked}
          orientation={workspaceLayout.toolbarOrientation}
        />
        <div className="relative flex-1 min-h-0 min-w-0">
          <div
            ref={containerRef}
            className="w-full h-full"
            style={{ cursor: drawMode !== null ? "crosshair" : "default" }}
          />
          <IndicatorPaneResizeOverlay
            panes={activePaneControls}
            onResizeStart={handleIndicatorPaneResizeStart}
            onResizeNudge={handleIndicatorPaneResizeNudge}
          />
          {awaitingText !== null && (
            <TextInputOverlay onConfirm={handleTextConfirm} onCancel={handleTextCancel} />
          )}
          <ChartScalePlus {...chartOrderChrome} />
        </div>
        <ChartOrdersRail {...chartOrderChrome} />
      </div>

      {/* Task A: Replay control bar — only shown while replay mode is active */}
      {isReplaying && (
        <ReplayBar
          isPlaying={isPlaying}
          replayIndex={replayIndex}
          totalBars={replayTotalBars}
          replaySpeed={replaySpeed}
          onPlay={replayPlay}
          onPause={replayPause}
          onReset={replayReset}
          onSeek={replaySeek}
          onSetSpeed={replaySetSpeed}
          onExitReplay={exitReplay}
        />
      )}

      {/* Indicator settings modal */}
      <IndicatorSettingsModal
        open={indicatorModalOpen}
        onClose={() => setIndicatorModalOpen(false)}
        indicators={indicators}
        periods={periods}
        colors={indicatorColors}
        lineStyles={indicatorLineStyles}
        onApply={handleIndicatorApply}
      />
    </div>
  );
}

export default memo(ChartWidget);
