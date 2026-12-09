"""Order proxy blueprint — mode-enforcing gateway for all order operations.

This module is a CRITICAL SAFETY LAYER.  Every order request from the
frontend MUST pass through here before reaching native broker.  The blueprint
reads the ``mode`` claim from the *server-issued JWT* (not from any
client-controlled header) and routes accordingly:

- ``explore``  → 403 — no orders permitted in demo mode
- ``practice`` → ``POST /api/v1/orders/place`` admits through Laya, then SandboxEngine
- ``live``     → gated BrokerRouter execution for supported writes; fail closed otherwise

The ``mode`` claim is set at login/PIN-verify time and cannot be forged
without the JWT secret.  Routing follows that signed claim.  A supplied
``X-FlintTrade-Mode`` header does not choose the route.  When the header
is present and disagrees with the signed mode, the request is rejected
with HTTP 403.

Any ambiguity defaults to rejection rather than accidental live execution.

Architecture::

    Frontend → POST /v1/orders/<action>
             → order_routes.py (reads JWT ``mode`` claim)
             → explore  → 403
             → practice place → Laya, then SandboxEngine.place_order(...)
             → live     → SafetySystem/gate_order → BrokerRouter

Blueprint prefix: ``/v1/orders``
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
import time
from collections.abc import Callable, Collection, Mapping, Sequence
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from types import SimpleNamespace
from typing import Any

import jwt
from flask import Blueprint, current_app, g, jsonify, request

from flinttrade_gateway.log_safety import account_ref, log_ref

from .instrument_lots import lot_size_from_master, missing_lot_refusal
from .order_input import json_object_body, normalise_order_type_fields
from .order_outcome import (
    ORDER_CANCELLED,
    ORDER_STATUS_UNKNOWN,
    REASON_BROKER_REJECTED,
    REASON_RESPONSE_UNCONFIRMED,
    DispatchProgress as _LiveWriteProgress,
    annotate,
    cancel_acknowledgement,
    single_leg_outcomes,
)
from .rate_limiter import rate_limit

logger = logging.getLogger("flinttrade.order_routes")

# HTTP backstop above the 10-per-second-per-exchange cap, so an NSE burst and
# a BSE order in the same second reach the order rate limiter.
_ORDER_ROUTE_USER_RATE = 30


@dataclass(frozen=True)
class CompletedPreInvocationRefusal:
    """Canonical completion proof, never inferred from an HTTP/error shape."""

    cause: str = "canonical_completed_pre_invocation_refusal"


@dataclass(frozen=True)
class CanonicalDispatchOutcome:
    """A completed canonical call and its independently observed write frontier."""

    response: Any
    status: int | None
    refusal: CompletedPreInvocationRefusal | None = None


def dispatch_native_command(body: dict[str, Any], *, adapter_id: str, account_id: str,
                            authority: Any, cancel_order_id: str | None = None) -> CanonicalDispatchOutcome:
    """Use the ordinary gate/router, retaining authoritative completion evidence.

    The progress object is created here and passed through every queue site.
    Returning before any queue, or an awaited coroutine's completed failure
    before invocation, proves refusal. A pending task, wait timeout or invoked
    adapter never does, regardless of exception class or HTTP status.
    """
    from .native_autonomy import NativeDispatchAuthority
    if type(authority) is not NativeDispatchAuthority:
        raise ValueError("trusted native command authority required")
    progress = _LiveWriteProgress(before_invoke=authority.on_invoke)
    response, status = None, None
    try:
        if cancel_order_id is not None:
            with _require_live_safety().order_admission(f"{adapter_id}:{account_id}"):
                response, status = _dispatch_live_cancel(
                    {"orderid": cancel_order_id}, {}, adapter_id=adapter_id, account_id=account_id,
                    native_authority=authority, progress=progress)
        else:
            from .l2_state import managed_safety_reads

            def verify_reads() -> Any:
                """Borrow only this retained command's current read authority."""
                return authority.read_context(body, adapter_id, account_id)

            from .account_setup import setup_for

            app = current_app._get_current_object()
            setup = setup_for(app)
            reads = (managed_safety_reads(app, adapter_id, account_id, verify_reads)
                     if setup is not None and setup.production else nullcontext())
            with reads:
                response, status = _dispatch_live_order(
                    "place", body, {}, adapter_id=adapter_id, account_id=account_id,
                    native_authority=authority, progress=progress)
    except Exception:
        # Completion is observed here; the exception's type is not evidence.
        pass
    refusal = CompletedPreInvocationRefusal() if not progress.started or progress.failed_before_invoke else None
    return CanonicalDispatchOutcome(response, status, refusal)


def _run_on_client_loop(coro: Any) -> Any:
    """Run a broker-bound coroutine on the shared client's owner event loop.

    Order dispatch and gated reads ultimately await the app-owned native broker
    client (and native adapters' pooled HTTP clients). Driving them on a fresh
    ``asyncio.run()`` loop per request poisons those loop-affine connection
    pools ("Event loop is closed" on alternating requests), so every sync
    entry point marshals onto ONE persistent loop via the client's run_sync.
    Falls back to ``asyncio.run`` when no shared client is configured (tests).
    """
    from .broker_client import BrokerClient  # noqa: PLC0415

    client = current_app.config.get("CLIENT") or current_app.config.get("BROKER_CLIENT")
    if isinstance(client, BrokerClient):
        return client.run_sync(coro)
    # Test fakes / unconfigured apps: one fresh loop per call is correct.
    return asyncio.run(coro)


def _http_broker_error_fields(exc: BaseException, adapter_id: str) -> dict[str, str]:
    """Detach whitelisted canonical error properties; never stringify an SDK fault."""
    from flinttrade_core import exceptions as errors  # noqa: PLC0415
    from flinttrade_gateway.brokers.dhan_mapping import DhanApiRejection  # noqa: PLC0415

    known_types = (
        errors.BrokerError, errors.OrderError, errors.OrderRejectedByBroker,
        errors.InsufficientFunds, errors.InvalidPrice, errors.InvalidQuantity, errors.InvalidSymbol,
        errors.MarketClosed, errors.UnsupportedOrderType, errors.AuthError, errors.CredentialsInvalid,
        errors.SessionExpired, errors.RateLimitError, errors.NetworkError, errors.BrokerTimeout, errors.BrokerInternal,
        DhanApiRejection,
    )
    if type(exc) not in known_types:
        return {}
    properties = object.__getattribute__(exc, "__dict__")
    if type(properties) is not dict:
        return {}
    broker_id = properties.get("broker_id")
    if type(broker_id) is not str or broker_id != adapter_id:
        return {}
    fields = {}
    code = properties.get("broker_code")
    message = properties.get("broker_message")
    if adapter_id == "kotakneo":
        from flinttrade_gateway.brokers.kotakneo_sdk import _SDK_LOG_FILTER  # noqa: PLC0415

        # Reuse the pinned facade's known-credential redactor on both channels.
        # A native code-shaped string can itself equal session credential text.
        if type(code) is str:
            code = _SDK_LOG_FILTER._redact(code)
        if type(message) is str:
            message = _SDK_LOG_FILTER._redact(message)
    if type(code) is str and re.fullmatch(r"[A-Za-z0-9_.:-]{1,64}", code, flags=re.ASCII):
        fields["broker_code"] = code
    # Only the explicitly separate native reason belongs to this protocol.
    # Never use exception args, raw bodies or duck-typed properties instead.
    if type(message) is str:
        if message and len(message) <= 4096:
            from .log_stream import redact_identity  # noqa: PLC0415

            redacted = redact_identity(message) or ""
            fields["broker_message"] = " ".join(redacted.split())[:256]
    reason = properties.get("reason")
    if type(exc) is DhanApiRejection and type(reason) is str and reason:
        fields["broker_reason"] = reason
    return fields


def _live_write_error_status(
    exc: Exception, *, broker_error_status: int = 500, disconnected_first: bool = False,
) -> int:
    """Resolve the existing HTTP class policy, never invocation or retry authority.

    Args:
        exc: Caught dispatch failure; no exception properties or text are read.
        broker_error_status: Existing BrokerError/ValueError status (502 only
            for extended verbs; ordinary writes retain 500).
        disconnected_first: Preserve placement's disconnected-before-rate
            precedence, including exceptions inheriting both classes.

    Returns:
        The pre-invocation status. ``_live_write_error`` still overrides refusal
        statuses from observed progress when dispatch is uncertain.
    """
    from flinttrade_core.exceptions import (  # noqa: PLC0415
        BrokerError,
        SafetyBypassError,
        UnsupportedCapabilityError,
    )

    # Match the real inheritance used by except, not a duck-typed __class__.
    from flinttrade_core.order_rules import OrderRuleRefused  # noqa: PLC0415
    from flinttrade_engine.algo_tag_guard import AlgoTagLimitError  # noqa: PLC0415
    from flinttrade_gateway.exceptions import BrokerNotFoundError  # noqa: PLC0415

    error_type = type(exc)
    if issubclass(error_type, OrderRuleRefused):
        return int(error_type.http_status)
    if issubclass(error_type, SafetyBypassError):
        return 403
    disconnected = issubclass(error_type, (BrokerNotFoundError, KeyError))
    if disconnected_first and disconnected:
        return 503
    if issubclass(error_type, AlgoTagLimitError):
        return 429
    if disconnected:
        return 503
    if issubclass(error_type, (NotImplementedError, UnsupportedCapabilityError)):
        return 501
    if issubclass(error_type, (BrokerError, ValueError)):
        return broker_error_status
    return 500


def _live_write_error(
    exc: BaseException, *, message: str, http_status: int, progress: _LiveWriteProgress,
    adapter_id: str, account_id: str, operation: str, item: Mapping[str, Any], fail_message: str,
) -> tuple[Any, int]:
    """Preserve origin/reason and explicit uncertainty at existing HTTP catches."""
    unknown = progress.outcome_unknown
    affected = {"broker": adapter_id, "account_id": account_id, "operation": operation}
    for name in ("order_id", "symbol", "exchange", "product", "action", "leg_name"):
        value = item.get(name)
        if type(value) is str and value and len(value) <= 256 and value.isprintable():
            affected[name] = value
    response = {
        "status": "error", "message": ORDER_STATUS_UNKNOWN if unknown else message,
        "dispatch_outcome": "unknown_after_dispatch" if unknown else "refused_before_dispatch",
        "retry_safe": False, "affected_item": affected, **_http_broker_error_fields(exc, adapter_id),
    }
    if unknown:
        response["order_outcome"] = "unknown"
        response["reason"] = REASON_RESPONSE_UNCONFIRMED
        response["leg_outcomes"] = single_leg_outcomes("unknown")
    else:
        from flinttrade_core.order_rules import OrderRuleRefused, results_payload  # noqa: PLC0415

        # Real inheritance only; a duck-typed ``__class__`` is never consulted.
        if issubclass(type(exc), OrderRuleRefused):
            response["message"] = str(exc)
            response["code"] = "order_rule_blocked"
            response["rule_results"] = results_payload(exc.results)
    return jsonify(response), (502 if http_status == 502 else 500) if unknown else http_status


def _redact_exc(exc: object, account_id: object) -> str:
    """Scrub a raw broker account id out of an exception message for logging.

    Registry and session-provider errors embed the raw selector (for example
    ``"Account 'D1' not found in registry."``); logging the exception tail
    verbatim would re-leak the account id that :func:`account_ref` is meant to
    keep out of runtime logs. Returns the message with any literal occurrence of
    the account id replaced by its stable, non-reversible reference.
    """
    text = str(exc)
    raw = str(account_id or "").strip()
    if raw and raw in text:
        text = text.replace(raw, account_ref(account_id))
    return text


# Frontend `api.ts` posts to `/ft-api/api/v1/orders/<X>` (→ `/api/v1/orders/<X>`
# after the WSGI prefix strip). The blueprint must therefore live under
# `/api/v1/orders`, not the project's general `/v1/X` convention. (Previously
# registered at `/v1/orders/*`, which silently 404'd every order placement
# until the 2026-05-19 multi-agent audit surfaced it.) The advanced-order
# routes (basket / split / options-strategy) were folded into this blueprint on
# 2026-07-09 — previously a separate engine `order_bp` mounted at the same
# prefix — so one blueprint now owns the whole `/api/v1/orders/*` surface.
orders_bp = Blueprint("orders", __name__, url_prefix="/api/v1/orders")

# ---------------------------------------------------------------------------
# Valid trading modes
# ---------------------------------------------------------------------------

_MODE_EXPLORE = "explore"
_MODE_PRACTICE = "practice"
_MODE_LIVE = "live"

_VALID_MODES = frozenset({_MODE_EXPLORE, _MODE_PRACTICE, _MODE_LIVE})

# Other place-shaped routes delegate here. They do not call the sandbox or a broker.
_PLACE_ROUTE_REQUIRED = "Orders are placed through /api/v1/orders/place."

# Example (the explore claim) never places. Both order dispatchers share this refusal.
_EXAMPLE_ORDERS_REFUSAL = "Orders are not available for Example. Switch to Practice or Live to trade."

# ---------------------------------------------------------------------------
# Recognised local action names. Unsupported Live actions are refused below.
# ---------------------------------------------------------------------------

_ORDER_ACTIONS = frozenset(
    {"place", "modify", "cancel", "cancel-all", "options", "options-multi", "gtt-place", "gtt-modify", "gtt-cancel"}
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _get_mode_from_jwt() -> str | None:
    """Extract the ``mode`` claim from the request's Bearer JWT.

    Returns:
        The mode string (``"explore"``, ``"practice"``, or ``"live"``) from
        the JWT payload, or ``None`` if the token is absent, expired, or
        invalid.
    """
    from .auth_routes import decode_token  # noqa: PLC0415
    from .practice_agent_adapter import PracticeAgentError  # noqa: PLC0415
    from .protection_grants import request_principal  # noqa: PLC0415
    from .protection_scope import request_execution_binding  # noqa: PLC0415

    try:
        if request_principal() is not None:
            return _MODE_PRACTICE
        if request_execution_binding() is not None:
            return _MODE_PRACTICE
    except PracticeAgentError:
        return None

    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        token = request.headers.get("X-FlintTrade-Token", "").strip()
    if not token:
        return None

    try:
        payload = decode_token(token)
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return None

    return payload.get("mode") or None


def _is_live_mode_unlocked() -> bool:
    """Check whether the current request carries a JWT with ``live_mode_unlocked``.

    Extracts the Bearer token from the ``Authorization`` header, decodes it
    using the shared JWT secret from :mod:`auth_routes`, and inspects the
    ``live_mode_unlocked`` claim.

    Returns:
        ``True`` if the JWT is valid and contains ``live_mode_unlocked: true``.
        ``False`` otherwise (missing token, expired, invalid, or claim absent).
    """
    from .auth_routes import decode_token  # noqa: PLC0415

    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        # Also try X-API-Key — some callers may send the JWT there
        token = request.headers.get("X-FlintTrade-Token", "").strip()
    if not token:
        return False

    try:
        payload = decode_token(token)
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return False

    return bool(payload.get("live_mode_unlocked"))


def _mode_header_mismatch_response(
    jwt_mode: str | None,
    *,
    route_label: str,
) -> tuple[Any, int] | None:
    """Reject a supplied client mode assertion that contradicts signed JWT authority."""
    header_mode = (request.headers.get("X-FlintTrade-Mode") or "").strip().lower()
    signed_mode = (jwt_mode or "").strip().lower()
    if not header_mode or not signed_mode or header_mode == signed_mode:
        return None

    logger.warning(
        "%s — X-FlintTrade-Mode header ('%s') disagrees with JWT mode claim ('%s'); rejected",
        route_label,
        header_mode,
        signed_mode,
    )
    return jsonify(
        {
            "status": "error",
            "message": "X-FlintTrade-Mode does not match the authenticated mode",
        }
    ), 403


_ADVANCED_NUMERIC_FIELDS = (
    "target_price", "stop_loss_price", "trailing_jump", "iceberg_legs", "price1", "trigger_price1", "quantity1",
)
_TRIGGER_FIELDS = ("entry_trigger_type", "stop_loss_trigger_type", "target_trigger_type")


def _raw_order_intent(
    body: Mapping[str, Any], *, adapter_id: str = "", modifying: bool = False,
) -> dict[str, Any]:
    """Validate raw presence/domains before selecting signed canonical fields.

    Inactive native aliases may be ignored only after validation. Active aliases
    without a reviewed canonical representation are refused, never downgraded.
    """
    canonical: dict[str, Any] = {}
    if adapter_id == "deltaexchange":
        # Match the legacy placement guard before explicit canonical selection.
        # False/empty aliases are still supplied intent; only None is absent.
        for name in (
            "native", "post_only", "client_order_id", "stop_order_type", "stop_price", "trail_amount",
            "stop_trigger_method", "bracket_stop_loss_limit_price", "bracket_take_profit_limit_price",
            "bracket_stop_trigger_method", "reduce_only",
        ):
            if body.get(name) is not None:
                raise ValueError("Delta native intent requires a reviewed canonical contract")
    if "market_protection" in body and body["market_protection"] is not None and type(body["market_protection"]) is not bool:
        raise ValueError("Canonical market_protection must be Boolean")
    numeric_aliases = (
        "tsl_step_size", "trailingJump", "icebergLegs", "targetPrice", "stopLossPrice", "stop_loss_trailing_gap",
    )
    for name in (*_ADVANCED_NUMERIC_FIELDS, *numeric_aliases):
        if name not in body:
            continue
        raw = body[name]
        if type(raw) not in (str, int, float) or type(raw) is str and not raw.strip():
            raise ValueError("Advanced order controls must be exact numeric values")
        try:
            number = Decimal(str(raw))
        except InvalidOperation as exc:
            raise ValueError("Advanced order control is malformed") from exc
        if not number.is_finite() or number < 0:
            raise ValueError("Advanced order control must be finite and non-negative")
        if name in {"iceberg_legs", "icebergLegs", "quantity1"} and number != number.to_integral_value():
            raise ValueError("Advanced order quantity must be whole")
        if name in numeric_aliases and number != 0:
            raise ValueError("Active native alias is not represented by the canonical contract")
        if number != 0 and (modifying or adapter_id == "groww" or adapter_id == "indmoney" and name == "trailing_jump"):
            raise ValueError("Requested advanced order intent is unsupported")
        if name in _ADVANCED_NUMERIC_FIELDS:
            canonical[name] = str(raw)
    for name in ("is_tsl", "isTSL"):
        if name in body and (type(body[name]) is not bool or body[name]):
            raise ValueError("Active or malformed trailing flag is unsupported")
    for name in _TRIGGER_FIELDS:
        if name not in body:
            continue
        raw = body[name]
        if raw is not None and (type(raw) is not str or not raw.strip()):
            raise ValueError("Trigger type must be explicit text")
        if raw is not None and (modifying or adapter_id == "groww"):
            raise ValueError("Requested smart trigger intent is unsupported")
        canonical[name] = raw
    return canonical


def _body_to_order(
    body: dict[str, Any], *, variety: str | None = None, adapter_id: str = "",
) -> Any:
    """Build a typed :class:`Order` from a decoded request body for the SafetySystem.

    The legacy path forwarded the raw dict; the 5-layer ``SafetySystem.check_order``
    needs the typed model to validate symbol, quantity, price, exchange, and market
    hours. Enum coercion (action/exchange/product/pricetype) raises ``ValueError`` on
    a bad value, which the caller maps to HTTP 400 rather than letting it 500.

    Args:
        body: Decoded JSON request body.
        variety: When set (e.g. ``"gtt"`` for the forever route), overrides the
            request variety and carries the variety-specific pass-throughs from
            the body (the Dhan OCO second-leg trio ``price1`` /
            ``trigger_price1`` / ``quantity1``, the Upstox protective
            ``target_price`` / ``stop_loss_price`` fields, and broker-specific
            GTT ``*_trigger_type`` fields). A normal place still preserves an
            explicitly requested ``variety`` and ``validity`` so the signed
            order reaching the adapter cannot silently become a regular DAY
            order.
    """
    from flinttrade_core.models import (  # noqa: PLC0415
        Action,
        Exchange,
        Order,
        PriceType,
        Product,
    )

    # Validate aliases at the shared construction seam, including replacement legs
    # that do not pass through place admission. Never mutate the caller's body.
    body = normalise_order_type_fields(body)

    if {"market_protection_by_strategy", "market_protection_by_index", "rules"}.intersection(body):
        raise ValueError("Native percentage/rule intent requires a reviewed canonical contract")
    advanced = _raw_order_intent(body, adapter_id=adapter_id or str(body.get("broker") or "").strip().lower())

    # Quantity is represented as a decimal string but must be a whole number of units —
    # validate up-front so a fat-finger "10.5"/"abc" is a clean 400, not a 500
    # from the int(...) coercion inside SafetySystem.check_order.
    quantity = str(body.get("quantity", "1"))
    try:
        if int(quantity) < 0:
            raise ValueError("must be non-negative")
    except (TypeError, ValueError) as exc:
        raise ValueError(f"quantity must be a whole number of units, got {quantity!r}") from exc

    extra = advanced
    requested_variety = variety if variety is not None else body.get("variety")
    if requested_variety is not None:
        extra["variety"] = str(requested_variety)
    if body.get("validity") is not None:
        extra["validity"] = str(body["validity"])
    if "amoTime" in body:
        raise ValueError("Native AMO timing alias requires canonical amo_time")
    if body.get("amo_time") is not None:
        if (adapter_id != "dhan" or str(requested_variety).lower() != "amo"
                or type(body["amo_time"]) is not str
                or body["amo_time"] not in {"PRE_OPEN", "OPEN", "OPEN_30", "OPEN_60"}):
            raise ValueError("AMO timing is unsupported for the selected placement")
        extra["amo_time"] = body["amo_time"]

    return Order(
        symbol=str(body.get("symbol") or ""),
        action=Action(str(body.get("action", "BUY")).upper()),
        exchange=Exchange(str(body.get("exchange", "NSE")).upper()),
        pricetype=PriceType(str(body.get("pricetype") or body.get("order_type") or "MARKET").upper()),
        product=Product(str(body.get("product", "MIS")).upper()),
        quantity=quantity,
        price=str(body.get("price", "0")),
        trigger_price=str(body.get("trigger_price", "0")),
        disclosed_quantity=str(body.get("disclosed_quantity", "0")),
        strategy=str(body.get("strategy") or "Flint"),
        admission_note=str(body.get("rationale") or body.get("note") or body.get("admission_note") or ""),
        market_protection=body.get("market_protection"),
        exit_only=body.get("exit_only") is True,
        **extra,
    )


def _safety_runtime_unavailable_response() -> tuple[Any, int]:
    return jsonify(
        {
            "status": "error",
            "message": "Validated order safety configuration is unavailable; no broker write was sent.",
        }
    ), 503


def _require_live_safety() -> Any:
    from .safety_config import require_ready_safety  # noqa: PLC0415

    return require_ready_safety(current_app.config)


def _live_kill_switch_block() -> tuple[Any | None, tuple[Any, int] | None]:
    """Return the L5 block and any safety-runtime availability response.

    The minimum guard applied to every NON-place live action (modify/cancel/etc.)
    that cannot yet route through the gated :class:`BrokerRouter` — a halted
    account must not be able to push any live order even on the direct-forward path.
    """
    from .safety_config import SafetyRuntimeUnavailable  # noqa: PLC0415

    try:
        safety = _require_live_safety()
    except SafetyRuntimeUnavailable:
        return None, _safety_runtime_unavailable_response()
    result = safety.l5_kill.validate()
    return (None if result.passed else result), None


def _gather_l2_state(adapter_id: str, *, account_id: str = "default") -> tuple[list[Any], float, float]:
    """Best-effort live ``(positions, used_margin, total_balance)`` for L2.

    Sync wrapper over the ONE shared :func:`flinttrade_core.l2_state.gather_l2_state`
    implementation (also used by the webhook dispatcher) — the native
    branch, session resolution, and error classification must never drift
    between copies. Runs two reads on the human order path; acceptable latency
    for the cumulative-exposure brake.
    """
    from .l2_state import gather_l2_state  # noqa: PLC0415

    return _run_on_client_loop(gather_l2_state(current_app.config, adapter_id, account_id=account_id))


def _gather_safety_state(
    adapter_id: str,
    *,
    account_id: str = "default",
    orders: list[Any] | tuple[Any, ...] = (),
    reservations: list[Any] | tuple[Any, ...] = (),
    include_order_margin: bool = False,
) -> Any:
    """Return the complete selector-scoped L2/L4 portfolio snapshot.

    Unlike :func:`_gather_l2_state`, this path is intentionally fail-closed:
    live admission cannot interpret an unavailable local daily-P&L calculation
    as zero loss.
    """
    from .l2_state import gather_safety_state  # noqa: PLC0415

    return _run_on_client_loop(
        gather_safety_state(
            current_app.config,
            adapter_id,
            account_id=account_id,
            orders=orders,
            reservations=reservations,
            include_order_margin=include_order_margin,
        )
    )


def _laya_place_response(body: dict[str, Any], *, mode: str, source: str) -> tuple[Any, int] | None:
    """Admit one operator place before SafetySystem or the practice sandbox.

    ``source`` is fixed by this server entry. The request body cannot choose it.
    A refusal or a clamp returns before any write ticket is minted.
    """
    from flinttrade_engine.laya import place_block, process_laya, proposal_from_place_fields  # noqa: PLC0415

    proposal = proposal_from_place_fields(body, mode=mode, source=source)
    blocked = place_block(process_laya().admit(proposal), proposal.quantity)
    if blocked is None:
        return None
    status = int(blocked.pop("http_status"))
    logger.info(
        "Decision model %s | mode=%s symbol=%s",
        blocked.get("code"),
        mode,
        body.get("symbol", "?"),
    )
    return jsonify(blocked), status


def _book_rows(value: Any) -> list[dict[str, Any]]:
    """Keep dict rows. Anything else is an unreadable book."""
    if not isinstance(value, list):
        return []
    rows: list[dict[str, Any]] = []
    for row in value:
        if isinstance(row, dict):
            rows.append(row)
        elif isinstance(row, Mapping):
            rows.append(dict(row))
    return rows


def _quantity_from_body(body: Mapping[str, Any]) -> int:
    raw = body.get("quantity")
    if isinstance(raw, bool) or raw is None:
        return 0
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float) and math.isfinite(raw) and raw.is_integer():
        return int(raw)
    if isinstance(raw, str):
        try:
            return int(raw.strip())
        except ValueError:
            return 0
    return 0


