"""Tests for the single Practice market pricing rule."""

from __future__ import annotations

import inspect
from datetime import datetime
from zoneinfo import ZoneInfo

from flinttrade_data.practice_price import (
    OPTION_PRICE_STALE,
    PRICE_SOURCE_LTP,
    practice_market_is_open,
    practice_price_unavailable,
    resolve_practice_market_price,
)

_IST = ZoneInfo("Asia/Kolkata")


def test_live_ltp_is_the_fill_and_is_not_labelled_simulated() -> None:
    resolved = resolve_practice_market_price(
        symbol="SBIN",
        exchange="NSE",
        request_price=801.5,
        price_basis="ltp",
    )
    assert not isinstance(resolved, str)
    assert resolved.price == 801.5
    assert resolved.price_source == PRICE_SOURCE_LTP


def test_a_stored_close_is_not_a_price() -> None:
    from flinttrade_data import practice_price

    assert not hasattr(practice_price, "lookup_stored_last_close")
    assert not hasattr(practice_price, "last_close_fill_label")
    assert not hasattr(practice_price, "PRICE_SOURCE_LAST_CLOSE")
    assert "stored_close" not in inspect.signature(resolve_practice_market_price).parameters


def test_a_price_without_the_live_mark_is_refused() -> None:
    for posted, basis in ((800, None), (800, ""), (800, "last_close"), (0, "ltp")):
        refused = resolve_practice_market_price(
            symbol="SBIN",
            exchange="NSE",
            request_price=posted,
            price_basis=basis,
        )
        assert refused == "No live price for SBIN. Market orders need a live price from a connected broker."


def test_missing_price_is_a_plain_refusal_with_no_sample_fallback() -> None:
    for posted in (0, 800, 780):
        message = resolve_practice_market_price(
            symbol="SBIN",
            exchange="NSE",
            request_price=posted,
            price_basis=None,
        )
        assert message == practice_price_unavailable("SBIN")
        assert message == "No live price for SBIN. Market orders need a live price from a connected broker."
        assert "LTP" not in message
        assert "400" not in message
        assert "780" not in message


def test_option_outside_market_hours_is_refused_even_with_a_price() -> None:
    option = "NIFTY24APR25500CE"
    for basis, posted in (("ltp", 12.5), (None, 800), (None, 0)):
        message = resolve_practice_market_price(
            symbol=option,
            exchange="NFO",
            request_price=posted,
            price_basis=basis,
            market_open=lambda exchange, symbol: False,
        )
        assert message == OPTION_PRICE_STALE


def test_option_during_market_hours_follows_the_equity_rule() -> None:
    option = "NIFTY24APR25500CE"
    live = resolve_practice_market_price(
        symbol=option,
        exchange="NFO",
        request_price=12.5,
        price_basis="ltp",
        market_open=lambda exchange, symbol: True,
    )
    assert not isinstance(live, str)
    assert live.price == 12.5
    assert live.price_source == PRICE_SOURCE_LTP

    missing = resolve_practice_market_price(
        symbol=option,
        exchange="NFO",
        request_price=0,
        price_basis=None,
        market_open=lambda exchange, symbol: True,
    )
    assert missing == practice_price_unavailable(option)


def test_tick_recorder_stores_an_ist_wall_clock_as_utc(monkeypatch) -> None:
    """A live quote whose broker time has no zone is stored as UTC."""
    from datetime import UTC

    import flinttrade_data.tick_recorder as recorder_module
    from flinttrade_data.storage import StorageManager, read_stored_timestamp
    from flinttrade_data.tick_recorder import TickRecorder

    received = datetime(2026, 9, 29, 10, 0, tzinfo=UTC)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return received if tz is not None else received.replace(tzinfo=None)

    monkeypatch.setattr(recorder_module, "datetime", FixedDateTime)
    storage = StorageManager(":memory:")
    storage.initialise()
    try:
        recorder = TickRecorder(storage=storage)
        recorder.add_symbols([{"exchange": "NSE", "symbol": "SBIN"}], mode="quote")
        recorder._process_tick(
            {
                "exchange": "NSE",
                "symbol": "SBIN",
                "ltp": 812.40,
                "close": 810.0,
                "prev_close": 812.40,
                "timestamp": "2026-09-29 15:30:00",
            }
        )
        assert recorder._flush(force=True) is True
        stored = storage.get_ticks("SBIN", "NSE", "2026-09-29", "2026-09-29", limit=1)
        assert len(stored) == 1
        assert read_stored_timestamp(stored[0]["ts"]) == received
    finally:
        storage.close()


