"""Server-side Practice exits: stop loss, target and trailing stop.

Run with:
    python -m pytest packages/core/data/tests/test_practice_exits.py -q --import-mode=importlib
"""

from __future__ import annotations

from pathlib import Path

import pytest

from flinttrade_data import practice_exits as px
from flinttrade_data.sandbox_engine import SandboxEngine


@pytest.fixture
def engine() -> SandboxEngine:
    return SandboxEngine(db_path=":memory:")


def _buy(engine: SandboxEngine, symbol: str = "INFY", qty: int = 10, price: float = 100.0) -> None:
    placed = engine.place_order(symbol, "NSE", "BUY", qty, price, price_source="ltp")
    assert placed["status"] == "COMPLETE"
    engine.process_tick("NSE", symbol, price)


def _net(engine: SandboxEngine, symbol: str = "INFY") -> int:
    for position in engine.get_positions():
        if position["symbol"] == symbol:
            return int(position["net_qty"])
    return 0


def _exit_orders(engine: SandboxEngine) -> list[dict]:
    return [order for order in engine.get_all_orders() if order.get("strategy") == px.EXIT_STRATEGY]


@pytest.mark.unit
class TestRules:
    def test_long_stop_must_sit_below_the_mark(self) -> None:
        with pytest.raises(px.ExitRuleError, match="below the live price"):
            px.leg_levels(side=1, mark=100.0, stop=101, target=None, trail=None)

    def test_short_levels_mirror_long(self) -> None:
        levels = px.leg_levels(side=-1, mark=100.0, stop=105, target=90, trail=None)
        assert (levels.stop, levels.target) == (105.0, 90.0)
        with pytest.raises(px.ExitRuleError, match="below the live price"):
            px.leg_levels(side=-1, mark=100.0, stop=None, target=101, trail=None)

    def test_nothing_set_is_refused(self) -> None:
        with pytest.raises(px.ExitRuleError, match="Set a stop loss"):
            px.leg_levels(side=1, mark=100.0, stop=None, target="", trail=None)

    @pytest.mark.parametrize("bad", [0, -1, "x", float("nan"), float("inf"), True])
    def test_bad_numbers_are_refused(self, bad: object) -> None:
        with pytest.raises(px.ExitRuleError):
            px.leg_levels(side=1, mark=100.0, stop=bad, target=None, trail=None)

    def test_trailing_stop_tightens_the_fixed_stop(self) -> None:
        assert px.leg_effective_stop(1, 90.0, 5.0, 110.0) == 105.0
        assert px.leg_effective_stop(1, 90.0, 5.0, 94.0) == 90.0
        assert px.leg_effective_stop(-1, 110.0, 5.0, 90.0) == 95.0

    def test_gap_through_stop_and_target_reads_as_stop(self) -> None:
        reason = px.leg_trigger(side=1, mark=80.0, stop=90.0, target=80.0, trail=None, trail_ref=None)
        assert reason == px.REASON_STOP

    def test_position_trail_gives_back_from_best(self) -> None:
        assert px.position_trigger(pnl=300.0, stop=None, target=None, trail=200.0, trail_ref=500.0) == px.REASON_TRAIL
        assert px.position_trigger(pnl=301.0, stop=None, target=None, trail=200.0, trail_ref=500.0) is None