def _contract_label(body: Mapping[str, Any]) -> str:
    """Symbol shown in an exit refusal. Empty bodies say ``this contract``."""
    symbol = str(body.get("symbol") or "").strip()
    return symbol or "this contract"


def _exit_pending_response(contract: str) -> tuple[Any, int]:
    """Refuse a second exit while one of ours is still unfilled."""
    from flinttrade_engine.reduce_only import exit_already_pending_message  # noqa: PLC0415

    message = exit_already_pending_message(contract)
    return jsonify(
        {
            "status": "error",
            "code": "exit_pending",
            "message": message,
            "reason": message,
        }
    ), 409


def _exit_orders_unreadable_response(contract: str) -> tuple[Any, int]:
    """Refuse another exit while the broker order book cannot be read."""
    from flinttrade_engine.reduce_only import exit_orders_unreadable_message  # noqa: PLC0415

    message = exit_orders_unreadable_message(contract)
    return jsonify(
        {
            "status": "error",
            "code": "exit_orders_unreadable",
            "message": message,
            "reason": message,
        }
    ), 409


def _own_exit_pending(
    body: Mapping[str, Any],
    positions: Sequence[Mapping[str, Any]],
    our_orders: Sequence[Mapping[str, Any]],
    extra_pending: int = 0,
) -> bool:
    """True when this place is another exit and one of ours is already open."""
    from flinttrade_engine.reduce_only import own_exit_already_pending  # noqa: PLC0415

    return own_exit_already_pending(
        symbol=str(body.get("symbol") or ""),
        exchange=str(body.get("exchange") or ""),
        product=str(body.get("product") or "MIS"),
        action=str(body.get("action") or ""),
        positions=positions,
        our_orders=our_orders,
        extra_pending=extra_pending,
    )


def _record_reduce_only(body: Mapping[str, Any], mode: str) -> None:
    """Log a proven exit. The body cannot choose this path."""
    from flinttrade_engine.laya import process_laya, proposal_from_place_fields  # noqa: PLC0415

    proposal = proposal_from_place_fields(body, mode=mode, source="operator")
    process_laya().admit_reduce_only(proposal)


def _exit_ticket_admission(
    body: dict[str, Any], positions: Sequence[Mapping[str, Any]] | None
) -> tuple[tuple[Any, int] | None, list[Any]]:
    """Hold an exit ticket to the open position read just now.

    Returns ``(refusal, results)``. A flat or same-side position refuses the
    order; a larger quantity is cut to the open size in ``body`` and a warn
    result says so. Bodies without ``exit_only`` pass through unchanged.
    """
    from flinttrade_core.order_rules import exit_admission  # noqa: PLC0415

    if body.get("exit_only") is not True:
        return None, []
    net = _position_net(positions, body) if positions is not None else None
    if net is None:
        message = "Open position could not be read. Order not sent."
        return (jsonify({"status": "error", "code": "exit_position_unreadable", "message": message}), 409), []
    quantity, results = exit_admission(body, net)
    if quantity < 1:
        return _order_rule_refusal(results), results
    if quantity != _quantity_from_body(body):
        body["quantity"] = quantity
    return None, results


def _optional_positive_int(raw: object) -> int | None:
    """Positive integer from a JSON field. Strings of digits are accepted."""
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, int):
        return raw if raw > 0 else None
    if isinstance(raw, str) and raw.strip().isdigit():
        value = int(raw.strip())
        return value if value > 0 else None
    return None


def _quantity_admission_response(body: Mapping[str, Any]) -> tuple[Any, int] | None:
    """Refuse a lot-size or freeze-quantity breach before Laya or a write.

    The broker's ``freeze_qty`` is used when the body carries one. Otherwise
    the NSE and BSE index limits in ``qty_freeze`` apply. The order is not split.
    """
    from flinttrade_engine.qty_freeze import quantity_admission_refusal  # noqa: PLC0415

    quantity = _quantity_from_body(body)
    if quantity < 1:
        return None
    symbol = str(body.get("symbol") or "")
    broker_freeze_qty = _optional_positive_int(body.get("freeze_qty"))
    message = quantity_admission_refusal(
        symbol,
        str(body.get("exchange") or ""),
        quantity,
        lot_size=_optional_positive_int(body.get("lot_size")),
        broker_freeze_qty=broker_freeze_qty,
    )
    if message is None:
        return None
    return jsonify(
        {
            "status": "error",
            "code": "quantity_admission",
            "message": message,
        }
    ), 400


def _admit_place(
    body: dict[str, Any],
    *,
    mode: str,
    live: bool,
    positions: list[dict[str, Any]],
    our_orders: list[dict[str, Any]],
    broker_orders: list[dict[str, Any]] | None,
    extra_pending: int = 0,
) -> tuple[tuple[Any, int] | None, bool]:
    """Full-admit, or record a reduce-only exit and let the place continue.

    Returns ``(response, qualified)``. ``reduce_only`` on the request body
    is ignored. ``qualified`` is true only when this call recorded a
    reduce-only exit. A quantity that breaks the lot size or the freeze
    quantity stops here and is not split into smaller orders.
    """
    refused = _quantity_admission_response(body)
    if refused is not None:
        return refused, False
    from flinttrade_engine.reduce_only import classify_reduce_only  # noqa: PLC0415

    decision = classify_reduce_only(
        symbol=str(body.get("symbol") or ""),
        exchange=str(body.get("exchange") or ""),
        product=str(body.get("product") or "MIS"),
        action=str(body.get("action") or ""),
        quantity=_quantity_from_body(body),
        positions=positions,
        our_orders=our_orders,
        broker_orders=broker_orders,
        live=live,
        extra_pending=extra_pending,
    )
    if decision.qualifies:
        _record_reduce_only(body, mode)
        return None, True
    return _laya_place_response(body, mode=mode, source="operator"), False


def _practice_books(sandbox: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if sandbox is None:
        return [], []
    try:
        positions = sandbox.get_positions()
    except Exception:  # noqa: BLE001 - no position means the place cannot be an exit
        positions = []
    try:
        orders = sandbox.get_orders()
    except Exception:  # noqa: BLE001 - no order book means no pending exit of ours
        orders = []
    return _book_rows(positions), _book_rows(orders)


def _exit_book_rows(raw: Any, *, containers: tuple[str, ...], fields: tuple[str, ...]) -> list[dict[str, Any]]:
    """Keep raw aliases intact; malformed books are unavailable, never empty.

    Native readers may return mappings or typed rows. Materialising typed fields
    is not permission to pick an alias, coerce a quantity or discard a bad row.
    """
    if isinstance(raw, Mapping):
        present = [name for name in containers if name in raw]
        if present:
            if len(present) != 1:
                raise ValueError("Exit book has ambiguous containers")
            if (
                "status" in raw and str(raw["status"]).strip().lower() not in {"success", "ok"}
                or raw.get("success") is False
                or any(raw.get(name) not in (None, "", [], {}) for name in ("error", "errors"))
            ):
                raise ValueError("Exit book response is not successful")
            return _exit_book_rows(raw[present[0]], containers=containers, fields=fields)
        if not any(name in raw for name in ("symbol", "trading_symbol", "tradingsymbol")):
            raise ValueError("Exit book lacks rows")
        rows: Any = [raw]
    elif isinstance(raw, (list, tuple)):
        rows = raw
    elif any(hasattr(raw, name) for name in ("symbol", "trading_symbol", "tradingsymbol")):
        rows = [raw]
    else:
        raise ValueError("Exit book is not a row list")
    result = []
    for row in rows:
        if isinstance(row, Mapping):
            evidence = dict(row)
        else:
            evidence = {name: getattr(row, name) for name in fields if hasattr(row, name)}
        symbols = [evidence[name] for name in ("symbol", "trading_symbol", "tradingsymbol") if name in evidence]
        if not any(isinstance(value, str) and value.strip() for value in symbols):
            raise ValueError("Exit row lacks instrument identity")
        exchange = evidence.get("exchange")
        if not isinstance(exchange, str) or not exchange.strip():
            raise ValueError("Exit row lacks exchange identity")
        result.append(evidence)
    return result


def _normalise_exit_positions(raw: Any) -> list[dict[str, Any]]:
    return _exit_book_rows(
        raw,
        containers=("data", "positions", "net", "day"),
        fields=(
            "symbol", "trading_symbol", "tradingsymbol", "exchange", "product",
            "net_qty", "netQty", "net_quantity", "quantity", "qty", "side", "transaction_type", "action",
        ),
    )


def _normalise_exit_orders(raw: Any) -> list[dict[str, Any]]:
    return _exit_book_rows(
        raw,
        containers=("data", "orders", "orderbook", "order_book"),
        fields=(
            "symbol", "trading_symbol", "tradingsymbol", "exchange", "product", "action", "transaction_type",
            "status", "order_status", "orderStatus", "order_id", "orderid", "orderId", "broker_order_id",
            "quantity", "qty", "filled_qty", "filled_quantity", "filledQty", "tradedQty",
        ),
    )


async def _fetch_broker_exit_books(
    adapter_id: str,
    account_id: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]] | None]:
    """Read positions and the broker order book.

    An unreadable order book returns positions with broker orders ``None``;
    it cannot prove a reduce-only exit. An unreadable position book raises.
    """
    from flinttrade_core.l2_state import _read, _resolve_account_source  # noqa: PLC0415

    source = _resolve_account_source(current_app.config, adapter_id, account_id)
    positions_raw = await _read(source, "positions")
    positions = _normalise_exit_positions(positions_raw)
    try:
        orders_raw = await _read(source, "order_book")
    except Exception:  # noqa: BLE001 - unavailable orders cannot qualify a reducing place
        logger.info("Broker order book unreadable; reduce-only proof unavailable | adapter=%s", adapter_id)
        return positions, None
    return positions, _normalise_exit_orders(orders_raw)


def _live_exit_books(
    adapter_id: str,
    account_id: str,
) -> tuple[list[dict[str, Any]] | None, list[dict[str, Any]], list[dict[str, Any]] | None]:
    """Return raw exit evidence, distinguishing unavailable from known empty.

    ``positions is None`` cannot prove either an exit or flatness. Broker orders
    ``None`` cannot qualify a live reducing place. The configured test/read hook
    must obey the same row-shape boundary as the native reader.
    """
    hook = current_app.config.get("REDUCE_ONLY_LIVE_BOOKS")
    try:
        if callable(hook):
            positions, our_orders, broker_orders = hook(adapter_id, account_id)
            return (
                _normalise_exit_positions(positions),
                _normalise_exit_orders(our_orders),
                None if broker_orders is None else _normalise_exit_orders(broker_orders),
            )
        positions, broker_orders = _run_on_client_loop(
            _fetch_broker_exit_books(adapter_id, account_id),
        )
    except Exception:  # noqa: BLE001 - unreadable/malformed books cannot prove flatness
        logger.info("Broker exit evidence unavailable | adapter=%s", adapter_id)
        return None, [], None
    return positions, [], broker_orders


def _exit_position_quantity(row: Mapping[str, Any]) -> int:
    """Read agreeing signed whole quantities without a flatness fallback."""
    values = []
    for name in ("net_qty", "netQty", "net_quantity", "quantity", "qty"):
        if name not in row:
            continue
        raw = row[name]
        if isinstance(raw, bool) or not isinstance(raw, (str, int, float, Decimal)):
            raise ValueError("Position quantity is unavailable")
        try:
            value = Decimal(str(raw))
        except InvalidOperation as exc:
            raise ValueError("Position quantity is malformed") from exc
        if not value.is_finite() or value != value.to_integral_value():
            raise ValueError("Position quantity is not whole")
        values.append(int(value))
    if not values or any(value != values[0] for value in values):
        raise ValueError("Position quantity aliases are missing or conflicting")
    for names in (("symbol", "trading_symbol", "tradingsymbol"), ("side", "transaction_type", "action")):
        aliases = {str(row[name]).strip().upper() for name in names if name in row and row[name] not in (None, "")}
        if len(aliases) > 1:
            raise ValueError("Position identity aliases conflict")
    quantity = values[0]
    side = next((str(row[name]).strip().upper() for name in ("side", "transaction_type", "action")
                 if name in row and row[name] not in (None, "")), "")
    if side == "SELL" and quantity > 0 and not any(name in row for name in ("net_qty", "netQty", "net_quantity")):
        return -quantity
    return quantity


def _position_net(positions: Sequence[Mapping[str, Any]], body: Mapping[str, Any]) -> int | None:
    """Signed open quantity, zero when absent, ``None`` on ambiguous evidence."""
    symbol = str(body.get("symbol") or "").strip().upper()
    exchange = str(body.get("exchange") or "").strip().upper()
    product = str(body.get("product") or "MIS").strip().upper() or "MIS"
    for row in positions:
        row_symbols = {str(row.get(name) or "").strip().upper() for name in ("symbol", "trading_symbol", "tradingsymbol")}
        row_exchange = str(row.get("exchange") or "").strip().upper()
        row_product = str(row.get("product") or "MIS").strip().upper() or "MIS"
        if symbol not in row_symbols or row_exchange != exchange or row_product != product:
            continue
        try:
            return _exit_position_quantity(row)
        except ValueError:
            return None
    return 0


def _placed_order_id(result: Any) -> str:
    """One exact ACK identity for an existing reducing hold, or unresolved.

    Scalar first-ID compatibility is not all-child quantity coverage. A native
    multi-ID ACK stays unresolved here; no per-child allocation is invented.
    """
    from flinttrade_gateway.router import placement_acknowledgement_fields  # noqa: PLC0415

    ids = placement_acknowledgement_fields(result).get("order_ids")
    if ids is not None and len(ids) != 1:
        return ""
    if isinstance(result, str):
        return result if result and result.isprintable() and not any(ch.isspace() for ch in result) else ""
    if isinstance(result, Mapping):
        for name in ("orderid", "order_id", "orderId"):
            value = result.get(name)
            if isinstance(value, str) and value.strip():
                return value.strip()
        nested = result.get("data")
        if nested is not None and nested is not result:
            return _placed_order_id(nested)
    return ""


def _prepare_live_reduce_only(
    body: dict[str, Any],
    *,
    adapter_id: str,
    account_id: str,
) -> tuple[tuple[Any, int] | None, tuple[tuple[str, str, str, str, str, str], int, int] | None, list[Any]]:
    """Classify one live place under the contract lock.

    Returns ``(laya_block, reservation, exit_results)``. A reservation is held
    only when the order qualifies, so a second close sees it before the broker
    book does. The reservation tuple is ``(key, quantity, position_net)``. An
    exit ticket is held to the position read here; ``exit_results`` explains
    a reduced quantity.
    """
    from flinttrade_engine.reduce_only import (  # noqa: PLC0415
        contract_key,
        contract_lock,
        reconcile_reserved_exit,
        reserve_exit,
        reserved_exit,
    )

    key = contract_key(
        mode=_MODE_LIVE,
        adapter=adapter_id,
        account=account_id,
        symbol=str(body.get("symbol") or ""),
        exchange=str(body.get("exchange") or ""),
        product=str(body.get("product") or "MIS"),
    )
    with contract_lock(key):
        positions, our_orders, broker_orders = _live_exit_books(adapter_id, account_id)
        if positions is None:
            if body.get("exit_only") is True:
                return _exit_ticket_admission(body, None)[0], None, []
            return _laya_place_response(body, mode=_MODE_LIVE, source="operator"), None, []
        position_net = _position_net(positions, body)
        exit_refusal, exit_results = _exit_ticket_admission(body, positions)
        if exit_refusal is not None:
            return exit_refusal, None, exit_results
        # Exact ACK coverage validates every supplied identity/quantity/state
        # alias again. A full book's aggregate pending quantity is not proof
        # that an invisible local ACK is represented. Unavailable books restore
        # any previously represented local hold instead of releasing it.
        if position_net is not None:
            reconcile_reserved_exit(key, orders=broker_orders, position_net=position_net)
        if _own_exit_pending(body, positions, our_orders, reserved_exit(key)):
            label = _contract_label(body)
            if broker_orders is None:
                return _exit_orders_unreadable_response(label), None, exit_results
            return _exit_pending_response(label), None, exit_results
        block, qualified = _admit_place(
            body,
            mode=_MODE_LIVE,
            live=True,
            positions=positions,
            our_orders=our_orders,
            broker_orders=broker_orders,
            extra_pending=reserved_exit(key),
        )
        if not qualified or position_net is None:
            return block, None, exit_results
        quantity = _quantity_from_body(body)
        reserve_exit(key, quantity)
        return None, (key, quantity, position_net), exit_results


def _safety_state_unavailable_response() -> tuple[Any, int]:
    return jsonify(
        {
            "status": "error",
            "message": "Order safety state unavailable; no order was sent.",
        }
    ), 503


def _market_calendar() -> Any:
    """The scheduler calendar already loaded for this process, when one exists."""
    try:
        return current_app.config.get("TIME_SCHEDULER")
    except RuntimeError:
        return None


def _expiry_context(order: Any) -> tuple[str, ...] | None:
    """Expiry dates for admission: the date written on the contract symbol."""
    from flinttrade_engine.market_hours import symbol_expiry_context  # noqa: PLC0415

    return symbol_expiry_context(getattr(order, "symbol", None))


def _check_order_with_state(
    safety: Any,
    order: Any,
    portfolio_state: Any,
    *,
    adapter_id: str,
    account_id: str,
    admission: Any,
    label: str,
    margin_delta: float = 0.0,
) -> tuple[Any, int] | None:
    """Run the canonical SafetySystem and map its first refusal to HTTP 403."""
    results = safety.check_order(
        order,
        selector=f"{adapter_id}:{account_id}",
        positions=admission.positions,
        used_margin=admission.used_margin + margin_delta,
        total_balance=portfolio_state.total_balance,
        daily_pnl=portfolio_state.daily_pnl,
        starting_capital=portfolio_state.starting_capital,
        ltp=portfolio_state.ltp_for(order),
        net_delta=admission.net_delta,
        net_vega=admission.net_vega,
        expiry_calendar=_expiry_context(order),
        market_calendar=_market_calendar(),
    )
    blocked = next((result for result in results if not result.passed), None)
    if blocked is None:
        return None
    logger.warning(
        "%s blocked by safety layer %s | symbol=%s: %s",
        label,
        blocked.layer,
        getattr(order, "symbol", "?"),
        blocked.reason,
    )
    return jsonify(
        {
            "status": "error",
            "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
        }
    ), 403


def _check_order_through_safety(
    order: Any,
    adapter_id: str,
    *,
    account_id: str,
    margin_delta: float = 0.0,
    label: str,
) -> tuple[Any, int] | None:
    """Gather canonical state and run complete L1-L4 admission for one order."""
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("%s safety runtime unavailable: %s", label, type(exc).__name__)
        return _safety_runtime_unavailable_response()
    try:
        portfolio_state = _gather_safety_state(
            adapter_id,
            account_id=account_id,
            orders=[order],
        )
        admission = portfolio_state.admission_for(0)
    except Exception as exc:  # noqa: BLE001 - broker state must fail closed
        logger.error("%s safety state unavailable | adapter=%s: %s", label, adapter_id, type(exc).__name__)
        return _safety_state_unavailable_response()
    return _check_order_with_state(
        safety,
        order,
        portfolio_state,
        adapter_id=adapter_id,
        account_id=account_id,
        admission=admission,
        label=label,
        margin_delta=margin_delta,
    )