def test_option_session_uses_the_runtime_scheduler_holiday() -> None:
    """A holiday on the running scheduler closes an option a fresh clock would fill."""
    from datetime import date

    from flask import Flask

    import flinttrade_engine.scheduler as scheduler_mod
    from flinttrade_engine.scheduler import TimeScheduler

    session = datetime(2026, 3, 3, 12, 0, tzinfo=_IST)
    assert date(2026, 3, 3).weekday() < 5

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return session.replace(tzinfo=None)
            return session.astimezone(tz)

    original = scheduler_mod.datetime
    scheduler_mod.datetime = FixedDateTime
    try:
        fresh = TimeScheduler()
        runtime = TimeScheduler()
        runtime.set_holidays(
            {
                "status": "success",
                "year": 2026,
                "timezone": "Asia/Kolkata",
                "data": [
                    {
                        "date": "2026-03-03",
                        "description": "Holi",
                        "holiday_type": "TRADING_HOLIDAY",
                        "closed_exchanges": ["NSE", "BSE", "NFO", "BFO"],
                        "open_exchanges": [],
                    }
                ],
            },
            year="2026",
        )
        option = "NIFTY24APR2625500CE"
        assert fresh.session_active("NFO", symbol=option) is True
        assert runtime.session_active("NFO", symbol=option) is False
        app = Flask(__name__)
        app.config["TIME_SCHEDULER"] = runtime
        with app.app_context():
            assert practice_market_is_open("NFO", option) is False
            refused = resolve_practice_market_price(
                symbol=option,
                exchange="NFO",
                request_price=12.5,
                price_basis="ltp",
            )
        assert refused == OPTION_PRICE_STALE
    finally:
        scheduler_mod.datetime = original


def test_option_session_honours_a_runtime_special_session() -> None:
    """A weekend special session on the running scheduler stays open."""
    from datetime import date

    from flask import Flask

    import flinttrade_engine.scheduler as scheduler_mod
    from flinttrade_engine.scheduler import TimeScheduler

    session = datetime(2026, 11, 8, 18, 30, tzinfo=_IST)
    assert date(2026, 11, 8).weekday() == 6

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return session.replace(tzinfo=None)
            return session.astimezone(tz)

    original = scheduler_mod.datetime
    scheduler_mod.datetime = FixedDateTime
    try:
        fresh = TimeScheduler()
        runtime = TimeScheduler()
        runtime.set_holidays(
            {
                "status": "success",
                "year": 2026,
                "timezone": "Asia/Kolkata",
                "data": [
                    {
                        "date": "2026-11-08",
                        "description": "Muhurat",
                        "holiday_type": "SPECIAL_SESSION",
                        "closed_exchanges": ["NFO"],
                        "open_exchanges": [
                            {
                                "exchange": "NFO",
                                "start_time": "18:00",
                                "end_time": "19:00",
                            }
                        ],
                    }
                ],
            },
            year="2026",
        )
        option = "NIFTY24APR25500CE"
        assert fresh.session_active("NFO", symbol=option) is False
        assert runtime.session_active("NFO", symbol=option) is True
        app = Flask(__name__)
        app.config["TIME_SCHEDULER"] = runtime
        with app.app_context():
            assert practice_market_is_open("NFO", option) is True
            filled = resolve_practice_market_price(
                symbol=option,
                exchange="NFO",
                request_price=12.5,
                price_basis="ltp",
            )
        assert not isinstance(filled, str)
        assert filled.price == 12.5
        assert filled.price_source == PRICE_SOURCE_LTP
    finally:
        scheduler_mod.datetime = original


def test_option_session_fails_closed_without_a_runtime_scheduler() -> None:
    """No populated scheduler means the option session is closed."""
    from flask import Flask

    app = Flask(__name__)
    option = "NIFTY24APR25500CE"
    assert practice_market_is_open("NFO", option) is False
    with app.app_context():
        assert practice_market_is_open("NFO", option) is False
        refused = resolve_practice_market_price(
            symbol=option,
            exchange="NFO",
            request_price=12.5,
            price_basis="ltp",
        )
    assert refused == OPTION_PRICE_STALE


