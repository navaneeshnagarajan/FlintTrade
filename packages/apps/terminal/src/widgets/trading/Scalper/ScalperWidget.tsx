// Migrated to TSX — Phase 4 Batch 1
// Direct API calls (placeOrder, cancelAllOrders, exitAllPositions, getExpiry, getQuotes)
// are intentional here: Scalper requires interactive one-click orders, not cached REST data.
import { useState, useEffect, useCallback, useMemo, useRef, memo } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { isBrokerRequiredMessage } from "@/components/ui/BrokerRequiredNotice";
import { Button } from "@/components/ui/button";
import {
  placeOrder,
  cancelAllOrders,
  exitAllPositions,
  getExpiry,
  getQuotes,
  getSymbol,
} from "@/services/api";
import {
  getLotSize,
  placeBracketOrder,
  cancelBracket,
  type BracketOrderData,
} from "@/services/ftApi";
import useWebSocket from "@/hooks/useWebSocket";
import { useVoiceAlert } from "@/hooks/useVoiceAlert";
import { useChannelInstrument, useChannelMembership } from "@/services/fdc3/hooks";
import { useModeStore } from "@/stores/modeStore";
import { scalperLotLabel, useInstrumentLotRows } from "@/lib/instrumentLots";
import { checkOrderEntryMode, checkPriceForOrderType, EXAMPLE_ORDERS_REFUSAL } from "@/lib/orderGuards";
import { CANCEL_ALL_NO_REPLY, CANCELLATION_REQUESTED, CLOSE_ALL_NO_REPLY, EXIT_ALL_REQUESTED } from "@/lib/operatorIncident";
import { useCancelAllInFlight, sendCancelAllOnce, onCancelAllSettled } from "@/lib/cancelAllInFlight";
import { useCloseAllInFlight, sendCloseAllOnce, onCloseAllSettled } from "@/lib/closeAllInFlight";
import type { Settled } from "@/lib/singleFlight";
import { isEditableTarget } from "@/lib/editableTarget";
import { useOrderSubmitGuard } from "@/hooks/useOrderSubmitGuard";
import { instrumentOrderKey } from "@/lib/orderSubmitGuard";
import {
  brokerDisplayName,
  evaluateOrderRules,
  hasBlockingRule,
  optionLimitPrice,
  stopLossLimitPrice,
  type RuleResult,
} from "@/lib/orderRules";
import { useBrokerStore } from "@/stores/brokerStore";
import { istMinutes } from "@/lib/ist";
import { resolveAccountAuthorityIdentity } from "@/hooks/useDataScope";
import { presentCancelResult, presentSubmitError } from "@/lib/orderOutcome";
import { AdmissionNoteField, admissionRationale } from "@/widgets/trading/AdmissionNoteField";
import type { PlaceOrderParams, WsInstrument } from "@/types/api";
import type { WidgetProps } from "@/types/widgets";
import { ScalperControls } from "./ScalperControls";
import { ScalperChartPanel } from "./ScalperChartPanel";
import { CancelAllDialog, CloseAllDialog, OrderConfirmModal } from "./ScalperDialogs";
import { scalperOneClickTitle, scalperOrderBlockCopy, scalperOrdersArmed } from "./exploreGate";
import { buildOptionSymbol, roundToStrike } from "./helpers";
import {
  DEFAULT_SYMBOL,
  INDEX_CONFIG,
  type IntervalValue,
  type OrderAction,
  type OrderTypeValue,
  type PendingOrder,
  type ProductType,
  type StatusState,
  type StatusType,
} from "./types";

const DEMO_SPOT_BY_SYMBOL: Record<string, number> = {
  NIFTY: 25062,
  BANKNIFTY: 56240,
  FINNIFTY: 23980,
  MIDCPNIFTY: 12920,
  SENSEX: 82460,
  BANKEX: 63850,
};

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function formatDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDemoExpiries(referenceDate = new Date()): string[] {
  const daysUntilThursday = (4 - referenceDate.getDay() + 7) % 7 || 7;
  const weeklyExpiry = addDays(referenceDate, daysUntilThursday);
  return [
    weeklyExpiry,
    addDays(weeklyExpiry, 7),
    addDays(weeklyExpiry, 28),
  ].map(formatDateInputValue);
}

/**
 * Backend-confirmed lot size and where it came from. "symbol-info" is the
 * broker symbol master (`getSymbol`, the same API QuickTrade uses) probed on
 * a concrete option contract; "resolver" is the backend lot-size resolver
 * route, accepted only when it is NOT flagged as sample data.
 */
interface ResolvedLot {
  size: number;
  source: "symbol-info" | "resolver";
}

/** Snap a computed leg price to the exchange tick (₹0.05). */
function snapToTick(price: number): number {
  return Math.round(price * 20) / 20;
}