def _admit_modify_intent(
    order_id: str,
    changes: dict[str, Any],
    adapter_id: str,
    *,
    account_id: str,
    family: str = "regular",
    lease: Any,
    requested_fields: Collection[str] | None = None,
) -> tuple[tuple[Any, int] | None, Any | None, list[Any]]:
    """Prove no-increase intent or run complete admission for a live modify."""
    from .l2_state import (  # noqa: PLC0415
        ModifyCapabilityError,
        PortfolioSafetyStateError,
        classify_modify_intent,
    )

    try:
        intent = _run_on_client_loop(
            classify_modify_intent(
                current_app.config,
                adapter_id,
                order_id,
                changes,
                account_id=account_id,
                family=family,
                requested_fields=requested_fields,
            )
        )
    except ModifyCapabilityError as refusal:
        logger.warning(
            "Modify capability refused | family=%s adapter=%s: %s",
            family,
            adapter_id,
            refusal,
        )
        return (jsonify({"status": "error", "message": str(refusal)}), 501), None, []
    except PortfolioSafetyStateError as refusal:
        # Every PortfolioSafetyStateError message is a sentence authored in
        # l2_state (e.g. "An OPEN Upstox GTT order cannot change quantity",
        # "Super-order modify has an invalid leg name") — a crafted,
        # operator-actionable rule refusal. A generic 503 would hide exactly
        # what the operator must change.
        #
        # Stated precisely, because the looser version of this claim is wrong:
        # of the 129 raise sites, 101 pass a bare literal and 28 interpolate a
        # value — a field label, an internal reader method name, or the
        # exchange:symbol of an instrument in the request. So runtime values DO
        # reach the operator here. What never does
        # is a traceback, a filesystem path, a credential, or the text of an
        # underlying exception: no site wraps str(exc), and the `from exc` sites
        # attach the cause without putting it in the message. The operator is
        # the data principal and the instrument is their own input, so echoing
        # it back is the point rather than a leak.
        # Matching the narrow type here, rather than testing isinstance inside
        # a bare ``except Exception``, is what makes "only l2_state's own
        # refusal sentences are ever echoed" structural rather than a runtime
        # branch. Still a refusal: same 409, same fail-closed return shape.
        logger.error(
            "Modify intent refused | family=%s adapter=%s: %s",
            family,
            adapter_id,
            refusal,
        )
        return (jsonify({"status": "error", "message": str(refusal)}), 409), None, []
    except Exception as exc:  # noqa: BLE001 - an unprovable modify must fail closed
        logger.error(
            "Modify intent unavailable | family=%s adapter=%s: %s",
            family,
            adapter_id,
            type(exc).__name__,
        )
        return _safety_state_unavailable_response(), None, []
    if not intent.risk_increasing:
        return None, None, []
    try:
        safety = _require_live_safety()
        portfolio_state = _gather_safety_state(
            adapter_id,
            account_id=account_id,
            orders=[intent.proposed_order],
            reservations=lease.reservations,
            include_order_margin=True,
        )
        lease.reconcile(getattr(portfolio_state, "reconciled_reservation_ids", ()))
        admission = portfolio_state.admission_for(0)
    except Exception as exc:  # noqa: BLE001 - broker state must fail closed
        logger.error(
            "%s order modify safety state unavailable | adapter=%s: %s",
            family.title(),
            adapter_id,
            type(exc).__name__,
        )
        return _safety_state_unavailable_response(), None, []
    blocked = _check_order_with_state(
        safety,
        intent.proposed_order,
        portfolio_state,
        adapter_id=adapter_id,
        account_id=account_id,
        admission=admission,
        label=f"{family.title()} order modify",
    )
    return blocked, intent.proposed_order, admission.positions


_CONVERSION_PRODUCT_ALIASES = {
    "CNC": "CNC",
    "D": "CNC",
    "DELIVERY": "CNC",
    "I": "MIS",
    "INTRADAY": "MIS",
    "MARGIN": "NRML",
    "MIS": "MIS",
    "NRML": "NRML",
}


def _conversion_product(value: Any) -> str:
    product = _CONVERSION_PRODUCT_ALIASES.get(str(value or "").strip().upper())
    if product is None:
        raise ValueError("unsupported conversion product")
    return product


def _conversion_side(req: dict[str, Any]) -> str:
    position_type = str(req.get("position_type") or "").strip().upper()
    transaction_type = str(req.get("transaction_type") or req.get("action") or "").strip().upper()
    from_position = {"LONG": "BUY", "SHORT": "SELL"}.get(position_type)
    from_transaction = transaction_type if transaction_type in {"BUY", "SELL"} else None
    if position_type and from_position is None:
        raise ValueError("unsupported position type")
    if transaction_type and from_transaction is None:
        raise ValueError("unsupported transaction type")
    if from_position and from_transaction and from_position != from_transaction:
        raise ValueError("conflicting conversion side")
    side = from_position or from_transaction
    if side is None:
        raise ValueError("conversion side is unavailable")
    return side


def _conversion_quantity(value: Any) -> int:
    try:
        quantity = float(str(value).strip())
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid conversion quantity") from exc
    if not math.isfinite(quantity) or quantity <= 0 or not quantity.is_integer():
        raise ValueError("invalid conversion quantity")
    return int(quantity)


def _normalised_position_key(position: Any) -> tuple[str, str, str]:
    symbol = str(getattr(position, "symbol", "") or "").strip().upper()
    exchange = str(getattr(position, "exchange", "") or "").strip().upper()
    product = _conversion_product(getattr(position, "product", ""))
    return symbol, exchange, product


def _position_quantity_value(position: Any) -> float:
    try:
        quantity = float(str(getattr(position, "quantity", "")).strip())
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid authoritative position quantity") from exc
    if not math.isfinite(quantity) or not quantity.is_integer():
        raise ValueError("invalid authoritative position quantity")
    return quantity


def _project_conversion_positions(
    positions: list[Any],
    key: tuple[str, str, str],
    quantity: int,
    side: str,
) -> list[Any]:
    matched = [position for position in positions if _normalised_position_key(position) == key]
    if not matched:
        raise ValueError("conversion position is unavailable")
    current_quantity = sum(_position_quantity_value(position) for position in matched)
    signed_quantity = float(quantity if side == "BUY" else -quantity)
    if current_quantity == 0 or math.copysign(1.0, current_quantity) != math.copysign(1.0, signed_quantity):
        raise ValueError("conversion side does not match the open position")
    if abs(signed_quantity) > abs(current_quantity):
        raise ValueError("conversion quantity exceeds the open position")
    residual = current_quantity - signed_quantity
    projected = [position for position in positions if _normalised_position_key(position) != key]
    if residual:
        symbol, exchange, product = key
        projected.append(
            SimpleNamespace(
                symbol=symbol,
                exchange=exchange,
                product=product,
                quantity=str(int(residual)),
            )
        )
    return projected


