"""Server price feed for Practice exits, under an explicit bounded read grant.

Practice exits live in the Practice book and fire on any live price that
reaches it. With no terminal open and no tick capture, nothing would. This
owner closes that gap with one operator-approved grant:

* ``selector`` — the exact connected broker account whose quotes are read.
* ``valid_until`` — the grant ends by itself, at most 24 hours ahead.
* ``max_reads`` — the total quote reads the grant may spend.
* ``interval_seconds`` — how often each watched instrument is read.

While the grant is current, a worker reads the live price of every instrument
an active Practice exit watches, during market hours only, and hands it to
:meth:`SandboxEngine.apply_exit_marks`. Each read binds an exact read port,
is audited as ``PRACTICE_EXIT_QUOTE`` and is revoked before the price is used.
The grant is reads only. It can never place a broker order: the exit fill is a
Practice book fill. Granting and revoking need a fresh full operator session
on this machine, the same check as protection grants.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import threading
import time
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from flask import Blueprint, Flask, current_app, jsonify

logger = logging.getLogger("flinttrade.core.practice_exit_feed")

_MAX_GRANT_SECONDS = 24 * 3600
_MAX_READS = 100_000
_READ_TIMEOUT_SECONDS = 10.0
_SCHEMA = "CREATE TABLE IF NOT EXISTS grant_row (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, value TEXT NOT NULL)"


class ExitFeedError(Exception):
    """A refused or unavailable feed operation, with a stable code."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _encoded(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _positive(value: Any) -> bool:
    return type(value) in {int, float} and math.isfinite(value) and value > 0


def validate_policy(policy: Any, *, now: float | None = None) -> dict[str, Any]:
    """Return the policy if it is exactly well formed, else raise."""
    from .broker_identity import parse_broker_selector

    now = time.time() if now is None else now
    if type(policy) is not dict or set(policy) != {"selector", "valid_until", "max_reads", "interval_seconds"}:
        raise ExitFeedError("exit_feed_policy_required")
    if (
        type(policy["selector"]) is not str
        or not _positive(policy["valid_until"])
        or not now < policy["valid_until"] <= now + _MAX_GRANT_SECONDS
        or type(policy["max_reads"]) is not int
        or not 0 < policy["max_reads"] <= _MAX_READS
        or type(policy["interval_seconds"]) not in {int, float}
        or not 1 <= policy["interval_seconds"] <= 60
    ):
        raise ExitFeedError("exit_feed_policy_invalid")
    try:
        parse_broker_selector(policy["selector"])
    except Exception:
        raise ExitFeedError("exit_feed_policy_invalid") from None
    return json.loads(_encoded(policy))


