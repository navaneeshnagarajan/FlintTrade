"""Sandbox Flask Blueprint — paper trading API endpoints.

All endpoints are mounted under ``/v1/sandbox``.  The
:class:`~flinttrade_data.sandbox_engine.SandboxEngine` instance is
retrieved from ``app.config["DATA_SANDBOX_ENGINE"]``.

Endpoint summary::

    GET  /v1/sandbox/capital          — current virtual capital
    GET  /v1/sandbox/funds            — legacy-compatible funds summary
    GET  /v1/sandbox/config           — leverage and square-off policy
    POST /v1/sandbox/config           — update sandbox policy
    POST /v1/sandbox/capital/adjust   — add or remove capital {amount}
    GET  /v1/sandbox/positions        — open positions
    POST /v1/sandbox/positions/settle-expired — settle options past expiry {settlement_prices}
    GET  /v1/sandbox/orders           — today's orders
    GET  /v1/sandbox/trades           — executed trades
    GET  /v1/sandbox/pnl              — aggregate P&L
    GET  /v1/sandbox/pnl/history      — daily P&L history
    POST /v1/sandbox/reset            — clear all data (returns backup)
    GET  /v1/sandbox/export           — export as JSON string
    POST /v1/sandbox/import           — import from JSON
    GET  /v1/sandbox/exits            — active exits (?all=1 adds past ones)
    POST /v1/sandbox/exits            — set or edit a leg or position exit
    POST /v1/sandbox/exits/marks      — live prices from the open terminal
    DELETE /v1/sandbox/exits/<id>     — remove an active exit
"""

from __future__ import annotations

import logging
import math
from dataclasses import asdict
from typing import Any

from flask import Blueprint, Response, current_app, jsonify, request

from flinttrade_core.order_input import json_object_body, normalise_order_type_fields

from .practice_exits import ExitRuleError, refusal_sentence

logger = logging.getLogger("flinttrade.data.sandbox_routes")

data_sandbox_bp = Blueprint(
    "data_sandbox",
    __name__,
    url_prefix="/v1/sandbox",
)

_CONFIG_KEY = "DATA_SANDBOX_ENGINE"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _get_engine():
    """Retrieve the SandboxEngine from the Flask app config.

    Returns:
        The SandboxEngine instance or None if not configured.
    """
    return current_app.config.get(_CONFIG_KEY)


def _engine_required() -> tuple[Any, Response | None]:
    """Return ``(engine, None)`` or ``(None, error_response)``."""
    engine = _get_engine()
    if engine is None:
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": (
                        "Data sandbox engine not configured. "
                        f"Set app.config['{_CONFIG_KEY}'] to a SandboxEngine instance."
                    ),
                }
            ),
            503,
        )
    return engine, None


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/config", methods=["GET"])
def get_config() -> Response:
    """Return the persisted Practice account configuration."""
    engine, err = _engine_required()
    if err:
        return err
    return jsonify({"status": "success", "data": {"config": asdict(engine.config)}})


@data_sandbox_bp.route("/config", methods=["POST"])
def update_config() -> Response:
    """Validate and persist selected Practice configuration fields."""
    engine, err = _engine_required()
    if err:
        return err
    body: dict[str, Any] = request.get_json(silent=True) or {}
    try:
        updated = engine.update_config(**body)
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Invalid request"}), 400
    return jsonify({"status": "success", "data": {"config": asdict(updated)}})


# ---------------------------------------------------------------------------
# Capital
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/capital", methods=["GET"])
def get_capital() -> Response:
    """Return current virtual capital.

    Returns:
        JSON ``{status, capital: {initial, current, available, used_margin}}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": {"capital": engine.get_capital()}})


@data_sandbox_bp.route("/funds", methods=["GET"])
def get_funds() -> Response:
    """Return the canonical account in the retired engine's funds shape."""
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": {"funds": engine.get_funds()}})


