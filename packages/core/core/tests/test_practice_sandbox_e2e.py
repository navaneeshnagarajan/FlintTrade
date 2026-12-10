"""— Practice SandboxEngine E2E + no live leak.

Acceptance lock (2026-09-20):

- Practice JWT places and records fills on the real ``SandboxEngine``
- Desk/AI read those fills from the same sandbox book
- Practice never wakes live broker / native broker / ``BrokerRouter`` handles
- A forged Live header or the routed live path cannot leak a live order

This is the product tip for tracking PR #255. Live native placement stays
frozen. Kotak Neo has no Practice sandbox and is not implemented here.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from flask import Flask

from flinttrade_core.auth_routes import _create_token
from flinttrade_engine.laya import DecisionStatus, process_laya
from flinttrade_core.order_routes import orders_bp
from flinttrade_core.rate_limiter import RateLimiter
from flinttrade_data.sandbox_engine import SandboxEngine
from flinttrade_data.sandbox_routes import data_sandbox_bp

_PRACTICE_BODY = {
    "symbol": "NIFTY",
    "exchange": "NSE",
    "action": "BUY",
    "quantity": 1,
    "price": 100.0,
    "price_basis": "ltp",
    "product": "MIS",
    "order_type": "MARKET",
}


class _LivePathSentinel:
    """Fail-fast stand-in for live broker / native broker handles."""

    def __init__(self) -> None:
        self.accesses: list[str] = []

    def __getattr__(self, name: str) -> object:
        self.accesses.append(name)
        raise RuntimeError(f"live-path sentinel accessed: {name}")


@pytest.fixture(autouse=True)
def _laya_ready_for_open_place() -> None:
    """Seed Ready so this Practice proof still reaches the sandbox."""
    process_laya().set_status(DecisionStatus.READY)
    yield


def _practice_token() -> str:
    """Mint a Practice JWT against the module scratch-workspace secret."""
    return _create_token("practice-sandbox", mode="practice", live_mode_unlocked=False)


def _practice_headers(**extra: str) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {_practice_token()}",
        "Content-Type": "application/json",
    }
    headers.update(extra)
    return headers


def _practice_app(db_path: Path) -> Flask:
    """Minimal Flask app: real sandbox + order routes + desk read routes."""
    app = Flask(__name__)
    app.config["TESTING"] = True
    app.config["DATA_SANDBOX_ENGINE"] = SandboxEngine(
        db_path=str(db_path),
        initial_capital=100_000.0,
    )
    app.config["RATE_LIMITER"] = RateLimiter(global_rate=100, per_user_rate=10)
    app.config["BROKER_ROUTER"] = _LivePathSentinel()
    app.config["CLIENT"] = _LivePathSentinel()
    app.config["BROKER_CLIENT"] = _LivePathSentinel()
    app.config["TICK_RECORDER"] = None
    app.register_blueprint(orders_bp)
    app.register_blueprint(data_sandbox_bp)
    app.config["REGISTRY"] = _connected_broker_registry()
    return app


@pytest.fixture
def practice_app(tmp_path: Path) -> Flask:
    """Isolated Practice app with its own sandbox database."""
    return _practice_app(tmp_path / "practice-sandbox.sqlite3")


def _assert_live_path_dark(app: Flask) -> None:
    """Practice dispatch must never read live broker handles."""
    assert app.config["BROKER_ROUTER"].accesses == []
    assert app.config["CLIENT"].accesses == []
    assert app.config["BROKER_CLIENT"].accesses == []


@pytest.mark.unit
def test_practice_place_records_sandbox_fill_for_desk_reads(practice_app: Flask) -> None:
    """Practice place → COMPLETE fill → desk sandbox book can read it."""
    client = practice_app.test_client()
    sandbox = practice_app.config["DATA_SANDBOX_ENGINE"]

    resp = client.post(
        "/api/v1/orders/place",
        json=_PRACTICE_BODY,
        headers=_practice_headers(),
    )

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["status"] == "COMPLETE"
    order_id = body["order_id"]
    assert order_id

    orders = sandbox.get_orders()
    assert len(orders) == 1
    assert orders[0]["symbol"] == "NIFTY"
    assert orders[0]["action"] == "BUY"
    assert str(orders[0]["status"]).upper() == "COMPLETE"

    trades = sandbox.get_trades()
    assert len(trades) == 1
    assert trades[0]["symbol"] == "NIFTY"
    assert str(trades[0].get("order_id") or trades[0].get("orderid") or "") == str(order_id)

    positions = sandbox.get_positions()
    assert len(positions) == 1
    assert positions[0]["symbol"] == "NIFTY"
    assert int(positions[0]["net_qty"]) == 1

    desk_orders = client.get("/v1/sandbox/orders")
    assert desk_orders.status_code == 200
    desk_order_rows = desk_orders.get_json()["data"]["orders"]
    assert len(desk_order_rows) == 1
    assert desk_order_rows[0]["order_id"] == order_id

    desk_trades = client.get("/v1/sandbox/trades")
    assert desk_trades.status_code == 200
    assert len(desk_trades.get_json()["data"]["trades"]) == 1

    desk_positions = client.get("/v1/sandbox/positions")
    assert desk_positions.status_code == 200
    assert len(desk_positions.get_json()["data"]["positions"]) == 1

    _assert_live_path_dark(practice_app)


@pytest.mark.unit
def test_practice_path_cannot_submit_live_broker_orders(practice_app: Flask) -> None:
    """A Practice JWT cannot retarget Live or wake the routed live path."""
    client = practice_app.test_client()
    sandbox = practice_app.config["DATA_SANDBOX_ENGINE"]

    forged = client.post(
        "/api/v1/orders/place",
        json=_PRACTICE_BODY,
        headers=_practice_headers(**{"X-FlintTrade-Mode": "live"}),
    )
    assert forged.status_code == 403
    assert "mode" in forged.get_json()["message"].lower()
    assert sandbox.get_orders() == []
    assert sandbox.get_trades() == []

    routed = client.post(
        "/api/v1/orders/dhan/place",
        json=_PRACTICE_BODY,
        headers=_practice_headers(),
    )
    assert routed.status_code in (400, 403)
    assert sandbox.get_orders() == []
    assert sandbox.get_trades() == []

    _assert_live_path_dark(practice_app)


def _exit_ticket(quantity: int) -> dict:
    return {**_PRACTICE_BODY, "action": "SELL", "quantity": quantity, "exit_only": True}


@pytest.mark.unit
def test_practice_exit_ticket_is_cut_to_the_open_position(practice_app: Flask) -> None:
    client = practice_app.test_client()
    sandbox = practice_app.config["DATA_SANDBOX_ENGINE"]
    assert client.post("/api/v1/orders/place", json={**_PRACTICE_BODY, "quantity": 2}, headers=_practice_headers()).status_code == 200

    resp = client.post("/api/v1/orders/place", json=_exit_ticket(5), headers=_practice_headers())

    assert resp.status_code == 200, resp.get_json()
    assert {
        "level": "warn",
        "source": "FlintTrade",
        "rule_id": "exit-quantity-capped",
        "message": "Quantity reduced to 2, the open position.",
    } in resp.get_json()["rule_results"]
    assert [order["quantity"] for order in sandbox.get_orders() if order["action"] == "SELL"] == [2]
    assert sandbox.get_positions() == []
    _assert_live_path_dark(practice_app)


@pytest.mark.unit
def test_practice_exit_ticket_on_a_flat_position_is_not_sent(practice_app: Flask) -> None:
    client = practice_app.test_client()
    sandbox = practice_app.config["DATA_SANDBOX_ENGINE"]

    resp = client.post("/api/v1/orders/place", json=_exit_ticket(1), headers=_practice_headers())

    assert resp.status_code == 400, resp.get_json()
    assert resp.get_json()["message"] == "FlintTrade · Position is closed. Order not sent."
    assert resp.get_json()["rule_results"][0]["rule_id"] == "exit-position-closed"
    assert sandbox.get_orders() == []
    _assert_live_path_dark(practice_app)


def _connected_broker_registry() -> SimpleNamespace:
    return SimpleNamespace(list_exact_states=lambda: (SimpleNamespace(status="connected"),))
