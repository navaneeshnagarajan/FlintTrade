/**
 * OrderPadWidget — standalone order entry pad for FlintTrade terminal.
 * Migrated to TSX — Phase 4 Batch 1.
 *
 * Features:
 *   - Debounced symbol search with autocomplete dropdown (searchSymbol API)
 *   - Exchange badge on selected symbol
 *   - Order type pills: MARKET | LIMIT | SL | SL-M
 *   - Transaction toggle: BUY (green) / SELL (red)
 *   - Product type pills: MIS | NRML | CNC
 *   - Quantity with +/- lot stepper
 *   - Price input (enabled only for LIMIT / SL)
 *   - Trigger Price input (enabled only for SL / SL-M)
 *   - Disclosed Qty optional input
 *   - Place Order button — color matches action, shows spinner while pending
 *   - Success / error toast after placement
 *   - Default: NIFTY, NSE, BUY, MIS, MARKET, qty 1
 *   - react-hook-form + zod validation
 *   - FDC3 channel follower — an unpinned pad prefills from (and follows)
 *     the instrument broadcast on its joined user channel; a pad opened
 *     with explicit symbol params (a CreateOrder intent) ignores channels.
 *     A quick-trade or CreateOrder retarget of a reused pad pins it the
 *     same way until the operator changes the symbol or closes the pad.
 */

import { useState, useEffect, useRef, useCallback, useMemo, memo, type KeyboardEvent } from "react";
import { useForm, Controller, type SubmitHandler, type Resolver } from "react-hook-form";
import { useAtomValue } from "jotai";
import { useModeStore } from "@/stores/modeStore";
import { brokerAccountKey, findBrokerAccountMatch, useBrokerStore } from "@/stores/brokerStore";
import { tickAtomFamily } from "@/atoms/marketAtoms";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Search,
  X,
  Plus,
  Minus,
  Loader2,
  CheckCircle2,
  AlertCircle,
  FileEdit,
  IndianRupee,
  Hash,
  Wallet,
  Target,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { searchSymbol, placeOrder, getPositionbook, getSymbol, OrderApiError } from "@/services/api";
import { emitNotification } from "@/components/NotificationCentre/useNotificationFeed";
import { capturedOrderOriginDisclosure } from "@/lib/orderErrorPresentation";
import { useMargin } from "@/hooks/useMargin";
import { useOrders } from "@/hooks/useOrders";
import { usePositions } from "@/hooks/usePositions";
import { usePracticeExits } from "@/hooks/usePracticeExits";
import { describeExit, legExitFor } from "@/lib/practiceExits";
import { PracticeExitDialog } from "@/widgets/trading/Positions/PracticeExitDialog";
import { useAccountReadContext } from "@/hooks/useAccountReadsEnabled";
import {
  contractHasOpenExit,
  exitAlreadyPendingMessage,
  orderRefusalMessage,
} from "@/widgets/trading/Positions/positionReconcile";
import { useBrokerCapabilities } from "@/hooks/useBrokerCapabilities";
import { resolveAccountAuthorityIdentity, resolveDataScope, useDataScope } from "@/hooks/useDataScope";
import { capturedOrderTitle, nativeOrderErrorPresentation } from "@/lib/orderErrorPresentation";
import { presentSubmitError } from "@/lib/orderOutcome";
import { instrumentOrderKey, submitReplyWasLost } from "@/lib/orderSubmitGuard";
import { useOrderSubmitGuard } from "@/hooks/useOrderSubmitGuard";
import { OrderStatusUnknownLine } from "@/components/orders/OrderStatusUnknownLine";
import {
  checkLotMultiple,
  checkOrderEntryMode,
  checkOrderQuantityLimit,
  maxPlaceableQuantity,
  quantityAdmissionRefusal,
  quantityCapLabel,
  checkPriceForOrderType,
  OPTIONS_EXCHANGES,
} from "@/lib/orderGuards";
import { visiblePracticeFill, visiblePracticeRefusal } from "@/lib/practicePrice";
import { OrderRuleLine } from "@/components/orders/OrderRuleLine";
import { istMinutes } from "@/lib/ist";
import {
  brokerDisplayName,
  evaluateOrderRules,
  exitAdmission,
  exitOpenQuantity,
  hasBlockingRule,
  isOptionContract,
  ruleResultsFrom,
  type RuleResult,
} from "@/lib/orderRules";
import type { PlaceOrderParams } from "@/types/api";
import type { WidgetProps } from "@/types/widgets";
import { orderPadSessionBadge, tickKeyFor } from "@/lib/market";
import { muhuratAmoNote } from "@/lib/muhuratSession";
import {
  SESSION_OPEN_LABEL,
  optionPremiumHint,
  orderPadCtaLabel,
  orderSuccessNotificationBody,
  orderSuccessNotificationTitle,
  orderSuccessToast,
} from "@/lib/modeVocabulary";
import { LayaAdmissionNotice, LayaDegradedLimitsNote } from "@/components/orders/LayaAdmissionNotice";
import { AdmissionNoteField, admissionRationale } from "@/widgets/trading/AdmissionNoteField";
import { readOperatorIncident, useOperatorIncident } from "@/hooks/useOperatorIncident";
import { layaNoticeFromOrderError, type LayaAdmissionNotice as LayaNotice } from "@/lib/layaAdmission";
import { EXIT_REQUESTED, LAYA_DOWN_BANNER, ORDER_STATUS_UNKNOWN, liveWritesMuted } from "@/lib/operatorIncident";
import { captureOperatorIncidentScope, isOperatorIncidentScopeCurrent } from "@/lib/operatorIncidentScope";
import { noteObservedFailure, useOperatorSignalStore } from "@/stores/operatorSignalStore";
import { useChannelInstrument, useChannelMembership } from "@/services/fdc3/hooks";
import { PracticeOrderReviewStage } from "./PracticeOrderReviewStage";
import {
  createPracticeOrderReviewSnapshot,
  isPracticeOrderReviewCurrent,
  practiceOrderIntentIdentity,
  practiceReviewPlacedQuantity,
  type PracticeOrderReviewSnapshot,
} from "./practiceOrderReview";

// ─── Constants ────────────────────────────────────────────────────────────────

const ORDER_TYPES = ["MARKET", "LIMIT", "SL", "SL-M"] as const;
const PRODUCT_TYPES = ["MIS", "NRML", "CNC"] as const;

type OrderTypeValue = (typeof ORDER_TYPES)[number];
type ActionValue = "BUY" | "SELL";

const PRICE_ENABLED = new Set<OrderTypeValue>(["LIMIT", "SL"]);
const TRIGGER_ENABLED = new Set<OrderTypeValue>(["SL", "SL-M"]);

const DEBOUNCE_MS = 300;

// Documentation describes native behaviour, not a quote or a readiness grant.
const INDSTOCKS_MARKET_NOTICE = "INDstocks documents MARKET requests converting to LIMIT orders at the broker’s live price. The effective limit price is unknown until the broker reports it. Execution is not guaranteed.";
const INDSTOCKS_GTT_UNAVAILABLE = "GTT creation is unavailable in this Order Pad. INDstocks currently ignores trailing-stop fields; active trailing requests are refused, not treated as protection.";

function contractToken(value: string | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

function exitSideForQuantity(quantity: number): "BUY" | "SELL" | null {
  if (quantity > 0) return "SELL";
  if (quantity < 0) return "BUY";
  return null;
}

// Lot-size, price, mode and derivative-exchange rules live in
// @/lib/orderGuards so every order-entry surface refuses the same things for
// the same reasons. OPTIONS_EXCHANGES drives the premium prefill below.

// NOTE: A "strike offset" selector (ATM/ITMn/OTMn) previously lived here. It
// computed a strike from the OPTION CONTRACT'S OWN PREMIUM (mistaking it for
// the underlying spot) and wrote that strike-like number into the order's
// LIMIT/SL PRICE field — an economically absurd limit price. Until a genuine
// underlying-spot feed and option-symbol replacement (getOptionSymbol) are
// wired, the pad prefills the price field from the option's live premium
// instead, and no strike arithmetic touches the price field.

// ─── Zod schema ───────────────────────────────────────────────────────────────

const orderSchema = z.object({
  symbol: z.string().min(1, "Symbol required"),
  exchange: z.string().min(1),
  action: z.enum(["BUY", "SELL"]),
  orderType: z.enum(["MARKET", "LIMIT", "SL", "SL-M"]),
  product: z.enum(["MIS", "NRML", "CNC"]),
  qty: z.coerce.number().int().min(1, "Quantity must be at least 1"),
  price: z.number().min(0).optional(),
  trigPrice: z.number().min(0).optional(),
  discQty: z.number().int().min(0).optional(),
  note: z.string().max(4000).optional(),
});

type OrderFormValues = z.infer<typeof orderSchema>;

/** Lot, freeze, exchange-ceiling, unverified-lot, and server quantity refusals. */
const QUANTITY_CHECK_ERROR = "quantity-check";

// ─── Sub-components ───────────────────────────────────────────────────────────

interface PillGroupProps {
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  className?: string;
  label?: string;
}

function PillGroup({ value, options, onChange, className = "", label }: PillGroupProps) {
  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const idx = options.indexOf(value);
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      onChange(options[(idx + 1) % options.length]);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      onChange(options[(idx - 1 + options.length) % options.length]);
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className={`flex border border-border-default rounded overflow-hidden ${className}`}
    >
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          role="radio"
          aria-checked={value === opt}
          tabIndex={value === opt ? 0 : -1}
          onClick={() => onChange(opt)}
          className={`flex-1 h-8 text-xs font-medium transition-colors ${
            value === opt
              ? "bg-accent text-accent-foreground"
              : "bg-surface-hover text-text-secondary hover:text-text-primary hover:bg-surface-card"
          }`}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}

interface StepInputProps {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  errorId?: string;
  invalid?: boolean;
}

/**
 * Next quantity on the lot grid.
 *
 * Up is the next whole lot strictly above the value. Down is the next whole
 * lot strictly below it, which for an off-grid value is the nearest lot
 * below. The result is clamped to `[minimum, maximum]`.
 */
export function stepQuantityOnLotGrid(
  value: number,
  direction: "up" | "down",
  lot: number,
  minimum: number,
  maximum?: number,
): number {
  const step = Number.isFinite(lot) && lot > 0 ? Math.trunc(lot) : 1;
  const current = Number.isFinite(value) ? value : 0;
  const lotsBelow = Math.floor(current / step);
  const onGrid = current % step === 0;
  const raw = direction === "up"
    ? (lotsBelow + 1) * step
    : (onGrid ? lotsBelow - 1 : lotsBelow) * step;
  const bounded = Math.max(minimum, raw);
  return maximum != null ? Math.min(maximum, bounded) : bounded;
}

function StepInput({
  label,
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  disabled = false,
  placeholder = "",
  id,
  errorId,
  invalid = false,
}: StepInputProps) {
  function move(direction: "up" | "down") {
    const n = parseFloat(String(value)) || 0;
    onChange(String(stepQuantityOnLotGrid(n, direction, step, min, max)));
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    move(event.key === "ArrowUp" ? "up" : "down");
  }
  const numeric = parseFloat(String(value)) || 0;
  const atMax = stepQuantityOnLotGrid(numeric, "up", step, min, max) === numeric;

  return (
    <div className="flex flex-col gap-0.5">
      <label htmlFor={id} className="text-xxs text-text-muted uppercase tracking-wider">{label}</label>
      <div className="flex items-stretch h-8">
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => move("down")}
          disabled={disabled}
          aria-label={`Decrease ${label}`}
          className="w-8 h-8 flex items-center justify-center bg-surface-hover border border-r-0 border-border-default rounded-l rounded-r-none text-text-muted hover:text-text-primary hover:bg-surface-card transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Minus size={10} />
        </Button>
        <Input
          id={id}
          type="number"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={disabled}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={errorId}
          className="flex-1 min-w-0 bg-surface-hover border-y border-x-0 border-border-default rounded-none px-2 text-xs font-mono tabular-nums text-text-primary text-center focus-visible:ring-0 focus-visible:border-accent disabled:opacity-40 disabled:cursor-not-allowed placeholder:text-text-muted h-8"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => move("up")}
          disabled={disabled || atMax}
          aria-label={`Increase ${label}`}
          className="w-8 h-8 flex items-center justify-center bg-surface-hover border border-l-0 border-border-default rounded-r rounded-l-none text-text-muted hover:text-text-primary hover:bg-surface-card transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Plus size={10} />
        </Button>
      </div>
    </div>
  );
}