@data_sandbox_bp.route("/status", methods=["GET"])
def get_status() -> Response:
    """Combined sandbox status for the terminal's virtual-capital panel.

    The terminal SandboxControls panel reads a flat status shape (capital as a
    single current-balance number) rather than the nested ``/capital`` payload.
    Provide it in one round-trip so the panel does not 404 on a missing route.

    Returns:
        JSON ``{status, data: {capital, initial_capital, pnl, trades_count}}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    try:
        capital = engine.get_capital()
        pnl = engine.get_pnl()
        trades = engine.get_trades()
        data = {
            "capital": capital["current"],
            "initial_capital": capital["initial"],
            "pnl": pnl["net"],
            "gross_pnl": pnl["gross"],
            "charges": pnl["charges"],
        }
        if not isinstance(trades, list) or any(
            type(value) not in (int, float) or not math.isfinite(value) for value in data.values()
        ):
            raise ValueError("Incomplete Sandbox status")
        data["trades_count"] = len(trades)
    except Exception:
        logger.warning("Sandbox status unavailable")
        return jsonify({"status": "error", "message": "Practice status unavailable; no balance was inferred."}), 503

    return jsonify(
        {
            "status": "success",
            "data": data,
        }
    )


@data_sandbox_bp.route("/capital/adjust", methods=["POST"])
def adjust_capital() -> Response:
    """Add or remove virtual capital.

    Request body::

        {"amount": 50000}   # positive = add, negative = remove

    Returns:
        JSON ``{status, capital}`` with updated capital state.
    """
    engine, err = _engine_required()
    if err:
        return err

    body: dict[str, Any] = request.get_json(silent=True) or {}
    amount = body.get("amount")

    if amount is None:
        return jsonify({"status": "error", "message": "'amount' is required"}), 400

    try:
        amount = float(amount)
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "'amount' must be a number"}), 400

    try:
        updated = engine.adjust_capital(amount)
    except ValueError:
        return jsonify({"status": "error", "message": "Invalid request"}), 400

    return jsonify({"status": "success", "data": {"capital": updated}})


# ---------------------------------------------------------------------------
# Orders — cancel and modify only. Placement goes through /api/v1/orders/place.
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/order/<order_id>", methods=["DELETE"])
def cancel_order(order_id: str) -> Response:
    """Cancel one pending Practice order."""
    engine, err = _engine_required()
    if err:
        return err
    json_object_body()
    result = engine.cancel_order(order_id)
    accepted = result["status"] == "CANCELLED"
    return jsonify(
        {
            "status": "success" if accepted else "error",
            "data": {"order": result},
        }
    ), (200 if accepted else 400)


@data_sandbox_bp.route("/order/<order_id>", methods=["PATCH"])
def modify_order(order_id: str) -> Response:
    """Modify selected fields on one pending Practice order."""
    engine, err = _engine_required()
    if err:
        return err
    body = json_object_body()
    changes: dict[str, Any] = {}
    try:
        body = normalise_order_type_fields(body)
        if "quantity" in body:
            if body["quantity"] is None:
                raise ValueError("quantity cannot be null")
            changes["quantity"] = body["quantity"]
        if "price" in body:
            changes["price"] = float(body["price"])
        if "trigger_price" in body:
            changes["trigger_price"] = float(body["trigger_price"])
        if "order_type" in body or "pricetype" in body:
            changes["order_type"] = body.get("order_type", body.get("pricetype"))
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Invalid request"}), 400
    result = engine.modify_order(order_id, **changes)
    accepted = result["status"] == "PENDING"
    return jsonify(
        {
            "status": "success" if accepted else "error",
            "data": {"order": result},
        }
    ), (200 if accepted else 400)


@data_sandbox_bp.route("/orders/cancel-all", methods=["POST"])
def cancel_all_orders() -> Response:
    """Cancel every pending Practice order."""
    engine, err = _engine_required()
    if err:
        return err
    json_object_body()
    return jsonify(
        {
            "status": "success",
            "data": {"result": engine.cancel_pending_orders()},
        }
    )


# ---------------------------------------------------------------------------
# Positions
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/positions", methods=["GET"])
def get_positions() -> Response:
    """Return open sandbox positions.

    Returns:
        JSON ``{status, positions: [...]}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": {"positions": engine.get_positions()}})


@data_sandbox_bp.route("/positions/settle-expired", methods=["POST"])
def settle_expired_positions() -> Response:
    """Settle Practice options whose expiry day has passed.

    Request body::

        {"settlement_prices": {"NIFTY": 24510.5}}

    Each key is an underlying and each value its settlement price. Options
    whose underlying is not given stay open and are listed in ``needs_price``.

    Returns:
        JSON ``{status, data: {settled: [...], needs_price: [...]}}``.
    """
    engine, err = _engine_required()
    if err:
        return err
    body = json_object_body()
    prices = body.get("settlement_prices", {})
    if not isinstance(prices, dict):
        return jsonify({"status": "error", "message": "'settlement_prices' must be an object"}), 400
    try:
        result = engine.settle_expired_options(prices)
    except ValueError:
        return jsonify({"status": "error", "message": "Each settlement price must be a positive number"}), 400
    return jsonify({"status": "success", "data": result})