def _admit_position_conversion(
    req: dict[str, Any],
    adapter_id: str,
    *,
    account_id: str,
) -> tuple[Any, int] | None:
    """Classify a conversion and admit every risk-increasing transition."""
    from flinttrade_core.models import Order  # noqa: PLC0415

    from .l2_state import (  # noqa: PLC0415
        ProspectiveSafetyInputs,
        gather_authoritative_positions,
        gather_required_order_margin,
    )

    try:
        symbol = str(req.get("symbol") or req.get("trading_symbol") or "").strip().upper()
        exchange = str(req.get("exchange") or "").strip().upper()
        from_product = _conversion_product(
            req.get("from_product", req.get("from_product_type", req.get("old_product")))
        )
        to_product = _conversion_product(req.get("to_product", req.get("to_product_type", req.get("new_product"))))
        quantity = _conversion_quantity(req.get("quantity", req.get("convert_qty")))
        side = _conversion_side(req)
        if not symbol or not exchange or from_product == to_product:
            raise ValueError("incomplete or no-op conversion")
        old_order = Order(
            symbol=symbol,
            exchange=exchange,
            action=side,
            product=from_product,
            quantity=str(quantity),
            pricetype="MARKET",
        )
        new_order = Order(
            symbol=symbol,
            exchange=exchange,
            action=side,
            product=to_product,
            quantity=str(quantity),
            pricetype="MARKET",
        )
    except Exception:
        return jsonify(
            {
                "status": "error",
                "message": "Position conversion intent could not be verified.",
            }
        ), 400

    try:
        authoritative_positions = _run_on_client_loop(
            gather_authoritative_positions(
                current_app.config,
                adapter_id,
                account_id=account_id,
            )
        )
        key = (symbol, exchange, from_product)
        _project_conversion_positions(
            authoritative_positions,
            key,
            quantity,
            side,
        )
        old_margin = _run_on_client_loop(
            gather_required_order_margin(
                current_app.config,
                adapter_id,
                old_order,
                account_id=account_id,
                allow_zero=True,
            )
        )
        new_margin = _run_on_client_loop(
            gather_required_order_margin(
                current_app.config,
                adapter_id,
                new_order,
                account_id=account_id,
                allow_zero=True,
            )
        )
    except ValueError:
        return jsonify(
            {
                "status": "error",
                "message": "Position conversion does not match an authoritative open position.",
            }
        ), 400
    except Exception as exc:  # noqa: BLE001 - state and margin reads must fail closed
        logger.error("Position conversion safety state unavailable | adapter=%s: %s", adapter_id, type(exc).__name__)
        return _safety_state_unavailable_response()

    proven_no_increase = from_product in {"CNC", "NRML"} and to_product == "MIS" and new_margin <= old_margin + 1e-9
    if proven_no_increase:
        return None
    try:
        portfolio_state = _gather_safety_state(adapter_id, account_id=account_id)
        projected_positions = _project_conversion_positions(
            portfolio_state.positions,
            key,
            quantity,
            side,
        )
    except ValueError:
        return jsonify(
            {
                "status": "error",
                "message": "Position conversion does not match an authoritative open position.",
            }
        ), 400
    except Exception as exc:  # noqa: BLE001 - complete safety state must fail closed
        logger.error("Position conversion safety state unavailable | adapter=%s: %s", adapter_id, type(exc).__name__)
        return _safety_state_unavailable_response()
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("Position conversion safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()
    projected_margin = max(portfolio_state.used_margin + new_margin - old_margin, 0.0)
    conversion_admission = ProspectiveSafetyInputs(
        positions=projected_positions,
        used_margin=projected_margin,
        net_delta=portfolio_state.net_delta,
        net_vega=portfolio_state.net_vega,
    )
    return _check_order_with_state(
        safety,
        new_order,
        portfolio_state,
        adapter_id=adapter_id,
        account_id=account_id,
        admission=conversion_admission,
        label="Position conversion",
    )


def _admit_and_route_live_order(
    *,
    safety: Any,
    router: Any,
    typed_order: Any,
    request_ctx: Any,
    adapter_id: str,
    account_id: str,
    ft_action: str,
    body: dict[str, Any],
    lease: Any = None,
    progress: _LiveWriteProgress | None = None,
    native_authority: Any = None,
    preflight_target: Any = None,
) -> tuple[bool, Any]:
    """Atomically snapshot, check, gate, reserve, and dispatch one live order."""
    from pydantic import ValidationError  # noqa: PLC0415

    from flinttrade_core.exceptions import SafetyBypassError  # noqa: PLC0415
    from flinttrade_engine.safety import gate_order  # noqa: PLC0415
    from flinttrade_gateway.routing_config import RoutingHint  # noqa: PLC0415

    selector = f"{adapter_id}:{account_id}"
    admission_scope = nullcontext(lease) if lease is not None else safety.order_admission(selector)
    with admission_scope as active_lease:
        if active_lease.selector != selector:
            raise SafetyBypassError("order admission lease selector mismatch")
        try:
            portfolio_state = _gather_safety_state(
                adapter_id,
                account_id=account_id,
                orders=[typed_order],
                reservations=active_lease.reservations,
                include_order_margin=True,
            )
        except Exception as exc:  # noqa: BLE001 - fail closed without leaking broker details
            logger.error(
                "Live order rejected because portfolio safety state is unavailable | action=%s adapter=%s: %s",
                ft_action,
                adapter_id,
                type(exc).__name__,
            )
            return False, _safety_state_unavailable_response()
        if native_authority is not None:
            native_authority.check_account()
        if preflight_target is not None:
            router.check_preflight_target(preflight_target, typed_order, adapter_id=adapter_id,
                                          account_id=account_id, request_ctx=request_ctx)
        active_lease.reconcile(getattr(portfolio_state, "reconciled_reservation_ids", ()))
        admission = portfolio_state.admission_for(0)
        try:
            safety_results = safety.check_order(
                typed_order,
                selector=selector,
                positions=admission.positions,
                used_margin=admission.used_margin,
                total_balance=portfolio_state.total_balance,
                daily_pnl=portfolio_state.daily_pnl,
                starting_capital=portfolio_state.starting_capital,
                ltp=portfolio_state.ltp_for(typed_order),
                net_delta=admission.net_delta,
                net_vega=admission.net_vega,
                expiry_calendar=_expiry_context(typed_order),
                market_calendar=_market_calendar(),
            )
        except (ValueError, ValidationError) as exc:
            logger.warning(
                "Live order rejected by order-model/safety validation | action=%s adapter=%s: %s",
                ft_action,
                adapter_id,
                exc,
            )
            message = "Order validation failed"
            raw_quantity = body.get("quantity")
            if raw_quantity is not None:
                try:
                    if not float(raw_quantity).is_integer():
                        message = "Invalid order quantity"
                except (TypeError, ValueError):
                    message = "Invalid order quantity"
            return False, (jsonify({"status": "error", "message": message}), 400)

        blocked = next((result for result in safety_results if not result.passed), None)
        if blocked is not None:
            logger.warning(
                "Live order blocked by safety layer %s | action=%s adapter=%s symbol=%s: %s",
                blocked.layer,
                ft_action,
                adapter_id,
                body.get("symbol", "?"),
                blocked.reason,
            )
            _desktop_notify(
                f"Order blocked by safety [{blocked.layer}]",
                f"{ft_action} {body.get('symbol', '?')}: {blocked.reason}",
            )
            return False, (
                jsonify(
                    {
                        "status": "error",
                        "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
                    }
                ),
                403,
            )

        safety_ctx = gate_order(
            typed_order,
            request_ctx,
            backend_lease_proof=router.backend_lease_proof,
            adapter_id=adapter_id,
            account_id=account_id,
        )
        if native_authority is not None:
            native_authority.on_admitted()
        reservation = active_lease.reserve(typed_order, admission.positions)
        progress = progress if progress is not None else _LiveWriteProgress()
        # Set before queueing: a client-loop wait failure cannot prove that the
        # task will not subsequently invoke the adapter.
        progress.started = True
        try:
            result = _run_on_client_loop(progress.run(router.place_order(
                request_ctx,
                order=typed_order,
                safety_ctx=safety_ctx,
                hint=RoutingHint(adapter_id=adapter_id, account_id=account_id),
                on_adapter_invoke=progress.on_adapter_invoke,
                **({"preflight_target": preflight_target} if preflight_target is not None else {}),
            )))
        except BaseException:
            if progress.failed_before_invoke:
                active_lease.reconcile([reservation.reservation_id])
            raise
        from flinttrade_gateway.router import placement_acknowledgement_fields  # noqa: PLC0415

        ids = placement_acknowledgement_fields(result).get("order_ids")
        if ids is None or len(ids) == 1:
            active_lease.acknowledge(reservation, result)
        # A multi-ID ACK has no verified per-child allocation here. Preserve
        # the existing aggregate exposure reservation without binding its whole
        # quantity to the scalar first ID. Receipt/audit compatibility is unchanged.
        return True, result


def _dispatch_live_order(
    ft_action: str,
    body: dict[str, Any],
    payload: dict[str, Any],
    *,
    adapter_id: str = "",
    account_id: str | None = None,
    variety: str | None = None,
    native_authority: Any = None,
    progress: _LiveWriteProgress | None = None,
) -> tuple[Any, int]:
    """The single enforced execution channel for a live order placement (C1).

    Runs the 5-layer ``SafetySystem`` (L1-L5 risk validation), then mints a
    one-shot selector-bound ``SafetyContext`` via ``gate_order`` and dispatches
    through the app's :class:`BrokerRouter` — which ACL-checks the ``(actor,
    account)`` and re-verifies the gate before any broker write. Used by BOTH the
    legacy ``/place`` live branch (``adapter_id=""``) and the
    ``/<broker>/place`` routed endpoint, so live placement has exactly one gated
    path. Fails CLOSED with an actionable message on every misconfiguration — it
    never forwards an ungated order.
    """

    from pydantic import ValidationError  # noqa: PLC0415

    from flinttrade_engine.request_context import RequestContext  # noqa: PLC0415

    if not adapter_id:
        # An absent configured target is an internal unavailable sentinel, not
        # an invalid supplied account. Explicit IDs were validated by ingress.
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    account_id = _validated_order_account(
        adapter_id, account_id if account_id is not None else body.get("account_id", "default"),
    )

    router = current_app.config.get("BROKER_ROUTER")
    if router is None:
        logger.error(
            "Live order rejected — BROKER_ROUTER unavailable | action=%s adapter=%s",
            ft_action,
            adapter_id,
        )
        return jsonify(
            {
                "status": "error",
                "message": (
                    "Order routing unavailable — workspace.json brokers configuration is "
                    "missing or invalid. Check the startup logs, fix workspace.json, then restart."
                ),
            }
        ), 503

    if str(adapter_id).strip().lower() == "kotakneo":
        for field in ("variety", "validity"):
            if field in body and (body[field] is None or type(body[field]) is str and not body[field].strip()):
                return jsonify(
                    {
                        "status": "error",
                        "message": f"Kotak Neo {field} must not be empty.",
                    }
                ), 501

    if str(adapter_id).strip().lower() == "upstox":
        # The canonical field is Boolean. No reviewed percentage placement
        # field exists; neither Boolean coercion nor ignored native aliases may
        # select an Upstox percentage or change the V2/V3 execution contract.
        native_fields = {"market_protection_by_strategy", "market_protection_by_index", "rules",
                         "slice", "is_amo", "transaction_type"}
        inactive_controls = True
        for field in (
            "target_price", "stop_loss_price", "stop_loss_trailing_gap", "trailing_jump", "iceberg_legs",
            "price1", "trigger_price1", "quantity1",
        ):
            value = body.get(field)
            if value in (None, ""):
                continue
            try:
                number = Decimal(str(value))
            except InvalidOperation:
                inactive_controls = False
                break
            if isinstance(value, bool) or not number.is_finite() or number != 0:
                inactive_controls = False
                break
        trigger_overrides = any(body.get(field) not in (None, "") for field in (
            "entry_trigger_type", "stop_loss_trigger_type", "target_trigger_type",
        ))
        if (
            body.get("market_protection") is not None or native_fields.intersection(body)
            or not inactive_controls or trigger_overrides
        ):
            return jsonify({
                "status": "error",
                "message": "Upstox native protection/aliases are not represented by the approved canonical placement "
                           "contract. market_protection is Boolean, not an Upstox percentage.",
            }), 501

    request_ctx = RequestContext(
        jti=str(payload.get("jti") or ""),
        actor_type="human",
        actor_id=str(payload.get("sub") or payload.get("actor_id") or "unknown"),
        mode=_MODE_LIVE,
        selector=f"{adapter_id}:{account_id}",
    )

    if native_authority is not None:
        from .native_autonomy import NativeDispatchAuthority
        if type(native_authority) is not NativeDispatchAuthority:
            raise ValueError("trusted native command authority required")
        request_ctx = native_authority.request_context(body, adapter_id, account_id)

    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are an admission refusal
        logger.error("Live order rejected because safety runtime is unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()

    preflight_targets = []
    try:
        if adapter_id in {"dhan", "kotakneo"}:
            # These native fields have no representation or inactive/null
            # meaning in the canonical Order. Presence is therefore refused,
            # including zero, False and None, before selecting canonical fields.
            # Existing represented controls keep their own presence rules;
            # unrelated JSON metadata is not treated as contract authority.
            unsupported_native_fields = {
                "token", "source_digest", "record_digest", "triggerPrice", "orderType", "transactionType", "qty",
                "ts", "es", "qt", "tt", "pt", "tp",
            }
            if unsupported_native_fields.intersection(body):
                raise ValueError("Native identity or economic aliases require a reviewed canonical representation")
        body = normalise_order_type_fields(body)
        if adapter_id in {"dhan", "kotakneo"} and str(body.get("exchange", "NSE")).upper() in {"NFO", "BFO"}:
            # Order has no signed native identity/revision fields. Do not let
            # supplied aliases disappear and masquerade as resolver evidence;
            # only the canonical symbol/venue and trusted snapshot select it.
            native_identity_fields = {
                "instrument_id", "instrument_token", "security_id", "securityId", "pSymbol",
                "broker_account_id", "dhanClientId", "exchangeSegment", "exchange_segment", "pExchSeg",
                "trading_symbol", "tradingSymbol", "pTrdSymbol", "source_revision",
            }
            if native_identity_fields.intersection(body):
                raise ValueError("Native contract identity overrides require a signed canonical representation")
        typed_order = _body_to_order(body, variety=variety, adapter_id=adapter_id)
        if str(adapter_id).strip().lower() == "dhan" and typed_order.variety.lower() in {"regular", "", "amo", "iceberg"}:
            from flinttrade_core.exceptions import BrokerError  # noqa: PLC0415
            from flinttrade_gateway.brokers import dhan_mapping  # noqa: PLC0415

            # Preserve the original unrepresented-protection refusal before
            # even resolving a symbol. Raw construction already proved these
            # numeric fields finite; the ordinary builder owns their refusal.
            if any(Decimal(getattr(typed_order, name)) != 0 for name in (
                "target_price", "stop_loss_price", "trailing_jump",
            )):
                dhan_mapping.to_place_order_kwargs(typed_order, "preflight-only")

            # Invoke the actual selected adapter's pure builder, including its
            # exact resolver, before reads, holds or one-shot authority. Never
            # classify exceptions from the later possible-write path here.
            try:
                router.preflight_order(typed_order, adapter_id=adapter_id, request_ctx=request_ctx,
                                       account_id=account_id, capture_target=preflight_targets.append)
            except BrokerError as exc:
                raise ValueError("Dhan ordinary placement intent is unsupported or invalid") from exc
        if str(adapter_id).strip().lower() == "groww" and typed_order.variety.lower() in {"regular", "amo"}:
            from flinttrade_core.exceptions import OrderError  # noqa: PLC0415
            from flinttrade_gateway.brokers import groww_mapping  # noqa: PLC0415

            # Preserve the actual builder's presence semantics (False is not
            # omission), before reads, holds, mint or adapter invocation.
            try:
                groww_mapping.to_place_order_payload(typed_order)
            except OrderError as exc:
                raise ValueError("Groww ordinary placement intent is unsupported or invalid") from exc
        if str(adapter_id).strip().lower() == "kotakneo":
            from flinttrade_core.exceptions import BrokerError  # noqa: PLC0415

            # Exact listed-contract validation belongs to the selected adapter,
            # not a placeholder mapper or an untrusted body broker override.
            try:
                router.preflight_order(typed_order, adapter_id=adapter_id, request_ctx=request_ctx,
                                       account_id=account_id, capture_target=preflight_targets.append)
            except BrokerError:
                return jsonify({
                    "status": "error", "message": "Kotak Neo placement intent is unsupported or invalid.",
                }), 501
        if str(adapter_id).strip().lower() == "deltaexchange":
            from flinttrade_core.exceptions import BrokerError  # noqa: PLC0415
            from flinttrade_gateway.brokers import delta_mapping  # noqa: PLC0415

            # The actual adapter's pure builder must refuse before book reads,
            # reducing holds, margin work or one-shot authority are created.
            try:
                delta_mapping.to_place_payload(typed_order)
            except BrokerError as exc:
                raise ValueError("Delta placement intent is unsupported or invalid") from exc
        if str(adapter_id).strip().lower() == "upstox":
            from flinttrade_gateway.brokers import upstox_mapping  # noqa: PLC0415

            # Pure request validation before admission or one-shot signing.
            # Instrument identity is still resolved by the adapter; this token
            # is a non-dispatching placeholder, never broker evidence.
            if typed_order.variety.lower() == "iceberg":
                upstox_mapping.to_place_order_v3_params(typed_order, "preflight-only")
            else:
                upstox_mapping.to_place_order_params(typed_order, "preflight-only")
    except ValueError as exc:
        logger.warning(
            "Live order rejected by order-model validation | action=%s adapter=%s: %s",
            ft_action,
            adapter_id,
            exc,
        )
        message = "Order validation failed"
        raw_quantity = body.get("quantity")
        if raw_quantity is not None:
            try:
                if not float(raw_quantity).is_integer():
                    message = "Invalid order quantity"
            except (TypeError, ValueError):
                message = "Invalid order quantity"
        return jsonify({"status": "error", "message": message}), 400
    except ValidationError as exc:
        logger.warning(
            "Live order rejected by order-model validation | action=%s adapter=%s: %s",
            ft_action,
            adapter_id,
            exc,
        )
        return jsonify({"status": "error", "message": "Order validation failed"}), 400

    reduce_hold: tuple[tuple[str, str, str, str, str, str], int, int] | None = None
    if ft_action == "place":
        exit_results: list[Any] = []
        if native_authority is not None:
            native_authority.bind_preparation(preflight_targets[0] if preflight_targets else None, typed_order)
            # This bounded slice only permits new cash entries from an empty
            # account; it cannot borrow the operator's reduce-only exception.
            native_authority.capture_laya()
            laya_block = _laya_place_response(body, mode=_MODE_LIVE, source="automate")
        else:
            laya_block, reduce_hold, exit_results = _prepare_live_reduce_only(
                body,
                adapter_id=adapter_id,
                account_id=account_id,
            )
        if laya_block is not None:
            return laya_block
        if exit_results:
            g.exit_rule_results = exit_results
            typed_order = typed_order.model_copy(update={"quantity": str(_quantity_from_body(body))})
            if preflight_targets:
                from flinttrade_core.exceptions import BrokerError  # noqa: PLC0415

                preflight_targets.clear()
                try:
                    router.preflight_order(
                        typed_order,
                        adapter_id=adapter_id,
                        request_ctx=request_ctx,
                        account_id=account_id,
                        capture_target=preflight_targets.append,
                    )
                except BrokerError as exc:
                    if str(adapter_id).strip().lower() == "kotakneo":
                        return jsonify({
                            "status": "error",
                            "message": "Kotak Neo placement intent is unsupported or invalid.",
                        }), 501
                    raise ValueError("Dhan ordinary placement intent is unsupported or invalid") from exc

    _t0 = time.perf_counter()
    safe_account = account_ref(account_id)
    admitted_place = False
    progress = progress if progress is not None else _LiveWriteProgress(
        before_invoke=native_authority.on_invoke if native_authority is not None else None)
    result: Any = None
    try:
        admitted, outcome = _admit_and_route_live_order(
            safety=safety,
            router=router,
            typed_order=typed_order,
            request_ctx=request_ctx,
            adapter_id=adapter_id,
            account_id=account_id,
            ft_action=ft_action,
            body=body,
            progress=progress,
            native_authority=native_authority,
            preflight_target=preflight_targets[0] if preflight_targets else None,
        )
        if not admitted:
            return outcome
        admitted_place = ft_action == "place"
        result = outcome
        # Feed the latency monitors (audit H5) — without this producer the
        # order latency stats were empty forever. ONE producer site, both
        # sinks: the in-memory tracker serves the session stats surface
        # (/api/v1/latency/*) and the DuckDB LatencyMonitor persists the
        # admin history (/v1/admin/latency/*), which previously had NO
        # producer at all and reported empty forever (U12). Best-effort:
        # never let monitoring affect the order result.
        try:
            from .monitoring_routes import get_latency_tracker  # noqa: PLC0415

            _latency_ms = (time.perf_counter() - _t0) * 1000.0
            _symbol = getattr(typed_order, "symbol", "") or ""
            get_latency_tracker().record_order_latency(adapter_id, _symbol, _latency_ms)
            _persistent_monitor = current_app.config.get("LATENCY_MONITOR")
            if _persistent_monitor is not None:
                # Label GTT/variety dispatches distinctly so the admin history
                # does not conflate them with regular placements.
                _op = "PLACE" if not variety else f"{variety.upper()}-PLACE"
                _persistent_monitor.record(adapter_id, _op, _latency_ms, symbol=_symbol)
        except Exception:  # pragma: no cover - monitoring must never break orders
            logger.debug("order latency record failed", exc_info=True)
    except Exception as exc:
        logger.warning("Live %s failed | adapter=%s account=%s error=%s", ft_action, adapter_id,
                       safe_account, type(exc).__name__)
        http_status = _live_write_error_status(exc, disconnected_first=True)
        message = {
            403: "Order refused",
            429: "Order refused by rate guard",
            503: f"Broker '{adapter_id}' (account '{account_id}') is not connected. Add the "
                 "selector to workspace.json brokers.registered and brokers.account_acls, then restart.",
            501: f"Order placement ({ft_action}) is not yet available for broker '{adapter_id}'.",
        }.get(http_status, "Order dispatch failed")
        return _live_write_error(
            exc, message=message, http_status=http_status, progress=progress,
            adapter_id=adapter_id, account_id=account_id, operation=ft_action, item=body,
            fail_message="Order dispatch failed",
        )
    finally:
        if reduce_hold is not None and not admitted_place and not progress.outcome_unknown:
            from flinttrade_engine.reduce_only import release_exit  # noqa: PLC0415

            release_exit(reduce_hold[0], reduce_hold[1])
        elif reduce_hold is not None:
            from flinttrade_engine.reduce_only import note_reserved_order  # noqa: PLC0415

            note_reserved_order(
                reduce_hold[0],
                _placed_order_id(result) if admitted_place else "",
                reduce_hold[1],
                reduce_hold[2],
            )

    from flinttrade_gateway.router import placement_acknowledgement_fields  # noqa: PLC0415

    # Detach native receipt fields before JSON's string coercion discards them.
    placement_evidence = placement_acknowledgement_fields(result)
    # Audit trail (best-effort — never break the order path).
    try:
        audit = current_app.config.get("AUDIT")
        if audit is not None:
            audit.log_event(
                "ORDER_PLACED",
                adapter_id=adapter_id,
                account_id=account_id,
                actor_id=request_ctx.actor_id,
                symbol=body.get("symbol"),
                action=ft_action,
                **placement_evidence,
            )
    except Exception:  # pragma: no cover — audit must never break the order path
        logger.debug("audit stamp failed for live order", exc_info=True)

    # A broker acknowledgement proves submission, not execution. Fill records
    # require authoritative execution evidence, never the requested price/size.
    logger.info(
        "Live order dispatched | action=%s adapter=%s account=%s symbol=%s",
        ft_action,
        adapter_id,
        safe_account,
        body.get("symbol", "?"),
    )
    # Native desktop notification (best-effort, desktop-shell only) — after the
    # order is already placed, so it can never affect execution.
    _desktop_notify(
        "Live order dispatched",
        f"{ft_action} {body.get('symbol', '?')} via {adapter_id}",
    )
    # Return both keys: ``orderid`` (legacy native broker response shape the UI reads)
    # and ``data`` (the routed-path shape) so the frontend works either way.
    return jsonify({"status": "success", "orderid": result, "data": result, **placement_evidence}), 200


def _desktop_notify(title: str, body: str = "") -> None:
    """Raise a native desktop notification, never letting it break the caller."""
    try:
        from .desktop_notify import notify  # noqa: PLC0415

        notify(title, body)
    except Exception:  # noqa: BLE001 - order/safety path must be unaffected
        pass


def _audit_write_event(event_type: str, adapter_id: str, account_id: str, actor_id: str, order_id: str) -> None:
    """Best-effort audit stamp for a gated broker write (never breaks the order path)."""
    try:
        audit = current_app.config.get("AUDIT")
        if audit is not None:
            audit.log_event(
                event_type,
                adapter_id=adapter_id,
                account_id=account_id,
                actor_id=actor_id,
                order_id=order_id,
            )
    except Exception:  # pragma: no cover — audit must never break the order path
        logger.debug("audit stamp failed for %s", event_type, exc_info=True)


def _gated_write_dispatch(
    op: str,
    canonical_order: dict[str, Any],
    payload: dict[str, Any],
    *,
    adapter_id: str,
    account_id: str,
    order_id: str,
    dispatch: Callable[[Any, Any, Any, _LiveWriteProgress], Any],
    audit_event: str,
    fail_message: str,
    admission_lease: Any = None,
    exposure_order: Any = None,
    exposure_positions: list[Any] | tuple[Any, ...] = (),
    reservation_order_id: str = "",
    native_authority: Any = None,
    progress: _LiveWriteProgress | None = None,
) -> tuple[Any, int]:
    """Shared gate -> ACL -> one-shot dispatch + fail-closed mapping for modify/cancel.

    ``canonical_order`` is the fingerprint ``gate_order`` signs and the router
    re-verifies; ``dispatch(router, request_ctx, safety_ctx)`` returns the broker
    coroutine. Mirrors the ``place`` path's fail-closed matrix
    (503/403/503/500) and echoes ``order_id`` on success.
    """

    from flinttrade_core.exceptions import SafetyBypassError  # noqa: PLC0415
    from flinttrade_engine.request_context import RequestContext  # noqa: PLC0415
    from flinttrade_engine.safety import gate_order  # noqa: PLC0415

    router = current_app.config.get("BROKER_ROUTER")
    if router is None:
        logger.error("Live %s rejected — BROKER_ROUTER unavailable | adapter=%s", op, adapter_id)
        return jsonify(
            {
                "status": "error",
                "message": (
                    "Order routing unavailable — workspace.json brokers configuration is "
                    "missing or invalid. Check the startup logs, fix workspace.json, then restart."
                ),
            }
        ), 503

    request_ctx = RequestContext(
        jti=str(payload.get("jti") or ""),
        actor_type="human",
        actor_id=str(payload.get("sub") or payload.get("actor_id") or "unknown"),
        mode=_MODE_LIVE,
        selector=f"{adapter_id}:{account_id}",
    )
    safe_account = account_ref(account_id)
    safe_order = log_ref(order_id, kind="order")
    if native_authority is not None:
        from .native_autonomy import NativeDispatchAuthority
        if type(native_authority) is not NativeDispatchAuthority:
            raise ValueError("trusted native command authority required")
        request_ctx = native_authority.request_context(canonical_order, adapter_id, account_id)
        native_authority.check_account()
    progress = progress if progress is not None else _LiveWriteProgress(
        before_invoke=native_authority.on_invoke if native_authority is not None else None)

    try:
        safety_ctx = gate_order(
            canonical_order,
            request_ctx,
            adapter_id=adapter_id,
            account_id=account_id,
            backend_lease_proof=router.backend_lease_proof,
        )
        if native_authority is not None:
            native_authority.on_admitted()
        reservation = None
        if exposure_order is not None:
            if admission_lease is None:
                raise SafetyBypassError("risk-increasing broker write lacks an order admission lease")
            reservation = admission_lease.reserve(exposure_order, exposure_positions)
        progress.started = True
        try:
            result = _run_on_client_loop(progress.run(dispatch(router, request_ctx, safety_ctx, progress)))
        except BaseException:
            if reservation is not None and progress.failed_before_invoke:
                admission_lease.reconcile([reservation.reservation_id])
            raise
        if reservation is not None:
            acknowledgement = {"orderid": reservation_order_id} if reservation_order_id else result
            admission_lease.acknowledge(reservation, acknowledgement)
    except Exception as exc:
        logger.warning("Live %s failed | adapter=%s account=%s error=%s", op, adapter_id,
                       safe_account, type(exc).__name__)
        http_status = _live_write_error_status(exc)
        message = {
            403: "Order refused",
            429: "Order refused by rate guard",
            503: f"Broker '{adapter_id}' (account '{account_id}') is not connected. Add the "
                 "selector to workspace.json brokers.registered and brokers.account_acls, then restart.",
            501: f"This operation ({op}) is not yet available for broker '{adapter_id}'.",
        }.get(http_status, fail_message)
        return _live_write_error(
            exc, message=message, http_status=http_status, progress=progress,
            adapter_id=adapter_id, account_id=account_id, operation=op, item={"order_id": order_id},
            fail_message=fail_message,
        )

    _audit_write_event(audit_event, adapter_id, account_id, request_ctx.actor_id, order_id)
    logger.info("Live %s dispatched | order=%s adapter=%s account=%s", op, safe_order, adapter_id, safe_account)
    body = {"status": "success", "orderid": order_id}
    if op == "cancel":
        # The broker return is an acknowledgement unless its own status says cancelled.
        body.update(cancel_acknowledgement(result, message=ORDER_CANCELLED))
    return jsonify(body), 200


def _modify_changes(body: dict[str, Any]) -> dict[str, Any]:
    """Build the ``ModifyOrder`` field dict (minus orderid) from a request body.

    Only canonical replacement fields and signed broker context are retained —
    unrelated body keys (apikey, account_id, …) never reach an adapter.
    """
    changes: dict[str, Any] = {
        "symbol": str(body.get("symbol") or ""),
        "exchange": str(body.get("exchange", "NSE")).upper(),
        "action": str(body.get("action", "BUY")).upper(),
        "pricetype": str(body.get("pricetype") or body.get("order_type") or "LIMIT").upper(),
        "product": str(body.get("product", "MIS")).upper(),
        "quantity": str(body.get("quantity", "1")),
        "price": str(body.get("price", "0")),
        "trigger_price": str(body.get("trigger_price", "0")),
        "disclosed_quantity": str(body.get("disclosed_quantity", "0")),
        "validity": str(body.get("validity") or "DAY").upper(),
        "strategy": str(body.get("strategy") or "Flint"),
    }
    if "amo" in body:
        changes["amo"] = body["amo"]
    return changes


def _requested_modify_fields(body: Mapping[str, Any]) -> list[str]:
    """Preserve which full-replacement fields came from the operator request."""
    aliases = {
        "symbol": ("symbol",),
        "exchange": ("exchange",),
        "action": ("action",),
        "product": ("product",),
        "quantity": ("quantity",),
        "price": ("price",),
        "price_type": ("pricetype", "order_type"),
        "trigger_price": ("trigger_price",),
        "disclosed_quantity": ("disclosed_quantity",),
        "validity": ("validity",),
        "amo": ("amo",),
    }
    return sorted(
        field for field, request_keys in aliases.items() if any(request_key in body for request_key in request_keys)
    )


def _dispatch_live_modify(
    body: dict[str, Any],
    payload: dict[str, Any],
    *,
    adapter_id: str = "",
    account_id: str | None = None,
) -> tuple[Any, int]:
    """Gate a live order MODIFY through the BrokerRouter (one-shot gate + ACL).

    A modify is not a fresh placement, so it does not run the full SafetySystem
    order pipeline — but it IS gated behind the L5 kill switch (a modify can
    increase risk) plus the one-shot SafetyContext + per-account ACL.
    """
    from pydantic import ValidationError  # noqa: PLC0415

    from flinttrade_core.models import ModifyOrder  # noqa: PLC0415
    from flinttrade_gateway.routing_config import RoutingHint  # noqa: PLC0415

    order_id = str(body.get("orderid") or "").strip()
    if not order_id:
        return jsonify({"status": "error", "message": "Modify requires an 'orderid'"}), 400
    if not adapter_id:
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    account_id = _validated_order_account(
        adapter_id, account_id if account_id is not None else body.get("account_id", "default"),
    )
    safe_order = log_ref(order_id, kind="order")

    # Refuse native fields that the ordinary replacement cannot represent.
    if str(adapter_id).strip().lower() == "upstox":
        from flinttrade_gateway.brokers import upstox_mapping  # noqa: PLC0415

        native_fields = {
            "market_protection", "market_protection_by_strategy", "market_protection_by_index", "rules",
            "variety", "slice", "is_amo", "transaction_type", "gtt_order_id", "target_price", "stop_loss_price",
            "stop_loss_trailing_gap", "entry_trigger_type", "stop_loss_trigger_type", "target_trigger_type",
            "trailing_jump", "iceberg_legs", "price1", "trigger_price1", "quantity1",
        }
        if native_fields.intersection(body) or upstox_mapping.is_gtt_order_id(order_id):
            return jsonify({
                "status": "error",
                "message": "Upstox ordinary modification cannot represent these native fields. "
                           "Use the complete signed forever replacement for GTT rules.",
            }), 501

    # Kotak Neo v3 removed the quick/legacy modify arguments below.  Reject an
    # explicitly supplied field before the request is admitted and signed;
    # silently dropping one would let the caller believe the broker consumed a
    # change that can never be represented by the v3 SDK contract.
    kotakneo_removed_fields = {
        "dd",
        "exchange_segment",
        "filled_quantity",
        "instrument_token",
        "market_protection",
        "trading_symbol",
        "transaction_type",
        "variety",
    }
    if str(adapter_id).strip().lower() == "kotakneo":
        if kotakneo_removed_fields.intersection(body):
            return jsonify(
                {
                    "status": "error",
                    "message": "The requested Kotak Neo modify fields are not available in SDK v3.",
                }
            ), 501
        replacement_keys = {
            "symbol",
            "exchange",
            "action",
            "product",
            "quantity",
            "price",
            "pricetype",
            "order_type",
            "trigger_price",
            "disclosed_quantity",
            "validity",
            "amo",
        }
        empty_fields = sorted(
            field
            for field in replacement_keys.intersection(body)
            if body[field] is None or type(body[field]) is str and not body[field].strip()
        )
        if empty_fields:
            return jsonify(
                {
                    "status": "error",
                    "message": f"Kotak Neo modify fields must not be empty: {empty_fields}",
                }
            ), 501

    blocked, unavailable = _live_kill_switch_block()
    if unavailable is not None:
        return unavailable
    if blocked is not None:
        logger.warning("Live modify blocked by kill switch | order=%s: %s", safe_order, blocked.reason)
        return jsonify(
            {
                "status": "error",
                "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
            }
        ), 403

    requested_fields = _requested_modify_fields(body)
    try:
        _raw_order_intent(body, adapter_id=adapter_id, modifying=True)
        changes = _modify_changes(normalise_order_type_fields(body))
        ModifyOrder(orderid=order_id, **changes)  # validate up-front; no gate consumed on bad input
        if str(adapter_id).strip().lower() == "upstox":
            upstox_mapping.to_modify_order_params(order_id, changes)
    except (ValueError, ValidationError) as exc:
        logger.warning("Live modify rejected by order-model validation | order=%s: %s", safe_order, exc)
        return jsonify({"status": "error", "message": "Modify validation failed"}), 400

    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("Live modify safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()
    with safety.order_admission(f"{adapter_id}:{account_id}") as lease:
        admission_block, exposure_order, exposure_positions = _admit_modify_intent(
            order_id,
            changes,
            adapter_id,
            account_id=account_id,
            lease=lease,
            requested_fields=set(requested_fields),
        )
        if admission_block is not None:
            return admission_block
        if str(changes.get("pricetype", "")).upper() in {"SL", "SL-M"}:
            try:
                trigger = float(str(changes.get("trigger_price", "0")).strip())
            except (TypeError, ValueError):
                trigger = 0.0
            if not math.isfinite(trigger) or trigger <= 0:
                return jsonify(
                    {
                        "status": "error",
                        "message": "A positive trigger price is required to modify a stop-loss order",
                    }
                ), 400

        canonical = {
            "_op": "modify",
            "order_id": order_id,
            "_requested_change_fields": requested_fields,
            **changes,
        }
        hint = RoutingHint(adapter_id=adapter_id, account_id=account_id)
        return _gated_write_dispatch(
            "modify",
            canonical,
            payload,
            adapter_id=adapter_id,
            account_id=account_id,
            order_id=order_id,
            dispatch=lambda router, ctx, sctx, progress: router.modify_order(
                ctx, order=canonical, order_id=order_id, changes=changes, safety_ctx=sctx, hint=hint,
                on_adapter_invoke=progress.on_adapter_invoke,
            ),
            audit_event="ORDER_MODIFIED",
            fail_message="Order modify failed",
            admission_lease=lease,
            exposure_order=exposure_order,
            exposure_positions=exposure_positions,
            reservation_order_id=order_id,
        )


def _dispatch_live_cancel(
    body: dict[str, Any],
    payload: dict[str, Any],
    *,
    adapter_id: str = "",
    account_id: str | None = None,
    native_authority: Any = None,
    progress: _LiveWriteProgress | None = None,
) -> tuple[Any, int]:
    """Gate a live order CANCEL through the BrokerRouter (one-shot gate + ACL).

    A cancellation can also remove a protective exit, so ordinary cancel calls
    are blocked once L5 is latched. Operators retry the selector-bound emergency
    policy instead; that path carries signed emergency intent through the same
    one-shot SafetyContext + per-account ACL.

    Kotak Neo v3 binds ``variety`` and ``amo`` to the authoritative broker
    order state; its removed ``trading_symbol`` cancel field is rejected before
    the gate. Other adapters may forward their supported cancel extras, such as
    Groww-only ``segment``. Every accepted extra is written into the canonical
    cancel fingerprint BEFORE the gate is minted, so the router's field-by-field
    extras check passes only because the gate signed it — an unhashed extra can
    never reach the broker.
    """
    from flinttrade_gateway.routing_config import RoutingHint  # noqa: PLC0415

    if not adapter_id:
        # An absent configured target is an internal unavailable sentinel, not
        # an invalid supplied account. Explicit IDs were validated by ingress.
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    account_id = _validated_order_account(
        adapter_id, account_id if account_id is not None else body.get("account_id", "default"),
    )
    order_id = str(body.get("orderid") or "").strip()
    if not order_id:
        return jsonify({"status": "error", "message": "Cancel requires an 'orderid'"}), 400
    blocked, unavailable = _live_kill_switch_block()
    if unavailable is not None:
        return unavailable
    if blocked is not None:
        return jsonify(
            {
                "status": "error",
                "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
            }
        ), 403

    extras: dict[str, Any] = {}
    authoritative_context: dict[str, Any] = {}
    if str(adapter_id).strip().lower() == "kotakneo":
        if "trading_symbol" in body:
            return jsonify(
                {
                    "status": "error",
                    "message": "Kotak Neo v3 cancel does not accept a trading symbol.",
                }
            ), 501
        from .l2_state import (  # noqa: PLC0415
            CancelCapabilityError,
            PortfolioSafetyStateError,
            bind_authoritative_cancel_context,
        )

        requested = {key: body[key] for key in ("variety", "amo") if key in body}
        try:
            authoritative_context = _run_on_client_loop(
                bind_authoritative_cancel_context(
                    current_app.config,
                    adapter_id,
                    order_id,
                    requested,
                    account_id=account_id,
                )
            )
        except CancelCapabilityError as refusal:
            return jsonify({"status": "error", "message": str(refusal)}), 501
        except PortfolioSafetyStateError as refusal:
            return jsonify({"status": "error", "message": str(refusal)}), 409
        except Exception as exc:  # noqa: BLE001 - broker state must fail closed
            logger.error(
                "Cancel authoritative state unavailable | adapter=%s: %s",
                adapter_id,
                type(exc).__name__,
            )
            return _safety_state_unavailable_response()
        extras = {
            "variety": authoritative_context["variety"],
            "amo": authoritative_context["amo"],
        }
    else:
        if body.get("variety") is not None:
            extras["variety"] = str(body["variety"])
        if body.get("amo") is not None:
            extras["amo"] = bool(body["amo"])
        if body.get("trading_symbol") is not None:
            extras["trading_symbol"] = str(body["trading_symbol"])
        if adapter_id == "groww" and body.get("segment") is not None:
            extras["segment"] = str(body["segment"])

    canonical = {"_op": "cancel", "order_id": order_id, **authoritative_context, **extras}
    hint = RoutingHint(adapter_id=adapter_id, account_id=account_id)
    return _gated_write_dispatch(
        "cancel",
        canonical,
        payload,
        native_authority=native_authority,
        progress=progress,
        adapter_id=adapter_id,
        account_id=account_id,
        order_id=order_id,
        dispatch=lambda router, ctx, sctx, progress: router.cancel_order(
            ctx,
            order=canonical,
            order_id=order_id,
            safety_ctx=sctx,
            hint=hint,
            extras=extras or None,
            on_adapter_invoke=progress.on_adapter_invoke,
        ),
        audit_event="ORDER_CANCELLED",
        fail_message="Order cancel failed",
    )


def _dispatch_order(ft_action: str) -> tuple[Any, int]:
    """Core dispatch logic shared by all order endpoint handlers.

    Reads the signed JWT ``mode`` claim and routes to the execution path
    (explore / practice / live).  A supplied ``X-FlintTrade-Mode`` header
    that disagrees with that claim is rejected with HTTP 403 before dispatch.

    Args:
        ft_action: The FlintTrade action key (belongs to ``_ORDER_ACTIONS``), e.g.
            ``"place"``, ``"cancel"``.

    Returns:
        A ``(flask.Response, http_status_code)`` tuple.
    """
    # Read mode from the JWT claim — never trust the client-supplied header.
    mode = _get_mode_from_jwt()

    # A supplied client mode can only narrow the signed JWT authority. Reject a
    # mismatch before decoding the body or reaching sandbox/gated dispatch.
    mismatch = _mode_header_mismatch_response(mode, route_label=f"Order request to /{ft_action}")
    if mismatch is not None:
        return mismatch

    if not mode:
        logger.warning("Order request to /%s missing valid JWT with mode claim — rejected", ft_action)
        return jsonify(
            {
                "status": "error",
                "message": "Authentication required — provide a valid JWT with a mode claim",
            }
        ), 401

    if mode not in _VALID_MODES:
        logger.warning("Order request to /%s has invalid JWT mode '%s' — rejected", ft_action, mode)
        return jsonify(
            {
                "status": "error",
                "message": (f"Invalid mode '{mode}' in JWT claim. Expected one of: explore, practice, live"),
            }
        ), 400

    body = json_object_body()
    if ft_action not in _ORDER_ACTIONS:
        raise ValueError("Unknown local order action")
    broker_action = ft_action

    # ------------------------------------------------------------------
    # Example (explore claim) — orders never permitted
    # ------------------------------------------------------------------
    if mode == _MODE_EXPLORE:
        logger.info(
            "Order blocked — explore mode | action=%s symbol=%s",
            ft_action,
            body.get("symbol", "?"),
        )
        return jsonify(
            {
                "status": "error",
                "message": _EXAMPLE_ORDERS_REFUSAL,
                "code": "mode_blocked",
            }
        ), 403

    # ------------------------------------------------------------------
    # Practice mode — paper trading via SandboxEngine
    # ------------------------------------------------------------------
    if mode == _MODE_PRACTICE:
        if ft_action == "modify":
            try:
                body = normalise_order_type_fields(body)
            except ValueError:
                return jsonify({"status": "error", "message": "order_type and pricetype must agree"}), 400
        if ft_action == "place":
            laya_block = _laya_place_response(body, mode=_MODE_PRACTICE, source="operator")
            if laya_block is not None:
                return laya_block

        sandbox = current_app.config.get("DATA_SANDBOX_ENGINE")
        if sandbox is None:
            logger.error("SandboxEngine not configured in app.config — cannot process practice order")
            return jsonify(
                {
                    "status": "error",
                    "message": "Practice trading engine not available",
                }
            ), 500

        practice_order_type = str(body.get("order_type") or body.get("pricetype") or "MARKET").strip().upper()
        if (
            ft_action == "modify"
            and practice_order_type != "MARKET"
            and current_app.config.get("TICK_RECORDER") is None
        ):
            return jsonify(
                {
                    "status": "error",
                    "message": ("Practice LIMIT and stop orders require tick capture to be running"),
                }
            ), 503

        if ft_action in {"modify", "cancel"}:
            rate_body = dict(body)
            looked = _practice_order_exchange(sandbox, rate_body)
            if looked and not str(rate_body.get("exchange") or "").strip():
                rate_body["exchange"] = looked
            rate_refusal = _order_rate_refusal(rate_body, broker="practice", action=ft_action)
            if rate_refusal is not None:
                return rate_refusal

        # Placement is handled only by ``_dispatch_practice_place``. Cancel and
        # modify still reach the sandbox book; other actions do not create orders.
        try:
            result = _sandbox_dispatch(sandbox, ft_action, body)
        except Exception as exc:
            logger.exception(
                "SandboxEngine error for action=%s symbol=%s: %s",
                ft_action,
                body.get("symbol", "?"),
                exc,
            )
            return jsonify(annotate(
                {"status": "error"},
                outcome="unknown",
                reason=REASON_RESPONSE_UNCONFIRMED,
                message=ORDER_STATUS_UNKNOWN,
            )), 500

        logger.info(
            "Practice order | action=%s symbol=%s exchange=%s qty=%s → %s",
            ft_action,
            body.get("symbol", "?"),
            body.get("exchange", "?"),
            body.get("quantity", "?"),
            result.get("status", "?"),
        )
        if str(result.get("status", "")).upper() == "REJECTED":
            return jsonify(annotate(
                {
                    "status": "error",
                    "message": str(result.get("message") or "Practice order rejected"),
                },
                outcome="rejected",
                reason=REASON_BROKER_REJECTED,
            )), 400
        return jsonify(_practice_result(ft_action, result)), 200

    # ------------------------------------------------------------------
    # Live mode — single gated, selector-bound execution channel (C1).
    #
    # ``place`` admits through Laya, then runs the full SafetySystem (L1-L5)
    # + one-shot HMAC gate + per-account ACL via the BrokerRouter. A denial
    # or a quantity clamp returns before that gate. ``modify`` and ``cancel`` run the
    # same one-shot gate + ACL and remain behind the L5 kill switch, and
    # ``cancel-all`` for an explicitly-named native broker routes through the
    # gated ``cancel_all_orders`` verb.
    #
    # Additional actions remain unavailable until a gated native verb exists.
    # ------------------------------------------------------------------
    if not _is_live_mode_unlocked():
        logger.warning(
            "Live order rejected — JWT does not contain live_mode_unlocked claim | action=%s symbol=%s",
            ft_action,
            body.get("symbol", "?"),
        )
        return jsonify(
            {
                "status": "error",
                "message": "Live mode not unlocked — verify PIN first",
            }
        ), 403

    live_payload = _decode_request_payload()
    if live_payload is None:
        return jsonify(
            {
                "status": "error",
                "message": "Authentication required — JWT could not be decoded",
            }
        ), 401

    adapter_id, account_id = _gated_target(body)
    if ft_action == "modify":
        return _dispatch_live_modify(body, live_payload, adapter_id=adapter_id, account_id=account_id)
    if ft_action == "cancel":
        return _dispatch_live_cancel(body, live_payload, adapter_id=adapter_id, account_id=account_id)
    if ft_action == "cancel-all":
        # Every native adapter sweeps through the
        # gated cancel_all_orders verb
        # (one-shot SafetyContext + ACL), forwarding only tag/segment. A
        # STRATEGY-scoped cancel-all cannot be honoured — the native verb has no
        # per-request strategy narrowing — so silently forwarding it would ESCALATE a
        # scoped cancel into a full-account sweep, wiping manual orders and other
        # strategies' protective resting exits. Fail closed on any strategy scope
        # (restoring the pre-consolidation behaviour, where such requests hit the
        # 501 block because they never resolved to a native broker). Explicit
        # tag/segment narrowing IS still forwarded.
        if str(body.get("strategy") or "").strip():
            logger.warning(
                "Native cancel-all with a strategy scope rejected — the native "
                "cancel_all_orders verb cannot narrow by strategy, so honouring it "
                "would cancel the whole account | adapter=%s",
                adapter_id,
            )
            return jsonify(
                {
                    "status": "error",
                    "message": (
                        "Strategy-scoped cancel-all is not supported for native brokers "
                        "— it would cancel every open order on the account, including "
                        "other strategies' orders. Cancel by tag/segment, or cancel "
                        "orders individually."
                    ),
                }
            ), 400
        fields = {k: str(body[k]) for k in ("tag", "segment") if body.get(k) is not None}
        return _gated_verb_write(
            "cancel_all_orders",
            fields,
            live_payload,
            adapter_id=adapter_id,
            account_id=account_id,
            audit_event="ORDERS_CANCELLED_ALL",
            fail_message="Cancel-all failed",
        )

    logger.warning(
        "Live order action rejected until gated BrokerRouter support exists | action=%s endpoint=%s symbol=%s",
        ft_action,
        broker_action,
        body.get("symbol", "?"),
    )
    return jsonify(
        {
            "status": "error",
            "message": (f"Live action '{ft_action}' is disabled until it is routed through the gated broker router"),
        }
    ), 501


def _practice_result(ft_action: str, result: dict[str, Any]) -> dict[str, Any]:
    """Keep the engine status and add whether a cancel is confirmed."""
    if ft_action not in {"cancel", "cancel-all"}:
        return result
    acknowledgement = cancel_acknowledgement(
        result,
        message=ORDER_CANCELLED if ft_action == "cancel" else None,
    )
    return {**result, **acknowledgement}


def _sandbox_dispatch(sandbox: Any, ft_action: str, body: dict[str, Any]) -> dict[str, Any]:
    """Route a practice cancel or modify to the sandbox engine.

    Creating or filling an order is not done here. ``POST /api/v1/orders/place``
    admits through Laya and then calls the sandbox engine.

    Args:
        sandbox: SandboxEngine instance from ``app.config["DATA_SANDBOX_ENGINE"]``.
        ft_action: FlintTrade action key (``"cancel"``, ``"modify"``, etc.).
        body: Decoded JSON request body.

    Returns:
        Dict response in native broker-compatible format.
    """
    if ft_action in {"place", "place-smart", "open-position", "close-position"}:
        return {
            "order_id": "",
            "status": "REJECTED",
            "message": "Practice orders are placed through /api/v1/orders/place.",
        }

    order_type = str(body.get("order_type") or body.get("pricetype") or "MARKET").strip().upper()
    trigger_price_raw = body.get("trigger_price", 0.0)

    try:
        price = float(body.get("price", 0.0))
    except (TypeError, ValueError):
        price = 0.0
    try:
        trigger_price = float(trigger_price_raw)
    except (TypeError, ValueError):
        trigger_price = 0.0

    order_id = str(body.get("order_id") or body.get("orderid") or "").strip()
    if ft_action == "cancel":
        return sandbox.cancel_order(order_id)

    if ft_action == "cancel-all":
        return sandbox.cancel_pending_orders()

    if ft_action == "modify":
        changes: dict[str, Any] = {}
        if "quantity" in body:
            quantity = _quantity_from_body(body)
            if quantity <= 0:
                return {
                    "order_id": "",
                    "status": "REJECTED",
                    "message": "Quantity must be a positive whole number",
                }
            changes["quantity"] = quantity
        if "price" in body:
            changes["price"] = price
        if "trigger_price" in body:
            changes["trigger_price"] = trigger_price
        if "order_type" in body or "pricetype" in body:
            changes["order_type"] = order_type
        return sandbox.modify_order(order_id, **changes)

    if ft_action in ("gtt-place", "gtt-modify", "gtt-cancel"):
        # GTT triggers are inherently multi-day live broker constructs.
        # The practice sandbox does not simulate price triggers, so reject
        # cleanly rather than pretend a trigger was created.
        return {
            "trigger_id": "",
            "status": "REJECTED",
            "message": (
                "GTT (Good Till Triggered) orders require live mode — they are not simulated in Practice mode."
            ),
        }

    # Fallback for any unmapped action — should never reach here
    return {
        "order_id": "",
        "status": "REJECTED",
        "message": f"Unsupported action in practice mode: {ft_action}",
    }


def _subscribe_pending_practice_order(
    result: dict[str, Any],
    body: dict[str, Any],
) -> bool:
    """Subscribe one resting Practice order, returning whether it is executable."""
    if str(result.get("status", "")).upper() != "PENDING":
        return True
    recorder = current_app.config.get("TICK_RECORDER")
    if recorder is None:
        return False
    exchange = str(body.get("exchange") or "").strip().upper()
    symbol = str(body.get("symbol") or "").strip().upper()
    if not exchange or not symbol:
        return False
    try:
        recorder.add_symbols([{"exchange": exchange, "symbol": symbol}], mode="ltp")
        request_reconnect = getattr(recorder, "request_reconnect", None)
        if callable(request_reconnect):
            request_reconnect()
        return True
    except Exception as exc:  # noqa: BLE001 - caller cancels the stranded order
        logger.warning(
            "Practice tick subscription failed for %s:%s (%s)",
            exchange,
            symbol,
            type(exc).__name__,
        )
        return False


# ---------------------------------------------------------------------------
# Route handlers — one per endpoint, all delegate to _dispatch_order()
# ---------------------------------------------------------------------------

_LEGACY_MISSING_LTP = "no LTP was available"


def _visible_practice_refusal(message: str, symbol: str) -> str:
    """Replace the raw missing-LTP sentence. Other refusals stay as written."""
    if _LEGACY_MISSING_LTP not in message:
        return message
    from flinttrade_data.practice_price import practice_price_unavailable

    return practice_price_unavailable(symbol)



def _resolve_practice_exit_fill(
    body: Mapping[str, Any],
    *,
    limit: float,
    order_type: str,
) -> Any:
    """Last-price fill for a Practice exit, or a refusal sentence, or None.

    None means the last price does not honour the limit, so the order cannot
    fill immediately. A MARKET fill is not used here: the request price is
    the limit, not a live last.
    """
    if order_type not in {"LIMIT", "SL", "SL-M"}:
        return None
    symbol = str(body.get("symbol") or "").strip().upper()
    if not symbol or not (isinstance(limit, (int, float)) and limit > 0):
        return None
    from flinttrade_data.practice_price import (  # noqa: PLC0415
        lookup_stored_last_close,
        resolve_practice_market_price,
    )

    exchange = str(body.get("exchange") or "").strip().upper()
    stored = lookup_stored_last_close(symbol, exchange)
    resolved = resolve_practice_market_price(
        symbol=symbol,
        exchange=exchange,
        request_price=0.0,
        price_basis="",
        stored_close=stored,
    )
    if isinstance(resolved, str):
        return resolved
    last = resolved.price
    action = str(body.get("action") or "").strip().upper()
    if order_type in {"SL", "SL-M"}:
        try:
            trigger = float(body.get("trigger_price") or body.get("triggerPrice") or 0.0)
        except (TypeError, ValueError):
            trigger = 0.0
        if trigger <= 0:
            return None
        if action == "SELL" and last > trigger:
            return None
        if action == "BUY" and last < trigger:
            return None
    if action == "SELL" and last < limit:
        return None
    if action == "BUY" and last > limit:
        return None
    return resolved


_PRACTICE_MARKET_TYPES = frozenset({"MARKET", "SL-M"})


def _practice_messages() -> Mapping[str, str]:
    table = os.path.join(os.path.dirname(__file__), "data", "order_rules.json")
    with open(table, encoding="utf-8") as handle:
        return json.load(handle)["messages"]


PRACTICE_NO_LIVE_PRICE: str = _practice_messages()["practice_no_live_price"]


def _broker_connected() -> bool:
    registry = current_app.config.get("REGISTRY")
    try:
        states = registry.list_exact_states()
    except Exception:  # noqa: BLE001 - an unreadable registry counts as no broker
        return False
    return any(state.status == "connected" for state in states)


def _unverified_practice_ltp(body: Mapping[str, Any], order_type: str) -> bool:
    if order_type not in _PRACTICE_MARKET_TYPES:
        return False
    if str(body.get("price_basis") or "").strip().lower() != "ltp":
        return False
    if callable(request.environ.get("flinttrade.practice_agent_guard")):
        return False
    return not _broker_connected()


def _resolve_practice_market_fill(
    body: Mapping[str, Any],
    *,
    price: float,
    order_type: str,
) -> Any:
    """Return a Practice fill, a refusal sentence, or None.

    None keeps the request price. That path is only a MARKET order that
    already has no positive price, so the sandbox still sees the same call
    and the raw missing-price sentence is rewritten on the way out. An
    unmarked positive price is not a live LTP and does not fill.
    """
    if order_type != "MARKET":
        return None
    symbol = str(body.get("symbol") or "").strip().upper()
    if not symbol:
        return None
    from flinttrade_data.practice_price import (  # noqa: PLC0415
        OPTION_PRICE_STALE,
        lookup_stored_last_close,
        resolve_practice_market_price,
    )

    exchange = str(body.get("exchange") or "").strip().upper()
    basis = str(body.get("price_basis") or "").strip().lower()
    stored = None
    if not (basis == "ltp" and price > 0):
        stored = lookup_stored_last_close(symbol, exchange)
    resolved = resolve_practice_market_price(
        symbol=symbol,
        exchange=exchange,
        request_price=price,
        price_basis=basis,
        stored_close=stored,
    )
    if isinstance(resolved, str):
        if resolved == OPTION_PRICE_STALE or price > 0:
            return resolved
        return None
    return resolved


def _dispatch_practice_place(body: dict[str, Any]) -> tuple[Any, int]:
    """Admit one Practice order through Laya, then fill or rest it in the sandbox.

    Only ``POST /api/v1/orders/place`` calls this helper. Reduce-only is
    decided here under the contract lock. A client flag is ignored.
    """
    from flinttrade_engine.reduce_only import contract_key, contract_lock  # noqa: PLC0415

    from .protection_scope import practice_request_sandbox, request_execution_binding  # noqa: PLC0415

    binding = request_execution_binding()
    try:
        body = normalise_order_type_fields(body)
    except ValueError:
        return jsonify({"status": "error", "message": "order_type and pricetype must agree"}), 400

    key = contract_key(
        mode=_MODE_PRACTICE,
        adapter="sandbox",
        account=binding.scope.account if binding is not None else "sandbox",
        symbol=str(body.get("symbol") or ""),
        exchange=str(body.get("exchange") or ""),
        product=str(body.get("product") or "MIS"),
    )
    with contract_lock(key):
        if body.get("exit_only") is True:
            positions, _orders = _practice_books(practice_request_sandbox())
            exit_refusal, exit_results = _exit_ticket_admission(body, positions)
            if exit_refusal is not None:
                return exit_refusal
            return _with_rule_results(_dispatch_practice_place_locked(body), exit_results)
        return _dispatch_practice_place_locked(body)


def _dispatch_practice_place_locked(body: dict[str, Any]) -> tuple[Any, int]:
    """Place one Practice order while the contract lock is held."""
    from .practice_agent_adapter import PracticeAgentError  # noqa: PLC0415
    from .protection_scope import practice_request_sandbox  # noqa: PLC0415

    sandbox = practice_request_sandbox()
    positions, orders = _practice_books(sandbox)
    if _own_exit_pending(body, positions, orders):
        return _exit_pending_response(_contract_label(body))
    laya_block, qualified = _admit_place(
        body,
        mode=_MODE_PRACTICE,
        live=False,
        positions=positions,
        our_orders=orders,
        broker_orders=[],
    )
    if laya_block is not None:
        return laya_block

    # A background Practice agent may lose authority or receive a stop while
    # Laya is deciding. Recheck at the final write boundary under this same
    # contract lock. Only an in-process caller can install this callable; an
    # HTTP header or JSON field cannot grant or replace it.
    agent_guard = request.environ.get("flinttrade.practice_agent_guard")
    write_admission = nullcontext()
    if agent_guard is not None:
        try:
            if not callable(agent_guard):
                raise TypeError("invalid Practice agent guard")
            refused = agent_guard(body, positions, orders)
        except Exception:
            logger.exception("Practice agent authority recheck failed")
            return jsonify(
                {
                    "status": "error",
                    "code": "practice_agent_guard_unavailable",
                    "message": "Practice agent authority could not be verified",
                }
            ), 503
        if isinstance(refused, AbstractContextManager):
            # Only the in-process guard can return this capability. Enter it
            # after Laya and hold it solely across the synchronous sandbox
            # write, so neither decision nor evidence I/O delays an L5 drain.
            write_admission = refused
        elif refused is not None:
            return refused

    sandbox = practice_request_sandbox()
    if sandbox is None:
        logger.error("SandboxEngine not configured in app.config — cannot process practice order")
        return jsonify(
            {
                "status": "error",
                "message": "Practice trading engine not available",
            }
        ), 500

    order_type = str(body.get("order_type") or body.get("pricetype") or "MARKET").strip().upper()
    exit_place = qualified or body.get("exit_only") is True
    if (
        order_type != "MARKET"
        and current_app.config.get("TICK_RECORDER") is None
        and not exit_place
    ):
        return jsonify(
            {
                "status": "error",
                "message": "Practice LIMIT and stop orders require tick capture to be running",
            }
        ), 503

    try:
        quantity = int(body.get("quantity", 0))
    except (TypeError, ValueError):
        quantity = 0
    try:
        price = float(body.get("price", 0.0))
    except (TypeError, ValueError):
        price = 0.0
    try:
        trigger_price = float(body.get("trigger_price", 0.0))
    except (TypeError, ValueError):
        trigger_price = 0.0

    if _unverified_practice_ltp(body, order_type):
        return jsonify({"status": "error", "message": PRACTICE_NO_LIVE_PRICE}), 400
    fill = _resolve_practice_market_fill(body, price=price, order_type=order_type)
    if fill is None and exit_place:
        fill = _resolve_practice_exit_fill(body, limit=price, order_type=order_type)
    if isinstance(fill, str):
        return jsonify({"status": "error", "message": fill}), 400
    if (
        fill is None
        and exit_place
        and order_type != "MARKET"
        and current_app.config.get("TICK_RECORDER") is None
    ):
        return jsonify(
            {
                "status": "error",
                "message": "The last price is outside the limit.",
            }
        ), 400
    place_price = price if fill is None or (exit_place and order_type != "MARKET") else fill.price
    provenance: dict[str, Any] = {}
    if fill is not None and fill.price_source:
        provenance["price_source"] = fill.price_source
        if fill.price_age_s is not None:
            provenance["price_age_s"] = fill.price_age_s
    if fill is not None and exit_place and order_type != "MARKET":
        provenance["fill_price"] = fill.price

    sandbox_write_started = False
    try:
        from .protection_grants import request_principal  # noqa: PLC0415

        protection = request_principal()
        protection_admission = protection.owner.admit(protection, body) if protection is not None else nullcontext()
        with write_admission, protection_admission:
            sandbox_write_started = True
            result = sandbox.place_order(
                symbol=str(body.get("symbol", "")).strip().upper(),
                exchange=str(body.get("exchange", "")).strip().upper(),
                action=str(body.get("action", "BUY")).strip().upper(),
                quantity=quantity,
                price=place_price,
                product=str(body.get("product", "MIS")).strip().upper(),
                order_type=order_type,
                trigger_price=trigger_price,
                strategy=str(body.get("strategy") or "").strip(),
                instrument_token=str(body.get("instrument_token") or body.get("security_id") or "").strip(),
                exit_only=body.get("exit_only") is True,
                **provenance,
            )
            if protection is not None:
                protection.owner.record_result(protection, result)
        if not _subscribe_pending_practice_order(result, body):
            order_id = str(result.get("order_id") or "")
            if order_id:
                sandbox.cancel_order(order_id)
            return jsonify(
                {
                    "status": "error",
                    "message": "Practice order was cancelled because its tick subscription failed",
                }
            ), 503
    except Exception as exc:
        if isinstance(exc, PracticeAgentError) and not sandbox_write_started:
            return jsonify({"status": "error", "code": exc.code, "message": exc.code}), 409
        logger.exception(
            "SandboxEngine error for action=place symbol=%s: %s",
            body.get("symbol", "?"),
            exc,
        )
        if not sandbox_write_started:
            return jsonify(
                {
                    "status": "error",
                    "message": "Practice trading engine encountered an error",
                }
            ), 500
        return jsonify(annotate(
            {"status": "error"},
            outcome="unknown",
            reason=REASON_RESPONSE_UNCONFIRMED,
            message=ORDER_STATUS_UNKNOWN,
        )), 500

    logger.info(
        "Practice order | action=place symbol=%s exchange=%s qty=%s → %s",
        body.get("symbol", "?"),
        body.get("exchange", "?"),
        body.get("quantity", "?"),
        result.get("status", "?"),
    )
    if str(result.get("status", "")).upper() == "REJECTED":
        rule_detail = (
            {"code": result.get("code"), "rule_results": result["rule_results"]} if result.get("rule_results") else {}
        )
        return jsonify(annotate(
            {
                "status": "error",
                "message": _visible_practice_refusal(
                    str(result.get("message") or "Practice order rejected"),
                    str(body.get("symbol") or ""),
                ),
                **rule_detail,
            },
            outcome="rejected",
            reason=REASON_BROKER_REJECTED,
        )), 400
    if fill is not None and getattr(fill, "label", None):
        result = {
            **result,
            "message": fill.label,
            "price": fill.price,
            "price_source": fill.price_source,
            "price_age_s": fill.price_age_s,
        }
    return jsonify(result), 200


def _variety_from_body(body: Mapping[str, Any]) -> str | None:
    """Return a normalised variety, or ``None`` for a regular place."""
    raw = body.get("variety")
    if not isinstance(raw, str):
        return None
    text = raw.strip().lower()
    return text or None


GTT_UNSUPPORTED_MESSAGE = "Not placed. GTT orders aren't supported right now."


def _gtt_variety_token(raw: object) -> str:
    """Fold case and separators so ``GTT``, ``g.t.t`` and ``g t t`` match."""
    if not isinstance(raw, str):
        return ""
    return "".join(ch for ch in raw.casefold() if ch.isalnum())


def _gtt_contract_refusal(body: Mapping[str, Any]) -> tuple[Any, int] | None:
    """Refuse ``variety`` GTT before Laya, SafetySystem, or any broker call.

    Any case or separator spelling of ``gtt`` is the same refusal. Other
    varieties continue.
    """
    if _gtt_variety_token(body.get("variety")) != "gtt":
        return None
    return jsonify(
        {
            "status": "error",
            "code": "gtt_unsupported",
            "message": GTT_UNSUPPORTED_MESSAGE,
        }
    ), 422


def _order_rule_results(body: Mapping[str, Any], *, broker: str) -> list[Any]:
    """Evaluate the shared order rules for one request body.

    The API, MCP tools, the ticket, Practice and backtests read the same rows,
    so a refusal here carries the same level, source and message the ticket
    shows. ``last_price`` is optional; without it the price-band warning is
    skipped and the exchange decides.
    """
    from flinttrade_core.order_rules import evaluate_order, ist_minutes  # noqa: PLC0415
    from flinttrade_gateway.service_profiles import order_entry_profile  # noqa: PLC0415

    profile = order_entry_profile(broker)
    try:
        normalised = normalise_order_type_fields(body)
    except ValueError:
        normalised = dict(body)
    return evaluate_order(
        normalised,
        broker=profile["broker"],
        broker_name=profile["broker_name"],
        last_price=body.get("last_price"),
        at_minutes=ist_minutes(),
    )


def _order_rule_refusal(results: list[Any]) -> tuple[Any, int] | None:
    """Return the 400 refusal for a block-level result, else None."""
    from flinttrade_core.order_rules import blocking, headline, results_payload  # noqa: PLC0415

    blocks = blocking(results)
    if not blocks:
        return None
    return jsonify(
        {
            "status": "error",
            "message": headline(blocks),
            "code": "order_rule_blocked",
            "dispatch_outcome": "refused_before_dispatch",
            "retry_safe": False,
            "rule_results": results_payload(results),
        }
    ), 400


def _practice_order_rate_limiter() -> Any:
    """The Practice-owned per-exchange order rate limiter."""
    limiter = current_app.config.get("PRACTICE_ORDER_RATE_LIMITER")
    if limiter is None:
        from flinttrade_gateway.rate_limiter import BrokerRateLimiter  # noqa: PLC0415

        limiter = BrokerRateLimiter({})
        current_app.config["PRACTICE_ORDER_RATE_LIMITER"] = limiter
    return limiter


def _practice_order_exchange(sandbox: Any, body: Mapping[str, Any]) -> str | None:
    """Exchange on the request, or on the Practice order it changes."""
    exchange = str(body.get("exchange") or "").strip() or None
    if exchange:
        return exchange
    order_id = str(body.get("order_id") or body.get("orderid") or "").strip()
    if not order_id or sandbox is None:
        return None
    try:
        rows = sandbox.get_orders()
    except Exception:
        return None
    for row in rows or []:
        if not isinstance(row, Mapping):
            continue
        if str(row.get("order_id") or "").strip() == order_id:
            found = str(row.get("exchange") or "").strip()
            return found or None
    return None


def _order_rate_refusal(
    body: Mapping[str, Any], *, broker: str, action: str = "place"
) -> tuple[Any, int] | None:
    """Refuse the eleventh order in one second on one exchange, else None."""
    from flinttrade_core.order_rules import (  # noqa: PLC0415
        OrderBudgetExceeded,
        headline,
        results_payload,
    )

    limiter = _practice_order_rate_limiter()
    admit = getattr(limiter, "admit_order", None)
    if not callable(admit):
        return None
    exchange = str(body.get("exchange") or "").strip() or None
    try:
        admit(broker, exchange=exchange, action=action)
    except OrderBudgetExceeded as exc:
        return jsonify(
            {
                "status": "error",
                "message": headline(exc.results),
                "code": "order_rule_blocked",
                "dispatch_outcome": "refused_before_dispatch",
                "retry_safe": False,
                "rule_results": results_payload(exc.results),
            }
        ), int(exc.http_status)
    return None


def _with_rule_results(response: tuple[Any, int], results: list[Any]) -> tuple[Any, int]:
    """Attach warn and info results to a JSON order response."""
    from flinttrade_core.order_rules import results_payload  # noqa: PLC0415

    if not results:
        return response
    resp, status = response
    try:
        data = resp.get_json(silent=True)
    except AttributeError:
        return response
    if not isinstance(data, dict):
        return response
    existing = data.get("rule_results") if isinstance(data.get("rule_results"), list) else []
    seen = {item.get("rule_id") for item in existing if isinstance(item, dict)}
    added = [item for item in results_payload(results) if item["rule_id"] not in seen]
    if not added:
        return response
    data["rule_results"] = [*existing, *added]
    new_resp = jsonify(data)
    for header, value in resp.headers.items():
        if header.lower() not in {"content-length", "content-type"}:
            new_resp.headers[header] = value
    return new_resp, status


def _dispatch_live_place_from_request(body: dict[str, Any] | None = None) -> tuple[Any, int]:
    """Admit one live or Practice place, then SafetySystem or the sandbox.

    This is the only request entry that may create an order. A GTT body
    is refused here, before Practice, Laya, or a live broker place.
    """
    payload_body = body if body is not None else json_object_body()
    gtt_refusal = _gtt_contract_refusal(payload_body)
    if gtt_refusal is not None:
        return gtt_refusal
    mode = _get_mode_from_jwt()
    mismatch = _mode_header_mismatch_response(mode, route_label="Order request to /place")
    if mismatch is not None:
        return mismatch
    if not mode:
        return jsonify(
            {
                "status": "error",
                "message": "Authentication required — provide a valid JWT with a mode claim",
            }
        ), 401
    if mode not in _VALID_MODES:
        return jsonify(
            {
                "status": "error",
                "message": (f"Invalid mode '{mode}' in JWT claim. Expected one of: explore, practice, live"),
            }
        ), 400
    if mode == _MODE_EXPLORE:
        return jsonify(
            {
                "status": "error",
                "message": _EXAMPLE_ORDERS_REFUSAL,
                "code": "mode_blocked",
            }
        ), 403
    if mode == _MODE_PRACTICE:
        practice_results = _order_rule_results(payload_body, broker="practice")
        practice_refusal = _order_rule_refusal(practice_results)
        if practice_refusal is not None:
            return practice_refusal
        rate_refusal = _order_rate_refusal(payload_body, broker="practice")
        if rate_refusal is not None:
            return _with_rule_results(rate_refusal, practice_results)
        return _with_rule_results(_dispatch_practice_place(payload_body), practice_results)
    if not _is_live_mode_unlocked():
        return jsonify(
            {
                "status": "error",
                "message": "Live mode not unlocked — verify PIN first",
            }
        ), 403
    live_payload = _decode_request_payload()
    if live_payload is None:
        return jsonify(
            {
                "status": "error",
                "message": "Authentication required — JWT could not be decoded",
            }
        ), 401
    adapter_id, account_id = _gated_target(payload_body)
    rule_results = _order_rule_results(payload_body, broker=adapter_id)
    rule_refusal = _order_rule_refusal(rule_results)
    if rule_refusal is not None:
        return rule_refusal
    variety = _variety_from_body(payload_body)
    response = _dispatch_live_order(
        "place",
        payload_body,
        live_payload,
        adapter_id=adapter_id,
        account_id=account_id,
        variety=variety,
    )
    return _with_rule_results(response, [*rule_results, *g.pop("exit_rule_results", [])])


def _prove_exit_all_reduce_only(adapter_id: str, account_id: str) -> tuple[Any, int] | None:
    """Record a square-off proof only from available, valid position evidence.

    Known empty/flat positions retain the deliberate ACK-only broker operation.
    Unavailable or malformed positions cannot establish that zero-quantity proof.
    """
    from flinttrade_engine.reduce_only import classify_reduce_only  # noqa: PLC0415

    positions, our_orders, broker_orders = _live_exit_books(adapter_id, account_id)
    if positions is None:
        return jsonify({"status": "error", "message": "Position evidence unavailable; no square-off was sent."}), 503
    open_rows = []
    try:
        for row in positions:
            quantity = _exit_position_quantity(row)
            if quantity != 0:
                open_rows.append((row, quantity))
    except ValueError:
        return jsonify({"status": "error", "message": "Position evidence is ambiguous; no square-off was sent."}), 409
    if not open_rows:
        _record_reduce_only(
            {
                "symbol": "",
                "exchange": "",
                "action": "SELL",
                "quantity": 0,
                "product": "MIS",
            },
            _MODE_LIVE,
        )
        return None
    proven_bodies = []
    for row, quantity in open_rows:
        action = "SELL" if quantity > 0 else "BUY"
        body = {
            "symbol": next(str(row[name]) for name in ("symbol", "trading_symbol", "tradingsymbol")
                           if row.get(name) not in (None, "")),
            "exchange": str(row.get("exchange") or ""),
            "product": str(row.get("product") or "MIS"),
            "action": action,
            "quantity": abs(quantity),
        }
        decision = classify_reduce_only(
            symbol=body["symbol"],
            exchange=body["exchange"],
            product=body["product"],
            action=action,
            quantity=abs(quantity),
            positions=positions,
            our_orders=our_orders,
            broker_orders=broker_orders,
            live=True,
        )
        if not decision.qualifies:
            return jsonify(
                {
                    "status": "error",
                    "message": "Square-off stopped because a position is not a reduce-only exit.",
                }
            ), 409
        proven_bodies.append(body)
    for body in proven_bodies:
        _record_reduce_only(body, _MODE_LIVE)
    return None


@orders_bp.route("/place", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def place_order() -> tuple[Any, int]:
    """Place a regular order — maps to native broker ``placeorder``.

    Practice orders are admitted through Laya before the sandbox engine.
    Live orders run SafetySystem L1–L5 and the one-shot gate.

    Request headers:
        X-FlintTrade-Mode (str): ``explore`` | ``practice`` | ``live``

    Request JSON (live/practice):
        symbol (str): Instrument symbol.
        exchange (str): Exchange code.
        action (str): ``BUY`` or ``SELL``.
        quantity (int): Number of units.
        price (float): Limit price (0 for market).
        product (str): ``MIS``, ``NRML``, or ``CNC``.
        order_type (str): ``MARKET`` or ``LIMIT``.

    Returns:
        JSON with ``status``, ``order_id``, and ``message``.
        HTTP 200 on success, 400/403/500/502 on error.
    """
    return _dispatch_live_place_from_request()


def _decode_request_payload() -> dict[str, Any] | None:
    """Decode the request's Bearer/X-FlintTrade-Token JWT, or ``None`` if invalid."""
    from .auth_routes import decode_token  # noqa: PLC0415

    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        token = request.headers.get("X-FlintTrade-Token", "").strip()
    if not token:
        return None
    try:
        return decode_token(token)
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return None


def _decode_routed_live_payload() -> tuple[dict[str, Any] | None, tuple[Any, int] | None]:
    """Validate common auth/live-unlock gates for selector-bound routed writes."""
    payload = _decode_request_payload()
    if not payload:
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": "Authentication required — provide a valid JWT",
                }
            ),
            401,
        )

    jwt_mode = str(payload.get("mode") or "").strip().lower()
    mismatch = _mode_header_mismatch_response(jwt_mode, route_label="Routed order request")
    if mismatch is not None:
        return None, mismatch

    if jwt_mode != _MODE_LIVE:
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": (
                        "The routed order path serves live mode only. Use /api/v1/orders/place for explore/practice."
                    ),
                }
            ),
            400,
        )

    if not _is_live_mode_unlocked():
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": "Live mode not unlocked — verify PIN first",
                }
            ),
            403,
        )

    return payload, None