interface NumFieldProps {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  errorId?: string;
  invalid?: boolean;
}

function NumField({ label, value, onChange, disabled = false, placeholder = "", id, errorId, invalid = false }: NumFieldProps) {
  return (
    <div className="flex flex-col gap-0.5">
      <label htmlFor={id} className="text-xxs text-text-muted uppercase tracking-wider">{label}</label>
      <Input
        id={id}
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
        className="h-8 w-full bg-surface-hover border border-border-default rounded px-2 text-xs font-mono tabular-nums text-text-primary focus-visible:ring-0 focus-visible:border-accent disabled:opacity-30 disabled:cursor-not-allowed placeholder:text-text-muted"
      />
    </div>
  );
}

function ExchangeBadge({ exchange }: { exchange: string }) {
  return (
    <span className="px-1.5 py-0.5 text-xxs font-semibold rounded bg-accent/10 border border-accent/20 text-accent uppercase tracking-wider">
      {exchange}
    </span>
  );
}

interface ToastMsg {
  type: "success" | "error" | "unknown";
  text: string;
  scopeKey: string;
  retryable?: boolean;
  /** Set for a quantity-check refusal so an edit can dismiss it without reading the text. */
  kind?: typeof QUANTITY_CHECK_ERROR;
}

function Toast({ msg, announce = true }: { msg: ToastMsg | null; announce?: boolean }) {
  if (!msg) return null;
  const ok = msg.type === "success";
  const unknown = msg.type === "unknown";
  return (
    <div
      role={announce ? (unknown ? "status" : "alert") : undefined}
      aria-live={announce ? (unknown ? "polite" : "assertive") : undefined}
      data-testid="order-pad-outcome"
      className={`flex items-start gap-2 text-xs leading-tight ${
        unknown
          ? "text-warning"
          : ok
            ? "text-profit"
            : "text-loss"
      }`}
    >
      {unknown ? <AlertCircle size={13} aria-hidden="true" /> : ok ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertCircle size={13} aria-hidden="true" />}
      <span className="flex-1 min-w-0 leading-tight [overflow-wrap:anywhere]">{msg.text}</span>
    </div>
  );
}

// ─── Search suggestion shape ───────────────────────────────────────────────────
interface SymbolSuggestion {
  symbol?: string;
  ticker?: string;
  tradingsymbol?: string;
  exchange?: string;
  exch_seg?: string;
  name?: string;
  company_name?: string;
}

function suggestionSymbol(item: SymbolSuggestion): string {
  return (item.symbol ?? item.ticker ?? item.tradingsymbol ?? "").toUpperCase();
}

// ─── Main widget ──────────────────────────────────────────────────────────────

/** Prefill params carried by a `flinttrade:addWidget` orderpad request (W2). */
interface OrderPadPrefill {
  symbol?: string;
  exchange?: string;
  action?: "BUY" | "SELL";
  /** A quick-trade or "Exit now" opens a priced ticket; the user still presses Place. */
  orderType?: "LIMIT" | "SL";
  price?: number;
  qty?: number;
  product?: string;
  /** "Exit now": the ticket may only reduce the position, at most ``openQuantity``. */
  exitOnly?: boolean;
  openQuantity?: number;
}

/** The contract an "Exit now" ticket closes and the size open when it was opened. */
interface ExitTicketState {
  symbol: string;
  exchange: string;
  action: "BUY" | "SELL";
  openQuantity: number;
}

/** Symbol, exchange, and action used to ignore a repeated props sync. */
function contractKey(symbol: string, exchange: string): string {
  return symbol + "|" + exchange;
}

function prefillTargetKey(next: OrderPadPrefill): string {
  return `${next.symbol ?? ""}|${next.exchange ?? ""}|${next.action ?? ""}|${next.orderType ?? ""}|${next.price ?? ""}|${next.qty ?? ""}`;
}

/** Place-response fields the Practice fill sentence reads.
 *  Kept outside the submit callback so a type member is not a hook dependency.
 */
type PracticeFillResult = {
  message?: unknown;
};

const indstocksExecutionDisclosureSchema = z.looseObject({
  requested_type: z.enum(["MARKET", "LIMIT"]),
  effective_type: z.literal("LIMIT"),
  effective_limit_price: z.number().positive().nullable(),
  trailing_active: z.literal(false),
  limitations: z.array(z.string()),
});
type IndstocksExecutionDisclosure = z.infer<typeof indstocksExecutionDisclosureSchema>;
const indstocksDisclosureReceiptSchema = z.looseObject({
  execution_effects: indstocksExecutionDisclosureSchema,
});

function readIndstocksExecutionDisclosure(result: unknown, requestedType: string): IndstocksExecutionDisclosure | null {
  const parsed = indstocksDisclosureReceiptSchema.refine(
    ({ execution_effects }) => execution_effects.requested_type === requestedType,
  ).safeParse(result);
  // No missing-price/limitations defaults or coercion. The response transport
  // and original receipt retain all native evidence; this schema validates
  // only the documented disclosure fields and preserves unknown extensions.
  return parsed.success ? parsed.data.execution_effects : null;
}