# ---------------------------------------------------------------------------
# Orders (today)
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/orders", methods=["GET"])
def get_orders() -> Response:
    """Return today's sandbox orders.

    Returns:
        JSON ``{status, orders: [...]}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": {"orders": engine.get_orders()}})


@data_sandbox_bp.route("/trades", methods=["GET"])
def get_trades() -> Response:
    """Return executed Practice fills."""
    engine, err = _engine_required()
    if err:
        return err
    return jsonify({"status": "success", "data": {"trades": engine.get_trades()}})


# ---------------------------------------------------------------------------
# P&L
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/pnl", methods=["GET"])
def get_pnl() -> Response:
    """Return aggregate P&L.

    Returns:
        JSON ``{status, pnl: {realised, unrealised, total}}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": {"pnl": engine.get_pnl()}})


@data_sandbox_bp.route("/pnl/history", methods=["GET"])
def get_pnl_history() -> Response:
    """Return durable daily Practice P&L records."""
    engine, err = _engine_required()
    if err:
        return err
    return jsonify(
        {
            "status": "success",
            "data": {"pnl_history": engine.get_pnl_history()},
        }
    )


# ---------------------------------------------------------------------------
# Reset
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/reset", methods=["POST"])
def reset_sandbox() -> Response:
    """Reset all sandbox data and return a backup.

    Returns:
        JSON ``{status, message, backup: {capital, positions, orders}}``.
    """
    engine, err = _engine_required()
    if err:
        return err

    backup = engine.reset()
    return jsonify(
        {
            "status": "success",
            "data": {
                "message": "Practice reset — all Practice trades cleared",
                "backup": backup,
            },
        }
    )


# ---------------------------------------------------------------------------
# Export / Import
# ---------------------------------------------------------------------------


@data_sandbox_bp.route("/export", methods=["GET"])
def export_data() -> Response:
    """Export all sandbox data as a JSON string.

    Returns:
        JSON ``{status, data: "<json string>"}`` where ``data`` is the
        exportable payload that can be POSTed to ``/import``.
    """
    engine, err = _engine_required()
    if err:
        return err

    return jsonify({"status": "success", "data": engine.export_data()})


_PRACTICE_RESTORE_ONLY = "Restore is available in Practice Mode only."
_RESTORE_SCHEMA_REFUSED = "The backup does not match the Practice schema."


def _request_is_practice_session() -> bool:
    """Return whether this request carries a current Practice session JWT.

    An API key has no mode and is not a Practice session.
    """
    import jwt

    from flinttrade_core.auth_routes import decode_token  # noqa: PLC0415

    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix("Bearer ").strip() if auth_header.startswith("Bearer ") else ""
    if not token:
        token = request.headers.get("X-FlintTrade-Token", "").strip()
    if not token:
        return False
    try:
        payload = decode_token(token)
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return False
    return payload.get("type") == "session" and payload.get("mode") == "practice"


@data_sandbox_bp.route("/import", methods=["POST"])
def import_data() -> Response:
    """Restore a Practice backup as stored records.

    Request body::

        {"data": "<json string from /export>"}

    Requires a Practice session. Restored fills are marked and written
    straight into the Practice ledger. They are not sent to a broker and
    do not re-enter the order path.

    Returns:
        JSON ``{status, stats: {capital_imported, positions_imported, orders_imported}}``.
    """
    if not _request_is_practice_session():
        return jsonify({"status": "error", "message": _PRACTICE_RESTORE_ONLY}), 403

    engine, err = _engine_required()
    if err:
        return err

    body: dict[str, Any] = request.get_json(silent=True) or {}
    json_str = body.get("data", "")

    if not isinstance(json_str, str) or not json_str:
        return jsonify({"status": "error", "message": "'data' field is required"}), 400

    try:
        stats = engine.import_data(json_str)
    except ValueError:
        return jsonify({"status": "error", "message": _RESTORE_SCHEMA_REFUSED}), 400

    return jsonify({"status": "success", "data": {"stats": stats}})