@orders_bp.route("/<broker>/place", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def place_order_routed(broker: str) -> tuple[Any, int]:
    """Place a LIVE order through the safety-gated, selector-bound router (G5).

    Like the default live ``/place`` endpoint, this path mints a
    selector-bound :class:`RequestContext`, gates the order
    through ``gate_order`` (binding the order to the caller, mode, adapter, and
    account), and dispatches via the app's :class:`BrokerRouter` — which
    ACL-checks the account and re-verifies the one-shot SafetyContext before any
    broker write. ``broker`` is the adapter id (e.g. ``dhan``); ``account_id``
    comes from the request body (default ``"default"``).

    Returns:
        200 with the broker result; 401 (no/invalid JWT), 403 (not unlocked /
        actor not authorised / verification failed), 503 (routing unavailable or
        the broker is not connected yet).
    """
    body = json_object_body()
    refusal = _gtt_contract_refusal(body)
    if refusal is not None:
        return refusal
    payload, error = _decode_routed_live_payload()
    if error is not None:
        return error
    rule_results = _order_rule_results(body, broker=broker)
    rule_refusal = _order_rule_refusal(rule_results)
    if rule_refusal is not None:
        return rule_refusal

    response = _dispatch_live_order(
        "place",
        body,
        payload,
        adapter_id=broker,
        variety=_variety_from_body(body),
    )
    return _with_rule_results(response, [*rule_results, *g.pop("exit_rule_results", [])])


@orders_bp.route("/modify", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def modify_order() -> tuple[Any, int]:
    """Modify an existing open order — maps to native broker ``modifyorder``.

    Request headers:
        X-FlintTrade-Mode (str): ``explore`` | ``practice`` | ``live``

    Request JSON:
        order_id (str): The order to modify.
        quantity (int, optional): New quantity.
        price (float, optional): New price.
        order_type (str, optional): New order type.

    Returns:
        JSON with ``status`` and confirmation.
    """
    return _dispatch_order("modify")


@orders_bp.route("/<broker>/modify", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def modify_order_routed(broker: str) -> tuple[Any, int]:
    """Modify a LIVE order through the selector-bound broker router."""
    payload, error = _decode_routed_live_payload()
    if error is not None:
        return error

    body = json_object_body()
    return _dispatch_live_modify(body, payload, adapter_id=broker)


@orders_bp.route("/cancel", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def cancel_order() -> tuple[Any, int]:
    """Cancel an open order — maps to native broker ``cancelorder``.

    Request headers:
        X-FlintTrade-Mode (str): ``explore`` | ``practice`` | ``live``

    Request JSON:
        order_id (str): The order ID to cancel.

    Returns:
        JSON with ``status`` and confirmation.
    """
    return _dispatch_order("cancel")


@orders_bp.route("/<broker>/cancel", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def cancel_order_routed(broker: str) -> tuple[Any, int]:
    """Cancel a LIVE order through the selector-bound broker router."""
    payload, error = _decode_routed_live_payload()
    if error is not None:
        return error

    body = json_object_body()
    return _dispatch_live_cancel(body, payload, adapter_id=broker)


@orders_bp.route("/cancel-all", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def cancel_all_orders() -> tuple[Any, int]:
    """Cancel all open orders — maps to native broker ``cancelallorder``.

    Request headers:
        X-FlintTrade-Mode (str): ``explore`` | ``practice`` | ``live``

    Returns:
        JSON with ``status`` and count of cancelled orders.
    """
    return _dispatch_order("cancel-all")


@orders_bp.route("/options", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def options_order() -> tuple[Any, int]:
    """Refuse this action until an independently gated native implementation exists."""
    return _dispatch_order("options")


@orders_bp.route("/options-multi", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def options_multi_order() -> tuple[Any, int]:
    """Refuse this action until an independently gated native implementation exists."""
    return _dispatch_order("options-multi")


# ---------------------------------------------------------------------------
# GTT (Good Till Triggered) — placed/modified/cancelled through the same
# safety proxy as regular orders so live-mode JWT unlock and explore-mode
# blocking apply identically. Broker-specific trigger writes use the native gated routes below.
# ---------------------------------------------------------------------------


@orders_bp.route("/gtt-place", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def gtt_place_order() -> tuple[Any, int]:
    """Refuse this action until an independently gated native implementation exists."""
    return _dispatch_order("gtt-place")


@orders_bp.route("/gtt-modify", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def gtt_modify_order() -> tuple[Any, int]:
    """Refuse this action until an independently gated native implementation exists."""
    return _dispatch_order("gtt-modify")


@orders_bp.route("/gtt-cancel", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def gtt_cancel_order() -> tuple[Any, int]:
    """Refuse this action until an independently gated native implementation exists."""
    return _dispatch_order("gtt-cancel")


# ---------------------------------------------------------------------------
# Extended gated broker verbs (contract §8.1) — forever (GTT), super orders,
# conditional triggers, multi/batch orders, smart-order cancel.
#
# Every write here is LIVE-ONLY and traverses the single gated channel:
# route → validate body → live-mode guard → gate_broker_write (one-shot HMAC
# SafetyContext over the canonical payload, ``_op`` inside the signed hash)
# → BrokerRouter.execute_gated (re-verify + ACL + one-shot consume + verb
# table). HTTP listings stay frozen with a 409 response until the reviewed
# native read cutover; they never resolve session or provider authority.
# ---------------------------------------------------------------------------

# Dhan super-order legs (mirror flinttrade_gateway.brokers.dhan_mapping
# SUPER_ORDER_LEGS) — validated at the route so a typo'd leg is a clean 400,
# not a broker error mid-dispatch.
_SUPER_ORDER_LEGS = frozenset({"ENTRY_LEG", "TARGET_LEG", "STOP_LOSS_LEG"})


def _configured_execution_target() -> tuple[str, str]:
    """Return the explicitly configured native execution target, or no target."""
    router = current_app.config.get("BROKER_ROUTER")
    selector = getattr(router, "default_selector", None)
    if type(selector) is str and selector:
        try:
            from .broker_identity import parse_broker_selector  # noqa: PLC0415

            target = parse_broker_selector(selector)
            return target.adapter_id, target.account_id
        except ValueError:
            logger.warning(
                "Ignoring malformed brokers.execution.default selector: %s",
                log_ref(selector, kind="selector"),
            )
    return "", ""


def _validated_order_account(adapter_id: str, value: Any) -> str:
    """Validate an opaque account before reads, locks or dispatch; never repair it."""
    from werkzeug.exceptions import BadRequest  # noqa: PLC0415

    from .broker_identity import BrokerSelector, BrokerSelectorValidationError  # noqa: PLC0415

    try:
        return BrokerSelector(adapter_id or "unspecified", value).account_id
    except BrokerSelectorValidationError:
        response = jsonify({"status": "error", "code": "broker_selector_invalid", "message": "Invalid order account selector"})
        response.status_code = 400
        raise BadRequest(response=response) from None


def _gated_target(params: Any) -> tuple[str, str]:
    """Resolve the ``(adapter_id, account_id)`` target from a body or query mapping.

    Args:
        params: A mapping-like object (decoded JSON body or ``request.args``)
            carrying optional ``broker`` and ``account_id`` fields.

    Returns:
        ``(adapter_id, account_id)``. With no explicit target, the running
        ``brokers.execution.default`` selector wins; if no configured router is
        available this falls back to ``("", "")``.
    """
    if "broker" not in params and "account_id" not in params:
        return _configured_execution_target()
    adapter_id = str(params.get("broker") or "").strip().lower()
    return adapter_id, _validated_order_account(adapter_id, params.get("account_id", "default"))


def _require_live_payload(*, require_unlock: bool) -> tuple[dict[str, Any] | None, tuple[Any, int] | None]:
    """Decode the request JWT and enforce the live-mode guard for gated-verb routes.

    Mirrors the routed ``/<broker>/place`` guard sequence: 401 without a valid
    JWT; 403 for any non-live mode (forever/GTT, super orders, conditional
    triggers, position writes, and batch cancels are live-broker constructs the
    sandbox does not simulate); 403 when ``require_unlock`` is set and the JWT
    lacks the ``live_mode_unlocked`` claim (PIN re-verification mints it).

    Args:
        require_unlock: ``True`` for broker WRITES (the PIN gate applies);
            ``False`` for reads, which expose account state but write nothing.

    Returns:
        ``(payload, None)`` when the guard passes, else ``(None, (response,
        status))`` ready to be returned from the route handler.
    """
    payload = _decode_request_payload()
    if not payload:
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": "Authentication required — provide a valid JWT",
                }
            ),
            401,
        )

    jwt_mode = str(payload.get("mode") or "").strip().lower()
    mismatch = _mode_header_mismatch_response(jwt_mode, route_label="Extended gated route request")
    if mismatch is not None:
        return None, mismatch

    if jwt_mode != _MODE_LIVE:
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": (
                        "This endpoint serves live mode only — forever (GTT), super orders, "
                        "conditional triggers, and position writes are live-broker constructs. "
                        "Switch to Live mode first."
                    ),
                }
            ),
            403,
        )

    if require_unlock and not _is_live_mode_unlocked():
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": "Live mode not unlocked — verify PIN first",
                }
            ),
            403,
        )

    return payload, None


def _gated_verb_write(
    verb: str,
    fields: dict[str, Any],
    jwt_payload: dict[str, Any],
    *,
    adapter_id: str,
    account_id: str,
    audit_event: str,
    fail_message: str,
    ref: str = "",
    kill_switch_gated: bool = True,
    admission_lease: Any = None,
    exposure_orders: list[Any] | tuple[Any, ...] = (),
    exposure_positions: list[list[Any]] | tuple[list[Any], ...] = (),
    reservation_id_factory: Callable[[Any, int], str] | None = None,
) -> tuple[Any, int]:
    """Mint + dispatch one extended gated broker write (contract §8.1).

    Builds the canonical payload ``{"_op": verb, **fields}`` — the SAME mapping
    is signed by ``gate_broker_write`` and re-verified + dispatched by
    :meth:`BrokerRouter.execute_gated`, so no unhashed mutable field can reach
    the broker. Mirrors :func:`_gated_write_dispatch`'s fail-closed status
    matrix: 503 (router unavailable / broker not connected), 403 (gate or ACL
    refusal, kill switch), 501 (adapter lacks the verb), 502 (broker/value fault),
    500 (other dispatch fault). Observed uncertainty overrides refusal statuses.

    Args:
        verb: One of ``flinttrade_engine.safety.GATED_WRITE_VERBS``.
        fields: Verb payload fields (everything except the ``_op`` discriminator).
        jwt_payload: Decoded JWT of the calling operator.
        adapter_id: Target broker adapter id.
        account_id: Target account within the adapter.
        audit_event: Audit-log event type stamped on success (best-effort).
        fail_message: Operator-facing message for an unexpected dispatch fault.
        ref: Order/alert id echoed back as ``orderid`` (and logged) when set.
        kill_switch_gated: Keep ``True`` for every ordinary operator write. A
            cancellation can remove a protective exit; only the dedicated
            emergency dispatcher carries intent that may bypass L5.

    Returns:
        A ``(flask.Response, http_status_code)`` tuple.
    """

    from flinttrade_core.exceptions import SafetyBypassError  # noqa: PLC0415
    from flinttrade_engine.request_context import RequestContext  # noqa: PLC0415
    from flinttrade_engine.safety import gate_broker_write  # noqa: PLC0415
    from flinttrade_gateway.routing_config import RoutingHint  # noqa: PLC0415

    if not adapter_id or not account_id:
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    safe_ref = log_ref(ref or "none", kind="ref")
    if kill_switch_gated:
        blocked, unavailable = _live_kill_switch_block()
        if unavailable is not None:
            return unavailable
        if blocked is not None:
            logger.warning("Live %s blocked by kill switch | ref=%s: %s", verb, safe_ref, blocked.reason)
            return jsonify(
                {
                    "status": "error",
                    "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
                }
            ), 403

    router = current_app.config.get("BROKER_ROUTER")
    if router is None:
        logger.error("Live %s rejected — BROKER_ROUTER unavailable | adapter=%s", verb, adapter_id)
        return jsonify(
            {
                "status": "error",
                "message": (
                    "Order routing unavailable — workspace.json brokers configuration is "
                    "missing or invalid. Check the startup logs, fix workspace.json, then restart."
                ),
            }
        ), 503

    request_ctx = RequestContext(
        jti=str(jwt_payload.get("jti") or ""),
        actor_type="human",
        actor_id=str(jwt_payload.get("sub") or jwt_payload.get("actor_id") or "unknown"),
        mode=_MODE_LIVE,
        selector=f"{adapter_id}:{account_id}",
    )
    safe_account = account_ref(account_id)

    canonical: dict[str, Any] = {"_op": verb, **fields}
    progress = _LiveWriteProgress()
    try:
        safety_ctx = gate_broker_write(
            verb,
            canonical,
            request_ctx,
            adapter_id,
            account_id=account_id,
            backend_lease_proof=router.backend_lease_proof,
        )
        reservations = []
        if exposure_orders:
            if admission_lease is None or len(exposure_orders) != len(exposure_positions):
                raise SafetyBypassError("risk-increasing broker write lacks complete order admission state")
            reservations = [
                admission_lease.reserve(order, positions)
                for order, positions in zip(exposure_orders, exposure_positions, strict=True)
            ]
        progress.started = True
        try:
            result = _run_on_client_loop(progress.run(router.execute_gated(
                request_ctx,
                verb=verb,
                payload=canonical,
                safety_ctx=safety_ctx,
                hint=RoutingHint(adapter_id=adapter_id, account_id=account_id),
                on_adapter_invoke=progress.on_adapter_invoke,
            )))
        except BaseException:
            if reservations and progress.failed_before_invoke:
                admission_lease.reconcile([reservation.reservation_id for reservation in reservations])
            raise
        for index, reservation in enumerate(reservations):
            broker_order_id = reservation_id_factory(result, index) if reservation_id_factory else ""
            admission_lease.acknowledge(reservation, {"orderid": broker_order_id})
    except Exception as exc:
        logger.warning("Live %s failed | adapter=%s account=%s error=%s", verb, adapter_id,
                       safe_account, type(exc).__name__)
        http_status = _live_write_error_status(exc, broker_error_status=502)
        message = {
            403: "Request refused",
            429: "Request refused by rate guard",
            503: f"Broker '{adapter_id}' (account '{account_id}') is not connected. Add the "
                 "selector to workspace.json brokers.registered and brokers.account_acls, then restart.",
            501: f"This operation ({verb}) is not yet available for broker '{adapter_id}'.",
        }.get(http_status, fail_message)
        return _live_write_error(
            exc, message=message, http_status=http_status, progress=progress,
            adapter_id=adapter_id, account_id=account_id, operation=verb,
            item={"order_id": ref, "leg_name": fields.get("changes", {}).get("leg_name")},
            fail_message=fail_message,
        )

    _audit_write_event(audit_event, adapter_id, account_id, request_ctx.actor_id, ref)
    logger.info("Live %s dispatched | ref=%s adapter=%s account=%s", verb, safe_ref, adapter_id, safe_account)
    response: dict[str, Any] = {"status": "success", "data": result}
    if ref:
        response["orderid"] = ref
    if verb in _CANCEL_VERBS:
        response.update(_cancel_outcome_fields(result))
    return jsonify(response), 200


# Cancel verbs whose 200 is a broker acknowledgement. Each one says
# "Cancellation requested" until the returned status itself says cancelled.
_CANCEL_VERBS = frozenset({
    "cancel_forever",
    "cancel_super_order",
    "cancel_conditional_trigger",
    "cancel_smart_order",
})


def _cancel_outcome_fields(result: object) -> dict[str, Any]:
    """Label a cancel without turning an acknowledgement into a confirmed cancel."""
    if isinstance(result, dict):
        token = ""
        for key in ("status", "order_status", "orderStatus", "attempt_state"):
            raw = result.get(key)
            if isinstance(raw, str) and raw.strip():
                token = "_".join(
                    part for part in "".join(
                        ch if ch.isalnum() else "_" for ch in raw.strip().upper()
                    ).split("_") if part
                )
                break
        if token == "REJECTED":
            message = result.get("message")
            fields: dict[str, Any] = {
                "order_outcome": "rejected",
                "reason": REASON_BROKER_REJECTED,
                "retry_safe": False,
                "leg_outcomes": single_leg_outcomes("rejected"),
            }
            if isinstance(message, str) and message:
                fields["message"] = message
            return fields
    labelled = dict(cancel_acknowledgement(
        result if isinstance(result, dict) else {},
        message=ORDER_CANCELLED,
    ))
    labelled["retry_safe"] = False
    return labelled


def _gated_broker_read(
    read_verb: str,
    jwt_payload: dict[str, Any],
    *,
    adapter_id: str,
    account_id: str,
) -> tuple[Any, int]:
    """Refuse native HTTP listings until the reviewed read cutover is enabled.

    Route handlers have already authenticated the operator and mode. No
    registry, session authority or adapter is accessed while this boundary is
    frozen; internal admission reads use their separate in-process owner.
    """
    return jsonify(
        {
            "status": "error",
            "message": "Native broker HTTP reads are unavailable until the read cutover",
        }
    ), 409


def _changes_from_body(body: dict[str, Any]) -> dict[str, Any] | None:
    """Extract the required non-empty ``changes`` dict from a modify body, or ``None``."""
    changes = body.get("changes")
    if not isinstance(changes, dict) or not changes:
        return None
    return changes


def _forever_contract_error(
    values: dict[str, Any],
    adapter_id: str,
    *,
    modifying: bool = False,
) -> str | None:
    """Reject protective-leg fields that the selected GTT broker would ignore."""
    broker = adapter_id.lower()
    supplied = {key for key, value in values.items() if value is not None and value != ""}
    if broker == "upstox":
        dhan_only = {"price1", "trigger_price1", "quantity1"}
        if modifying:
            dhan_only.update({"order_flag", "leg_name"})
        ignored = sorted(supplied & dhan_only)
        if ignored:
            return (
                "Upstox GTT does not accept Dhan forever-order fields "
                f"{ignored}; use target_price and/or stop_loss_price rules."
            )
        if modifying:
            required = {
                "type",
                "quantity",
                "trigger_price",
                "entry_trigger_type",
                "stop_loss_price",
                "target_price",
                "stop_loss_trigger_type",
                "target_trigger_type",
                "stop_loss_trailing_gap",
            }
            missing = sorted(required - supplied)
            if missing:
                return f"Upstox GTT modify requires a complete replacement; missing fields {missing}."
            # Native rule aliases would otherwise be signed but ignored by the
            # actual legacy builder. Only its complete replacement fields and
            # canonical identity/classification context are accepted here.
            allowed = required | {"market_protection_by_strategy", "action", "symbol", "exchange", "product"}
            if set(values) - allowed:
                return "Upstox GTT modify contains fields outside the signed replacement contract."
            from flinttrade_gateway.brokers import upstox_mapping  # noqa: PLC0415

            try:
                upstox_mapping.to_gtt_modify_params(
                    "preflight-only", values, market_protection_by_strategy=values.get("market_protection_by_strategy"),
                )
            except upstox_mapping.UpstoxMappingError:
                return "Upstox GTT replacement rules, quantities or native protection are invalid."
    if broker == "dhan":
        upstox_only = {
            "type",
            "target_price",
            "stop_loss_price",
            "entry_trigger_type",
            "target_trigger_type",
            "stop_loss_trigger_type",
            "stop_loss_trailing_gap",
        }
        ignored = sorted(supplied & upstox_only)
        if ignored:
            return (
                "Dhan forever orders do not accept Upstox GTT rule fields "
                f"{ignored}; use the price1/trigger_price1/quantity1 OCO trio."
            )
        if modifying:
            required = {
                "order_flag",
                "leg_name",
                "quantity",
                "price",
                "trigger_price",
                "disclosed_quantity",
                "validity",
            }
            missing = sorted(required - supplied)
            if not ({"pricetype", "order_type"} & supplied):
                missing.append("pricetype")
            if missing:
                return f"Dhan forever modify requires a complete replacement; missing fields {sorted(missing)}."
    return None


def _trigger_legs_from_body(body: dict[str, Any]) -> tuple[dict[str, Any], list[Any]]:
    """Validate + build ``(condition, typed order legs)`` for a conditional trigger.

    Raises:
        ValueError: When ``condition`` is not a non-empty dict, ``orders`` is
            not a non-empty list of objects, or any leg fails typed-Order
            coercion (bad enum value, non-integer quantity, …).
    """
    condition = body.get("condition")
    if not isinstance(condition, dict) or not condition:
        raise ValueError("'condition' must be a non-empty object")
    raw_orders = body.get("orders")
    if not isinstance(raw_orders, list) or not raw_orders:
        raise ValueError("'orders' must be a non-empty list of order objects")
    legs: list[Any] = []
    for index, leg in enumerate(raw_orders):
        if not isinstance(leg, dict):
            raise ValueError(f"orders[{index}] must be an object")
        legs.append(_body_to_order(leg))
    return condition, legs


def _check_legs_through_safety(
    legs: list[Any],
    adapter_id: str,
    *,
    account_id: str = "default",
    lease: Any = None,
) -> tuple[tuple[Any, int] | None, list[list[Any]]]:
    """Run the full SafetySystem (L1–L5) over each typed placement leg.

    Conditional-trigger PLACEMENT and MODIFY arm real orders the instant the
    condition fires, so — like :func:`multi_order_place` — every leg MUST clear
    the risk pipeline before the gate is minted (the route-level
    ``kill_switch_gated`` flag only runs L5). Without this, an over-limit leg
    (e.g. NFO qty 9999999) bypassed L1–L4. L2/L4 use the same complete,
    selector-scoped snapshot as the place path; unavailable local P&L fails closed.

    Args:
        legs: Typed :class:`~flinttrade_core.models.Order` legs (already coerced
            by :func:`_body_to_order`).
        adapter_id: Target broker adapter id (scopes the L2 exposure read).
        account_id: Target broker account id within the adapter.

    Returns:
        ``None`` when every leg passes; otherwise a ``(flask.Response,
        http_status)`` 403 carrying the first blocking layer's reason — ready to
        be returned from the route handler before any gate is minted.
    """
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are an admission refusal
        logger.error("Conditional-trigger safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response(), []
    if lease is None:
        with safety.order_admission(f"{adapter_id}:{account_id}") as active_lease:
            return _check_legs_through_safety(
                legs,
                adapter_id,
                account_id=account_id,
                lease=active_lease,
            )
    try:
        portfolio_state = _gather_safety_state(
            adapter_id,
            account_id=account_id,
            orders=legs,
            reservations=lease.reservations,
            include_order_margin=True,
        )
        lease.reconcile(getattr(portfolio_state, "reconciled_reservation_ids", ()))
    except Exception as exc:  # noqa: BLE001 - fail closed without leaking broker details
        logger.error(
            "Conditional-trigger safety state unavailable | adapter=%s: %s",
            adapter_id,
            type(exc).__name__,
        )
        return _safety_state_unavailable_response(), []
    exposure_positions: list[list[Any]] = []
    for index, leg in enumerate(legs):
        admission = portfolio_state.admission_for(index)
        exposure_positions.append(admission.positions)
        results = safety.check_order(
            leg,
            selector=f"{adapter_id}:{account_id}",
            positions=admission.positions,
            used_margin=admission.used_margin,
            total_balance=portfolio_state.total_balance,
            daily_pnl=portfolio_state.daily_pnl,
            starting_capital=portfolio_state.starting_capital,
            ltp=portfolio_state.ltp_for(leg),
            net_delta=admission.net_delta,
            net_vega=admission.net_vega,
            expiry_calendar=_expiry_context(leg),
            market_calendar=_market_calendar(),
        )
        blocked = next((r for r in results if not r.passed), None)
        if blocked is not None:
            logger.warning(
                "Conditional-trigger leg blocked by safety layer %s | symbol=%s: %s",
                blocked.layer,
                getattr(leg, "symbol", "?"),
                blocked.reason,
            )
            return (
                jsonify(
                    {
                        "status": "error",
                        "message": f"Order blocked by safety system [{blocked.layer}]: {blocked.reason}",
                    }
                ),
                403,
            ), []
    return None, exposure_positions


# --- Forever (GTT) orders — native Dhan/Upstox; gated router path ----------


@orders_bp.route("/forever", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def forever_place() -> tuple[Any, int]:
    """Refuse a forever (GTT) place.

    A body that does not match the GTT contract is HTTP 400. A valid body
    returns HTTP 501 and does not reach a broker. ``POST /api/v1/orders/place``
    with ``variety="gtt"`` is refused with ``gtt_unsupported`` before Laya,
    SafetySystem, and any broker call.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    adapter_id, account_id = _gated_target(body)
    contract_error = _forever_contract_error(body, adapter_id)
    if contract_error is not None:
        return jsonify({"status": "error", "message": contract_error}), 400
    from pydantic import ValidationError  # noqa: PLC0415

    try:
        _body_to_order(body, variety="gtt")
    except (ValueError, ValidationError):
        return jsonify({"status": "error", "message": "Order validation failed"}), 400
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


@orders_bp.route("/forever/<order_id>", methods=["PUT"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def forever_modify(order_id: str) -> tuple[Any, int]:
    """Modify a resting forever (GTT) order — gated ``modify_forever`` verb.

    Request JSON: ``changes`` (non-empty object, e.g. ``{"price": "2900"}``),
    optional ``broker`` / ``account_id``. A modify can increase risk, so it is
    blocked while the L5 kill switch is latched.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    changes = _changes_from_body(body)
    if changes is None:
        return jsonify({"status": "error", "message": "Modify requires a non-empty 'changes' object"}), 400
    adapter_id, account_id = _gated_target(body)
    contract_error = _forever_contract_error(changes, adapter_id, modifying=True)
    if contract_error is not None:
        return jsonify({"status": "error", "message": contract_error}), 400
    if not adapter_id or not account_id:
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("Forever modify safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()
    with safety.order_admission(f"{adapter_id}:{account_id}") as lease:
        admission_block, exposure_order, positions = _admit_modify_intent(
            order_id,
            changes,
            adapter_id,
            account_id=account_id,
            family="forever",
            lease=lease,
        )
        if admission_block is not None:
            return admission_block
        return _gated_verb_write(
            "modify_forever",
            {"order_id": order_id, "changes": changes},
            payload,
            adapter_id=adapter_id,
            account_id=account_id,
            audit_event="FOREVER_MODIFIED",
            fail_message="Forever order modify failed",
            ref=order_id,
            kill_switch_gated=True,
            admission_lease=lease,
            exposure_orders=([exposure_order] if exposure_order is not None else []),
            exposure_positions=([positions] if exposure_order is not None else []),
            reservation_id_factory=lambda _result, _index: order_id,
        )


@orders_bp.route("/forever/<order_id>", methods=["DELETE"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def forever_cancel(order_id: str) -> tuple[Any, int]:
    """Cancel a resting forever (GTT) order — gated ``cancel_forever`` verb.

    Target via ``?broker=`` / ``?account_id=`` query parameters (a JSON body
    with the same fields also works). L5 blocks ordinary cancellation because
    the resting order may be a protective exit; retry the emergency sweep.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    params = {**request.args.to_dict(), **json_object_body()}
    adapter_id, account_id = _gated_target(params)
    return _gated_verb_write(
        "cancel_forever",
        {"order_id": order_id},
        payload,
        adapter_id=adapter_id,
        account_id=account_id,
        audit_event="FOREVER_CANCELLED",
        fail_message="Forever order cancel failed",
        ref=order_id,
    )


@orders_bp.route("/forever", methods=["GET"])
def forever_list() -> tuple[Any, int]:
    """Authenticate a GTT listing request, then refuse the frozen native HTTP read."""
    payload, err = _require_live_payload(require_unlock=False)
    if err is not None:
        return err
    adapter_id, account_id = _gated_target(request.args)
    return _gated_broker_read("forever_orders", payload, adapter_id=adapter_id, account_id=account_id)


# --- Super orders (Dhan bracket/cover legs) --------------------------------


@orders_bp.route("/super", methods=["GET"])
def super_order_list() -> tuple[Any, int]:
    """List super orders with leg details — adapter ``super_orders`` read."""
    payload, err = _require_live_payload(require_unlock=False)
    if err is not None:
        return err
    adapter_id, account_id = _gated_target(request.args)
    return _gated_broker_read("super_orders", payload, adapter_id=adapter_id, account_id=account_id)


@orders_bp.route("/super/<order_id>", methods=["PUT"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def super_order_modify(order_id: str) -> tuple[Any, int]:
    """Modify one leg of a pending super order — gated ``modify_super_order`` verb.

    Request JSON: ``changes`` (non-empty object; ``changes.leg_name`` selects
    ENTRY_LEG / TARGET_LEG / STOP_LOSS_LEG), optional ``broker`` /
    ``account_id``. Kill-switch gated (a leg modify can widen risk).
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    changes = _changes_from_body(body)
    if changes is None:
        return jsonify({"status": "error", "message": "Modify requires a non-empty 'changes' object"}), 400
    adapter_id, account_id = _gated_target(body)
    if not adapter_id or not account_id:
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    if adapter_id == "dhan":
        from flinttrade_gateway.brokers import dhan_mapping  # noqa: PLC0415

        try:
            # Keep the mapper's reviewed snake/camel price/trailing aliases.
            # Other active/malformed intent must not disappear in kwargs selection.
            supported = {"target_price", "targetPrice", "stop_loss_price", "stopLossPrice", "trailing_jump", "trailingJump"}
            _raw_order_intent({name: value for name, value in changes.items() if name not in supported},
                              adapter_id="dhan", modifying=True)
            if changes.get("market_protection") is True or {
                "market_protection_by_index", "market_protection_by_strategy", "rules", "marketProtection", "mp",
            }.intersection(changes):
                raise ValueError("Super protection intent has no reviewed representation")
            dhan_mapping.to_modify_super_order_kwargs(order_id, changes)
        except ValueError:
            return jsonify({
                "status": "error", "message": "Super order modify validation failed",
                "dispatch_outcome": "refused_before_dispatch", "retry_safe": False,
            }), 400
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("Super-order modify safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()
    with safety.order_admission(f"{adapter_id}:{account_id}") as lease:
        admission_block, exposure_order, positions = _admit_modify_intent(
            order_id,
            changes,
            adapter_id,
            account_id=account_id,
            family="super",
            lease=lease,
        )
        if admission_block is not None:
            return admission_block
        return _gated_verb_write(
            "modify_super_order",
            {"order_id": order_id, "changes": changes},
            payload,
            adapter_id=adapter_id,
            account_id=account_id,
            audit_event="SUPER_ORDER_MODIFIED",
            fail_message="Super order modify failed",
            ref=order_id,
            kill_switch_gated=True,
            admission_lease=lease,
            exposure_orders=([exposure_order] if exposure_order is not None else []),
            exposure_positions=([positions] if exposure_order is not None else []),
            reservation_id_factory=lambda _result, _index: order_id,
        )


@orders_bp.route("/super/<order_id>", methods=["DELETE"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def super_order_cancel(order_id: str) -> tuple[Any, int]:
    """Cancel a super order or one leg — gated ``cancel_super_order`` verb.

    Optional ``?leg=`` selects ENTRY_LEG (default; cancels every leg),
    TARGET_LEG, or STOP_LOSS_LEG. The leg travels inside the signed payload.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    params = {**request.args.to_dict(), **json_object_body()}
    fields: dict[str, Any] = {"order_id": order_id}
    leg = params.get("leg")
    if leg is not None:
        leg = str(leg).strip().upper()
        if leg not in _SUPER_ORDER_LEGS:
            return jsonify(
                {
                    "status": "error",
                    "message": f"'leg' must be one of {sorted(_SUPER_ORDER_LEGS)}, got {leg!r}",
                }
            ), 400
        fields["leg"] = leg
    adapter_id, account_id = _gated_target(params)
    return _gated_verb_write(
        "cancel_super_order",
        fields,
        payload,
        adapter_id=adapter_id,
        account_id=account_id,
        audit_event="SUPER_ORDER_CANCELLED",
        fail_message="Super order cancel failed",
        ref=order_id,
    )


# --- Conditional triggers (Dhan v2.5 alerts/orders) -------------------------


@orders_bp.route("/triggers", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def trigger_place() -> tuple[Any, int]:
    """Refuse a conditional-trigger place.

    A bad condition or leg is HTTP 400. A valid trigger does not reach a
    broker from this route. Each leg is posted to ``/api/v1/orders/place``.
    """
    _payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    try:
        _trigger_legs_from_body(body)
    except ValueError:
        return jsonify({"status": "error", "message": "Trigger validation failed"}), 400
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


@orders_bp.route("/triggers", methods=["GET"])
def trigger_list() -> tuple[Any, int]:
    """List conditional triggers — adapter ``conditional_triggers`` read."""
    payload, err = _require_live_payload(require_unlock=False)
    if err is not None:
        return err
    adapter_id, account_id = _gated_target(request.args)
    return _gated_broker_read("conditional_triggers", payload, adapter_id=adapter_id, account_id=account_id)


@orders_bp.route("/triggers/<alert_id>", methods=["PUT"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def trigger_modify(alert_id: str) -> tuple[Any, int]:
    """Modify a conditional trigger — gated ``modify_conditional_trigger`` verb.

    Request JSON: full replacement ``condition`` + ``orders`` (same shape as
    placement), optional ``broker`` / ``account_id``. Kill-switch gated.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    try:
        condition, legs = _trigger_legs_from_body(body)
    except ValueError:
        return jsonify({"status": "error", "message": "Trigger validation failed"}), 400
    adapter_id, account_id = _gated_target(body)
    if not adapter_id or not account_id:
        return jsonify(
            {"status": "error", "message": "Order routing unavailable — choose a native execution account"}
        ), 503
    try:
        safety = _require_live_safety()
    except Exception as exc:  # noqa: BLE001 - readiness failures are admission refusals
        logger.error("Conditional-trigger modify safety runtime unavailable: %s", type(exc).__name__)
        return _safety_runtime_unavailable_response()
    with safety.order_admission(f"{adapter_id}:{account_id}") as lease:
        blocked, exposure_positions = _check_legs_through_safety(
            legs,
            adapter_id,
            account_id=account_id,
            lease=lease,
        )
        if blocked is not None:
            return blocked
        return _gated_verb_write(
            "modify_conditional_trigger",
            {"alert_id": alert_id, "condition": condition, "orders": legs},
            payload,
            adapter_id=adapter_id,
            account_id=account_id,
            audit_event="TRIGGER_MODIFIED",
            fail_message="Conditional trigger modify failed",
            ref=alert_id,
            kill_switch_gated=True,
            admission_lease=lease,
            exposure_orders=legs,
            exposure_positions=exposure_positions,
            reservation_id_factory=lambda _result, index: f"{alert_id}:{index}",
        )


@orders_bp.route("/triggers/<alert_id>", methods=["DELETE"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def trigger_cancel(alert_id: str) -> tuple[Any, int]:
    """Cancel a conditional trigger — gated ``cancel_conditional_trigger`` verb."""
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    params = {**request.args.to_dict(), **json_object_body()}
    adapter_id, account_id = _gated_target(params)
    return _gated_verb_write(
        "cancel_conditional_trigger",
        {"alert_id": alert_id},
        payload,
        adapter_id=adapter_id,
        account_id=account_id,
        audit_event="TRIGGER_CANCELLED",
        fail_message="Conditional trigger cancel failed",
        ref=alert_id,
    )


# --- Batch + smart-order verbs ----------------------------------------------


@orders_bp.route("/multi", methods=["POST"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def multi_order_place() -> tuple[Any, int]:
    """Refuse a batch place. Each leg is posted to ``/api/v1/orders/place``.

    Request JSON: ``orders`` (non-empty list of order objects). A leg that
    does not match the order model is HTTP 400. A valid batch does not
    reach a broker from this route.
    """
    from pydantic import ValidationError  # noqa: PLC0415

    _payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    raw_orders = body.get("orders")
    if not isinstance(raw_orders, list) or not raw_orders:
        return jsonify({"status": "error", "message": "'orders' must be a non-empty list of order objects"}), 400
    for leg in raw_orders:
        if not isinstance(leg, dict):
            return jsonify({"status": "error", "message": "Order validation failed"}), 400
        try:
            _body_to_order(leg)
        except (ValueError, ValidationError):
            return jsonify({"status": "error", "message": "Order validation failed"}), 400
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


@orders_bp.route("/smart/<order_id>", methods=["DELETE"])
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def smart_order_cancel(order_id: str) -> tuple[Any, int]:
    """Cancel one smart resource through broker-specific signed addressing.

    Groww requires explicit CASH/FNO and GTT/OCO resource context. INDstocks
    retains its optional EQUITY/DERIVATIVE context. L5 still blocks ordinary
    cancellation because the resource may be a protective exit.
    """
    payload, err = _require_live_payload(require_unlock=True)
    if err is not None:
        return err
    body = json_object_body()
    query = request.args.to_dict()
    address_fields = ("broker", "account_id", "segment", "smart_order_type", "order_id", "orderid", "smart_order_id")
    if (
        any(len(request.args.getlist(name)) > 1 for name in address_fields)
        or any(name in body and name in query and body[name] != query[name] for name in address_fields)
    ):
        return jsonify({"status": "error", "message": "Smart cancellation address fields conflict."}), 400
    params = {**query, **body}
    if any(params[name] != order_id for name in ("order_id", "orderid", "smart_order_id") if name in params):
        return jsonify({"status": "error", "message": "Smart cancellation resource identity conflicts."}), 400
    fields: dict[str, Any] = {"order_id": order_id}
    for name in ("segment", "smart_order_type"):
        if name in params:
            fields[name] = params[name]
    adapter_id, account_id = _gated_target(params)
    return _gated_verb_write(
        "cancel_smart_order",
        fields,
        payload,
        adapter_id=adapter_id,
        account_id=account_id,
        audit_event="SMART_ORDER_CANCELLED",
        fail_message="Smart order cancel failed",
        ref=order_id,
    )


# ===========================================================================
# Advanced orders — basket / split / options-strategy
#
# Folded in from the engine ``order_bp`` on 2026-07-09 so one blueprint owns
# ``/api/v1/orders/*``. The executors are read from ``app.config`` and injected
# in ``create_flask_app`` bound to the gated ``build_gated_leg_dispatchers``
# place_leg (SafetySystem L1–L5 → ``gate_order`` one-shot HMAC ``SafetyContext``
# → ``BrokerRouter``), so every leg / chunk traverses the one-shot gate. Both
# executors are optional; the endpoint returns HTTP 503 when its executor is
# absent (fail-closed).
# ===========================================================================


def _require_live_unlocked(view: Callable[..., Any]) -> Callable[..., Any]:
    """Apply the engine live-unlock mode guard, deferring the engine import.

    The guard lives in :mod:`flinttrade_engine.mode_guard`, but this module
    keeps every engine import deferred (see the deferred imports throughout) to
    avoid the core↔engine module-load cycle. The wrapped guard is resolved and
    cached on the first request, never at import time.
    """
    import functools

    cached: list[Callable[..., Any]] = []

    @functools.wraps(view)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        if not cached:
            from flinttrade_engine.mode_guard import require_live_unlocked  # noqa: PLC0415

            cached.append(require_live_unlocked(view))
        return cached[0](*args, **kwargs)

    return wrapper


def _get_basket_executor() -> Any:
    return current_app.config.get("BASKET_EXECUTOR")


def _get_split_executor() -> Any:
    return current_app.config.get("SPLIT_EXECUTOR")


def _basket_required() -> tuple[Any, Any | None]:
    ex = _get_basket_executor()
    if ex is None:
        return None, (
            jsonify({"status": "error", "message": "Basket executor not configured"}),
            503,
        )
    return ex, None


def _split_required() -> tuple[Any, Any | None]:
    ex = _get_split_executor()
    if ex is None:
        return None, (
            jsonify({"status": "error", "message": "Split executor not configured"}),
            503,
        )
    return ex, None


_ADVANCED_STRATEGY_NAMES = {
    "short_straddle",
    "long_strangle",
    "iron_condor",
    "iron_butterfly",
    "bull_call_spread",
    "bear_put_spread",
}


@orders_bp.route("/basket", methods=["POST"])
@_require_live_unlocked
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def place_basket() -> tuple[Any, int]:
    """Refuse a basket place. Each leg is posted to ``/api/v1/orders/place``.

    A missing executor is HTTP 503. A bad leg is HTTP 400. A basket that fails
    the prospective safety check is refused before this route returns. A valid
    basket does not reach a broker from this route.
    """
    executor, err = _basket_required()
    if err:
        return err

    body: dict[str, Any] = json_object_body()
    legs_raw = body.get("legs")
    if not legs_raw or not isinstance(legs_raw, list):
        return jsonify({"status": "error", "message": "'legs' array is required"}), 400

    strategy: str = str(body.get("strategy", "basket"))

    from flinttrade_engine.basket_orders import BasketLeg, _leg_to_order  # noqa: PLC0415
    from flinttrade_engine.bracket_routes import _request_principal  # noqa: PLC0415

    legs: list[Any] = []
    for i, raw in enumerate(legs_raw):
        if not isinstance(raw, dict):
            return jsonify({"status": "error", "message": f"Leg {i} must be an object"}), 400
        try:
            legs.append(
                BasketLeg(
                    symbol=str(raw.get("symbol", "")),
                    exchange=str(raw.get("exchange", "NFO")),
                    action=str(raw.get("action", "BUY")).upper(),
                    quantity=int(raw.get("quantity", 0)),
                    order_type=str(raw.get("order_type", "MARKET")).upper(),
                    price=float(raw["price"]) if "price" in raw else None,
                    trigger_price=float(raw["trigger_price"]) if "trigger_price" in raw else None,
                    product=str(raw.get("product", "MIS")).upper(),
                )
            )
        except (TypeError, ValueError) as exc:
            logger.warning("Basket leg %s parse error: %s", i, exc)
            return jsonify({"status": "error", "message": f"Leg {i} parse error"}), 400

    try:
        principal = _request_principal(body)
    except ValueError:
        return jsonify({"status": "error", "message": "Choose a native execution account"}), 503
    try:
        typed_legs = [_leg_to_order(leg, strategy) for leg in legs]
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Basket validation failed"}), 400
    blocked, _exposure_positions = _check_legs_through_safety(
        typed_legs,
        principal.adapter_id,
        account_id=principal.account_id,
    )
    if blocked is not None:
        return blocked
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


@orders_bp.route("/split", methods=["POST"])
@_require_live_unlocked
@rate_limit("orders", user_rate=_ORDER_ROUTE_USER_RATE, global_rate=100, identity="jwt")
def place_split() -> tuple[Any, int]:
    """Refuse a split place. Each chunk is posted to ``/api/v1/orders/place``.

    A missing executor is HTTP 503. A bad parameter is HTTP 400. A split that
    fails the prospective safety check is refused before this route returns.
    A valid split does not reach a broker from this route.
    """
    executor, err = _split_required()
    if err:
        return err

    body: dict[str, Any] = json_object_body()

    required_fields = ["symbol", "exchange", "action", "total_qty", "chunk_size"]
    for field_name in required_fields:
        if field_name not in body:
            return jsonify({"status": "error", "message": f"'{field_name}' is required"}), 400

    try:
        symbol: str = str(body["symbol"])
        exchange: str = str(body["exchange"])
        action: str = str(body["action"]).upper()
        total_qty: int = int(body["total_qty"])
        chunk_size: int = int(body["chunk_size"])
        _delay_seconds = float(body.get("delay_seconds", 1.0))
        order_type: str = str(body.get("order_type", "MARKET")).upper()
        price: float = float(body.get("price", 0.0))
        trigger_price: float = float(body.get("trigger_price", 0.0))
        product: str = str(body.get("product", "MIS")).upper()
        strategy: str = str(body.get("strategy", "split"))
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Parameter parse error"}), 400

    from flinttrade_engine.bracket_routes import _request_principal  # noqa: PLC0415
    from flinttrade_engine.split_orders import (  # noqa: PLC0415
        SplitValidationError,
        _build_chunk_order,
        _validate_split_params,
    )

    try:
        _validate_split_params(
            symbol,
            exchange,
            total_qty,
            chunk_size,
            action,
            order_type,
            price,
            trigger_price,
        )
    except SplitValidationError:
        return jsonify({"status": "error", "message": "Split validation failed"}), 400

    chunk_quantities = [chunk_size] * (total_qty // chunk_size)
    if remainder := total_qty % chunk_size:
        chunk_quantities.append(remainder)
    typed_chunks = [
        _build_chunk_order(
            symbol=symbol,
            exchange=exchange,
            action=action,
            quantity=quantity,
            order_type=order_type,
            price=price,
            trigger_price=trigger_price,
            product=product,
            strategy=strategy,
        )
        for quantity in chunk_quantities
    ]
    try:
        principal = _request_principal(body)
    except ValueError:
        return jsonify({"status": "error", "message": "Choose a native execution account"}), 503
    blocked, _exposure_positions = _check_legs_through_safety(
        typed_chunks,
        principal.adapter_id,
        account_id=principal.account_id,
    )
    if blocked is not None:
        return blocked
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


@orders_bp.route("/options-strategy", methods=["POST"])
@_require_live_unlocked
@rate_limit("smart_orders", user_rate=2, global_rate=20, identity="jwt")
def place_options_strategy() -> tuple[Any, int]:
    """Refuse a named options-strategy place.

    Supported ``strategy_name`` values are still validated. A valid strategy
    does not reach a broker from this route. Each leg is posted to
    ``/api/v1/orders/place``.
    """
    executor, err = _basket_required()
    if err:
        return err

    body: dict[str, Any] = json_object_body()

    strategy_name: str = str(body.get("strategy_name", "")).lower()
    if strategy_name not in _ADVANCED_STRATEGY_NAMES:
        return jsonify(
            {
                "status": "error",
                "message": (
                    f"Unknown strategy_name '{strategy_name}'. Must be one of: {sorted(_ADVANCED_STRATEGY_NAMES)}"
                ),
            }
        ), 400

    underlying: str = str(body.get("underlying", ""))
    expiry: str = str(body.get("expiry", ""))
    if not underlying:
        return jsonify({"status": "error", "message": "'underlying' is required"}), 400
    if not expiry:
        return jsonify({"status": "error", "message": "'expiry' is required"}), 400

    try:
        lots: int = int(body.get("lots", 1))
        requested_lot_size = body.get("lot_size")
        requested_lot = None if requested_lot_size is None else int(requested_lot_size)
        exchange: str = str(body.get("exchange", "NFO"))
        product: str = str(body.get("product", "NRML"))
        basket_strategy: str = str(body.get("strategy", strategy_name))
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Parameter parse error"}), 400

    from flinttrade_engine.basket_orders import _leg_to_order  # noqa: PLC0415
    from flinttrade_engine.bracket_routes import _request_principal  # noqa: PLC0415
    from flinttrade_engine.options_multi_order import OptionsStrategyBuilder  # noqa: PLC0415

    lot_size = lot_size_from_master(underlying)
    if lot_size is None:
        return jsonify(
            {
                "status": "error",
                "code": "lot_size_unknown",
                "message": missing_lot_refusal(underlying),
            }
        ), 422
    if requested_lot is not None and requested_lot != lot_size:
        return jsonify(
            {
                "status": "error",
                "code": "lot_size_mismatch",
                "message": f"Lot size {requested_lot} doesn't match {underlying.strip().upper()}. Use {lot_size}.",
            }
        ), 422

    try:
        legs = _build_strategy_legs(
            builder=OptionsStrategyBuilder,
            strategy_name=strategy_name,
            underlying=underlying,
            expiry=expiry,
            body=body,
            lots=lots,
            lot_size=lot_size,
            exchange=exchange,
            product=product,
        )
    except (KeyError, ValueError, TypeError):
        return jsonify({"status": "error", "message": "Strategy build error"}), 400

    try:
        principal = _request_principal(body)
    except ValueError:
        return jsonify({"status": "error", "message": "Choose a native execution account"}), 503
    try:
        typed_legs = [_leg_to_order(leg, basket_strategy) for leg in legs]
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Strategy validation failed"}), 400
    blocked, _exposure_positions = _check_legs_through_safety(
        typed_legs,
        principal.adapter_id,
        account_id=principal.account_id,
    )
    if blocked is not None:
        return blocked
    return jsonify({"status": "error", "message": _PLACE_ROUTE_REQUIRED}), 501


def _build_strategy_legs(
    builder: type,
    strategy_name: str,
    underlying: str,
    expiry: str,
    body: dict[str, Any],
    lots: int,
    lot_size: int,
    exchange: str,
    product: str,
) -> list:
    """Dispatch to the correct :class:`OptionsStrategyBuilder` factory method.

    Raises:
        KeyError: When a required strategy-specific parameter is missing.
        ValueError: When parameter values are invalid.
    """
    kwargs = {
        "underlying": underlying,
        "expiry": expiry,
        "lots": lots,
        "lot_size": lot_size,
        "exchange": exchange,
        "product": product,
    }

    if strategy_name == "short_straddle":
        return builder.short_straddle(strike=float(body["strike"]), **kwargs)

    if strategy_name == "long_strangle":
        return builder.long_strangle(
            call_strike=float(body["call_strike"]),
            put_strike=float(body["put_strike"]),
            **kwargs,
        )

    if strategy_name == "iron_condor":
        return builder.iron_condor(
            put_short=float(body["put_short"]),
            put_long=float(body["put_long"]),
            call_short=float(body["call_short"]),
            call_long=float(body["call_long"]),
            **kwargs,
        )

    if strategy_name == "iron_butterfly":
        return builder.iron_butterfly(
            atm=float(body["atm"]),
            wing=float(body["wing"]),
            **kwargs,
        )

    if strategy_name == "bull_call_spread":
        return builder.bull_call_spread(
            long_strike=float(body["long_strike"]),
            short_strike=float(body["short_strike"]),
            **kwargs,
        )

    if strategy_name == "bear_put_spread":
        return builder.bear_put_spread(
            long_strike=float(body["long_strike"]),
            short_strike=float(body["short_strike"]),
            **kwargs,
        )

    raise ValueError(f"Unhandled strategy_name: {strategy_name}")  # pragma: no cover
