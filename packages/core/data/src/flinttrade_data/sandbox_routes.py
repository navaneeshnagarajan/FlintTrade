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
"""

from __future__ import annotations

import logging
import math
from dataclasses import asdict
from typing import Any

from flask import Blueprint, Response, current_app, jsonify, request

from flinttrade_core.order_input import json_object_body, normalise_order_type_fields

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