function ScalperWidget(props: WidgetProps) {
  const mode = useModeStore((s) => s.mode);
  const isExplore = mode === "explore";
  const ordersArmed = scalperOrdersArmed(mode);
  const orderBlockCopy = scalperOrderBlockCopy(mode);
  const oneClickLockedTitle = scalperOneClickTitle(mode);
  const pinnedSymbol = typeof props.params?.symbol === "string" ? props.params.symbol : undefined;
  const isPinned = typeof pinnedSymbol === "string" && pinnedSymbol in INDEX_CONFIG;
  const [symbol, setSymbol] = useState(isPinned ? pinnedSymbol : DEFAULT_SYMBOL);

  // unpinned Scalper follows the same FDC3 user channel
  // Watchlist broadcasts on (red = selectedSymbolAtom). A null bus —
  // empty watchlist, no click yet — must not silently retarget.
  const liveChannel = useChannelMembership(props.api?.id ?? "scalper-detached", props.params);
  const channelId = isPinned ? null : liveChannel;
  const channelInstrument = useChannelInstrument(channelId);
  const followedSymbolRef = useRef(symbol);
  useEffect(() => {
    followedSymbolRef.current = symbol;
  }, [symbol]);
  useEffect(() => {
    if (!channelInstrument) return;
    const next = channelInstrument.symbol;
    if (!(next in INDEX_CONFIG) || next === followedSymbolRef.current) return;
    setSymbol(next);
  }, [channelInstrument]);
  const [lots, setLots] = useState(1);
  const [product, setProduct] = useState<ProductType>("MIS");
  // Scalper trades options, which are never sent at market.
  const [orderType, setOrderType] = useState<OrderTypeValue>("LIMIT");
  // SL/Target points (blank = off). RESTORED now that they place a real
  // protective exit leg through the gated bracket endpoint — an earlier
  // incarnation displayed them without sending anything (silent-risk bug),
  // which is why they were removed until this wiring existed.
  const [slPoints, setSlPoints] = useState("");
  const [targetPoints, setTargetPoints] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [oneClick, setOneClick] = useState(false);
  const [note, setNote] = useState("");
  const [interval, setInterval_] = useState<IntervalValue>("5m");

  const [expiries, setExpiries] = useState<string[]>([]);
  const [expiriesError, setExpiriesError] = useState(false);
  const [expiriesBrokerRequired, setExpiriesBrokerRequired] = useState(false);
  const [expiry, setExpiry] = useState("");
  const [atmStrike, setAtmStrike] = useState<number | null>(null);
  const [ceOffset, setCeOffset] = useState(0);
  const [peOffset, setPeOffset] = useState(0);

  const [status, setStatus] = useState<StatusState>({ message: "", type: "idle" });
  // A partial bracket (entry live, protective exit leg rejected) leaves a NAKED
  // live position. That must NOT ride on the auto-dismissing status toast — it
  // sits in a persistent banner with the bracket id and a real cancel path
  // until the operator acts on it.
  const [unprotectedBracket, setUnprotectedBracket] = useState<{
    data: BracketOrderData;
    message: string;
    /** Set once a cancel was acknowledged or its reply was lost. Never resent. */
    cancelRequested?: { warnings: string[] };
  } | null>(null);
  const [cancellingBracket, setCancellingBracket] = useState(false);
  const [pendingOrder, setPendingOrder] = useState<PendingOrder | null>(null);
  const [closeAllOpen, setCloseAllOpen] = useState(false);
  const [cancelAllOpen, setCancelAllOpen] = useState(false);
  const [cancelAllNotice, setCancelAllNotice] = useState<string | null>(null);
  const [closeAllNotice, setCloseAllNotice] = useState<string | null>(null);
  const cancellingAll = useCancelAllInFlight();
  const closingAll = useCloseAllInFlight();
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!ordersArmed) setOneClick(false);
  }, [ordersArmed]);

  const containerRef = useRef<HTMLDivElement>(null);
  const { announceOrder } = useVoiceAlert();

  const cfg = INDEX_CONFIG[symbol] ?? INDEX_CONFIG[DEFAULT_SYMBOL];
  const step = cfg.step;
  const spotExch = cfg.exchange;
  const optExch = cfg.optExchange;

  // Dynamic lot size — resolved at runtime. Primary source: the broker
  // symbol master via getSymbol (the same symbol-info API QuickTrade uses),
  // probed on the concrete CE contract once it resolves. Secondary: the
  // backend lot-size resolver route, accepted only when NOT flagged as
  // sample data. The caption names the cached master's near month, and the
  // next month when its size differs. A symbol missing from that master
  // shows an em dash. Real orders stay blocked until a live source confirms.
  const [resolvedLot, setResolvedLot] = useState<ResolvedLot | null>(null);
  const lotRows = useInstrumentLotRows();
  const lotLabel = scalperLotLabel(symbol, lotRows);
  const lotSize = resolvedLot?.size ?? null;
  const symbolInfoProbeRef = useRef<string | null>(null);

  const refreshLotSize = useCallback((signal?: { cancelled: boolean }) => {
    getLotSize(symbol, optExch)
      .then((res) => {
        // A missing flag is treated as sample: this value multiplies real order
        // quantities, so the resolver must positively assert the lot size came
        // from the broker symbol master before it is trusted.
        if (signal?.cancelled || res.lot_size <= 0 || res.is_sample_data !== false) return;
        // The symbol master is the audited source — never override it with
        // the resolver route.
        setResolvedLot((prev) =>
          prev?.source === "symbol-info" ? prev : { size: res.lot_size, source: "resolver" },
        );
      })
      .catch(() => {
        // Stays unverified — executeOrder fails closed and retries the fetch.
      });
  }, [symbol, optExch]);

  useEffect(() => {
    const signal = { cancelled: false };
    setResolvedLot(null); // reset on symbol change
    symbolInfoProbeRef.current = null;
    refreshLotSize(signal);
    return () => { signal.cancelled = true; };
  }, [refreshLotSize]);

  const ceStrike = atmStrike != null ? atmStrike + ceOffset * step : null;
  const peStrike = atmStrike != null ? atmStrike + peOffset * step : null;

  const ceSymbol = ceStrike != null ? buildOptionSymbol(symbol, expiry, ceStrike, "CE") : null;
  const peSymbol = peStrike != null ? buildOptionSymbol(symbol, expiry, peStrike, "PE") : null;

  // Primary lot-size source — probe the broker symbol master with the
  // concrete CE contract once it resolves (QuickTrade's getSymbol pattern).
  // Every contract of one underlying+expiry shares a lot size, so probe once
  // per pair rather than on every strike step.
  useEffect(() => {
    if (!ceSymbol || isExplore) return;
    const probeKey = `${symbol}|${expiry}|${optExch}`;
    if (symbolInfoProbeRef.current === probeKey) return;
    symbolInfoProbeRef.current = probeKey;
    let cancelled = false;
    getSymbol(ceSymbol, optExch)
      .then((info) => {
        if (!cancelled && info.lotsize > 0) {
          setResolvedLot({ size: info.lotsize, source: "symbol-info" });
        }
      })
      .catch(() => {
        // Allow a later retry (deps change or the fail-closed re-probe) —
        // the resolver-route fallback may still verify meanwhile.
        if (!cancelled && symbolInfoProbeRef.current === probeKey) {
          symbolInfoProbeRef.current = null;
        }
      });
    return () => { cancelled = true; };
  }, [ceSymbol, symbol, expiry, optExch, isExplore]);

  const instruments = useMemo<WsInstrument[]>(() => {
    const list: WsInstrument[] = [{ symbol, exchange: spotExch }];
    if (ceSymbol) list.push({ symbol: ceSymbol, exchange: optExch });
    if (peSymbol) list.push({ symbol: peSymbol, exchange: optExch });
    return list;
  }, [symbol, spotExch, ceSymbol, peSymbol, optExch]);

  const { ticks } = useWebSocket(instruments, "quote", !isExplore);

  // Read ticks at click time without recreating executeOrder on every tick.
  const ticksRef = useRef(ticks);
  useEffect(() => {
    ticksRef.current = ticks;
  }, [ticks]);

  const spotKey = `${spotExch}:${symbol}`;
  const spotTick = ticks[spotKey];
  const spotLtp = spotTick?.ltp ?? spotTick?.close ?? null;

  // Fetch expiries on symbol change
  const fetchExpiries = useCallback(
    async (signal?: { cancelled: boolean }) => {
      setExpiriesError(false);
      setExpiriesBrokerRequired(false);
      setExpiries([]);
      setExpiry("");
      if (isExplore) {
        const demoExpiries = getDemoExpiries();
        if (signal?.cancelled) return;
        setExpiries(demoExpiries);
        setExpiry(demoExpiries[0] ?? "");
        return;
      }
      try {
        const data = await getExpiry(symbol, optExch);
        if (signal?.cancelled) return;
        const list = Array.isArray(data) ? data : (data?.expiry ?? []);
        setExpiries(list);
        if (list.length > 0) setExpiry(list[0]);
      } catch (err) {
        if (signal?.cancelled) return;
        setExpiriesBrokerRequired(isBrokerRequiredMessage(err));
        setExpiriesError(true);
      }
    },
    [symbol, optExch, isExplore],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    setAtmStrike(null);
    void fetchExpiries(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [fetchExpiries]);

  // Resolve ATM from spot tick (fast path)
  useEffect(() => {
    if (spotLtp != null) {
      setAtmStrike(roundToStrike(spotLtp, step));
    } else if (isExplore) {
      setAtmStrike(roundToStrike(DEMO_SPOT_BY_SYMBOL[symbol] ?? DEMO_SPOT_BY_SYMBOL[DEFAULT_SYMBOL], step));
    }
  }, [spotLtp, step, isExplore, symbol]);

  // Fallback: fetch from API once if tick not yet available
  useEffect(() => {
    if (spotLtp != null || !symbol || isExplore) return;
    let cancelled = false;

    async function fetchSpot() {
      try {
        const q = await getQuotes(symbol, spotExch);
        if (cancelled) return;
        const ltp = q?.ltp ?? q?.close ?? null;
        if (ltp) setAtmStrike(roundToStrike(ltp, step));
      } catch {
        // silently ignore
      }
    }

    void fetchSpot();
    return () => {
      cancelled = true;
    };
  }, [symbol, spotExch, spotLtp, step, isExplore]);

  const showStatus = useCallback((message: string, type: StatusType = "success", ms = 3000) => {
    setStatus({ message, type });
    if (ms) setTimeout(() => setStatus({ message: "", type: "idle" }), ms);
  }, []);

  const ruleBroker = useBrokerStore((state) => (
    mode === "live" ? resolveAccountAuthorityIdentity({ ...state, mode }).brokerType : "practice"
  ));
  // Entry and, when set, the protective exit leg, evaluated with the same
  // rows the ticket and the server use. The user's price is never changed.
  const presetRuleResults = useCallback((
    sym: string,
    exch: string,
    action: OrderAction,
    lastPrice: number | null,
    limit?: number,
  ): RuleResult[] => {
    const price = orderType === "LIMIT" ? (limit ?? parseFloat(limitPrice)) : NaN;
    const slPts = slPoints.trim() === "" ? null : Number(slPoints);
    const tgtPts = targetPoints.trim() === "" ? null : Number(targetPoints);
    const shared = {
      symbol: sym,
      exchange: exch,
      lastPrice,
      broker: ruleBroker,
      brokerName: brokerDisplayName(ruleBroker),
      product,
      atMinutes: istMinutes(),
    };
    const results = evaluateOrderRules({
      ...shared,
      orderType,
      action,
      price: Number.isFinite(price) ? price : null,
      hasStopLossOrTarget: (slPts ?? 0) > 0 || (tgtPts ?? 0) > 0,
    });
    const anchor = Number.isFinite(price) && price > 0 ? price : lastPrice;
    if (slPts != null && slPts > 0 && anchor != null && anchor > 0) {
      const stop = snapToTick(anchor - (action === "BUY" ? 1 : -1) * slPts);
      const exitAction = action === "BUY" ? "SELL" : "BUY";
      const exitResults = evaluateOrderRules({
        ...shared,
        orderType: "SL",
        action: exitAction,
        price: stopLossLimitPrice({ symbol: sym, exchange: exch, exitAction, trigger: stop, broker: ruleBroker, product }),
        triggerPrice: stop,
      });
      for (const item of exitResults) {
        if (!results.some((existing) => existing.rule_id === item.rule_id)) results.push(item);
      }
      results.sort((a, b) => ["block", "warn", "info"].indexOf(a.level) - ["block", "warn", "info"].indexOf(b.level));
    }
    return results;
  }, [limitPrice, orderType, product, ruleBroker, slPoints, targetPoints]);

  const executeOrder = useCallback(
    async (sym: string | null, exch: string, action: OrderAction) => {
      if (!sym) {
        showStatus("Strike not resolved", "error");
        return;
      }
      if (!ordersArmed) {
        showStatus(orderBlockCopy ?? "", "error");
        return;
      }
      const modeRefusal = checkOrderEntryMode(mode);
      if (modeRefusal) {
        showStatus(modeRefusal, "error");
        return;
      }
      // Fail closed: the on-screen master lot is for display. A live order
      // waits until the symbol master confirms the multiplier.
      if (resolvedLot == null) {
        showStatus("Lot size not confirmed from the backend yet — order not sent", "error");
        refreshLotSize();
        // Re-probe the symbol master with the exact contract being traded.
        getSymbol(sym, exch)
          .then((info) => {
            if (info.lotsize > 0) setResolvedLot({ size: info.lotsize, source: "symbol-info" });
          })
          .catch(() => {
            // Stays unconfirmed — orders remain blocked.
          });
        return;
      }
      // A LIMIT order must carry a real price — ₹0 is a guaranteed rejection
      // (or worse, a lenient bridge could treat it as marketable). A blank
      // limit takes the contract's live premium, as the option chain does.
      const ruleTick = ticksRef.current[`${exch}:${sym}`];
      const ruleLastPrice = ruleTick?.ltp ?? ruleTick?.close ?? null;
      let price = orderType === "LIMIT" ? parseFloat(limitPrice) : 0;
      if (orderType === "LIMIT" && limitPrice.trim() === "") {
        const premium = optionLimitPrice(ruleTick?.ltp ?? null);
        if (premium == null) {
          showStatus(`No live premium for ${sym}. Enter a limit price.`, "error");
          return;
        }
        price = premium;
      }
      const priceRefusal = checkPriceForOrderType(
        orderType === "LIMIT" ? "LIMIT" : "MARKET",
        orderType === "LIMIT" ? price : 1,
      );
      if (priceRefusal) {
        showStatus(priceRefusal, "error");
        return;
      }
      const qty = lots * resolvedLot.size;

      const ruleResults = presetRuleResults(sym, exch, action, ruleLastPrice, orderType === "LIMIT" ? price : undefined);
      if (hasBlockingRule(ruleResults)) {
        const blocked = ruleResults.find((item) => item.level === "block");
        showStatus(blocked?.message ?? "", "error", 6000);
        return;
      }

      // Optional protective exit leg (points from entry). Validated before
      // anything is sent — a malformed value must never degrade to a silent
      // plain order.
      const slPts = slPoints.trim() === "" ? null : Number(slPoints);
      const tgtPts = targetPoints.trim() === "" ? null : Number(targetPoints);
      if (slPts != null && (!Number.isFinite(slPts) || slPts <= 0)) {
        showStatus("SL points must be a positive number — order not sent", "error");
        return;
      }
      if (tgtPts != null && (!Number.isFinite(tgtPts) || tgtPts <= 0)) {
        showStatus("Target points must be a positive number — order not sent", "error");
        return;
      }
      if (slPts != null && tgtPts != null) {
        // Mirrors the backend's oco_unsupported refusal — no fill monitor
        // exists to cancel the sibling leg, so refuse before sending.
        showStatus(
          "Not placed. Use SL or Target, not both.",
          "error",
          6000,
        );
        return;
      }

      if (slPts != null || tgtPts != null) {
        // Bracket path — entry + ONE protective exit leg through the gated
        // bracket endpoint. Points are anchored to the LIMIT price, or to
        // the option's live LTP for MARKET entries; without an anchor the
        // exit price cannot be computed honestly, so fail closed.
        const tick = ticksRef.current[`${exch}:${sym}`];
        const anchor = orderType === "LIMIT" ? price : tick?.ltp ?? tick?.close ?? null;
        if (anchor == null || anchor <= 0) {
          showStatus("Live price unavailable to anchor SL/Target — bracket not sent", "error");
          return;
        }
        const direction = action === "BUY" ? 1 : -1;
        const stoploss = slPts != null ? snapToTick(anchor - direction * slPts) : undefined;
        const target = tgtPts != null ? snapToTick(anchor + direction * tgtPts) : undefined;
        if ((stoploss !== undefined && stoploss <= 0) || (target !== undefined && target <= 0)) {
          showStatus("SL/Target points exceed the option price — bracket not sent", "error");
          return;
        }
        showStatus(`${action} ${sym} × ${qty} bracket…`, "pending", 0);
        try {
          await placeBracketOrder({
            entry: {
              symbol: sym,
              exchange: exch,
              action,
              quantity: qty,
              price: orderType === "LIMIT" ? price : 0,
              product,
              strategy: "FlintScalper",
            },
            ...(stoploss !== undefined ? { stoploss } : {}),
            ...(target !== undefined ? { target } : {}),
          });
          // Placement ≠ fill — both legs are merely accepted by the broker.
          showStatus(`${action} ${sym} bracket placed — legs pending, not filled`, "success", 5000);
          announceOrder(action, sym, qty);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Bracket order failed";
          const data = (err as { data?: BracketOrderData }).data;
          const code = String((err as { code?: unknown }).code ?? "");
          if (presentSubmitError(err).kind === "unknown") {
            // The broker may hold the entry or the exit leg. The contract stays
            // locked and the unknown line beside its buttons carries the message.
            setStatus({ message: "", type: "idle" });
            throw err;
          }
          // A 'partial' bracket means the entry leg is LIVE but the protective
          // exit leg failed — the position is unprotected. Persist it (never a
          // fading toast) with the bracket id and a working cancel path.
          if (data?.status === "partial") {
            setUnprotectedBracket({ data, message });
            setStatus({ message: "", type: "idle" });
            announceOrder(action, sym, qty);
            return;
          }
          // Practice/Explore JWTs are refused server-side — tell the user
          // why, alongside the backend's own message.
          if (code === "practice_unsupported" || code === "mode_blocked") {
            showStatus(`${message} — brackets need Live mode`, "error", 8000);
          } else {
            showStatus(message, "error", 8000);
          }
        }
        return;
      }

      const params: PlaceOrderParams = {
        symbol: sym,
        exchange: exch,
        action,
        quantity: qty,
        orderType,
        product,
        price: orderType === "LIMIT" ? price : 0,
        strategy: "FlintScalper",
        rationale: admissionRationale(note),
      };
      showStatus(`${action} ${sym} × ${qty}…`, "pending", 0);
      try {
        await placeOrder(params);
        // Placement ≠ fill — report what actually happened.
        showStatus(`${action} ${sym} placed`, "success");
        announceOrder(action, sym, qty);
      } catch (err) {
        const outcome = presentSubmitError(err);
        if (outcome.kind === "unknown") {
          // The broker may hold the order. The contract stays locked and the
          // unknown line beside its buttons carries the message.
          setStatus({ message: "", type: "idle" });
          throw err;
        }
        showStatus(outcome.message, "error");
      }
    },
    // `mode` is load-bearing: `checkOrderEntryMode(mode)` above is this widget's
    // client-side mode refusal, and it was missing here. The derived `isExplore`
    // that used to sit in this array is not read by the callback and did not
    // cover it — a Live -> Practice downgrade leaves `isExplore` false, so the
    // callback kept checking against the mode it was created under.
    [mode, ordersArmed, orderBlockCopy, lots, resolvedLot, refreshLotSize, orderType, limitPrice, slPoints, targetPoints, product, showStatus, announceOrder, note, presetRuleResults],
  );

  // One place request per contract at a time; a lost reply locks the contract
  // until a newer order read settles it. Clicks and hotkeys share this path.
  const submitGuard = useOrderSubmitGuard();
  const { submit: submitOnce, isLocked: contractLocked, isUnknown: contractUnknown } = submitGuard;
  const sendGuarded = useCallback(
    (sym: string | null, exch: string, action: OrderAction) => {
      if (!sym) {
        void executeOrder(sym, exch, action);
        return;
      }
      void submitOnce(
        {
          key: instrumentOrderKey(exch, sym),
          symbol: sym,
          exchange: exch,
          action,
          quantity: resolvedLot ? lots * resolvedLot.size : undefined,
        },
        () => executeOrder(sym, exch, action),
      ).catch(() => {
        // The unknown line is on screen and the contract is locked.
      });
    },
    [executeOrder, submitOnce, lots, resolvedLot],
  );

  const handleOrder = useCallback(
    (sym: string | null, exch: string, action: OrderAction) => {
      if (!ordersArmed) {
        showStatus(orderBlockCopy ?? "", "error");
        return;
      }
      if (sym && contractLocked(instrumentOrderKey(exch, sym))) return;
      if (oneClick) {
        sendGuarded(sym, exch, action);
      } else {
        if (sym) setPendingOrder({ sym, exch, action });
      }
    },
    [ordersArmed, orderBlockCopy, oneClick, sendGuarded, contractLocked, showStatus],
  );

  const confirmOrder = useCallback(() => {
    if (pendingOrder) {
      sendGuarded(pendingOrder.sym, pendingOrder.exch, pendingOrder.action);
      setPendingOrder(null);
    }
  }, [pendingOrder, sendGuarded]);

  // Cancel the entry leg of an unprotected (partial) bracket via the gated
  // DELETE route. On success the banner clears; any honest caveat the backend
  // returns (e.g. a filled MARKET entry position this cannot close) is
  // surfaced so the operator still knows to square off manually.
  const cancelUnprotectedBracket = useCallback(async () => {
    if (!unprotectedBracket || cancellingBracket) return;
    setCancellingBracket(true);
    try {
      const result = await cancelBracket(unprotectedBracket.data.bracket_id);
      const outcome = presentCancelResult(result);
      if (outcome.kind === "cancelled") {
        setUnprotectedBracket(null);
        showStatus(
          [outcome.message, ...result.warnings].join(" "),
          result.warnings.length ? "error" : "success",
          result.warnings.length ? 12000 : 4000,
        );
      } else if (outcome.kind === "rejected") {
        showStatus(outcome.message, "error", 10000);
      } else {
        // An acknowledgement is a request. The banner stays until the operator
        // has checked Orders, and the cancel is not offered again.
        setUnprotectedBracket((current) => current && {
          ...current,
          cancelRequested: { warnings: result.warnings },
        });
        setStatus({ message: "", type: "idle" });
      }
    } catch (err) {
      const outcome = presentCancelResult(undefined, err, CANCELLATION_REQUESTED);
      if (outcome.kind === "unknown") {
        // The DELETE may have reached the broker. Same state as an acknowledgement.
        setUnprotectedBracket((current) => current && { ...current, cancelRequested: { warnings: [] } });
        setStatus({ message: "", type: "idle" });
      } else {
        showStatus(outcome.message, "error", 10000);
      }
    } finally {
      setCancellingBracket(false);
    }
  }, [unprotectedBracket, cancellingBracket, showStatus]);

  const confirmCloseAll = useCallback(async () => {
    if (isExplore) {
      setCloseAllOpen(false);
      showStatus(EXAMPLE_ORDERS_REFUSAL, "error");
      return;
    }
    setCloseAllNotice(null);
    const request = sendCloseAllOnce(() => exitAllPositions());
    if (!request) return;
    showStatus("Closing all…", "pending", 0);
    try {
      await request;
      showStatus(EXIT_ALL_REQUESTED, "unknown");
    } catch (err) {
      const outcome = presentSubmitError(err);
      showStatus(outcome.message, outcome.kind === "unknown" ? "unknown" : "error");
    }
  }, [showStatus, isExplore]);

  const confirmCancelAll = useCallback(async () => {
    if (isExplore) {
      setCancelAllOpen(false);
      showStatus(EXAMPLE_ORDERS_REFUSAL, "error");
      return;
    }
    setCancelAllNotice(null);
    const request = sendCancelAllOnce(() => cancelAllOrders());
    if (!request) return;
    showStatus("Cancelling…", "pending", 0);
    try {
      const presented = presentCancelResult(await request);
      showStatus(presented.message, presented.kind === "cancelled" ? "success" : presented.kind === "rejected" ? "error" : "unknown");
    } catch (err) {
      const presented = presentCancelResult(undefined, err);
      showStatus(presented.message, presented.kind === "rejected" ? "error" : "unknown");
    }
  }, [showStatus, isExplore]);

  // Each dialog follows its request however it started (button, F6/F7 or a
  // hotkey): success closes it, an error or no reply keeps it open with the line.
  useEffect(() => onCloseAllSettled((result: Settled) => {
    if (result.ok) {
      setCloseAllOpen(false);
      return;
    }
    const outcome = presentSubmitError(result.error);
    setCloseAllNotice(outcome.kind === "unknown" ? CLOSE_ALL_NO_REPLY : outcome.message);
  }), []);

  useEffect(() => onCancelAllSettled((result: Settled) => {
    const presented = result.ok ? presentCancelResult(result.value) : presentCancelResult(undefined, result.error);
    if (presented.kind === "rejected") setCancelAllNotice(presented.message);
    else if (presented.kind === "unknown") setCancelAllNotice(CANCEL_ALL_NO_REPLY);
    else setCancelAllOpen(false);
  }), []);

  const openCloseAll = useCallback(() => {
    setCloseAllNotice(null);
    setCloseAllOpen(true);
  }, []);

  const openCancelAll = useCallback(() => {
    setCancelAllNotice(null);
    setCancelAllOpen(true);
  }, []);

  // Keyboard shortcuts — only when focused
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!focused || !e.shiftKey) return;
      switch (e.key) {
        case "ArrowLeft":
          e.preventDefault();
          handleOrder(ceSymbol, optExch, "SELL");
          break;
        case "ArrowUp":
          e.preventDefault();
          handleOrder(ceSymbol, optExch, "BUY");
          break;
        case "ArrowRight":
          e.preventDefault();
          handleOrder(peSymbol, optExch, "SELL");
          break;
        case "ArrowDown":
          e.preventDefault();
          handleOrder(peSymbol, optExch, "BUY");
          break;
        case "Escape":
          e.preventDefault();
          setPendingOrder(null);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [focused, ceSymbol, peSymbol, optExch, handleOrder]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!focused || (e.key !== "F6" && e.key !== "F7")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      if (e.repeat || closeAllOpen || cancelAllOpen) return;
      if (isExplore) {
        showStatus(EXAMPLE_ORDERS_REFUSAL, "error");
        return;
      }
      if (e.key === "F6") openCloseAll();
      else openCancelAll();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [focused, closeAllOpen, cancelAllOpen, isExplore, showStatus, openCloseAll, openCancelAll]);

  const previewTick = ceSymbol ? ticks[`${optExch}:${ceSymbol}`] : undefined;
  const previewRuleResults = useMemo(
    () => (ceSymbol
      ? presetRuleResults(ceSymbol, optExch, "BUY", previewTick?.ltp ?? previewTick?.close ?? null)
      : []),
    [ceSymbol, optExch, presetRuleResults, previewTick?.ltp, previewTick?.close],
  );

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!containerRef.current?.contains(e.relatedTarget as Node)) setFocused(false);
      }}
      className="h-full flex flex-col bg-surface-base text-text-primary focus:outline-none overflow-hidden"
    >
      <div className="flex-none px-2 py-1 border-b border-border-subtle">
        <AdmissionNoteField id="scalper-admission-note" value={note} onChange={setNote} collapsible />
      </div>
      {unprotectedBracket && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-loss/50 bg-loss/10 px-3 py-2 text-xs text-loss"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
          <div className="flex-1 min-w-0">
            <p className="font-semibold">Position unprotected</p>
            <p className="mt-0.5 text-text-secondary">
              {unprotectedBracket.data.action} {unprotectedBracket.data.quantity}{" "}
              {unprotectedBracket.data.symbol} entered, but the protective exit leg failed.
              Cancel the bracket or square off from Positions. Bracket{" "}
              <span className="font-mono">{unprotectedBracket.data.bracket_id}</span>.
            </p>
            {unprotectedBracket.cancelRequested?.warnings.map((warning) => (
              <p key={warning} className="mt-0.5 text-text-secondary">{warning}</p>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {unprotectedBracket.cancelRequested ? (
              <span role="status" className="font-semibold text-warning">{CANCELLATION_REQUESTED}</span>
            ) : (
              <Button
                size="sm"
                variant="destructive"
                className="h-6 px-2 text-[11px]"
                disabled={cancellingBracket}
                onClick={() => void cancelUnprotectedBracket()}
              >
                {cancellingBracket ? <Loader2 size={11} className="animate-spin" /> : "Cancel bracket"}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={() => setUnprotectedBracket(null)}
            >
              Dismiss
            </Button>
          </div>
        </div>
      )}

      <ScalperControls
        symbol={symbol}
        onSymbolChange={setSymbol}
        expiries={expiries}
        expiriesError={expiriesError}
        expiriesBrokerRequired={expiriesBrokerRequired}
        expiry={expiry}
        onExpiryChange={setExpiry}
        onRetryExpiries={() => void fetchExpiries()}
        ceStrike={ceStrike}
        onCeOffsetDec={() => setCeOffset((o) => o - 1)}
        onCeOffsetInc={() => setCeOffset((o) => o + 1)}
        peStrike={peStrike}
        onPeOffsetDec={() => setPeOffset((o) => o - 1)}
        onPeOffsetInc={() => setPeOffset((o) => o + 1)}
        status={status}
        focused={focused}
        lots={lots}
        lotLabel={lotLabel}
        lotSize={lotSize}
        onLotsDec={() => setLots((l) => Math.max(1, l - 1))}
        onLotsInc={() => setLots((l) => l + 1)}
        product={product}
        onProductChange={setProduct}
        orderType={orderType}
        onOrderTypeChange={setOrderType}
        limitPrice={limitPrice}
        onLimitPriceChange={setLimitPrice}
        slPoints={slPoints}
        onSlPointsChange={setSlPoints}
        targetPoints={targetPoints}
        onTargetPointsChange={setTargetPoints}
        interval={interval}
        onIntervalChange={setInterval_}
        oneClick={oneClick}
        onOneClickToggle={() => {
          if (!ordersArmed) return;
          setOneClick((v) => !v);
        }}
        ordersArmed={ordersArmed}
        orderBlockCopy={orderBlockCopy}
        oneClickLockedTitle={oneClickLockedTitle}
        isExplore={isExplore}
        ruleResults={previewRuleResults}
      />

      <ScalperChartPanel
        symbol={symbol}
        spotExch={spotExch}
        optExch={optExch}
        ceSymbol={ceSymbol}
        peSymbol={peSymbol}
        ceStrike={ceStrike}
        peStrike={peStrike}
        atmStrike={atmStrike}
        lots={lots}
        interval={interval}
        ticks={ticks}
        onOrder={handleOrder}
        onCloseAll={openCloseAll}
        onCancelAll={openCancelAll}
        cancelAllBusy={cancellingAll}
        ordersArmed={ordersArmed}
        orderBlockCopy={orderBlockCopy}
        ceLocked={ceSymbol != null && contractLocked(instrumentOrderKey(optExch, ceSymbol))}
        peLocked={peSymbol != null && contractLocked(instrumentOrderKey(optExch, peSymbol))}
        ceStatusUnknown={ceSymbol != null && contractUnknown(instrumentOrderKey(optExch, ceSymbol))}
        peStatusUnknown={peSymbol != null && contractUnknown(instrumentOrderKey(optExch, peSymbol))}
      />

      <OrderConfirmModal
        pendingOrder={ordersArmed ? pendingOrder : null}
        lots={lots}
        lotSize={lotSize}
        product={product}
        orderType={orderType}
        limitPrice={limitPrice}
        slPoints={slPoints}
        targetPoints={targetPoints}
        onConfirm={confirmOrder}
        onCancel={() => setPendingOrder(null)}
      />

      <CloseAllDialog
        open={closeAllOpen}
        onOpenChange={setCloseAllOpen}
        onConfirm={() => void confirmCloseAll()}
        busy={closingAll}
        notice={closeAllNotice}
      />

      <CancelAllDialog
        open={cancelAllOpen}
        onOpenChange={setCancelAllOpen}
        onConfirm={() => void confirmCancelAll()}
        busy={cancellingAll}
        notice={cancelAllNotice}
      />
    </div>
  );
}

export default memo(ScalperWidget);
