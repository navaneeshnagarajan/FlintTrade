"""Order admission refuses a bad lot multiple or a freeze-quantity breach."""

from __future__ import annotations

import pytest
from flask import Flask

from flinttrade_core import order_routes


@pytest.fixture
def app_context():
    app = Flask(__name__)
    with app.app_context():
        yield


@pytest.mark.unit
def test_admit_place_refuses_before_laya(monkeypatch: pytest.MonkeyPatch, app_context: None) -> None:
    def _laya_must_not_run(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("Laya ran after a freeze refusal")

    monkeypatch.setattr(order_routes, "_laya_place_response", _laya_must_not_run)
    blocked, qualified = order_routes._admit_place(
        {
            "symbol": "NIFTY 24500 CE",
            "exchange": "NFO",
            "action": "BUY",
            "quantity": 3575,
            "lot_size": 65,
            "product": "MIS",
        },
        mode="practice",
        live=False,
        positions=[],
        our_orders=[],
        broker_orders=[],
    )
    assert qualified is False
    assert blocked is not None
    response, status = blocked
    assert status == 400
    body = response.get_json()
    assert body["code"] == "quantity_admission"
    assert body["message"] == "Max 1,755 per order for NIFTY. Place smaller orders."


@pytest.mark.unit
def test_admit_place_accepts_a_quantity_at_the_freeze_limit(app_context: None) -> None:
    assert order_routes._quantity_admission_response(
        {
            "symbol": "BANKNIFTY",
            "exchange": "NFO",
            "quantity": 600,
            "lot_size": 30,
        }
    ) is None


@pytest.mark.unit
def test_admit_place_uses_the_broker_freeze_quantity(app_context: None) -> None:
    blocked = order_routes._quantity_admission_response(
        {
            "symbol": "RELIANCE26APRFUT",
            "exchange": "NFO",
            "quantity": 500,
            "lot_size": 250,
            "freeze_qty": "250",
        }
    )
    assert blocked is not None
    response, status = blocked
    assert status == 400
    assert response.get_json()["message"] == (
        "Max 250 per order for RELIANCE. Place smaller orders."
    )


BSE_CONTRACTS = [
    ("SENSEX26DEC85000CE", "SENSEX", 1_000, 20, "1,000"),
    ("SENSEX26DECFUT", "SENSEX", 500, 20, "500"),
    ("BANKEX26DEC60000CE", "BANKEX", 900, 30, "900"),
    ("BANKEX26DECFUT", "BANKEX", 600, 30, "600"),
    ("SENSEX5026DEC30000CE", "SENSEX50", 1_800, 75, "1,800"),
    ("SENSEX5026DECFUT", "SENSEX50", 1_800, 75, "1,800"),
]


def _admit(symbol: str, quantity: int, lot: int, *, mode: str, live: bool):
    return order_routes._admit_place(
        {
            "symbol": symbol,
            "exchange": "BFO",
            "action": "BUY",
            "quantity": quantity,
            "lot_size": lot,
            "product": "MIS",
        },
        mode=mode,
        live=live,
        positions=[],
        our_orders=[],
        broker_orders=[],
    )


@pytest.mark.unit
@pytest.mark.parametrize(("symbol", "_name", "limit", "lot", "_shown"), BSE_CONTRACTS)
def test_bse_quantity_at_the_limit_passes_the_guard(
    app_context: None, symbol: str, _name: str, limit: int, lot: int, _shown: str
) -> None:
    assert order_routes._quantity_admission_response(
        {"symbol": symbol, "exchange": "BFO", "quantity": limit, "lot_size": lot}
    ) is None


@pytest.mark.unit
@pytest.mark.parametrize(("symbol", "name", "limit", "lot", "shown"), BSE_CONTRACTS)
def test_bse_quantity_one_lot_above_the_limit_is_refused(
    app_context: None, symbol: str, name: str, limit: int, lot: int, shown: str
) -> None:
    blocked = order_routes._quantity_admission_response(
        {"symbol": symbol, "exchange": "BFO", "quantity": limit + lot, "lot_size": lot}
    )
    assert blocked is not None
    response, status = blocked
    assert status == 400
    body = response.get_json()
    assert body["code"] == "quantity_admission"
    assert body["message"] == f"Max {shown} per order for {name}. Place smaller orders."


@pytest.mark.unit
@pytest.mark.parametrize(("mode", "live"), [("live", True), ("practice", False)])
@pytest.mark.parametrize(("symbol", "name", "limit", "lot", "shown"), BSE_CONTRACTS)
def test_bse_over_limit_order_is_refused_before_laya_in_live_and_practice(
    monkeypatch: pytest.MonkeyPatch,
    app_context: None,
    symbol: str,
    name: str,
    limit: int,
    lot: int,
    shown: str,
    mode: str,
    live: bool,
) -> None:
    def _laya_must_not_run(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("Laya ran after a freeze refusal")

    monkeypatch.setattr(order_routes, "_laya_place_response", _laya_must_not_run)
    blocked, qualified = _admit(symbol, limit + lot, lot, mode=mode, live=live)
    assert qualified is False
    assert blocked is not None
    response, status = blocked
    assert status == 400
    assert response.get_json()["message"] == f"Max {shown} per order for {name}. Place smaller orders."


@pytest.mark.unit
@pytest.mark.parametrize(("mode", "live"), [("live", True), ("practice", False)])
@pytest.mark.parametrize(("symbol", "_name", "limit", "lot", "_shown"), BSE_CONTRACTS)
def test_bse_order_at_the_limit_reaches_laya_in_live_and_practice(
    monkeypatch: pytest.MonkeyPatch,
    app_context: None,
    symbol: str,
    _name: str,
    limit: int,
    lot: int,
    _shown: str,
    mode: str,
    live: bool,
) -> None:
    reached: list[int] = []

    def _laya(body: dict, **_kwargs: object) -> None:
        reached.append(body["quantity"])

    monkeypatch.setattr(order_routes, "_laya_place_response", _laya)
    blocked, _qualified = _admit(symbol, limit, lot, mode=mode, live=live)
    assert blocked is None
    assert reached == [limit]


@pytest.mark.unit
def test_broker_freeze_for_sensex_still_refuses(app_context: None) -> None:
    blocked = order_routes._quantity_admission_response(
        {"symbol": "SENSEX26DEC85000CE", "exchange": "BFO", "quantity": 1_020, "lot_size": 20, "freeze_qty": 1_000}
    )
    assert blocked is not None
    response, status = blocked
    assert status == 400
    assert response.get_json()["message"] == "Max 1,000 per order for SENSEX. Place smaller orders."