class PracticeExitFeed:
    """Durable read grant plus the worker that spends it."""

    def __init__(self, app: Flask, workspace: Path) -> None:
        self.app = app
        self.workspace = Path(workspace)
        self._path = self.workspace / "practice" / "exit_feed.sqlite"
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._closed = False
        self.last_error = ""
        self.last_read_at: float | None = None

    # -- durable grant -----------------------------------------------------

    def _connect(self) -> Any:
        from .db import open_sqlite

        self._path.parent.mkdir(parents=True, exist_ok=True)
        conn = open_sqlite(str(self._path), durability="full")
        conn.execute(_SCHEMA)
        return conn

    def _read(self) -> tuple[int, dict[str, Any] | None]:
        with self._lock:
            if not self._path.exists():
                return 0, None
            conn = self._connect()
            try:
                row = conn.execute("SELECT revision, value FROM grant_row WHERE id = 1").fetchone()
            finally:
                conn.close()
            return (0, None) if row is None else (int(row[0]), json.loads(row[1]))

    def _write(self, expected_revision: int, value: dict[str, Any]) -> int:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute("SELECT revision FROM grant_row WHERE id = 1").fetchone()
                if (row[0] if row else 0) != expected_revision:
                    conn.execute("ROLLBACK")
                    raise ExitFeedError("exit_feed_revision_changed")
                revision = expected_revision + 1
                conn.execute("INSERT OR REPLACE INTO grant_row VALUES (1, ?, ?)", (revision, _encoded(value)))
                conn.execute("COMMIT")
                return revision
            finally:
                conn.close()

    def configure(self, policy: Any, expected_revision: int, *, subject: str, actor: str) -> dict[str, Any]:
        """Store a new grant. The caller has already verified the operator."""
        if type(expected_revision) is not int or expected_revision < 0:
            raise ExitFeedError("exit_feed_revision_invalid")
        policy = validate_policy(policy)
        value = {"policy": policy, "subject": subject, "actor": actor, "reads": 0, "revoked": False}
        self._write(expected_revision, value)
        self.start()
        self._wake.set()
        return self.readback()

    def revoke(self, expected_revision: int) -> dict[str, Any]:
        revision, value = self._read()
        if value is None:
            raise ExitFeedError("exit_feed_not_granted")
        if type(expected_revision) is not int or expected_revision != revision:
            raise ExitFeedError("exit_feed_revision_changed")
        self._write(revision, {**value, "revoked": True})
        return self.readback()

    def readback(self) -> dict[str, Any]:
        revision, value = self._read()
        active = self._current(value) is not None
        return {
            "revision": revision,
            "active": active,
            "policy": value["policy"] if value else None,
            "reads": value["reads"] if value else 0,
            "revoked": bool(value and value["revoked"]),
            "last_read_at": self.last_read_at,
            "last_error": self.last_error,
        }

    @staticmethod
    def _current(value: dict[str, Any] | None) -> dict[str, Any] | None:
        if (
            value is None
            or value["revoked"]
            or value["policy"]["valid_until"] <= time.time()
            or value["reads"] >= value["policy"]["max_reads"]
        ):
            return None
        return value

    def _spend_read(self, expected: dict[str, Any]) -> None:
        with self._lock:
            revision, value = self._read()
            current = self._current(value)
            if current is None or current["policy"] != expected["policy"] or current["subject"] != expected["subject"]:
                raise ExitFeedError("exit_feed_grant_retired")
            self._write(revision, {**current, "reads": current["reads"] + 1})

    # -- one quote read ----------------------------------------------------

    def read_ltp(self, grant: dict[str, Any], symbol: str, exchange: str) -> float:
        """Spend one read on the granted account and return its live price."""
        from flinttrade_data.audit_logger import AuditLogger
        from flinttrade_engine.request_context import RequestContext
        from flinttrade_gateway.broker_read_service import BrokerReadOwner

        from .app import _BrokerRuntimeDependencies
        from .broker_client import BrokerClient
        from .broker_identity import parse_broker_selector
        from .broker_read_port import BrokerReadSuccess, ExactReadTarget, InstrumentRef, QuoteRequest, QuoteSnapshot

        app = self.app
        dependencies = app.extensions.get("flinttrade_broker_dependencies")
        if type(dependencies) is not _BrokerRuntimeDependencies:
            raise ExitFeedError("exit_feed_read_unavailable")
        owner, client, audit = dependencies.read_owner, dependencies.broker_client, app.config.get("AUDIT")
        if type(owner) is not BrokerReadOwner or not isinstance(client, BrokerClient) or type(audit) is not AuditLogger:
            raise ExitFeedError("exit_feed_read_unavailable")
        policy = grant["policy"]
        selector = parse_broker_selector(policy["selector"])

        def authority() -> RequestContext:
            _, latest = self._read()
            current = self._current(latest)
            if (
                current is None
                or current["policy"] != policy
                or current["subject"] != grant["subject"]
                or self._stop.is_set()
                or app.extensions.get("flinttrade_broker_dependencies") is not dependencies
                or app.config.get("CLIENT") is not client
                or app.config.get("BROKER_CLIENT") is not client
                or app.config.get("REGISTRY") is not dependencies.registry
                or app.config.get("RUNTIME_ACCEPTING_REQUESTS") is not True
            ):
                raise ExitFeedError("exit_feed_grant_retired")
            return RequestContext(
                "practice-exit-read", "human", grant["subject"], "practice", selector=policy["selector"]
            )

        authority()
        self._spend_read(grant)
        port = owner.bind(target=ExactReadTarget(selector), verify_current_authority=authority)
        try:
            instrument = InstrumentRef(symbol, exchange)
            outcome = client.run_sync(port.quote(QuoteRequest(instrument)), timeout=_READ_TIMEOUT_SECONDS)
            authority()
            if (
                type(outcome) is not BrokerReadSuccess
                or type(outcome.value) is not QuoteSnapshot
                or not outcome.value.available
                or outcome.value.ltp is None
                or not math.isfinite(outcome.value.ltp)
                or outcome.value.ltp <= 0
                or outcome.value.instrument != instrument
            ):
                raise ExitFeedError("exit_feed_read_invalid")
            handle = dependencies.session_provider(authority(), selector.adapter_id, selector.account_id)
            if any(
                getattr(handle.version, field) != getattr(outcome.provenance, field)
                for field in ("registry_version", "credential_version", "workspace_version", "broker_workspace_version")
            ):
                raise ExitFeedError("exit_feed_grant_retired")
            data = {
                "symbol": symbol,
                "exchange": exchange,
                "ltp": outcome.value.ltp,
                "observed_at": datetime.now(UTC).isoformat(),
                "provenance": asdict(outcome.provenance),
            }
            canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), default=str, allow_nan=False)
            event_id = str(uuid4())
            fields = {"input_digest": hashlib.sha256(canonical.encode()).hexdigest(), "market_data": json.loads(canonical)}
            if audit.log_idempotent_event("PRACTICE_EXIT_QUOTE", event_id=event_id, fields=fields) != event_id:
                raise ExitFeedError("exit_feed_audit_unavailable")
            return float(outcome.value.ltp)
        except ExitFeedError:
            raise
        except Exception:
            raise ExitFeedError("exit_feed_read_unavailable") from None
        finally:
            owner.revoke(port)

    # -- worker ------------------------------------------------------------

    def run_once(self) -> list[str]:
        """Read every watched instrument once and apply the prices. Returns exit order ids."""
        _, value = self._read()
        grant = self._current(value)
        if grant is None or self.app.config.get("RUNTIME_ACCEPTING_REQUESTS") is not True:
            return []
        engine = self.app.config.get("DATA_SANDBOX_ENGINE")
        if engine is None or not callable(getattr(engine, "exit_instruments", None)):
            return []
        from flinttrade_data.practice_price import practice_market_is_open

        placed: list[str] = []
        for item in engine.exit_instruments():
            if self._stop.is_set():
                break
            exchange, symbol = item["exchange"], item["symbol"]
            with self.app.app_context():
                if not practice_market_is_open(exchange, symbol):
                    continue
            try:
                ltp = self.read_ltp(grant, symbol, exchange)
            except ExitFeedError as exc:
                self.last_error = exc.code
                if exc.code == "exit_feed_grant_retired":
                    break
                continue
            self.last_read_at = time.time()
            self.last_error = ""
            placed.extend(engine.apply_exit_marks({f"{exchange}:{symbol}": ltp}))
        return placed

    def _loop(self) -> None:
        while not self._stop.is_set():
            interval = 5.0
            try:
                _, value = self._read()
                grant = self._current(value)
                if grant is not None:
                    interval = float(grant["policy"]["interval_seconds"])
                    self.run_once()
            except Exception:
                logger.exception("Practice exit feed cycle failed")
                self.last_error = "exit_feed_cycle_failed"
            self._wake.wait(interval)
            self._wake.clear()

    def start(self) -> None:
        with self._lock:
            if self._closed or (self._thread is not None and self._thread.is_alive()):
                return
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="practice-exit-feed", daemon=True)
            self._thread.start()

    def close(self, timeout: float = 15.0) -> bool:
        with self._lock:
            self._closed = True
            self._stop.set()
            self._wake.set()
            thread = self._thread
        if thread is not None:
            thread.join(timeout)
            return not thread.is_alive()
        return True