@pytest.mark.unit
class TestLegExits:
    def test_stop_closes_the_position_at_the_tick(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        assert engine.process_tick("NSE", "INFY", 96.0) == []
        placed = engine.process_tick("NSE", "INFY", 94.5)
        assert len(placed) == 1
        assert _net(engine) == 0
        [order] = _exit_orders(engine)
        assert order["action"] == "SELL"
        assert order["quantity"] == 10
        [fired] = engine.get_exits(include_inactive=True)
        assert fired["status"] == px.STATUS_TRIGGERED
        assert fired["reason"] == px.REASON_STOP
        assert fired["trigger_value"] == 94.5

    def test_target_closes_the_position(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95, target=110)
        engine.process_tick("NSE", "INFY", 111.0)
        assert _net(engine) == 0
        assert engine.get_exits(include_inactive=True)[0]["reason"] == px.REASON_TARGET

    def test_trailing_stop_follows_the_high(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", trail=5)
        for price in (103.0, 108.0, 106.0):
            assert engine.process_tick("NSE", "INFY", price) == []
        [active] = engine.get_exits()
        assert active["best_price"] == 108.0
        assert active["effective_stop"] == 103.0
        engine.process_tick("NSE", "INFY", 103.0)
        assert _net(engine) == 0
        assert engine.get_exits(include_inactive=True)[0]["reason"] == px.REASON_TRAIL

    def test_fires_once_only(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.process_tick("NSE", "INFY", 94.0)
        _buy(engine, price=94.0)
        assert engine.process_tick("NSE", "INFY", 90.0) == []
        assert len(_exit_orders(engine)) == 1
        assert _net(engine) == 10

    def test_closes_the_quantity_open_at_trigger(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.place_order("INFY", "NSE", "BUY", 5, 100.0, price_source="ltp")
        engine.place_order("INFY", "NSE", "SELL", 3, 100.0, price_source="ltp")
        engine.process_tick("NSE", "INFY", 94.0)
        assert _exit_orders(engine)[0]["quantity"] == 12
        assert _net(engine) == 0

    def test_cancels_pending_orders_on_the_leg(self, engine: SandboxEngine) -> None:
        _buy(engine)
        pending = engine.place_order("INFY", "NSE", "SELL", 10, 120.0, order_type="LIMIT")
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.process_tick("NSE", "INFY", 94.0)
        statuses = {order["order_id"]: order["status"] for order in engine.get_all_orders()}
        assert statuses[pending["order_id"]] == "CANCELLED"
        assert _net(engine) == 0

    def test_setting_again_edits_in_place(self, engine: SandboxEngine) -> None:
        _buy(engine)
        first = engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        second = engine.set_leg_exit("INFY", "NSE", "MIS", stop=97, target=120)
        assert first["exit_id"] == second["exit_id"]
        [active] = engine.get_exits()
        assert (active["stop"], active["target"]) == (97.0, 120.0)

    def test_manual_close_retires_the_exit(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.place_order("INFY", "NSE", "SELL", 10, 101.0, price_source="ltp")
        assert engine.get_exits() == []
        assert engine.get_exits(include_inactive=True)[0]["status"] == px.STATUS_CLOSED
        assert engine.process_tick("NSE", "INFY", 90.0) == []

    def test_cancel(self, engine: SandboxEngine) -> None:
        _buy(engine)
        active = engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.cancel_exit(active["exit_id"])
        assert engine.process_tick("NSE", "INFY", 90.0) == []
        assert _net(engine) == 10
        with pytest.raises(px.ExitRuleError, match="Only an active exit"):
            engine.cancel_exit(active["exit_id"])

    def test_refusals(self, engine: SandboxEngine) -> None:
        with pytest.raises(px.ExitRuleError, match="No open position"):
            engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.place_order("TCS", "NSE", "BUY", 1, 100.0, price_source="ltp")
        with pytest.raises(px.ExitRuleError, match="live price"):
            engine.set_leg_exit("TCS", "NSE", "MIS", stop=95)
        assert engine.set_leg_exit("TCS", "NSE", "MIS", stop=95, mark=100.0)["status"] == px.STATUS_ACTIVE

    def test_other_symbols_do_not_trigger(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        assert engine.process_tick("NSE", "TCS", 1.0) == []
        assert engine.exit_instruments() == [{"exchange": "NSE", "symbol": "INFY"}]

    def test_survives_restart(self, tmp_path: Path) -> None:
        path = str(tmp_path / "state.sqlite")
        first = SandboxEngine(db_path=path)
        _buy(first)
        first.set_leg_exit("INFY", "NSE", "MIS", trail=5)
        first.process_tick("NSE", "INFY", 110.0)
        first.close()
        second = SandboxEngine(db_path=path)
        [active] = second.get_exits()
        assert active["effective_stop"] == 105.0
        second.process_tick("NSE", "INFY", 104.0)
        assert _net(second) == 0
        assert len(_exit_orders(second)) == 1
        second.close()

    def test_reset_clears_exits(self, engine: SandboxEngine) -> None:
        _buy(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.reset()
        assert engine.get_exits(include_inactive=True) == []


@pytest.mark.unit
class TestPositionExits:
    def _two_legs(self, engine: SandboxEngine) -> list[dict[str, str]]:
        _buy(engine, "INFY", 10, 100.0)
        _buy(engine, "TCS", 10, 200.0)
        return [
            {"symbol": "INFY", "exchange": "NSE", "product": "MIS"},
            {"symbol": "TCS", "exchange": "NSE", "product": "MIS"},
        ]

    def test_combined_stop_closes_every_leg(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.set_position_exit(legs, stop=150)
        engine.process_tick("NSE", "INFY", 95.0)  # -50
        assert _net(engine, "INFY") == 10
        placed = engine.process_tick("NSE", "TCS", 190.0)  # -50 - 100
        assert len(placed) == 2
        assert _net(engine, "INFY") == 0
        assert _net(engine, "TCS") == 0
        [fired] = engine.get_exits(include_inactive=True)
        assert fired["reason"] == px.REASON_STOP
        assert fired["trigger_value"] == -150.0

    def test_combined_target(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.set_position_exit(legs, target=200)
        engine.process_tick("NSE", "INFY", 110.0)
        engine.process_tick("NSE", "TCS", 210.0)
        assert _net(engine, "INFY") == 0
        assert _net(engine, "TCS") == 0

    def test_combined_trail(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.set_position_exit(legs, trail=100)
        engine.process_tick("NSE", "INFY", 120.0)  # +200, best +200
        engine.process_tick("NSE", "INFY", 111.0)  # +110
        assert _net(engine, "INFY") == 10
        engine.process_tick("NSE", "INFY", 110.0)  # +100, gave back 100
        assert _net(engine, "INFY") == 0
        assert _net(engine, "TCS") == 0

    def test_a_leg_closed_by_hand_is_skipped(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.set_position_exit(legs, stop=50)
        engine.place_order("TCS", "NSE", "SELL", 10, 200.0, price_source="ltp")
        placed = engine.process_tick("NSE", "INFY", 94.0)
        assert len(placed) == 1
        assert _net(engine, "INFY") == 0

    def test_same_legs_edit_in_place(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        first = engine.set_position_exit(legs, stop=150)
        second = engine.set_position_exit(list(reversed(legs)), stop=100, target=300)
        assert first["exit_id"] == second["exit_id"]

    def test_refuses_a_stop_already_breached(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.process_tick("NSE", "INFY", 80.0)
        with pytest.raises(px.ExitRuleError, match="already"):
            engine.set_position_exit(legs, stop=100)

    def test_leg_and_position_exits_never_double_close(self, engine: SandboxEngine) -> None:
        legs = self._two_legs(engine)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        engine.set_position_exit(legs, stop=40)
        engine.process_tick("NSE", "INFY", 94.0)
        infy_exits = [order for order in _exit_orders(engine) if order["symbol"] == "INFY"]
        assert len(infy_exits) == 1
        assert _net(engine, "INFY") == 0


@pytest.mark.unit
class TestTerminalMarks:
    def test_marks_fire_watched_exits_only(self, engine: SandboxEngine) -> None:
        _buy(engine, "INFY")
        _buy(engine, "TCS", price=200.0)
        engine.set_leg_exit("INFY", "NSE", "MIS", stop=95)
        placed = engine.apply_exit_marks({"nse:infy": 94.0, "NSE:TCS": 1.0, "bad": 5})
        assert len(placed) == 1
        assert _net(engine, "INFY") == 0
        assert _net(engine, "TCS") == 10

    def test_marks_do_not_fill_pending_orders(self, engine: SandboxEngine) -> None:
        _buy(engine)
        pending = engine.place_order("INFY", "NSE", "BUY", 1, 99.0, order_type="LIMIT")
        engine.set_leg_exit("INFY", "NSE", "MIS", target=120)
        engine.apply_exit_marks({"NSE:INFY": 98.0})
        statuses = {order["order_id"]: order["status"] for order in engine.get_all_orders()}
        assert statuses[pending["order_id"]] == "PENDING"


@pytest.mark.integration
class TestRoutes:
    @pytest.fixture
    def client(self, engine: SandboxEngine):
        from flask import Flask

        from flinttrade_data.sandbox_routes import data_sandbox_bp

        app = Flask(__name__)
        app.config["TESTING"] = True
        app.config["DATA_SANDBOX_ENGINE"] = engine
        app.register_blueprint(data_sandbox_bp)
        return app.test_client(), app

    def test_set_list_mark_and_remove(self, client, engine: SandboxEngine) -> None:
        http, _app = client
        _buy(engine)
        response = http.post(
            "/v1/sandbox/exits",
            json={"scope": "leg", "symbol": "infy", "exchange": "nse", "stop": 95, "trail": 3, "ltp": 100},
        )
        assert response.status_code == 200, response.json
        exit_id = response.json["data"]["exit"]["exit_id"]
        assert [item["exit_id"] for item in http.get("/v1/sandbox/exits").json["data"]["exits"]] == [exit_id]
        marked = http.post("/v1/sandbox/exits/marks", json={"marks": {"NSE:INFY": 96.5}})
        assert len(marked.json["data"]["exit_order_ids"]) == 1
        assert http.get("/v1/sandbox/exits").json["data"]["exits"] == []
        history = http.get("/v1/sandbox/exits?all=1").json["data"]["exits"]
        assert history[0]["reason"] == px.REASON_TRAIL
        assert http.delete(f"/v1/sandbox/exits/{exit_id}").status_code == 400

    def test_refusal_is_a_sentence(self, client, engine: SandboxEngine) -> None:
        http, _app = client
        response = http.post("/v1/sandbox/exits", json={"symbol": "INFY", "exchange": "NSE", "stop": 95})
        assert response.status_code == 400
        assert response.json["code"] == "exit_refused"
        assert response.json["message"] == "No open position to protect."

    def test_position_scope(self, client, engine: SandboxEngine) -> None:
        http, _app = client
        _buy(engine, "INFY")
        _buy(engine, "TCS", price=200.0)
        response = http.post(
            "/v1/sandbox/exits",
            json={
                "scope": "position",
                "legs": [
                    {"symbol": "INFY", "exchange": "NSE", "product": "MIS"},
                    {"symbol": "TCS", "exchange": "NSE", "product": "MIS"},
                ],
                "stop": 100,
            },
        )
        assert response.status_code == 200, response.json
        assert response.json["data"]["exit"]["scope"] == "position"

    def test_subscribes_tick_capture_when_running(self, client, engine: SandboxEngine) -> None:
        http, app = client
        calls: list[tuple] = []

        class Recorder:
            def add_symbols(self, instruments, mode="quote"):
                calls.append((instruments, mode))

        app.config["TICK_RECORDER"] = Recorder()
        _buy(engine)
        http.post("/v1/sandbox/exits", json={"symbol": "INFY", "exchange": "NSE", "stop": 95})
        assert calls == [([{"exchange": "NSE", "symbol": "INFY"}], "ltp")]

    def test_marks_must_be_an_object(self, client) -> None:
        http, _app = client
        assert http.post("/v1/sandbox/exits/marks", json={"marks": [1]}).status_code == 400

    def test_refusal_text_is_fixed_not_exception_text(self, client, engine: SandboxEngine) -> None:
        http, _app = client
        _buy(engine)
        response = http.post("/v1/sandbox/exits", json={"symbol": "INFY", "exchange": "NSE", "stop": 120, "ltp": 100})
        assert response.status_code == 400
        assert response.json["message"] == px.REFUSALS["long_stop_above"]