# ---------------------------------------------------------------------------
# Server-side exits
# ---------------------------------------------------------------------------

def _subscribe_exit_instruments(engine: Any) -> None:
    """Subscribe exit instruments to server ticks when tick capture runs.

    Without tick capture the open terminal reports prices to
    ``POST /v1/sandbox/exits/marks`` instead.
    """
    recorder = current_app.config.get("TICK_RECORDER")
    if recorder is None:
        return
    try:
        instruments = engine.exit_instruments()
        if instruments:
            recorder.add_symbols(instruments, mode="ltp")
            request_reconnect = getattr(recorder, "request_reconnect", None)
            if callable(request_reconnect):
                request_reconnect()
    except Exception as exc:  # noqa: BLE001 - terminal marks still reach the exit
        logger.warning("Practice exit subscription failed (%s)", type(exc).__name__)


@data_sandbox_bp.route("/exits", methods=["GET"])
def list_exits() -> Response:
    """Return active exits, or every exit with ``?all=1``."""
    engine, err = _engine_required()
    if err:
        return err
    include_inactive = str(request.args.get("all", "")).strip().lower() in {"1", "true", "yes"}
    return jsonify({"status": "success", "data": {"exits": engine.get_exits(include_inactive=include_inactive)}})


@data_sandbox_bp.route("/exits", methods=["POST"])
def set_exit() -> Response:
    """Set or edit a server-side stop loss, target or trailing stop.

    Request body for one position::

        {"scope": "leg", "symbol": "INFY", "exchange": "NSE", "product": "MIS",
         "stop": 95, "target": 120, "trail": 5, "ltp": 100.5}

    For several positions closed together on combined open P&L (rupees)::

        {"scope": "position", "legs": [{"symbol": ..., "exchange": ..., "product": ...}],
         "stop": 2000, "target": 5000, "trail": 1000, "marks": {"NSE:INFY": 100.5}}
    """
    engine, err = _engine_required()
    if err:
        return err
    body = json_object_body()
    scope = str(body.get("scope") or "leg").strip().lower()
    try:
        if scope == "leg":
            result = engine.set_leg_exit(
                str(body.get("symbol") or ""),
                str(body.get("exchange") or ""),
                str(body.get("product") or "MIS"),
                stop=body.get("stop"),
                target=body.get("target"),
                trail=body.get("trail"),
                mark=_optional_number(body.get("ltp")),
            )
        elif scope == "position":
            marks = body.get("marks")
            result = engine.set_position_exit(
                body.get("legs") if isinstance(body.get("legs"), list) else [],
                stop=body.get("stop"),
                target=body.get("target"),
                trail=body.get("trail"),
                marks={str(k): v for k, v in marks.items()} if isinstance(marks, dict) else None,
            )
        else:
            raise ExitRuleError("bad_scope")
    except ExitRuleError as exc:
        logger.info("Practice exit refused: %s", exc)
        return jsonify({"status": "error", "code": "exit_refused", "message": refusal_sentence(exc)}), 400
    _subscribe_exit_instruments(engine)
    return jsonify({"status": "success", "data": {"exit": result}})


@data_sandbox_bp.route("/exits/marks", methods=["POST"])
def exit_marks() -> Response:
    """Check active exits against live prices from the open terminal.

    Request body: ``{"marks": {"NSE:INFY": 100.5}}``. Prices for instruments
    no active exit watches are ignored.
    """
    engine, err = _engine_required()
    if err:
        return err
    body = json_object_body()
    marks = body.get("marks")
    if not isinstance(marks, dict):
        return jsonify({"status": "error", "message": "marks must be an object of prices"}), 400
    placed = engine.apply_exit_marks({str(key): value for key, value in marks.items()})
    return jsonify({"status": "success", "data": {"exit_order_ids": placed}})


@data_sandbox_bp.route("/exits/<exit_id>", methods=["DELETE"])
def remove_exit(exit_id: str) -> Response:
    """Remove one active exit."""
    engine, err = _engine_required()
    if err:
        return err
    json_object_body()
    try:
        result = engine.cancel_exit(exit_id)
    except ExitRuleError as exc:
        logger.info("Practice exit refused: %s", exc)
        return jsonify({"status": "error", "code": "exit_refused", "message": refusal_sentence(exc)}), 400
    return jsonify({"status": "success", "data": {"exit": result}})


def _optional_number(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and number > 0 else None