# -- operator routes ---------------------------------------------------------

practice_exit_feed_bp = Blueprint("practice_exit_feed", __name__, url_prefix="/api/v1/practice/exit-feed")


def _owner() -> PracticeExitFeed:
    owner = current_app.config.get("PRACTICE_EXIT_FEED")
    if type(owner) is not PracticeExitFeed:
        raise ExitFeedError("exit_feed_unavailable")
    return owner


def _operator() -> tuple[Any, str]:
    from .practice_agent_adapter import PracticeAgentError
    from .protection_routes import operator

    try:
        return operator()
    except PracticeAgentError:
        raise ExitFeedError("exit_feed_operator_required") from None


_MESSAGES = {
    "exit_feed_operator_required": "Sign in again on this computer to change the price feed.",
    "exit_feed_policy_required": "Choose an account, how long and how often.",
    "exit_feed_policy_invalid": "Choose a connected account, up to 24 hours, every 1 to 60 seconds.",
    "exit_feed_revision_changed": "The price feed changed in another window. Reload and try again.",
    "exit_feed_revision_invalid": "The price feed changed in another window. Reload and try again.",
    "exit_feed_not_granted": "The price feed is already off.",
    "exit_feed_request_invalid": "The request was not understood.",
    "exit_feed_unavailable": "The price feed is unavailable. Restart FlintTrade and try again.",
}


