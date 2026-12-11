"""Server price feed for Practice exits.

Run with:
    python -m pytest packages/core/core/tests/test_practice_exit_feed.py -q --import-mode=importlib
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from flask import Flask

from flinttrade_core import practice_exit_feed as feed_module
from flinttrade_core.practice_exit_feed import ExitFeedError, PracticeExitFeed, install_practice_exit_feed, validate_policy
from flinttrade_data.sandbox_engine import SandboxEngine

_SELECTOR = "dhan:acct-1"


def _policy(**changes: object) -> dict[str, object]:
    policy: dict[str, object] = {
        "selector": _SELECTOR,
        "valid_until": time.time() + 3600,
        "max_reads": 10,
        "interval_seconds": 5,
    }
    policy.update(changes)
    return policy


@pytest.fixture
def app(tmp_path: Path):
    flask_app = Flask(__name__)
    flask_app.config["TESTING"] = True
    flask_app.config["RUNTIME_ACCEPTING_REQUESTS"] = True
    engine = SandboxEngine(db_path=":memory:")
    flask_app.config["DATA_SANDBOX_ENGINE"] = engine
    yield flask_app
    owner = flask_app.config.get("PRACTICE_EXIT_FEED")
    if owner is not None:
        owner.close()
    engine.close()


@pytest.fixture
def feed(app: Flask, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> PracticeExitFeed:
    owner = install_practice_exit_feed(app, tmp_path)
    monkeypatch.setattr(owner, "start", lambda: None)
    return owner


def _hold_with_stop(engine: SandboxEngine) -> None:
    engine.place_order("INFY", "NSE", "BUY", 10, 100.0, price_source="ltp")
    engine.set_leg_exit("INFY", "NSE", "MIS", stop=95, mark=100.0)


@pytest.mark.unit
class TestPolicy:
    def test_accepts_a_bounded_grant(self) -> None:
        assert validate_policy(_policy())["selector"] == _SELECTOR

    @pytest.mark.parametrize(
        "changes",
        [
            {"valid_until": time.time() - 1},
            {"valid_until": time.time() + 25 * 3600},
            {"max_reads": 0},
            {"max_reads": 1.5},
            {"max_reads": 100_001},
            {"interval_seconds": 0.5},
            {"interval_seconds": 61},
            {"selector": "not a selector"},
            {"selector": 5},
        ],
    )
    def test_refuses_unbounded_or_malformed(self, changes: dict[str, object]) -> None:
        with pytest.raises(ExitFeedError):
            validate_policy(_policy(**changes))

    def test_refuses_extra_fields(self) -> None:
        with pytest.raises(ExitFeedError, match="exit_feed_policy_required"):
            validate_policy({**_policy(), "orders": True})


@pytest.mark.unit
class TestGrant:
    def test_configure_persists_and_revoke_ends_it(self, feed: PracticeExitFeed, app: Flask, tmp_path: Path) -> None:
        data = feed.configure(_policy(), 0, subject="op", actor="actor:op")
        assert data["active"] is True
        assert data["revision"] == 1
        reopened = PracticeExitFeed(app, tmp_path)
        assert reopened.readback()["active"] is True
        with pytest.raises(ExitFeedError, match="revision_changed"):
            feed.configure(_policy(), 0, subject="op", actor="actor:op")
        revoked = feed.revoke(1)
        assert revoked["active"] is False
        assert revoked["revoked"] is True

    def test_read_budget_is_spent_and_enforced(self, feed: PracticeExitFeed) -> None:
        feed.configure(_policy(max_reads=2), 0, subject="op", actor="actor:op")
        grant = feed._read()[1]
        feed._spend_read(grant)
        feed._spend_read(grant)
        with pytest.raises(ExitFeedError, match="grant_retired"):
            feed._spend_read(grant)
        assert feed.readback()["active"] is False


@pytest.mark.unit
class TestWorker:
    def test_prices_fire_exits(self, feed: PracticeExitFeed, app: Flask, monkeypatch: pytest.MonkeyPatch) -> None:
        engine = app.config["DATA_SANDBOX_ENGINE"]
        _hold_with_stop(engine)
        feed.configure(_policy(), 0, subject="op", actor="actor:op")
        reads: list[tuple[str, str]] = []

        def fake_read(grant, symbol, exchange):
            reads.append((exchange, symbol))
            return 94.0

        monkeypatch.setattr(feed, "read_ltp", fake_read)
        monkeypatch.setattr("flinttrade_data.practice_price.practice_market_is_open", lambda *_: True)
        placed = feed.run_once()
        assert reads == [("NSE", "INFY")]
        assert len(placed) == 1
        assert engine.get_positions() == []

    def test_no_reads_without_a_grant_or_outside_market_hours(
        self, feed: PracticeExitFeed, app: Flask, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        engine = app.config["DATA_SANDBOX_ENGINE"]
        _hold_with_stop(engine)

        def forbidden(*_args):
            raise AssertionError("no read expected")

        monkeypatch.setattr(feed, "read_ltp", forbidden)
        assert feed.run_once() == []
        feed.configure(_policy(), 0, subject="op", actor="actor:op")
        monkeypatch.setattr("flinttrade_data.practice_price.practice_market_is_open", lambda *_: False)
        assert feed.run_once() == []

    def test_no_reads_while_runtime_is_closing(
        self, feed: PracticeExitFeed, app: Flask, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _hold_with_stop(app.config["DATA_SANDBOX_ENGINE"])
        feed.configure(_policy(), 0, subject="op", actor="actor:op")
        app.config["RUNTIME_ACCEPTING_REQUESTS"] = False
        monkeypatch.setattr(feed, "read_ltp", lambda *_: pytest.fail("no read expected"))
        assert feed.run_once() == []

    def test_a_failed_read_is_reported_not_raised(
        self, feed: PracticeExitFeed, app: Flask, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _hold_with_stop(app.config["DATA_SANDBOX_ENGINE"])
        feed.configure(_policy(), 0, subject="op", actor="actor:op")

        def failing(*_args):
            raise ExitFeedError("exit_feed_read_unavailable")

        monkeypatch.setattr(feed, "read_ltp", failing)
        monkeypatch.setattr("flinttrade_data.practice_price.practice_market_is_open", lambda *_: True)
        assert feed.run_once() == []
        assert feed.readback()["last_error"] == "exit_feed_read_unavailable"

    def test_read_ltp_refuses_without_broker_runtime(self, feed: PracticeExitFeed) -> None:
        feed.configure(_policy(), 0, subject="op", actor="actor:op")
        with pytest.raises(ExitFeedError, match="exit_feed_read_unavailable"):
            feed.read_ltp(feed._read()[1], "INFY", "NSE")

    def test_close_stops_the_worker(self, app: Flask, tmp_path: Path) -> None:
        owner = PracticeExitFeed(app, tmp_path)
        owner.start()
        assert owner.close(timeout=5) is True


@pytest.mark.integration
class TestRoutes:
    def test_operator_session_is_required(self, feed: PracticeExitFeed, app: Flask) -> None:
        client = app.test_client()
        assert client.get("/api/v1/practice/exit-feed").status_code == 403
        response = client.post(
            "/api/v1/practice/exit-feed", json={"expected_revision": 0, "policy": _policy()}
        )
        assert response.status_code == 403
        assert response.json["code"] == "exit_feed_operator_required"
        assert feed.readback()["active"] is False

    def test_configure_with_verified_operator(
        self, feed: PracticeExitFeed, app: Flask, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        class Who:
            actor_ref = "actor:op"

        monkeypatch.setattr(feed_module, "_operator", lambda: (Who(), "op"))
        client = app.test_client()
        response = client.post("/api/v1/practice/exit-feed", json={"expected_revision": 0, "policy": _policy()})
        assert response.status_code == 201, response.json
        assert response.json["data"]["active"] is True
        assert client.post("/api/v1/practice/exit-feed/revoke", json={"expected_revision": 1}).status_code == 200
        bad = client.post("/api/v1/practice/exit-feed", json={"policy": _policy()})
        assert bad.status_code == 400
