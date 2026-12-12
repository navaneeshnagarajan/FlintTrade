"""Practice options settle at intrinsic value after their expiry day."""

from __future__ import annotations

from datetime import date

import pytest
from flask import Flask

from flinttrade_core.index_expiry import contract_expiry_date, last_weekday_of_month
from flinttrade_data.sandbox_engine import SandboxEngine
from flinttrade_data.sandbox_routes import data_sandbox_bp

CAPITAL = 1_000_000.0
CALL = "NIFTY24DEC2624500CE"
PUT = "NIFTY24DEC2624500PE"
AFTER = date(2026, 12, 25)


@pytest.fixture
def engine() -> SandboxEngine:
    return SandboxEngine(db_path=":memory:")


def _hold(engine: SandboxEngine, symbol: str, action: str, quantity: int, price: float) -> None:
    placed = engine.place_order(symbol, "NFO", action, quantity, price, order_type="LIMIT")
    assert placed["status"] == "PENDING", placed
    assert engine.check_pending_fills({f"NFO:{symbol}": price})


@pytest.mark.parametrize(
    ("expiry", "exchange", "expected"),
    [
        ("24DEC26", "NFO", date(2026, 12, 24)),
        ("DEC26", "NFO", date(2026, 12, 29)),
        ("DEC26", "BFO", date(2026, 12, 31)),
        ("DEC26", "MCX", None),
        ("31FEB26", "NFO", None),
        ("", "NFO", None),
    ],
)
def test_contract_expiry_date(expiry: str, exchange: str, expected: date | None) -> None:
    assert contract_expiry_date(expiry, exchange) == expected


def test_last_weekday_of_month_handles_december() -> None:
    assert last_weekday_of_month(2026, 12, 1) == date(2026, 12, 29)


def test_in_the_money_long_call_settles_at_intrinsic(engine: SandboxEngine) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)

    result = engine.settle_expired_options({"NIFTY": 24650.0}, today=AFTER)

    assert result["needs_price"] == []
    assert result["settled"] == [
        {
            "symbol": CALL,
            "exchange": "NFO",
            "product": "MIS",
            "quantity": 75,
            "expiry_date": "2026-12-24",
            "settlement_price": 24650.0,
            "value": 150.0,
        }
    ]
    assert engine.get_positions() == []
    assert engine.get_capital()["current"] == pytest.approx(CAPITAL + 75 * 50.0)
    assert engine.get_capital()["used_margin"] == pytest.approx(0.0)
    trade = engine.get_trades()[0]
    assert (trade["action"], trade["price"], trade["strategy"], trade["charges"]) == ("SELL", 150.0, "EXPIRY", 0.0)


def test_out_of_the_money_long_put_expires_worthless(engine: SandboxEngine) -> None:
    _hold(engine, PUT, "BUY", 75, 40.0)

    result = engine.settle_expired_options({"NIFTY": 24650.0}, today=AFTER)

    assert result["settled"][0]["value"] == 0.0
    assert engine.get_positions() == []
    assert engine.get_capital()["current"] == pytest.approx(CAPITAL - 75 * 40.0)


def test_short_put_settles_by_buying_back_at_intrinsic(engine: SandboxEngine) -> None:
    # Practice orders cannot open a short; a restored book can hold one.
    engine._conn.execute(
        """INSERT INTO orders (order_id, symbol, exchange, action, quantity, price, trigger_price,
               pricetype, product, strategy, status, filled_qty, avg_fill_px, fill_time, created_at, updated_at)
           VALUES ('restored', ?, 'NFO', 'SELL', 75, 60.0, 0.0, 'LIMIT', 'MIS', '', 'COMPLETE', 75, 60.0, 0, 0, 0)""",
        (PUT,),
    )
    engine._record_trade(
        order_id="restored", symbol=PUT, exchange="NFO", action="SELL", quantity=75,
        price=60.0, product="MIS", strategy="", traded_at=0.0, estimate_charges=False,
    )

    engine.settle_expired_options({"NIFTY": 24400.0}, today=AFTER)

    assert engine.get_positions() == []
    assert engine.get_capital()["current"] == pytest.approx(CAPITAL + 75 * (60.0 - 100.0))
    assert engine.get_trades()[0]["action"] == "BUY"


def test_nothing_settles_on_or_before_the_expiry_day(engine: SandboxEngine) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)

    for today in (date(2026, 12, 23), date(2026, 12, 24)):
        assert engine.settle_expired_options({"NIFTY": 24650.0}, today=today) == {"settled": [], "needs_price": []}
    assert len(engine.get_positions()) == 1


def test_missing_settlement_price_leaves_the_option_open(engine: SandboxEngine) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)

    result = engine.settle_expired_options({}, today=AFTER)

    assert result == {"settled": [], "needs_price": ["NIFTY"]}
    assert len(engine.get_positions()) == 1


@pytest.mark.parametrize("price", [0, -1, float("nan"), float("inf"), "bad", None])
def test_invalid_settlement_price_changes_nothing(engine: SandboxEngine, price: object) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)
    writes = engine._conn.total_changes

    with pytest.raises(ValueError):
        engine.settle_expired_options({"NIFTY": price}, today=AFTER)

    assert engine._conn.total_changes == writes


def test_pending_orders_on_a_settled_contract_are_cancelled(engine: SandboxEngine) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)
    exit_order = engine.place_order(CALL, "NFO", "SELL", 75, 500.0, order_type="LIMIT")
    other = engine.place_order("INFY", "NSE", "BUY", 1, 10.0, order_type="LIMIT")

    engine.settle_expired_options({"NIFTY": 24650.0}, today=AFTER)

    statuses = {order["order_id"]: order["status"] for order in engine.get_orders()}
    assert statuses[exit_order["order_id"]] == "CANCELLED"
    assert statuses[other["order_id"]] == "PENDING"


def test_positions_report_expiry(engine: SandboxEngine) -> None:
    _hold(engine, CALL, "BUY", 75, 100.0)
    engine.place_order("INFY", "NSE", "BUY", 1, 1500.0)

    by_symbol = {row["symbol"]: row for row in engine.get_positions()}

    assert by_symbol[CALL]["expiry_date"] == "2026-12-24"
    assert isinstance(by_symbol[CALL]["expired"], bool)
    assert "expiry_date" not in by_symbol["INFY"] and "expired" not in by_symbol["INFY"]


def test_route_settles_and_refuses_a_bad_body(engine: SandboxEngine, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("flinttrade_data.sandbox_engine._practice_today", lambda: AFTER)
    _hold(engine, CALL, "BUY", 75, 100.0)
    app = Flask(__name__)
    app.config["DATA_SANDBOX_ENGINE"] = engine
    app.register_blueprint(data_sandbox_bp)
    client = app.test_client()

    bad = client.post("/v1/sandbox/positions/settle-expired", json={"settlement_prices": [1]})
    assert bad.status_code == 400
    invalid = client.post("/v1/sandbox/positions/settle-expired", json={"settlement_prices": {"NIFTY": -5}})
    assert invalid.status_code == 400
    assert invalid.get_json()["message"] == "Each settlement price must be a positive number"
    assert len(engine.get_positions()) == 1

    response = client.post("/v1/sandbox/positions/settle-expired", json={"settlement_prices": {"nifty": 24650}})
    assert response.status_code == 200
    assert response.get_json()["data"]["settled"][0]["value"] == 150.0
    assert engine.get_positions() == []