def _error(exc: ExitFeedError) -> Any:
    status = 503 if exc.code.endswith("_unavailable") else 403 if exc.code.endswith("_required") else 400
    message = _MESSAGES.get(exc.code, "The price feed could not be changed.")
    return jsonify(status="error", code=exc.code, message=message), status


@practice_exit_feed_bp.get("")
def feed_readback() -> Any:
    try:
        _operator()
        return jsonify(status="success", data=_owner().readback())
    except ExitFeedError as exc:
        return _error(exc)


@practice_exit_feed_bp.post("")
def feed_configure() -> Any:
    from .protection_routes import _body

    try:
        who, subject = _operator()
        body = _body()
        if set(body) != {"expected_revision", "policy"}:
            raise ExitFeedError("exit_feed_request_invalid")
        data = _owner().configure(body["policy"], body["expected_revision"], subject=subject, actor=who.actor_ref)
        return jsonify(status="success", data=data), 201
    except ExitFeedError as exc:
        return _error(exc)
    except (ValueError, TypeError):
        return _error(ExitFeedError("exit_feed_request_invalid"))


@practice_exit_feed_bp.post("/revoke")
def feed_revoke() -> Any:
    from .protection_routes import _body

    try:
        _operator()
        body = _body()
        if set(body) != {"expected_revision"}:
            raise ExitFeedError("exit_feed_request_invalid")
        return jsonify(status="success", data=_owner().revoke(body["expected_revision"]))
    except ExitFeedError as exc:
        return _error(exc)
    except (ValueError, TypeError):
        return _error(ExitFeedError("exit_feed_request_invalid"))


@practice_exit_feed_bp.after_request
def _no_store(response: Any) -> Any:
    response.headers["Cache-Control"] = "no-store"
    return response


def install_practice_exit_feed(app: Flask, workspace: Path) -> PracticeExitFeed:
    """Install the owner and its routes. The worker starts only for a current grant."""
    existing = app.config.get("PRACTICE_EXIT_FEED")
    if existing is not None:
        if type(existing) is not PracticeExitFeed or existing.workspace != Path(workspace):
            raise ValueError("Practice exit feed owner conflict")
        return existing
    owner = PracticeExitFeed(app, workspace)
    app.config["PRACTICE_EXIT_FEED"] = owner
    app.register_blueprint(practice_exit_feed_bp)
    try:
        if owner._current(owner._read()[1]) is not None:
            owner.start()
    except Exception:
        logger.exception("Practice exit feed grant could not be read at startup")
    return owner