function OrderPadWidget(props: WidgetProps) {
  // Optional prefill from a launcher (e.g. a CreateOrder intent or a
  // watchlist row-hover Buy/Sell). Only seeds the initial form; the user
  // still reviews and submits, and submission stays on the existing gated
  // placeOrder path.
  const prefill = (props.params ?? {}) as OrderPadPrefill;

  // FDC3 channel membership (Phase 2). A pad opened with an explicit
  // `symbol` param is PINNED: it joins no channel and ignores broadcasts
  // entirely, exactly as it ignored the global selection before. A reused
  // preset pad has no symbol param, so FlexLayout can keep `props.params`
  // stale after a quick-trade retarget; `eventPinned` holds that pin until
  // the operator changes the symbol or closes the pad. Otherwise the pad
  // reads its joined channel (red when params carry no `channel` key;
  // `channel: "none"` joins nothing) and the channel's instrument slots
  // between the params prefill and the NIFTY default.
  const [eventPinned, setEventPinned] = useState(false);
  const isPinned = prefill.symbol != null || eventPinned;
  const liveChannel = useChannelMembership(props.api.id, props.params);
  const channel = isPinned ? null : liveChannel;
  const channelInstrument = useChannelInstrument(channel);
  // Still read the live channel while pinned, so releasing the pin does not
  // treat the instrument already on the channel as a fresh broadcast.
  const liveInstrument = useChannelInstrument(liveChannel);

  const initialSymbol = prefill.symbol ?? channelInstrument?.symbol ?? "NIFTY";
  const initialExchange = prefill.exchange ?? channelInstrument?.exchange ?? "NSE";
  const initialAction: "BUY" | "SELL" = prefill.action === "SELL" ? "SELL" : "BUY";

  // Symbol search state (outside react-hook-form — ephemeral UI state)
  const [query, setQuery] = useState(initialSymbol);
  const [suggestions, setSuggestions] = useState<SymbolSuggestion[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchMiss, setSearchMiss] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  // Transient, response-bound disclosure only; never durable trading authority.
  const [nativeDisclosure, setNativeDisclosure] = useState<{
    scopeKey: string;
    orderId: string;
    effects: IndstocksExecutionDisclosure;
  } | null>(null);
  const dataScope = useDataScope();

  // Qty vs Fund mode toggle — "qty" = manual quantity, "fund" = enter INR amount and auto-calculate lots
  type InputMode = "qty" | "fund";
  const [inputMode, setInputMode] = useState<InputMode>("qty");

  // "Calculate from capital" state — user types an INR amount, qty is auto-calculated
  const [capitalAmount, setCapitalAmount] = useState("");

  // Lot size for the current symbol (0 = no lot constraint, e.g. equities).
  // Populated automatically via getSymbol when the symbol or exchange changes.
  const [lotSize, setLotSize] = useState(0);
  // Whether the lot size was actually confirmed by a symbol lookup. Derivative
  // exchanges (NFO/BFO/MCX/CDS) refuse to submit while this is false.
  const [lotSizeKnown, setLotSizeKnown] = useState(false);
  // Freeze from the selected contract. Null falls back to the NSE index table.
  const [brokerFreezeQty, setBrokerFreezeQty] = useState<number | null>(null);

  const searchRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastParamsRef = useRef<PlaceOrderParams | null>(null);
  const lastSubmissionModeRef = useRef<"practice" | "live" | null>(null);
  const lastExitRef = useRef(false);
  const practiceConfirmInFlightRef = useRef(false);
  const suppressedChannelInstrumentRef = useRef<ReturnType<typeof useChannelInstrument>>(null);

  // Practice review/confirm state — paper path for Practice and Explore.
  // The snapshot is immutable; edits or a switch to Live invalidate it.
  const [practiceReview, setPracticeReview] = useState<PracticeOrderReviewSnapshot | null>(null);
  const [admission, setAdmission] = useState<LayaNotice | null>(null);
  const practiceReviewRef = useRef<PracticeOrderReviewSnapshot | null>(null);
  practiceReviewRef.current = practiceReview;

  const {
    control,
    getValues,
    handleSubmit,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<OrderFormValues>({
    // zod v4 + @hookform/resolvers v5 type mismatch with z.coerce — safe at runtime
    resolver: zodResolver(orderSchema) as unknown as Resolver<OrderFormValues>,
    defaultValues: {
      symbol: initialSymbol,
      exchange: initialExchange,
      action: initialAction,
      orderType: "MARKET",
      product: "MIS",
      qty: 1,
      price: undefined,
      trigPrice: undefined,
      discQty: undefined,
      note: "",
    },
  });

  const [exitTicket, setExitTicket] = useState<ExitTicketState | null>(null);
  // The warn shown after an exit ticket's quantity was cut, until the quantity changes again.
  const [exitNotice, setExitNotice] = useState<{ qty: number; results: RuleResult[] } | null>(null);
  const appliedTargetRef = useRef("");
  // Contract whose order type came from a prefill, so the option default below
  // leaves it alone.
  const prefilledOrderTypeRef = useRef("");
  // Contract of an exit ticket that prefilled its quantity; the lot lookup leaves that quantity alone.
  const exitTicketQtyRef = useRef<string | null>(null);
  const appliedNonceRef = useRef("");
  const applyPrefill = useCallback((
    next: OrderPadPrefill,
    options?: { nonce?: string; pin?: boolean },
  ) => {
    if (!next.symbol) return;
    const nonce = options?.nonce;
    const targetKey = prefillTargetKey(next);
    const prefilledQty = typeof next.qty === "number" && Number.isInteger(next.qty) && next.qty > 0;
    exitTicketQtyRef.current = next.exitOnly && prefilledQty
      ? contractKey(next.symbol, next.exchange ?? "")
      : null;
    // Props sync dedupes on the target so a stale preset re-render does not
    // wipe a local edit. An explicit event dedupes on its nonce, so the same
    // symbol/exchange/action applies again after the operator edits the pad.
    if (nonce) {
      if (appliedNonceRef.current === nonce) return;
      appliedNonceRef.current = nonce;
    } else if (appliedTargetRef.current === targetKey) {
      return;
    }
    appliedTargetRef.current = targetKey;
    if (options?.pin) setEventPinned(true);
    setValue("symbol", next.symbol);
    if (next.exchange) setValue("exchange", next.exchange);
    if (next.action === "BUY" || next.action === "SELL") setValue("action", next.action);
    if (next.orderType === "LIMIT" || next.orderType === "SL") {
      prefilledOrderTypeRef.current = `${next.exchange ?? ""}:${next.symbol}`;
      setValue("orderType", next.orderType);
    }
    if (typeof next.price === "number" && Number.isFinite(next.price) && next.price > 0) {
      setValue("price", next.price);
    }
    if (typeof next.qty === "number" && Number.isInteger(next.qty) && next.qty > 0) setValue("qty", next.qty);
    if (next.product === "MIS" || next.product === "NRML" || next.product === "CNC") setValue("product", next.product);
    const exitOpen = next.openQuantity;
    setExitTicket(
      next.exitOnly && (next.action === "BUY" || next.action === "SELL")
        && typeof exitOpen === "number" && Number.isInteger(exitOpen) && exitOpen >= 0
        ? { symbol: next.symbol, exchange: next.exchange ?? "", action: next.action, openQuantity: exitOpen }
        : null,
    );
    setExitNotice(null);
    setQuery(next.symbol);
    setSearchMiss(null);
    setSearchOpen(false);
  }, [setValue]);

  const prefillSymbol = prefill.symbol;
  const prefillExchange = prefill.exchange;
  const prefillAction = prefill.action;
  const prefillOrderType = prefill.orderType;
  const prefillPrice = prefill.price;
  const prefillQty = prefill.qty;
  const prefillProduct = prefill.product;
  const prefillExitOnly = prefill.exitOnly;
  const prefillOpenQuantity = prefill.openQuantity;
  useEffect(() => {
    applyPrefill({
      symbol: prefillSymbol,
      exchange: prefillExchange,
      action: prefillAction,
      orderType: prefillOrderType,
      price: prefillPrice,
      qty: prefillQty,
      product: prefillProduct,
      exitOnly: prefillExitOnly,
      openQuantity: prefillOpenQuantity,
    });
  }, [
    applyPrefill, prefillSymbol, prefillExchange, prefillAction, prefillOrderType, prefillPrice, prefillQty,
    prefillProduct, prefillExitOnly, prefillOpenQuantity,
  ]);

  // Fired by retargetOrderPad. The docking library does not re-render a tab
  // whose node object is unchanged, so props.params stay stale. The nonce is
  // the event's identity: a repeated quick-trade of the same target still
  // applies, and the pad pins so a later channel or preset sync cannot
  // replace that retarget.
  useEffect(() => {
    function onPrefill(event: Event) {
      const detail = (event as CustomEvent<{
        tabId?: string;
        params?: OrderPadPrefill;
        nonce?: string;
      }>).detail;
      if (!detail || detail.tabId !== props.api.id || !detail.params) return;
      applyPrefill(detail.params, { nonce: detail.nonce, pin: true });
    }
    window.addEventListener("flinttrade:orderPadPrefill", onPrefill);
    return () => window.removeEventListener("flinttrade:orderPadPrefill", onPrefill);
  }, [applyPrefill, props.api.id]);

  const orderType = watch("orderType") as OrderTypeValue;
  const action = watch("action") as ActionValue;
  const symbol = watch("symbol");
  const exchange = watch("exchange");
  const qty = watch("qty");
  const product = watch("product");
  const price = watch("price");
  const trigPrice = watch("trigPrice");
  const discQty = watch("discQty");
  const note = watch("note");

  // Quantity-check refusals (lot multiple, freeze, exchange ceiling, unverified
  // lot, server admission) are decided on Buy/Sell, not while the operator
  // types. Any of them clears as soon as the quantity or the instrument
  // changes; the next press runs the check again.
  const quantityScopeRef = useRef({ qty, symbol, exchange });
  useEffect(() => {
    const previous = quantityScopeRef.current;
    const changed = previous.qty !== qty
      || previous.symbol !== symbol
      || previous.exchange !== exchange;
    quantityScopeRef.current = { qty, symbol, exchange };
    if (!changed) return;
    if (errors.qty?.type === QUANTITY_CHECK_ERROR) clearErrors("qty");
    setToast((current) => {
      if (current?.kind !== QUANTITY_CHECK_ERROR) return current;
      clearTimeout(toastTimerRef.current);
      return null;
    });
  }, [clearErrors, errors.qty, exchange, qty, symbol]);
  const appMode = useModeStore((s) => s.mode);
  const selectedNativeBroker = useBrokerStore((s) => {
    const selected = findBrokerAccountMatch(s.accounts, s.activeAccountId);
    return selected?.source === "native" && s.activeAccountId === brokerAccountKey(selected)
      ? selected.broker
      : null;
  });
  // A disconnected selection may still explain availability. placeOrder keeps
  // the real native-write guard; this notice never authorises a submission.
  const discloseIndstocks = appMode === "live" && selectedNativeBroker === "indmoney";
  const gttUnavailableMessage = discloseIndstocks ? INDSTOCKS_GTT_UNAVAILABLE : "GTT orders aren't supported right now.";
  const accountReadContext = useAccountReadContext();
  const { data: openPositions } = usePositions({
    enabled: appMode === "practice" || appMode === "live",
  });
  const { data: openOrders } = useOrders({
    enabled: appMode === "practice" || appMode === "live",
  });
  const openPosition = (openPositions ?? []).find((row) =>
    contractToken(row.symbol) === contractToken(symbol)
    && contractToken(row.exchange) === contractToken(exchange)
    && contractToken(row.product || "MIS") === contractToken(product || "MIS")
    && row.quantity !== 0
  );
  const openQty = openPosition ? Math.abs(openPosition.quantity) : 0;
  const practiceExitLeg = appMode === "practice" && openPosition
    ? { symbol: openPosition.symbol, exchange: openPosition.exchange, product: openPosition.product || "MIS" }
    : null;
  const { exits: practiceExits, refetch: refetchPracticeExits } = usePracticeExits(practiceExitLeg !== null);
  const practiceExit = practiceExitLeg ? legExitFor(practiceExits, practiceExitLeg) : undefined;
  const [practiceExitOpen, setPracticeExitOpen] = useState(false);
  const exitSide = openPosition ? exitSideForQuantity(openPosition.quantity) : null;
  const exitAlreadyPending = openPosition != null && contractHasOpenExit(openPosition, openOrders ?? []);
  const exitActive = exitTicket != null
    && contractToken(exitTicket.symbol) === contractToken(symbol)
    && contractToken(exitTicket.exchange) === contractToken(exchange)
    && exitTicket.action === action;
  // An exit ticket follows the polled position once it has loaded; a flat book means closed.
  const exitOpen = !exitActive
    ? null
    : openPositions === undefined
      ? exitTicket.openQuantity
      : exitSide === action ? openQty : 0;
  // Close caps the ticket only on the side that reduces this contract.
  const closeCap = exitOpen != null && exitOpen > 0
    ? exitOpen
    : exitSide != null && action === exitSide && openQty > 0 ? openQty : null;

  const noteExitCap = useCallback((requested: number, cap: number) => {
    if (!exitActive || requested <= cap) return;
    const { results } = exitAdmission({
      symbol, exchange, action, quantity: requested, netQuantity: action === "SELL" ? cap : -cap,
    });
    setExitNotice({ qty: cap, results });
  }, [action, exchange, exitActive, symbol]);

  useEffect(() => {
    if (closeCap == null || !Number.isFinite(qty) || qty <= closeCap) return;
    noteExitCap(qty, closeCap);
    setValue("qty", closeCap, { shouldValidate: true });
  }, [closeCap, noteExitCap, qty, setValue]);

  useEffect(() => {
    setAdmission((current) => {
      if (current?.kind === "clamp" && current.appliedQuantity === qty) return current;
      return null;
    });
  }, [symbol, exchange, action, orderType, product, qty, price, trigPrice, discQty, note]);

  const priceEnabled = PRICE_ENABLED.has(orderType);
  const triggerEnabled = TRIGGER_ENABLED.has(orderType);
  const isBuy = action === "BUY";

  // Live LTP for the selected symbol — used by the capital-to-quantity calculator.
  // Key format: "{exchange}:{symbol}" — matches the WS bridge and REST fallback
  // atom keys, with bare index names normalised to their *_INDEX exchange
  // (without this the default NIFTY read "NSE:NIFTY", which nothing writes,
  // so the LTP sat at 0 and the capital→qty calculator stayed inert).
  const tickKey = tickKeyFor(symbol, exchange);
  const tick = useAtomValue(tickAtomFamily(tickKey));
  const ltp = tick?.ltp ?? 0;

  // Options-specific: the tick for an NFO/BFO contract IS the option premium.
  const isOptionsExchange = OPTIONS_EXCHANGES.has(exchange);

  // Options are never sent at market. Picking an option contract moves a
  // market or stop-market ticket to its limit form once per contract; choosing
  // MARKET again afterwards shows the refusal instead of changing it back.
  const optionDefaultKeyRef = useRef("");
  useEffect(() => {
    if (!isOptionContract(symbol, exchange)) return;
    const key = `${exchange}:${symbol}`;
    if (optionDefaultKeyRef.current === key) return;
    optionDefaultKeyRef.current = key;
    if (prefilledOrderTypeRef.current === key) return;
    const current = getValues("orderType");
    if (current === "MARKET") setValue("orderType", "LIMIT");
    else if (current === "SL-M") setValue("orderType", "SL");
  }, [exchange, getValues, setValue, symbol]);

  const ruleBroker = useBrokerStore((s) => (
    appMode === "live" ? resolveAccountAuthorityIdentity({ ...s, mode: appMode }).brokerType : "practice"
  ));
  const ruleResults = useMemo<RuleResult[]>(() => evaluateOrderRules({
    symbol,
    exchange,
    orderType,
    action,
    price: PRICE_ENABLED.has(orderType) ? (price ?? null) : null,
    triggerPrice: TRIGGER_ENABLED.has(orderType) ? (trigPrice ?? null) : null,
    lastPrice: ltp > 0 ? ltp : null,
    broker: ruleBroker,
    brokerName: brokerDisplayName(ruleBroker),
    product,
    // Re-read on every tick or edit, which is often enough for a minute clock.
    atMinutes: istMinutes(),
    quantity: Number.isFinite(qty) ? qty : null,
    exitOnly: exitActive,
    openQuantity: exitOpen,
  }), [action, exchange, exitActive, exitOpen, ltp, orderType, price, product, qty, ruleBroker, symbol, trigPrice]);
  const ruleBlocked = hasBlockingRule(ruleResults);
  // A server or broker refusal of the last press, shown on the same line until
  // the order changes.
  const [submitRefusal, setSubmitRefusal] = useState<{ results: RuleResult[]; text: string } | null>(null);
  useEffect(() => {
    setSubmitRefusal(null);
  }, [symbol, exchange, action, orderType, product, qty, price, trigPrice]);
  const exitNoticeResults = exitActive && exitNotice && exitNotice.qty === qty ? exitNotice.results : [];
  const lineResults = submitRefusal?.results.length
    ? submitRefusal.results
    : [...ruleResults, ...exitNoticeResults.filter((item) => !ruleResults.some((r) => r.rule_id === item.rule_id))];

  // Follow the joined channel: a fresh broadcast retargets the pad exactly
  // like picking the instrument from the search dropdown. The effect keys on
  // the broadcast object's identity, so an instrument already sitting on the
  // channel never re-asserts itself over a later local pick — local pick
  // beats stale channel context — while every NEW broadcast wins. Pinned
  // pads read a null channel and never enter. The truthiness guards keep the
  // form safe should a malformed context ever reach the channel atom.
  useEffect(() => {
    if (isPinned || !channelInstrument) return;
    if (channelInstrument === suppressedChannelInstrumentRef.current) return;
    suppressedChannelInstrumentRef.current = null;
    const { symbol: chSymbol, exchange: chExchange } = channelInstrument;
    if (!chSymbol || !chExchange) return;
    setValue("symbol", chSymbol);
    // An exchange-only prefill (params.exchange with no symbol) is still a
    // pin for the VENUE — params beat channels in every branch (Phase 2
    // audit finding); the metadata lookup fails closed on a mismatch.
    if (prefill.exchange == null) setValue("exchange", chExchange);
    setQuery(chSymbol);
  }, [isPinned, channelInstrument, setValue, prefill.exchange]);

  // Fetch instrument metadata when symbol or exchange changes and auto-fill lot size.
  // A lot belongs to this exact contract: different expiries can have different
  // sizes. Reset BEFORE the lookup so a failed fetch cannot leave a stale lot
  // from the previous instrument or accept a nearby underlying's contract.
  // Re-read on selection changes; an underlying-cache refresh is not evidence
  // of a change to this selected contract's metadata.
  useEffect(() => {
    if (!symbol || !exchange) {
      setBrokerFreezeQty(null);
      return;
    }
    let cancelled = false;
    setLotSize(0);
    setLotSizeKnown(false);
    setBrokerFreezeQty(null);
    const result = getSymbol(symbol, exchange);
    if (!result || typeof result.then !== "function") return;
    result.then((info) => {
        if (cancelled) return;
        if (contractToken(info.symbol) !== contractToken(symbol)
          || contractToken(info.exchange) !== contractToken(exchange)) return;
        // Coerce defensively — some adapters send numerics as strings.
        const ls = Number(info.lotsize ?? 0);
        if (Number.isFinite(ls) && ls > 0) {
          setLotSize(ls);
          setLotSizeKnown(true);
          if (exitTicketQtyRef.current !== contractKey(symbol, exchange)) {
            setValue("qty", ls, { shouldValidate: true });
          }
        }
        const rawFreeze = info.freezeQty ?? info.freeze_qty;
        const freeze = typeof rawFreeze === "number" ? rawFreeze : Number(rawFreeze);
        if (Number.isInteger(freeze) && freeze > 0) setBrokerFreezeQty(freeze);
      })
      .catch(() => {
        // Symbol not found or API unavailable — lot size stays unknown, and
        // derivative-exchange submissions are blocked until a lookup succeeds.
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, exchange, setValue]);

  // When the user types an INR capital amount, auto-calculate quantity.
  // If lotSize > 0 the quantity is rounded down to the nearest lot:
  //   lots = floor(amount / (ltp * lotSize)),  qty = lots * lotSize
  // Also clears the capital field when qty is edited manually.
  const handleCapitalChange = useCallback(
    (raw: string) => {
      setCapitalAmount(raw);
      const amount = parseFloat(raw);
      if (!isNaN(amount) && amount > 0 && ltp > 0) {
        let calculated: number;
        if (lotSize > 0) {
          const lots = Math.floor(amount / (ltp * lotSize));
          calculated = lots * lotSize;
        } else {
          calculated = Math.floor(amount / ltp);
        }
        if (calculated >= 1) {
          const placeable = lotSize > 0 ? maxPlaceableQuantity(symbol, lotSize, brokerFreezeQty) : null;
          const caps = [closeCap, placeable != null && placeable > 0 ? placeable : null]
            .filter((value): value is number => value != null);
          const capped = caps.length > 0 ? Math.min(calculated, ...caps) : calculated;
          if (capped >= 1) setValue("qty", capped);
        }
      }
    },
    [brokerFreezeQty, closeCap, ltp, lotSize, setValue, symbol],
  );

  const handleQtyChange = useCallback(
    (v: string, fieldOnChange: (n: number) => void) => {
      // Manual qty edit clears the capital field to avoid confusion
      setCapitalAmount("");
      const parsed = Number(v);
      if (!Number.isFinite(parsed)) {
        fieldOnChange(parsed);
        return;
      }
      if (closeCap != null) noteExitCap(parsed, closeCap);
      fieldOnChange(closeCap != null ? Math.min(parsed, closeCap) : parsed);
    },
    [closeCap, noteExitCap],
  );

  // Broker capabilities — used to hide product for crypto, show dynamic exchanges
  const { data: brokerCaps } = useBrokerCapabilities();
  const isCryptoBroker = brokerCaps?.broker_type === "crypto";

  // Live margin requirement — enabled only when symbol + qty are set
  const { data: marginData, isFetching: marginFetching } = useMargin(
    symbol,
    exchange,
    qty,
    product,
    action,
    !!symbol && qty > 0,
  );

  // Close dropdown on outside click
  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  // Debounced symbol search
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (!q || q === symbol) {
      setSuggestions([]);
      setSearchOpen(false);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const result = await searchSymbol(q);
        const list = Array.isArray(result) ? result : [];
        setSuggestions(list.slice(0, 8) as SymbolSuggestion[]);
        setSearchOpen(list.length > 0);
      } catch {
        setSuggestions([]);
        setSearchOpen(false);
      } finally {
        setSearching(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, symbol]);

  // Clear price/trigger when order type changes to non-requiring types
  useEffect(() => {
    if (!priceEnabled) setValue("price", undefined);
    if (!triggerEnabled) setValue("trigPrice", undefined);
  }, [orderType, priceEnabled, triggerEnabled, setValue]);

  // For a LIMIT/SL options order, prefill the empty price field with the
  // contract's live premium (its own LTP) — never a strike value. Prefills at
  // most once per contract/order-type so a user-typed price is never clobbered.
  const premiumPrefillKeyRef = useRef("");
  useEffect(() => {
    if (!isOptionsExchange || !priceEnabled || ltp <= 0) return;
    const key = `${exchange}:${symbol}:${orderType}`;
    if (premiumPrefillKeyRef.current === key) return;
    if (price == null || price === 0) {
      setValue("price", ltp);
      premiumPrefillKeyRef.current = key;
    }
  }, [isOptionsExchange, priceEnabled, ltp, exchange, symbol, orderType, price, setValue]);

  const handleSelect = useCallback(
    (item: SymbolSuggestion) => {
      const sym = item.symbol ?? item.ticker ?? item.tradingsymbol ?? "";
      const exch = item.exchange ?? item.exch_seg ?? "NSE";
      if (eventPinned && sym.toUpperCase() !== symbol.trim().toUpperCase()) {
        suppressedChannelInstrumentRef.current = liveInstrument;
        setEventPinned(false);
      }
      setValue("symbol", sym);
      setValue("exchange", exch);
      setQuery(sym);
      setSuggestions([]);
      setSearchOpen(false);
    },
    [eventPinned, liveInstrument, setValue, symbol],
  );

  const handleClearSearch = useCallback(() => {
    setQuery("");
    setSuggestions([]);
    setSearchOpen(false);
    setSearchMiss(null);
  }, []);

  const commitTypedSymbol = useCallback(async (): Promise<boolean> => {
    const q = query.trim().toUpperCase();
    if (!q || q === symbol.trim().toUpperCase()) {
      setSearchMiss(null);
      setSearchOpen(false);
      return q.length > 0;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    let list = suggestions;
    const already = list.find((item) => suggestionSymbol(item) === q);
    if (!already) {
      setSearching(true);
      try {
        const result = await searchSymbol(q);
        list = (Array.isArray(result) ? result : []).slice(0, 8) as SymbolSuggestion[];
        setSuggestions(list);
      } catch {
        list = [];
        setSuggestions([]);
      } finally {
        setSearching(false);
      }
    }
    const exact = list.find((item) => suggestionSymbol(item) === q);
    if (exact) {
      handleSelect(exact);
      setSearchMiss(null);
      return true;
    }
    setSearchOpen(false);
    setSearchMiss(q);
    return false;
  }, [handleSelect, query, suggestions, symbol]);

  const showToast = useCallback((
    type: "success" | "error" | "unknown",
    text: string,
    ms = 4000,
    _retryable = false,
    kind?: typeof QUANTITY_CHECK_ERROR,
  ) => {
    clearTimeout(toastTimerRef.current);
    setToast({ type, text, retryable: false, kind, scopeKey: resolveDataScope({
      ...useBrokerStore.getState(), mode: useModeStore.getState().mode,
    }) });
    toastTimerRef.current = setTimeout(() => setToast(null), ms);
  }, []);

  useEffect(() => {
    setNativeDisclosure(null);
    lastParamsRef.current = null;
    lastSubmissionModeRef.current = null;
    lastExitRef.current = false;
  }, [dataScope]);

  useEffect(() => {
    return () => clearTimeout(toastTimerRef.current);
  }, []);

  // Shared single-flight and lost-submit lock, the same one the fast paths use.
  const submitGuard = useOrderSubmitGuard();
  const { submit: guardSubmit, isLocked: isSubmitLocked } = submitGuard;
  const padKey = instrumentOrderKey(exchange, symbol);
  const padLocked = isSubmitLocked(padKey);
  const padStatusUnknown = submitGuard.isUnknown(padKey);

  const submitOrder = useCallback(async (
    params: Readonly<PlaceOrderParams>,
    authority?: { mode: "practice" | "live" },
    options?: { exit?: boolean },
  ): Promise<boolean> => {
    const incidentScope = captureOperatorIncidentScope();
    const submissionMode = useModeStore.getState().mode;
    if (submissionMode === "unavailable") {
      showToast("error", "Unavailable. No order was sent.", 6000);
      return false;
    }
    const lockKey = instrumentOrderKey(params.exchange, params.symbol);
    // One place request per intent: a second submit while the first is in
    // flight, or while a lost one is unsettled, sends nothing.
    if (isSubmitLocked(lockKey)) return false;
    const submissionScope = resolveDataScope({ ...useBrokerStore.getState(), mode: submissionMode });
    const submissionIdentity = resolveAccountAuthorityIdentity({ ...useBrokerStore.getState(), mode: submissionMode });
    setNativeDisclosure(null);
    setLoading(true);
    try {
      const submitted = await guardSubmit(
        { key: lockKey, symbol: params.symbol, exchange: params.exchange, action: params.action, quantity: params.quantity },
        () => options?.exit
          ? placeOrder(params, authority, { exit: true })
          : placeOrder(params, authority),
        // Lock exactly when the pad will say the status is unknown.
        (err) => submissionMode === "live"
          ? nativeOrderErrorPresentation(err, {
            broker: submissionIdentity.brokerType, accountId: submissionIdentity.accountId, params,
          })?.body === ORDER_STATUS_UNKNOWN
          : submitReplyWasLost(err),
      );
      if (!submitted.sent) return false;
      const result = submitted.value;
      const scopeStillCurrent = isOperatorIncidentScopeCurrent(incidentScope) && submissionScope === resolveDataScope({
        ...useBrokerStore.getState(), mode: useModeStore.getState().mode,
      });
      if (scopeStillCurrent) setAdmission(null);
      const acknowledged: unknown = result;
      const orderId = typeof acknowledged === "string"
        ? acknowledged
        : (result as { orderId?: string; order_id?: string; orderid?: string }).orderId ??
          (result as { order_id?: string }).order_id ??
          (result as { orderid?: string }).orderid ?? "";
      const placedMode = submissionMode;
      const effects = submissionScope.startsWith("live:native:indmoney:")
        ? readIndstocksExecutionDisclosure(result, params.orderType)
        : null;
      if (effects && scopeStillCurrent) setNativeDisclosure({ scopeKey: submissionScope, orderId, effects });
      const exitWhileDown = options?.exit === true
        && useOperatorSignalStore.getState().decisionStatus !== "ready";
      const practiceFill = placedMode === "practice"
        ? visiblePracticeFill(result as PracticeFillResult)
        : "";
      const nativeAck = `${options?.exit ? "Close" : "Order"} requested${orderId ? ` · ID: ${orderId}` : ""}`;
      const exitWhileDownText = EXIT_REQUESTED;
      const successText = exitWhileDown
        ? exitWhileDownText
        : placedMode === "live" ? nativeAck : practiceFill || orderSuccessToast(placedMode, orderId);
      if (scopeStillCurrent) showToast("success", successText, 3000);
      // Keep a late acknowledgement with its originating account in the
      // central log, never as a new account's fill or query invalidation.
      emitNotification({
        category: "order",
        accountScopeKey: submissionScope,
        ...(submissionMode === "live" ? { originDisclosure: capturedOrderOriginDisclosure({
          broker: submissionIdentity.brokerType, accountId: submissionIdentity.accountId, params,
        }) } : {}),
        ...(scopeStillCurrent ? {} : { skipAccountRefresh: true }),
        title: exitWhileDown
          ? exitWhileDownText
          : placedMode === "live"
            ? capturedOrderTitle("Order requested", params, params.quantity)
            : orderSuccessNotificationTitle(
              placedMode,
              params.action,
              params.quantity,
              params.symbol,
            ),
        body: exitWhileDown
          ? exitWhileDownText
          : placedMode === "live"
            ? `${nativeAck}. Submission acknowledgement is not a fill. Check broker positions and orders.`
            : orderSuccessNotificationBody(placedMode, orderId),
      });
      return scopeStillCurrent;
    } catch (err) {
      const httpStatus = err instanceof Error && "status" in err && typeof err.status === "number"
        ? err.status
        : null;
      const presentation = submissionMode === "live" ? nativeOrderErrorPresentation(err, {
        broker: submissionIdentity.brokerType, accountId: submissionIdentity.accountId, params,
      }) : null;
      if (!isOperatorIncidentScopeCurrent(incidentScope) || submissionScope !== resolveDataScope({ ...useBrokerStore.getState(), mode: useModeStore.getState().mode })) {
        emitNotification({
          category: "order", accountScopeKey: submissionScope, skipAccountRefresh: true,
          originDisclosure: presentation?.originDisclosure ?? { version: 1, kind: "none" },
          title: presentation?.title ?? capturedOrderTitle("Order response", params),
          body: presentation?.body ?? "Order response unavailable. Reconcile the original account.",
        });
        return false;
      }
      if (presentation) {
        setAdmission(null);
        if (httpStatus === 403 || /mode changed/i.test(presentation.body)) setPracticeReview(null);
        // Reconciliation guidance and native reason observations are not
        // broker-health evidence. Do not classify generated "check broker"
        // copy as a broker outage or change readiness from its wording.
        const unknown = presentation.body === ORDER_STATUS_UNKNOWN;
        if (unknown) setPracticeReview(null);
        if (!unknown) {
          const rejected = ruleResultsFrom(err instanceof OrderApiError ? err.body : null);
          setSubmitRefusal({ results: rejected, text: presentation.body });
        }
        showToast(unknown ? "unknown" : "error", presentation.body, 6000, false);
        emitNotification({ category: "order", accountScopeKey: submissionScope, skipAccountRefresh: true, ...presentation });
        return false;
      }
      const notice = layaNoticeFromOrderError(err, {
        suppressDeny: useModeStore.getState().mode === "live" && liveWritesMuted(readOperatorIncident()),
      });
      if (notice) {
        // A 403 belongs on the pad. The review overlay would cover that refusal.
        if (httpStatus === 403) setPracticeReview(null);
        setAdmission(notice);
        if (notice.kind === "clamp" && notice.appliedQuantity != null) {
          const nextQty = notice.appliedQuantity;
          setValue("qty", nextQty);
          const review = practiceReviewRef.current;
          if (review) {
            const nextValues = { ...getValues(), qty: nextQty };
            setPracticeReview(createPracticeOrderReviewSnapshot(nextValues, {
              ...review.params,
              quantity: nextQty,
            }));
          }
        }
        return false;
      }
      setAdmission(null);
      const outcome = presentSubmitError(err);
      if (outcome.kind === "unknown") {
        setPracticeReview(null);
        emitNotification({
          category: "order",
          skipAccountRefresh: true,
          ...(submissionMode === "live" ? { accountScopeKey: submissionScope } : {}),
          ...(submissionMode === "live" ? { originDisclosure: { version: 1, kind: "none" } as const } : {}),
          title: capturedOrderTitle("Order status unknown", params),
          body: outcome.message,
        });
        return false;
      }
      const code = err instanceof OrderApiError && err.body && typeof err.body === "object" && "code" in err.body
        && typeof (err.body as { code?: unknown }).code === "string"
        ? (err.body as { code: string }).code
        : undefined;
      const msg = visiblePracticeRefusal(orderRefusalMessage(
        code,
        getValues("symbol"),
        err instanceof Error ? err.message : "Order failed",
      ), getValues("symbol"));
      if (code !== "quantity_admission") {
        setSubmitRefusal({ results: ruleResultsFrom(err instanceof OrderApiError ? err.body : null), text: msg });
      }
      if (httpStatus === 403 || /mode changed/i.test(msg) || code === "quantity_admission") {
        setPracticeReview(null);
        if (code === "quantity_admission") {
          setError("qty", { type: QUANTITY_CHECK_ERROR, message: msg });
        }
      }
      noteObservedFailure({ message: msg, httpStatus, provenance: "order", scope: incidentScope });
      showToast(
        "error",
        msg,
        6000,
        false,
        code === "quantity_admission" ? QUANTITY_CHECK_ERROR : undefined,
      );
      emitNotification({
        category: "order",
        ...(submissionMode === "live" ? { accountScopeKey: submissionScope, skipAccountRefresh: true } : {}),
        ...(submissionMode === "live" ? { originDisclosure: { version: 1, kind: "none" } as const } : {}),
        title: capturedOrderTitle("Order failed", params),
        body: msg,
      });
      return false;
    } finally {
      setLoading(false);
    }
  }, [getValues, guardSubmit, isSubmitLocked, setError, setValue, showToast]);

  const operatorIncident = useOperatorIncident();
  const decisionStatus = useOperatorSignalStore((s) => s.decisionStatus);
  const layaPracticeStatus = useOperatorSignalStore((s) => s.layaPracticeStatus);
  // A denial belongs to the status and mode that produced it. When either
  // changes, the control is retryable. A clamp stays until the ticket changes.
  useEffect(() => {
    setAdmission((current) => (current?.kind === "deny" ? null : current));
  }, [decisionStatus, appMode]);
  const liveMuted = appMode === "live" && liveWritesMuted(operatorIncident);
  const isPracticeOrExplore = appMode === "practice" || appMode === "explore";
  const showPracticeLayaDown = isPracticeOrExplore
    && layaPracticeStatus !== "ready"
    && layaPracticeStatus !== "degraded";
  const currentIntentIdentity = practiceOrderIntentIdentity({
    symbol,
    exchange,
    action,
    orderType,
    product,
    qty,
    price,
    trigPrice,
    discQty,
  });

  // A Live switch or any edit revokes the captured confirmation. Explore and
  // Practice share the paper review. The final confirm handler repeats both
  // checks synchronously before calling placeOrder.
  useEffect(() => {
    if (practiceReview && appMode === "live") {
      setPracticeReview(null);
      showToast("error", "Mode changed — the Practice review was invalidated.", 4000);
    }
  }, [appMode, practiceReview, showToast]);

  useEffect(() => {
    if (practiceReview && practiceReview.identity !== currentIntentIdentity) {
      setPracticeReview(null);
      showToast("error", "Order details changed — review the Practice order again.", 4000);
    }
  }, [currentIntentIdentity, practiceReview, showToast]);

  const onSubmit: SubmitHandler<OrderFormValues> = async (values) => {
    if (isSubmitLocked(instrumentOrderKey(values.exchange, values.symbol))) return;
    clearErrors("qty");
    const qtyRefusal = checkOrderQuantityLimit(values.exchange, values.qty)
      ?? (lotSizeKnown
        ? quantityAdmissionRefusal(values.symbol, values.qty, lotSize, brokerFreezeQty)
        : null);
    if (qtyRefusal) {
      setError("qty", { type: QUANTITY_CHECK_ERROR, message: qtyRefusal });
      return;
    }
    // A block-level rule keeps Place disabled; a keyboard submit stops here too.
    if (ruleBlocked) return;

    // Live-intent surfaces still use checkOrderEntryMode to refuse Explore.
    // Order Pad's Practice Buy is the paper path: Explore records a sample
    // fill and Practice uses the sandbox. Do not demand a live broker here.
    if (liveMuted) {
      const message = operatorIncident?.failureClass === "decision_model"
        ? operatorIncident.headline
        : (operatorIncident?.rectify ?? "Live orders are closed.");
      showToast("error", message, 6000);
      return;
    }

    if (!isPracticeOrExplore) {
      const modeRefusal = checkOrderEntryMode(appMode);
      if (modeRefusal) {
        showToast("error", modeRefusal, 6000);
        return;
      }
    }

    // F&O lot-multiple validation. Quantity on a derivative exchange must be a
    // positive multiple of the instrument's lot size; when the lot size is
    // unknown (symbol lookup failed) the submission fails closed rather than
    // sending a quantity the broker may reject — or worse, partially accept.
    const lotRefusal = checkLotMultiple(
      values.exchange,
      values.qty,
      { lotSize, verified: lotSizeKnown },
      values.symbol,
    );
    if (lotRefusal) {
      setError("qty", { type: QUANTITY_CHECK_ERROR, message: lotRefusal });
      return;
    }

    // A LIMIT/SL order must carry a real price and an SL/SL-M a real trigger.
    // Sending ₹0 is a guaranteed broker rejection, and a lenient bridge could
    // treat it as marketable — turning a price-protected order into an
    // unprotected market order.
    const priceRefusal = checkPriceForOrderType(
      values.orderType,
      priceEnabled ? values.price : 1,
      triggerEnabled ? values.trigPrice : 1,
    );
    if (priceRefusal) {
      setError(priceEnabled && (values.price ?? 0) <= 0 ? "price" : "trigPrice", {
        type: "validate",
        message: priceRefusal,
      });
      showToast("error", priceRefusal, 6000);
      return;
    }

    // An exit ticket re-reads the position just before sending. A quantity above
    // it is cut and the operator presses Place again; a flat position stops here.
    if (exitActive) {
      let net: number | null;
      try {
        const rows = await getPositionbook(accountReadContext);
        const row = rows.find((item) =>
          contractToken(item.symbol) === contractToken(values.symbol)
          && contractToken(item.exchange) === contractToken(values.exchange)
          && contractToken(item.product || "MIS") === contractToken(values.product || "MIS"));
        net = row ? row.quantity : 0;
      } catch {
        net = null;
      }
      if (net == null || !Number.isFinite(net)) {
        showToast("error", "Open position could not be read. Order not sent.", 6000);
        return;
      }
      const admitted = exitAdmission({
        symbol: values.symbol, exchange: values.exchange, action: values.action, quantity: values.qty, netQuantity: net,
      });
      setExitTicket((current) => current && { ...current, openQuantity: exitOpenQuantity(net, values.action) });
      if (admitted.quantity < 1) {
        setSubmitRefusal({ results: admitted.results, text: admitted.results[0]?.message ?? "" });
        return;
      }
      if (admitted.quantity < values.qty) {
        setExitNotice({ qty: admitted.quantity, results: admitted.results });
        setValue("qty", admitted.quantity, { shouldValidate: true });
        return;
      }
    }

    // For a market-type order (MARKET / SL-M) the user never sets a price. In
    // Practice mode the paper engine needs a real fill price — a zero fabricates
    // a fill at 0.0 (now rejected by the sandbox), so feed the live LTP. Live
    // orders keep sending price 0 for market types (the broker fills at market),
    // so this fallback never alters the live-order payload.
    const isMarketType = values.orderType === "MARKET" || values.orderType === "SL-M";
    const practiceMarketFill = !priceEnabled && isMarketType && ltp > 0 && isPracticeOrExplore;

    const params: PlaceOrderParams = {
      symbol: values.symbol,
      exchange: values.exchange,
      action: values.action,
      product: values.product as "MIS" | "CNC" | "NRML",
      orderType: values.orderType as "MARKET" | "LIMIT" | "SL" | "SL-M",
      quantity: values.qty,
      price: priceEnabled ? (values.price ?? 0) : practiceMarketFill ? ltp : 0,
      ...(practiceMarketFill ? { priceBasis: "ltp" as const } : {}),
      triggerPrice: triggerEnabled ? (values.trigPrice ?? 0) : 0,
      // The pad has always offered a disclosed-quantity input, but the value
      // was dropped before dispatch — operator intent silently discarded. The
      // backend has accepted `disclosed_quantity` all along.
      ...(values.discQty != null && values.discQty > 0
        ? { disclosedQuantity: values.discQty }
        : {}),
      strategy: "FlintOrderPad",
      rationale: admissionRationale(values.note ?? ""),
      ...(lotSizeKnown && lotSize > 0 ? { lotSize } : {}),
      ...(brokerFreezeQty != null ? { freezeQty: brokerFreezeQty } : {}),
      ...(exitActive ? { exitOnly: true } : {}),
    };
    if (isPracticeOrExplore) {
      // Practice and Explore open a dedicated review stage; no placement call
      // occurs yet. Do not contaminate lastParamsRef — a later Live retry must
      // never reuse a paper payload that only opened a review dialog.
      setPracticeReview(createPracticeOrderReviewSnapshot(values, params));
      return;
    }
    lastParamsRef.current = params;
    lastSubmissionModeRef.current = "live";
    lastExitRef.current = false;
    await submitOrder(params, { mode: "live" });
  };

  const handlePlaceClamped = useCallback(async (quantity: number) => {
    const review = practiceReviewRef.current;
    const base = review?.params ?? lastParamsRef.current;
    if (!base || quantity < 1) return;
    if (review) {
      const placed = practiceReviewPlacedQuantity(review, quantity);
      practiceReviewRef.current = placed;
      setPracticeReview(placed);
      setValue("qty", quantity, { shouldValidate: true });
    }
    const modeAtClick = useModeStore.getState().mode;
    if (modeAtClick === "unavailable") return;
    const mode = review
      ? "practice"
      : modeAtClick === "live"
        ? "live"
        : "practice";
    const succeeded = await submitOrder({ ...base, quantity }, { mode });
    if (succeeded) setPracticeReview(null);
  }, [setValue, submitOrder]);

  const handleCancelClamp = useCallback(() => {
    setAdmission(null);
    setPracticeReview(null);
  }, []);

  const handlePracticeBack = useCallback(() => {
    if (practiceConfirmInFlightRef.current) return;
    setPracticeReview(null);
  }, []);

  const handlePracticeConfirm = useCallback(async () => {
    const review = practiceReview;
    if (!review || practiceConfirmInFlightRef.current) return;

    // Query the store synchronously at the irreversible boundary. This catches
    // a mode switch even when React has not rendered the selector update yet.
    // Explore and Practice share the paper path; Live must never confirm it.
    const modeAtConfirm = useModeStore.getState().mode;
    if (modeAtConfirm !== "practice" && modeAtConfirm !== "explore") {
      setPracticeReview(null);
      showToast("error", "Mode changed — the Practice review was invalidated.", 4000);
      return;
    }

    // Compare every operator-controlled field with the reviewed identity. The
    // frozen payload, not mutable form state, is the only payload submitted.
    if (!isPracticeOrderReviewCurrent(review, getValues())) {
      setPracticeReview(null);
      showToast("error", "Order details changed — review the Practice order again.", 4000);
      return;
    }

    practiceConfirmInFlightRef.current = true;
    lastSubmissionModeRef.current = "practice";
    try {
      // Pin Practice authority into the transport so a mid-flight mode flip
      // cannot retarget the reviewed sandbox payload onto Live/native.
      const succeeded = await submitOrder(review.params, { mode: "practice" });
      if (succeeded) {
        setPracticeReview((current) => current === review ? null : current);
      }
    } finally {
      practiceConfirmInFlightRef.current = false;
    }
  }, [getValues, practiceReview, showToast, submitOrder]);

  const handleClosePosition = useCallback(async () => {
    if (loading || exitSide == null || openQty < 1) return;
    if (exitAlreadyPending) return;
    const incident = readOperatorIncident();
    const muted = appMode === "live" && liveWritesMuted(incident);
    if (muted && incident?.failureClass !== "decision_model") return;
    const values = getValues();
    const requested = Number(values.qty);
    const closeQty = Math.min(
      openQty,
      Math.max(1, Number.isFinite(requested) && requested > 0 ? requested : openQty),
    );
    setValue("action", exitSide);
    setValue("qty", closeQty, { shouldValidate: true });
    const selectedType = values.orderType;
    const priceOn = PRICE_ENABLED.has(selectedType);
    const triggerOn = TRIGGER_ENABLED.has(selectedType);
    const isMarketType = selectedType === "MARKET" || selectedType === "SL-M";
    const paper = appMode === "practice" || appMode === "explore";
    const practiceMarketFill = !priceOn && isMarketType && ltp > 0 && paper;
    const params: PlaceOrderParams = {
      symbol: values.symbol,
      exchange: values.exchange,
      action: exitSide,
      product: values.product as "MIS" | "CNC" | "NRML",
      orderType: selectedType as "MARKET" | "LIMIT" | "SL" | "SL-M",
      quantity: closeQty,
      price: priceOn ? (values.price ?? 0) : practiceMarketFill ? ltp : 0,
      ...(practiceMarketFill ? { priceBasis: "ltp" as const } : {}),
      triggerPrice: triggerOn ? (values.trigPrice ?? 0) : 0,
      ...(values.discQty != null && values.discQty > 0
        ? { disclosedQuantity: values.discQty }
        : {}),
      strategy: "FlintOrderPad",
      exitOnly: true,
    };
    const authorityMode = appMode === "live" ? "live" as const : "practice" as const;
    lastParamsRef.current = params;
    lastSubmissionModeRef.current = authorityMode;
    lastExitRef.current = true;
    await submitOrder(params, { mode: authorityMode }, { exit: true });
  }, [appMode, exitAlreadyPending, exitSide, getValues, loading, ltp, openQty, setValue, submitOrder]);

  const amoNote = muhuratAmoNote();
  const btnBase =
    "flex items-center justify-center gap-2 w-full h-9 rounded font-semibold text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed";
  const btnColor = isBuy
    ? "bg-profit-action enabled:hover:bg-profit-hover enabled:active:bg-profit-pressed text-profit-foreground motion-reduce:transition-none"
    : "bg-loss hover:bg-loss/85 active:bg-loss/70 text-white";

  return (
    <div className="relative h-full flex flex-col bg-surface-base text-text-primary overflow-hidden" data-tour-target="order-pad">
      {/* Header */}
      <div className="flex-none bg-surface-card border-b border-border-default px-3 py-2 flex items-center gap-2">
        <FileEdit size={13} className="text-accent shrink-0" aria-hidden="true" />
        <span className="font-heading font-semibold text-sm text-text-primary uppercase tracking-wider">
          Order Pad
        </span>
        {orderPadSessionBadge(new Date(), exchange).greenContinuous && (
          <span
            className="ml-auto text-xxs px-1.5 py-0.5 rounded bg-profit/10 border border-profit/20 text-profit font-medium"
            aria-label="Market session open"
          >
            {SESSION_OPEN_LABEL}
          </span>
        )}
      </div>
      {amoNote ? (
        <p
          className="px-3 py-2 text-xxs text-text-muted border-b border-border-default"
          data-testid="muhurat-amo-note"
        >
          {amoNote}
        </p>
      ) : null}

      {/* Form body */}
      {/* noValidate: validation is owned by zod + the custom F&O lot check in
          onSubmit. Native constraint validation must stay off — the number
          input's step base is its min, so with min=1 and step=lotSize the
          browser flags exact lot multiples (e.g. 150 with lot 75) as a
          stepMismatch and silently blocks submission before handleSubmit runs. */}
      <form
        noValidate
        onSubmit={(e) => {
          const typed = query.trim().toUpperCase();
          if (typed && typed !== symbol.trim().toUpperCase()) {
            e.preventDefault();
            void (async () => {
              const committed = await commitTypedSymbol();
              if (committed) void handleSubmit(onSubmit)();
            })();
            return;
          }
          void handleSubmit(onSubmit)(e);
        }}
        className="flex-1 flex flex-col gap-3 px-3 py-3 overflow-y-auto"
      >
        {/* Symbol search */}
        <div className="flex flex-col gap-0.5" ref={searchRef}>
          <label htmlFor="orderpad-symbol" className="text-xxs text-text-muted uppercase tracking-wider">Symbol</label>
          <div className="relative">
            <div className="flex items-center gap-1.5 h-9 bg-surface-hover border border-border-default rounded px-2 focus-within:border-accent transition-colors">
              <Search size={12} className="text-text-muted shrink-0" aria-hidden="true" />
              <input
                id="orderpad-symbol"
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value.toUpperCase());
                  setSearchMiss(null);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  void commitTypedSymbol();
                }}
                onFocus={() => {
                  if (query !== symbol && suggestions.length > 0) setSearchOpen(true);
                }}
                placeholder="Search symbol…"
                className="flex-1 bg-transparent text-xs font-mono text-text-primary focus:outline-none placeholder:text-text-muted"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!errors.symbol || undefined}
                aria-describedby={errors.symbol ? "orderpad-symbol-error" : undefined}
              />
              {searching && (
                <Loader2 size={11} className="text-text-muted animate-spin shrink-0" aria-hidden="true" />
              )}
              {query && !searching && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleClearSearch}
                  className="h-auto w-auto p-0 text-text-muted hover:text-text-primary transition-colors"
                  aria-label="Clear search"
                >
                  <X size={11} />
                </Button>
              )}
              <ExchangeBadge exchange={exchange} />
            </div>

            {/* Autocomplete dropdown */}
            {searchOpen && suggestions.length > 0 && (
              <div className="absolute top-full left-0 right-0 mt-0.5 z-50 bg-surface-card border border-border-default rounded shadow-xl overflow-hidden">
                {suggestions.map((item, idx) => {
                  const sym = item.symbol ?? item.ticker ?? item.tradingsymbol ?? "";
                  const exch = item.exchange ?? item.exch_seg ?? "";
                  const name = item.name ?? item.company_name ?? "";
                  return (
                    <button
                      key={`${sym}-${idx}`}
                      type="button"
                      onClick={() => handleSelect(item)}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-hover transition-colors"
                    >
                      <span className="font-mono text-xs text-text-primary font-medium">{sym}</span>
                      {exch && <ExchangeBadge exchange={exch} />}
                      {name && (
                        <span className="text-xs text-text-muted truncate">{name}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {searchMiss && (
            <p role="status" className="text-xs text-loss mt-0.5">
              No match for {searchMiss}
            </p>
          )}
          {errors.symbol && (
            <span id="orderpad-symbol-error" role="alert" className="text-xs text-loss mt-0.5">
              {errors.symbol.message}
            </span>
          )}
        </div>

        {/* BUY / SELL toggle */}
        <Controller
          control={control}
          name="action"
          render={({ field }) => {
            const actions = ["BUY", "SELL"] as const;
            function handleActionKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
              const idx = actions.indexOf(field.value as "BUY" | "SELL");
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                field.onChange(actions[(idx + 1) % actions.length]);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                field.onChange(actions[(idx - 1 + actions.length) % actions.length]);
              }
            }
            return (
              <div
                role="radiogroup"
                aria-label="Transaction type"
                onKeyDown={handleActionKeyDown}
                className="flex gap-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={field.value === "BUY"}
                  tabIndex={field.value === "BUY" ? 0 : -1}
                  onClick={() => field.onChange("BUY")}
                  className={`flex-1 h-9 rounded font-semibold text-sm transition-colors border ${
                    field.value === "BUY"
                      ? "bg-bullish-bg border-bullish-border text-profit"
                      : "bg-surface-hover border-border-default text-text-secondary hover:text-text-primary"
                  }`}
                >
                  BUY
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={field.value === "SELL"}
                  tabIndex={field.value === "SELL" ? 0 : -1}
                  onClick={() => field.onChange("SELL")}
                  className={`flex-1 h-9 rounded font-semibold text-sm transition-colors border ${
                    field.value === "SELL"
                      ? "bg-bearish-bg border-bearish-border text-loss"
                      : "bg-surface-hover border-border-default text-text-secondary hover:text-text-primary"
                  }`}
                >
                  SELL
                </button>
              </div>
            );
          }}
        />

        {/* Order type */}
        <div className="flex flex-col gap-0.5">
          <label className="text-xxs text-text-muted uppercase tracking-wider">Order Type</label>
          <div className="flex items-center gap-1">
            <Controller
              control={control}
              name="orderType"
              render={({ field }) => (
                <PillGroup
                  value={field.value}
                  options={ORDER_TYPES}
                  onChange={field.onChange}
                  className="flex-1"
                />
              )}
            />
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled
                      title={gttUnavailableMessage}
                      aria-label="GTT"
                      className="h-8 text-xs border-border-default text-text-muted cursor-not-allowed opacity-60"
                    >
                      GTT
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-56 text-xs">
                  {gttUnavailableMessage}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>

        {/* Practice server-side exits on the open position for this contract */}
        {practiceExitLeg && openPosition && (
          <div className="flex items-center justify-between gap-2" data-testid="orderpad-practice-exits">
            <span className="text-xxs text-text-muted">
              <span className="uppercase tracking-wider">Exits</span>{" "}
              <span className="text-text-primary tabular-nums">
                {practiceExit ? describeExit(practiceExit) : "None on this position"}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-5 px-1.5 text-xxs"
              onClick={() => setPracticeExitOpen(true)}
              aria-label={practiceExit ? `Edit exits for ${openPosition.symbol}` : `Set exits for ${openPosition.symbol}`}
            >
              {practiceExit ? "Edit" : "Set exits"}
            </Button>
          </div>
        )}
        {practiceExitOpen && practiceExitLeg && openPosition && (
          <PracticeExitDialog
            target={{ scope: "leg", leg: practiceExitLeg, quantity: openPosition.quantity }}
            existing={practiceExit}
            onClose={() => setPracticeExitOpen(false)}
            onChanged={() => void refetchPracticeExits()}
          />
        )}

        {/* Options premium hint — shown for options exchanges (NFO/BFO) */}
        {isOptionsExchange && (
          <div className="flex flex-col gap-0.5">
            <span className="text-xxs text-text-muted uppercase tracking-wider flex items-center gap-1">
              <Target size={9} aria-hidden="true" />
              Option Premium
            </span>
            <p className="text-xxs text-text-muted">
              {optionPremiumHint(appMode, ltp)}
            </p>
          </div>
        )}

        {/* Product type — hidden for crypto brokers (no product concept) */}
        {!isCryptoBroker && (
          <div className="flex flex-col gap-0.5">
            <label className="text-xxs text-text-muted uppercase tracking-wider">Product</label>
            <Controller
              control={control}
              name="product"
              render={({ field }) => (
                <PillGroup
                  value={field.value}
                  options={PRODUCT_TYPES}
                  onChange={field.onChange}
                />
              )}
            />
          </div>
        )}

        {/* Input mode toggle: Qty vs Fund */}
        <div className="flex items-center gap-2">
          <span className="text-xxs text-text-muted uppercase tracking-wider">Input</span>
          <div className="flex border border-border-default rounded overflow-hidden">
            <button
              type="button"
              onClick={() => setInputMode("qty")}
              className={`flex items-center gap-1 px-2.5 h-7 text-xs font-medium transition-colors ${
                inputMode === "qty"
                  ? "bg-accent text-accent-foreground"
                  : "bg-surface-hover text-text-secondary hover:text-text-primary hover:bg-surface-card"
              }`}
              aria-pressed={inputMode === "qty"}
            >
              <Hash size={10} aria-hidden="true" />
              Qty
            </button>
            <button
              type="button"
              onClick={() => setInputMode("fund")}
              className={`flex items-center gap-1 px-2.5 h-7 text-xs font-medium transition-colors ${
                inputMode === "fund"
                  ? "bg-accent text-accent-foreground"
                  : "bg-surface-hover text-text-secondary hover:text-text-primary hover:bg-surface-card"
              }`}
              aria-pressed={inputMode === "fund"}
            >
              <Wallet size={10} aria-hidden="true" />
              Fund
            </button>
          </div>
        </div>

        {/* Qty mode: manual quantity + price row */}
        {inputMode === "qty" && (
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Controller
                control={control}
                name="qty"
                render={({ field }) => {
                  const placeable = lotSizeKnown && lotSize > 0
                    ? maxPlaceableQuantity(symbol, lotSize, brokerFreezeQty)
                    : null;
                  const quantityHint = placeable != null && placeable > 0
                    ? quantityCapLabel(lotSize, placeable)
                    : lotSize > 0
                      ? `Lot: ${lotSize}`
                      : "";
                  const stepperCaps = [closeCap, placeable != null && placeable > 0 ? placeable : null]
                    .filter((value): value is number => value != null);
                  const stepperMax = stepperCaps.length > 0 ? Math.min(...stepperCaps) : undefined;
                  return (
                    <div className="flex flex-col gap-1">
                      <StepInput
                        id="orderpad-qty"
                        label="Quantity"
                        value={field.value}
                        onChange={(v) => handleQtyChange(v, field.onChange)}
                        // One lot is the floor when the lot size is known, keeping the
                        // stepper (and the native spinner's step base) lot-aligned.
                        // The max stops the stepper at the lot-aligned cap. A typed
                        // or pasted value above that cap is left as entered and refused.
                        min={closeCap != null ? 1 : (lotSize > 0 ? lotSize : 1)}
                        max={stepperMax}
                        step={closeCap != null && lotSize > closeCap ? 1 : (lotSize > 0 ? lotSize : 1)}
                        invalid={!!errors.qty}
                        errorId={errors.qty ? "orderpad-qty-error" : "orderpad-qty-hint"}
                      />
                      <p id="orderpad-qty-hint" className="min-h-8 text-xs leading-4 text-text-muted">
                        {quantityHint || "\u00a0"}
                      </p>
                    </div>
                  );
                }}
              />
              <Controller
                control={control}
                name="price"
                render={({ field }) => (
                  <NumField
                    id="orderpad-price"
                    label="Price"
                    value={field.value ?? ""}
                    onChange={(v) => field.onChange(v === "" ? undefined : Number(v))}
                    disabled={!priceEnabled}
                    placeholder={priceEnabled ? "0.00" : "N/A"}
                  />
                )}
              />
            </div>
            <p
              id="orderpad-qty-error"
              role={errors.qty ? "alert" : undefined}
              className="min-h-8 text-xxs text-loss"
            >
              {errors.qty?.message || "\u00a0"}
            </p>
            <OrderRuleLine
              id="orderpad-rule-line"
              results={lineResults}
              fallback={submitRefusal && submitRefusal.results.length === 0 ? submitRefusal.text : undefined}
              announce={submitRefusal == null}
            />
          </div>
        )}

        {/* Fund mode: enter rupee amount, auto-calculate lots */}
        {inputMode === "fund" && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="orderpad-capital"
                className="text-xxs text-text-muted uppercase tracking-wider flex items-center gap-1"
              >
                <IndianRupee size={9} aria-hidden="true" />
                Fund Amount
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-2 text-xs text-text-muted font-mono pointer-events-none select-none">
                  ₹
                </span>
                <Input
                  id="orderpad-capital"
                  type="number"
                  min={0}
                  step={1000}
                  value={capitalAmount}
                  onChange={(e) => handleCapitalChange(e.target.value)}
                  placeholder="e.g. 50000"
                  className="pl-5 h-8 w-full bg-surface-hover border border-border-default rounded px-2 text-xs font-mono tabular-nums text-text-primary focus-visible:ring-0 focus-visible:border-accent placeholder:text-text-muted"
                />
              </div>
            </div>

            {/* Calculated quantity & approximate cost */}
            {capitalAmount !== "" && ltp > 0 && (() => {
              const amount = parseFloat(capitalAmount);
              let calculatedQty: number;
              let lots: number;
              if (lotSize > 0) {
                lots = Math.floor(amount / (ltp * lotSize));
                calculatedQty = lots * lotSize;
              } else {
                calculatedQty = Math.floor(amount / ltp);
                lots = calculatedQty;
              }
              if (closeCap != null) calculatedQty = Math.min(calculatedQty, closeCap);
              const approxCost = calculatedQty * ltp;
              return (
                <div className="rounded border border-border-subtle bg-surface-card px-3 py-2 space-y-0.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-text-muted">LTP</span>
                    <span className="font-mono tabular-nums text-text-primary">
                      ₹{ltp.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  {lotSize > 0 && (
                    <div className="flex justify-between text-xs">
                      <span className="text-text-muted">Lots</span>
                      <span className="font-mono tabular-nums text-text-primary font-semibold">
                        {lots >= 1 ? lots : <span className="text-loss">0 — amount too small</span>}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span className="text-text-muted">Quantity</span>
                    <span className="font-mono tabular-nums text-text-primary font-semibold">
                      {calculatedQty >= 1 ? calculatedQty : <span className="text-loss">0 — amount too small</span>}
                    </span>
                  </div>
                  {calculatedQty >= 1 && (
                    <div className="flex justify-between text-xs">
                      <span className="text-text-muted">Approx Cost</span>
                      <span className="font-mono tabular-nums text-text-primary">
                        ₹{approxCost.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                      </span>
                    </div>
                  )}
                </div>
              );
            })()}
            {capitalAmount !== "" && ltp === 0 && (
              <p className="text-xxs text-text-muted">
                LTP unavailable — quantity not auto-calculated
              </p>
            )}

            {/* Price input in fund mode too */}
            <Controller
              control={control}
              name="price"
              render={({ field }) => (
                <NumField
                  id="orderpad-price-fund"
                  label="Price"
                  value={field.value ?? ""}
                  onChange={(v) => field.onChange(v === "" ? undefined : Number(v))}
                  disabled={!priceEnabled}
                  placeholder={priceEnabled ? "0.00" : "N/A"}
                />
              )}
            />
            <OrderRuleLine
              id="orderpad-rule-line"
              results={lineResults}
              fallback={submitRefusal && submitRefusal.results.length === 0 ? submitRefusal.text : undefined}
              announce={submitRefusal == null}
            />
          </div>
        )}

        <Controller
          control={control}
          name="note"
          render={({ field }) => (
            <AdmissionNoteField
              id="orderpad-admission-note"
              value={field.value ?? ""}
              onChange={field.onChange}
              collapsible
            />
          )}
        />

        {/* Trigger + Disclosed row */}
        <div className="grid grid-cols-2 gap-3">
          <Controller
            control={control}
            name="trigPrice"
            render={({ field }) => (
              <NumField
                id="orderpad-trig-price"
                label="Trigger Price"
                value={field.value ?? ""}
                onChange={(v) => field.onChange(v === "" ? undefined : Number(v))}
                disabled={!triggerEnabled}
                placeholder={triggerEnabled ? "0.00" : "N/A"}
              />
            )}
          />
          <Controller
            control={control}
            name="discQty"
            render={({ field }) => (
              <NumField
                id="orderpad-disc-qty"
                label="Disclosed Qty"
                value={field.value ?? ""}
                onChange={(v) => field.onChange(v === "" ? undefined : Number(v))}
                placeholder="Optional"
              />
            )}
          />
        </div>

        {/* Order summary preview */}
        <div className="rounded border border-border-subtle bg-surface-card px-3 py-2 space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Symbol</span>
            <span className="font-mono tabular-nums text-text-primary font-semibold">{symbol}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Exchange</span>
            <span className="font-mono text-text-primary">{exchange}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Action</span>
            <span className={`font-semibold ${isBuy ? "text-profit" : "text-loss"}`}>{action}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Qty / Product</span>
            <span className="font-mono tabular-nums text-text-primary">
              {qty} · {product}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Type</span>
            <span className="font-mono text-text-primary">{orderType}</span>
          </div>
          {priceEnabled && price != null && price > 0 && (
            <div className="flex justify-between text-xs">
              <span className="text-text-muted">Price</span>
              <span className="font-mono tabular-nums text-text-primary">{price}</span>
            </div>
          )}
          {triggerEnabled && trigPrice != null && trigPrice > 0 && (
            <div className="flex justify-between text-xs">
              <span className="text-text-muted">Trigger</span>
              <span className="font-mono tabular-nums text-text-primary">{trigPrice}</span>
            </div>
          )}
        </div>

        {/* Margin requirement */}
        {marginData != null && (
          <div className={`rounded border border-border-default bg-surface-card px-3 py-2 transition-opacity ${marginFetching ? "opacity-50" : "opacity-100"}`}>
            <div className="flex justify-between items-baseline">
              <span className="text-xxs text-text-muted uppercase tracking-wider">Margin Required</span>
              <span className="font-mono text-xs font-semibold text-text-primary tabular-nums">
                ₹{marginData.total_margin_required.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
              </span>
            </div>
            <div className="flex justify-between text-xxs text-text-muted mt-0.5 font-mono tabular-nums">
              <span>
                SPAN ₹{marginData.span_margin.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
              </span>
              <span>
                Exposure ₹{marginData.exposure_margin.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
              </span>
            </div>
          </div>
        )}

        {/* Native execution semantics, before either existing Live action. */}
        {discloseIndstocks && orderType === "MARKET" ? (
          <p role="note" aria-label="INDstocks execution limitation" aria-live="polite" className="text-xs text-text-secondary break-words">
            {INDSTOCKS_MARKET_NOTICE}
          </p>
        ) : null}

        {nativeDisclosure?.scopeKey === dataScope && discloseIndstocks ? (
          <div role="status" aria-label="INDstocks submission disclosure" className="rounded border border-border-default bg-surface-card px-3 py-2 text-xs text-text-secondary break-words space-y-1">
            <p>Submission ID: {nativeDisclosure.orderId || "unknown"}</p>
            <p>Requested: {nativeDisclosure.effects.requested_type}. Documented execution: {nativeDisclosure.effects.effective_type}.</p>
            <p>Effective limit price: {nativeDisclosure.effects.effective_limit_price === null
              ? "unknown"
              : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 20 }).format(nativeDisclosure.effects.effective_limit_price)}.</p>
            <p>Trailing protection: inactive. Submission acknowledgement is not a fill.</p>
          </div>
        ) : null}

        {/* Submit button and its outcome line stay pinned to the bottom of the
            pad, so a short window never hides them behind the scroll edge. */}
        <div
          data-testid="order-pad-actions"
          className="sticky -bottom-3 z-10 -mx-3 -mb-3 mt-auto flex flex-col gap-2 border-t border-border-subtle bg-surface-base px-3 pt-2 pb-3"
        >
        {openQty > 0 && exitSide ? (
          <Button
            type="button"
            data-testid="orderpad-close"
            disabled={loading || padLocked || exitAlreadyPending || (liveMuted && operatorIncident?.failureClass !== "decision_model")}
            onClick={() => void handleClosePosition()}
            className={`${btnBase} bg-surface-hover text-text-primary border border-border-default hover:bg-surface-card`}
          >
            Close
          </Button>
        ) : null}
        {exitAlreadyPending ? (
          <p className="text-xs text-loss" data-testid="exit-already-pending">
            {exitAlreadyPendingMessage(symbol)}
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={loading || padLocked || !symbol || !qty || liveMuted || ruleBlocked || admission?.kind === "deny" || admission?.kind === "clamp"}
          className={`${btnBase} ${btnColor}`}
        >
          {loading ? <Loader2 size={15} className="animate-spin" /> : null}
          {loading ? "Placing…" : orderPadCtaLabel(appMode, action)}
        </Button>
        {/* Reserved so Buy does not move when a refusal or unknown line appears. */}
        <div data-testid="order-pad-status-slot" className="min-h-9">
          {padStatusUnknown ? (
            <div data-testid="order-pad-status-unknown" className="line-clamp-2">
              <OrderStatusUnknownLine />
            </div>
          ) : (
            <div className="line-clamp-2">
              <Toast
                msg={toast?.scopeKey === dataScope && toast.type !== "unknown" ? toast : null}
                announce={!practiceReview}
              />
            </div>
          )}
        </div>
        </div>
        {showPracticeLayaDown ? (
          <p role="status" data-testid="laya-down-notice" className="text-xs text-loss">
            {LAYA_DOWN_BANNER}
          </p>
        ) : null}
        {liveMuted && operatorIncident ? (
          <p className="text-xs text-loss" data-testid="live-write-rectify">
            {operatorIncident.failureClass === "decision_model" ? operatorIncident.headline : operatorIncident.rectify}
          </p>
        ) : (
          <LayaDegradedLimitsNote status={decisionStatus} />
        )}
        {liveMuted || practiceReview ? null : (
          <LayaAdmissionNotice
            notice={admission}
            onPlaceClamped={(quantity) => void handlePlaceClamped(quantity)}
            onCancelClamp={handleCancelClamp}
          />
        )}
      </form>

      {practiceReview && appMode !== "unavailable" ? (
        <PracticeOrderReviewStage
          mode={appMode === "live" ? "practice" : appMode}
          review={practiceReview}
          confirming={loading}
          admission={admission}
          refusal={submitRefusal?.text ?? null}
          onBack={handlePracticeBack}
          onConfirm={() => void handlePracticeConfirm()}
          onPlaceClamped={(quantity) => void handlePlaceClamped(quantity)}
          onCancelClamp={handleCancelClamp}
        />
      ) : null}
    </div>
  );
}

export default memo(OrderPadWidget);
