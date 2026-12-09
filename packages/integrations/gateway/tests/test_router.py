"""BrokerRouter safety-enforcement tests (broker-adapter-contract §8).

The router must refuse to dispatch a broker write unless the presented
SafetyContext verifies against THIS order / mode / jti / actor / resolved
adapter (contract §8.0) and its one-shot gate has not already been consumed.
"""

from __future__ import annotations

import asyncio
import time
import types
from datetime import datetime, timezone

import pytest

from flinttrade_core.exceptions import BrokerError, SafetyBypassError
from flinttrade_core.order_rules import OrderBudgetExceeded, order_rate_exceeded
from flinttrade_engine.local_state_provider import (
    DISPATCH_OUTCOME_UNKNOWN,
    OrderLifecycleLedger,
)
from flinttrade_engine.request_context import RequestContext
from flinttrade_engine.safety import (
    EMERGENCY_INTENT_SOURCE,
    SafetyContext,
    set_safety_gate_secret,
)
from flinttrade_gateway.brokers._base import Session
from flinttrade_gateway.brokers.dhan import _ROUTER_TOKEN
from flinttrade_gateway.rate_limiter import BrokerRateLimiter, order_venue
from flinttrade_gateway.router import BrokerRouter

SECRET = b"0123456789abcdef0123456789abcdef"


@pytest.fixture(autouse=True)
def _bind_secret() -> None:
    set_safety_gate_secret(SECRET)


class _FakeAdapter:
    """Minimal adapter that only fires when handed the router token."""

    def __init__(self) -> None:
        self.placed: list[object] = []
        self.modified: list[tuple] = []
        self.cancelled: list[str] = []

    async def place_order(self, session, order, *, _router_token=None):
        if _router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter write method called outside BrokerRouter")
        self.placed.append(order)
        return "BROKER-OID-1"

    async def modify_order(self, session, order_id, changes, *, _router_token=None):
        if _router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter write method called outside BrokerRouter")
        self.modified.append((order_id, changes))
        return None

    async def cancel_order(self, session, order_id, *, _router_token=None):
        if _router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter write method called outside BrokerRouter")
        self.cancelled.append(order_id)
        return None


class _SequencedAdapter(_FakeAdapter):
    def __init__(self, events: list[str], *, place_error: Exception | None = None) -> None:
        super().__init__()
        self._events = events
        self._place_error = place_error

    async def place_order(self, session, order, *, _router_token=None):
        self._events.append("adapter")
        if self._place_error is not None:
            raise self._place_error
        return await super().place_order(session, order, _router_token=_router_token)


class _CancellingAdapter(_FakeAdapter):
    """Raise task cancellation only after the router token reaches the adapter."""

    def __init__(self) -> None:
        super().__init__()
        self.started: list[str] = []

    async def _cancel(self, operation: str, router_token: object | None) -> None:
        if router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter write method called outside BrokerRouter")
        self.started.append(operation)
        raise asyncio.CancelledError

    async def place_order(self, session, order, *, _router_token=None):
        await self._cancel("place_order", _router_token)

    async def modify_order(self, session, order_id, changes, *, _router_token=None):
        await self._cancel("modify_order", _router_token)

    async def cancel_order(self, session, order_id, *, _router_token=None):
        await self._cancel("cancel_order", _router_token)

    async def place_multi_order(self, session, orders, *, _router_token=None):
        await self._cancel("place_multi_order", _router_token)

    async def place_reducing_order(self, session, order, *, _router_token=None):
        await self._cancel("place_reducing_order", _router_token)

    async def modify_forever(self, session, order_id, changes, *, _router_token=None):
        await self._cancel("modify_forever", _router_token)


class _EmergencyPreflightAdapter(_FakeAdapter):
    def __init__(self, events: list[str], *, fail: bool = True) -> None:
        super().__init__()
        self.events = events
        self.fail = fail
        self.preflight_payloads: list[object] = []

    async def preflight_emergency_write(self, session, *, verb, payload, _router_token=None):
        if _router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter emergency preflight called outside BrokerRouter")
        self.events.append(f"preflight:{verb}")
        self.preflight_payloads.append(payload)
        if self.fail:
            raise BrokerError("snapshot changed")

    async def cancel_order(self, session, order_id, *, _router_token=None):
        self.events.append("adapter:cancel_order")
        await super().cancel_order(session, order_id, _router_token=_router_token)

    async def place_reducing_order(self, session, payload, *, _router_token=None):
        if _router_token is not _ROUTER_TOKEN:
            raise SafetyBypassError("adapter write method called outside BrokerRouter")
        self.events.append("adapter:place_reducing_order")
        return "EXIT-1"


class _LifecycleStore:
    def __init__(
        self,
        events: list[str] | None = None,
        *,
        prepare_error: Exception | None = None,
        acknowledge_error: Exception | None = None,
    ) -> None:
        self.events = events if events is not None else []
        self.prepare_error = prepare_error
        self.acknowledge_error = acknowledge_error
        self.critical = False
        self.resolved_attempts: set[str] = set()

    def assert_write_ready(self) -> None:
        self.events.append("ready")
        if self.critical:
            raise RuntimeError("ledger requires reconciliation")

    def prepare_dispatch(self, **kwargs) -> str:
        self.events.append(f"prepare:{kwargs['operation']}")
        if self.prepare_error is not None:
            raise self.prepare_error
        return "ATTEMPT-1"

    def mark_invoked(self, attempt_id: str) -> None:
        assert attempt_id == "ATTEMPT-1"
        self.events.append("invoked")

    def acknowledge(self, attempt_id: str, result) -> None:
        assert attempt_id == "ATTEMPT-1"
        self.events.append(f"acknowledged:{result}")
        if self.acknowledge_error is not None:
            raise self.acknowledge_error

    def mark_failed_before_invoke(self, attempt_id: str, error_kind: str) -> None:
        assert attempt_id == "ATTEMPT-1"
        self.events.append(f"failed-before:{error_kind}")

    def mark_outcome_unknown(self, attempt_id: str, error_kind: str) -> None:
        assert attempt_id == "ATTEMPT-1"
        self.events.append(f"outcome-unknown:{error_kind}")
        self.critical = True

    def mark_health_critical(self, reason: str) -> None:
        self.events.append(f"critical:{reason}")
        self.critical = True

    def is_outcome_resolved(self, attempt_id: str) -> bool:
        return attempt_id in self.resolved_attempts

    def outcome_resolution_binding(self, attempt_id: str) -> dict[str, str] | None:
        if attempt_id not in self.resolved_attempts:
            return None
        return {
            "attempt_id": attempt_id,
            "resolution_id": "RESOLUTION-1",
            "selector": "dhan:acct-1",
            "status": "PENDING_ROUTER_CLEAR",
        }

class _BlockingLimiter:
    """Hold a write after verification so callers can mutate their objects."""

    def __init__(self) -> None:
        self.entered = asyncio.Event()
        self.release = asyncio.Event()

    async def acquire(self, _broker_id: str, _kind: str, **_kwargs: object) -> None:
        self.entered.set()
        await self.release.wait()


def _session(read_only: bool = False) -> Session:
    return Session(
        access_token="tok",
        expires_at=datetime.now(tz=timezone.utc).timestamp() + 3600,
        account_id="acct-1",
        adapter_id="dhan",
        read_only_until_at=(datetime.now(tz=timezone.utc).timestamp() + 3600) if read_only else None,
    )


def _order(symbol: str = "RELIANCE") -> object:
    return types.SimpleNamespace(symbol=symbol, quantity=10, side="BUY", exchange="NSE")


def _request_ctx(*, intent_source: str | None = None) -> RequestContext:
    return RequestContext(
        jti="jti-1",
        actor_type="human",
        actor_id="user-1",
        mode="live",
        intent_source=intent_source,
    )


def _router(
    adapter: _FakeAdapter,
    *,
    read_only: bool = False,
    consume_gate=None,
    rate_limiter=None,
    lifecycle_store=None, backend_lease_factory
) -> BrokerRouter:
    return BrokerRouter(
        {"dhan": adapter},
        lambda _ctx, _aid, _acct: _session(read_only=read_only),
        consume_gate=consume_gate,
        rate_limiter=rate_limiter,
        lifecycle_store=lifecycle_store, backend_lease_proof=backend_lease_factory()
    )


def _mint(order, *, backend_lease_factory, **over) -> SafetyContext:
    kwargs = dict(mode="live", user_jti="jti-1", adapter_id="dhan", account_id="acct-1", actor_type="human")
    kwargs.update(over)
    return SafetyContext.mint(order, **kwargs, backend_lease_proof=backend_lease_factory())


async def test_place_order_dispatches_with_valid_context(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, backend_lease_factory=backend_lease_factory)
    order = _order()
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    result = await router.place_order(
        _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx
    )
    assert result == "BROKER-OID-1"
    assert adapter.placed == [order]


async def test_place_order_records_exact_invocation_boundary_and_acknowledgement(*, backend_lease_factory) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events)
    adapter = _SequencedAdapter(events)
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    order = _order()

    result = await router.place_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=order,
        safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    )

    assert result == "BROKER-OID-1"
    assert events == [
        "ready",
        "prepare:place_order",
        "invoked",
        "adapter",
        "acknowledged:BROKER-OID-1",
    ]


async def test_lifecycle_prepare_failure_prevents_adapter_invocation(*, backend_lease_factory) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events, prepare_error=OSError("disk unavailable"))
    adapter = _SequencedAdapter(events)
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    order = _order()

    with pytest.raises(SafetyBypassError, match="lifecycle ledger"):
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )

    assert "adapter" not in events


async def test_adapter_exception_after_invocation_is_recorded_as_unknown_outcome(*, backend_lease_factory) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events)
    adapter = _SequencedAdapter(events, place_error=TimeoutError("response lost"))
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    order = _order()

    with pytest.raises(TimeoutError, match="response lost"):
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )

    assert events[-1] == "outcome-unknown:TimeoutError"


@pytest.mark.parametrize("operation", ["place_order", "modify_order", "cancel_order"])
async def test_direct_adapter_cancellation_is_durably_recorded_as_unknown_outcome(
    operation: str,
    tmp_path, *, backend_lease_factory
) -> None:
    adapter = _CancellingAdapter()
    lifecycle = OrderLifecycleLedger(ledger_path=tmp_path / "order-lifecycle.sqlite3")
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)

    if operation == "place_order":
        order = _order()
        dispatch = router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )
    elif operation == "modify_order":
        order = {"_op": "modify", "order_id": "OID-1", "price": "100"}
        dispatch = router.modify_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id="OID-1",
            changes={"price": "100"},
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )
    else:
        order = {"_op": "cancel", "order_id": "OID-1"}
        dispatch = router.cancel_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id="OID-1",
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )

    with pytest.raises(asyncio.CancelledError):
        await dispatch

    assert adapter.started == [operation]
    attempts = lifecycle.list_dispatch_attempts()
    assert len(attempts) == 1
    assert attempts[0]["dispatch_state"] == DISPATCH_OUTCOME_UNKNOWN
    assert attempts[0]["error_kind"] == "CancelledError"


@pytest.mark.parametrize(
    ("verb", "payload", "intent_source"),
    [
        (
            "place_multi_order",
            {"_op": "place_multi_order", "orders": [{"symbol": "RELIANCE", "quantity": 1}]},
            None,
        ),
        (
            "place_reducing_order",
            {"_op": "place_reducing_order", "symbol": "NIFTY", "quantity": 1},
            EMERGENCY_INTENT_SOURCE,
        ),
        (
            "modify_forever",
            {"_op": "modify_forever", "order_id": "GTT-1", "changes": {"price": "100"}},
            None,
        ),
    ],
)
async def test_extended_adapter_cancellation_is_durably_recorded_as_unknown_outcome(
    verb: str,
    payload: dict[str, object],
    intent_source: str | None,
    tmp_path, *, backend_lease_factory
) -> None:
    adapter = _CancellingAdapter()
    lifecycle = OrderLifecycleLedger(ledger_path=tmp_path / "order-lifecycle.sqlite3")
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    request_ctx = _request_ctx(intent_source=intent_source)

    with pytest.raises(asyncio.CancelledError):
        await router.execute_gated(
            request_ctx,
            verb=verb,
            payload=payload,
            safety_ctx=_mint(payload, intent_source=intent_source, backend_lease_factory=backend_lease_factory),
            adapter_id="dhan",
            account_id="acct-1",
        )

    assert adapter.started == [verb]
    attempts = lifecycle.list_dispatch_attempts()
    assert len(attempts) == 1
    assert attempts[0]["dispatch_state"] == DISPATCH_OUTCOME_UNKNOWN
    assert attempts[0]["error_kind"] == "CancelledError"


async def test_post_invocation_ledger_failure_returns_ack_but_blocks_next_normal_write(*, backend_lease_factory) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events, acknowledge_error=OSError("disk full"))
    adapter = _SequencedAdapter(events)
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    order = _order()

    assert await router.place_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=order,
        safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    ) == "BROKER-OID-1"

    lifecycle.acknowledge_error = None
    with pytest.raises(SafetyBypassError, match="lifecycle ledger"):
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )
    assert events.count("adapter") == 1
    assert "outcome-unknown:OSError" in events
    assert "critical:OSError" not in events


async def test_router_clears_only_the_exact_durably_resolved_lifecycle_fault(*, backend_lease_factory) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events)
    adapter = _SequencedAdapter(events, place_error=TimeoutError("response lost"))
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    order = _order()

    with pytest.raises(TimeoutError, match="response lost"):
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )

    lifecycle.critical = False
    lifecycle.resolved_attempts.add("ATTEMPT-1")
    with pytest.raises(SafetyBypassError, match="not durably resolved"):
        router.clear_lifecycle_fault(
            "DIFFERENT-ATTEMPT",
            resolution_id="RESOLUTION-1",
            selector="dhan:acct-1",
        )

    adapter._place_error = None
    with pytest.raises(SafetyBypassError, match="requires reconciliation"):
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
        )

    receipt = router.clear_lifecycle_fault(
        "ATTEMPT-1",
        resolution_id="RESOLUTION-1",
        selector="dhan:acct-1",
    )
    assert receipt is not None
    assert router.verify_lifecycle_fault_clear(
        receipt,
        resolution_id="RESOLUTION-1",
        attempt_id="ATTEMPT-1",
        selector="dhan:acct-1",
    )
    assert not router.verify_lifecycle_fault_clear(
        receipt,
        resolution_id="RESOLUTION-1",
        attempt_id="ATTEMPT-1",
        selector="dhan:other",
    )
    assert await router.place_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=order,
        safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    ) == "BROKER-OID-1"


async def test_place_order_dispatches_detached_snapshot_after_throttle(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    limiter = _BlockingLimiter()
    router = _router(adapter, rate_limiter=limiter, backend_lease_factory=backend_lease_factory)
    order = types.SimpleNamespace(
        symbol="RELIANCE",
        quantity=10,
        side="BUY",
        exchange="NSE",
        metadata={"limits": {"price": "100"}},
    )
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)

    dispatch = asyncio.create_task(
        router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            safety_ctx=ctx,
        )
    )
    await limiter.entered.wait()
    order.symbol = "TAMPERED"
    order.metadata["limits"]["price"] = "999"
    limiter.release.set()

    assert await dispatch == "BROKER-OID-1"
    dispatched = adapter.placed[0]
    assert dispatched is not order
    assert dispatched.symbol == "RELIANCE"
    assert dispatched.metadata == {"limits": {"price": "100"}}


async def test_rate_limiter_throttle_runs_before_dispatch(*, backend_lease_factory) -> None:
    """The router throttles BELOW the gate — acquire() runs after verify, before
    the broker call, and can only delay (never bypass) a dispatch."""
    class _SpyLimiter:
        def __init__(self) -> None:
            self.acquired: list[tuple[str, str, str | None]] = []

        async def acquire(self, broker_id: str, kind: str, *, exchange: str | None = None) -> None:
            self.acquired.append((broker_id, kind, exchange))

    adapter = _FakeAdapter()
    limiter = _SpyLimiter()
    router = BrokerRouter(
        {"dhan": adapter},
        lambda _ctx, _aid, _acct: _session(),
        rate_limiter=limiter, backend_lease_proof=backend_lease_factory()
    )
    order = _order()
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    await router.place_order(_request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx)
    assert limiter.acquired == [("dhan", "order", order.exchange)]
    assert adapter.placed == [order]  # throttle did not block the (gated) dispatch


async def test_place_order_rejects_adapter_mismatch(*, backend_lease_factory) -> None:
    """A ctx minted for 'dhan' must not fire when the order resolves to 'upstox'."""
    adapter = _FakeAdapter()
    router = BrokerRouter(
        {"dhan": adapter, "upstox": adapter},
        lambda _ctx, _aid, _acct: _session(), backend_lease_proof=backend_lease_factory()
    )
    order = _order()
    ctx = _mint(order, adapter_id="dhan", backend_lease_factory=backend_lease_factory)
    with pytest.raises(SafetyBypassError, match="verification failed"):
        await router.place_order(
            _request_ctx(), adapter_id="upstox", account_id="acct-1", order=order, safety_ctx=ctx
        )
    assert adapter.placed == []


async def test_place_order_rejects_consumed_gate(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, consume_gate=lambda _gate_id: False, backend_lease_factory=backend_lease_factory)
    order = _order()
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    with pytest.raises(SafetyBypassError, match="already consumed"):
        await router.place_order(
            _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx
        )
    assert adapter.placed == []


async def test_place_order_rejects_read_only_session(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, read_only=True, backend_lease_factory=backend_lease_factory)
    order = _order()
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    with pytest.raises(SafetyBypassError, match="read-only"):
        await router.place_order(
            _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx
        )
    assert adapter.placed == []


async def test_gate_consumed_exactly_once(*, backend_lease_factory) -> None:
    """Second dispatch of the same gate_id must fail (one-shot)."""
    adapter = _FakeAdapter()
    consumed: set[str] = set()

    def consume(gate_id: str) -> bool:
        if gate_id in consumed:
            return False
        consumed.add(gate_id)
        return True

    router = _router(adapter, consume_gate=consume, backend_lease_factory=backend_lease_factory)
    order = _order()
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    assert await router.place_order(
        _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx
    ) == "BROKER-OID-1"
    with pytest.raises(SafetyBypassError, match="already consumed"):
        await router.place_order(
            _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, safety_ctx=ctx
        )
    assert adapter.placed == [order]


# ---------------------------------------------------------------------------
# modify_order / cancel_order — same verify-then-consume gate as place_order
# ---------------------------------------------------------------------------


async def test_modify_order_dispatches_with_valid_context(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, backend_lease_factory=backend_lease_factory)
    order = {"_op": "modify", "order_id": "OID-1", "price": "100"}
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    await router.modify_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=order,
        order_id="OID-1",
        changes={"price": "100"},
        safety_ctx=ctx,
    )
    assert adapter.modified == [("OID-1", {"price": "100"})]


async def test_modify_order_dispatches_only_signed_detached_values_after_throttle(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    limiter = _BlockingLimiter()
    router = _router(adapter, rate_limiter=limiter, backend_lease_factory=backend_lease_factory)
    nested = {"levels": [{"price": "100"}]}
    order = {"_op": "modify", "order_id": "OID-1", "metadata": nested}
    changes = {"metadata": nested}
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)

    dispatch = asyncio.create_task(
        router.modify_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id="OID-1",
            changes=changes,
            safety_ctx=ctx,
        )
    )
    await limiter.entered.wait()
    order["order_id"] = "TAMPERED"
    nested["levels"][0]["price"] = "999"
    changes["unsigned"] = True
    limiter.release.set()

    await dispatch
    assert adapter.modified == [
        ("OID-1", {"metadata": {"levels": [{"price": "100"}]}}),
    ]


@pytest.mark.parametrize(
    ("order", "order_id", "changes", "match"),
    [
        ({"_op": "cancel", "order_id": "OID-1", "price": "100"}, "OID-1", {"price": "100"}, "_op"),
        ({"_op": "modify", "order_id": "OID-1", "price": "100"}, "OID-2", {"price": "100"}, "order_id"),
        ({"_op": "modify", "order_id": "OID-1", "price": "100"}, "OID-1", {"price": "999"}, "changes"),
    ],
)
async def test_modify_order_rejects_unsigned_compatibility_values_before_gate_consumption(
    order: dict[str, object],
    order_id: str,
    changes: dict[str, object],
    match: str, *, backend_lease_factory
) -> None:
    consumed: list[str] = []
    adapter = _FakeAdapter()
    router = _router(adapter, consume_gate=lambda gate_id: consumed.append(gate_id) or True, backend_lease_factory=backend_lease_factory)
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)

    with pytest.raises(SafetyBypassError, match=match):
        await router.modify_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id=order_id,
            changes=changes,
            safety_ctx=ctx,
        )

    assert consumed == []
    assert adapter.modified == []


async def test_modify_order_rejects_consumed_gate(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, consume_gate=lambda _gate_id: False, backend_lease_factory=backend_lease_factory)
    order = {"_op": "modify", "order_id": "OID-1"}
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    with pytest.raises(SafetyBypassError, match="already consumed"):
        await router.modify_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id="OID-1",
            changes={},
            safety_ctx=ctx,
        )
    assert adapter.modified == []


async def test_cancel_order_dispatches_with_valid_context(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, backend_lease_factory=backend_lease_factory)
    order = {"_op": "cancel", "order_id": "OID-9"}
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    await router.cancel_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=order,
        order_id="OID-9",
        safety_ctx=ctx,
    )
    assert adapter.cancelled == ["OID-9"]


@pytest.mark.parametrize("path", ["cancel", "execute"])
async def test_emergency_preflight_runs_on_detached_signed_payload_before_invocation_callback(
    path: str,
    backend_lease_factory,
) -> None:
    events: list[str] = []
    lifecycle = _LifecycleStore(events)
    adapter = _EmergencyPreflightAdapter(events)
    router = _router(adapter, lifecycle_store=lifecycle, backend_lease_factory=backend_lease_factory)
    request_ctx = _request_ctx(intent_source=EMERGENCY_INTENT_SOURCE)
    invoked: list[bool] = []
    if path == "cancel":
        payload = {
            "_op": "cancel_order",
            "order_id": "OID-9",
            "metadata": {"digest": "a" * 64},
        }
        context = _mint(
            payload,
            backend_lease_factory=backend_lease_factory,
            intent_source=EMERGENCY_INTENT_SOURCE,
        )
        dispatch = router.cancel_order(
            request_ctx,
            adapter_id="dhan",
            account_id="acct-1",
            order=payload,
            order_id="OID-9",
            safety_ctx=context,
            on_adapter_invoke=lambda: invoked.append(True),
        )
    else:
        payload = {
            "_op": "place_reducing_order",
            "symbol": "NIFTY",
            "quantity": "1",
            "metadata": {"digest": "a" * 64},
        }
        context = _mint(
            payload,
            backend_lease_factory=backend_lease_factory,
            intent_source=EMERGENCY_INTENT_SOURCE,
        )
        dispatch = router.execute_gated(
            request_ctx,
            verb="place_reducing_order",
            payload=payload,
            safety_ctx=context,
            adapter_id="dhan",
            account_id="acct-1",
            on_adapter_invoke=lambda: invoked.append(True),
        )

    with pytest.raises(BrokerError, match="snapshot changed"):
        await dispatch

    assert invoked == []
    assert len(adapter.preflight_payloads) == 1
    seen = adapter.preflight_payloads[0]
    assert seen == payload and seen is not payload and seen["metadata"] is not payload["metadata"]
    assert not adapter.cancelled
    assert not any(event.startswith("adapter:") for event in events)
    assert events == [
        f"prepare:{'cancel_order' if path == 'cancel' else 'place_reducing_order'}",
        f"preflight:{'cancel_order' if path == 'cancel' else 'place_reducing_order'}",
        "failed-before:BrokerError",
    ]


async def test_normal_cancel_does_not_run_emergency_preflight(*, backend_lease_factory) -> None:
    events: list[str] = []
    adapter = _EmergencyPreflightAdapter(events)
    router = _router(adapter, backend_lease_factory=backend_lease_factory)
    payload = {"_op": "cancel", "order_id": "OID-9"}

    await router.cancel_order(
        _request_ctx(),
        adapter_id="dhan",
        account_id="acct-1",
        order=payload,
        order_id="OID-9",
        safety_ctx=_mint(payload, backend_lease_factory=backend_lease_factory),
    )

    assert adapter.preflight_payloads == []
    assert adapter.cancelled == ["OID-9"]
    assert events == ["adapter:cancel_order"]


@pytest.mark.parametrize(
    ("order", "order_id", "match"),
    [
        ({"_op": "modify", "order_id": "OID-9"}, "OID-9", "_op"),
        ({"_op": "cancel", "order_id": "OID-9"}, "OID-8", "order_id"),
        ({"_op": "cancel"}, "", "order_id"),
        ({"_op": "cancel", "order_id": 9}, "9", "order_id"),
        ({"_op": "cancel", "order_id": " OID-9 "}, " OID-9 ", "order_id"),
        ({"_op": "cancel", "order_id": "OID 9"}, "OID 9", "order_id"),
        ({"_op": "cancel", "order_id": "OID\n9"}, "OID\n9", "order_id"),
    ],
)
async def test_cancel_order_rejects_invalid_signed_identity_before_gate_consumption(
    order: dict[str, object],
    order_id: str,
    match: str, *, backend_lease_factory
) -> None:
    consumed: list[str] = []
    adapter = _FakeAdapter()
    router = _router(adapter, consume_gate=lambda gate_id: consumed.append(gate_id) or True, backend_lease_factory=backend_lease_factory)
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)

    with pytest.raises(SafetyBypassError, match=match):
        await router.cancel_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id=order_id,
            safety_ctx=ctx,
        )

    assert consumed == []
    assert adapter.cancelled == []


async def test_cancel_order_rejects_read_only_session(*, backend_lease_factory) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, read_only=True, backend_lease_factory=backend_lease_factory)
    order = {"_op": "cancel", "order_id": "OID-9"}
    ctx = _mint(order, backend_lease_factory=backend_lease_factory)
    with pytest.raises(SafetyBypassError, match="read-only"):
        await router.cancel_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=order,
            order_id="OID-9",
            safety_ctx=ctx,
        )
    assert adapter.cancelled == []


class _ExchangeSpyLimiter:
    def __init__(self) -> None:
        self.orders: list[str | None] = []

    async def acquire(self, _broker_id: str, kind: str, *, exchange: str | None = None) -> None:
        if kind == "order":
            self.orders.append(exchange)


async def _place(router: BrokerRouter, exchange: str, *, backend_lease_factory) -> str:
    order = types.SimpleNamespace(symbol="NIFTY26DEC24000CE", quantity=65, side="BUY", exchange=exchange)
    return await router.place_order(
        _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order,
        safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    )


async def _modify(router: BrokerRouter, order_id: str, *, backend_lease_factory) -> None:
    order = {"_op": "modify", "order_id": order_id, "price": "100"}
    await router.modify_order(
        _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, order_id=order_id,
        changes={"price": "100"}, safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    )


async def _cancel(router: BrokerRouter, order_id: str, *, backend_lease_factory) -> None:
    order = {"_op": "cancel", "order_id": order_id}
    await router.cancel_order(
        _request_ctx(), adapter_id="dhan", account_id="acct-1", order=order, order_id=order_id,
        safety_ctx=_mint(order, backend_lease_factory=backend_lease_factory),
    )


async def test_modify_and_cancel_of_an_nfo_order_use_the_nse_budget(*, backend_lease_factory) -> None:
    clock = types.SimpleNamespace(now=0.0)

    async def _sleep(seconds: float) -> None:
        clock.now += seconds

    limiter = BrokerRateLimiter({}, clock=lambda: clock.now, sleep=_sleep)
    router = _router(_FakeAdapter(), rate_limiter=limiter, backend_lease_factory=backend_lease_factory)
    order_id = await _place(router, "NFO", backend_lease_factory=backend_lease_factory)
    await _modify(router, order_id, backend_lease_factory=backend_lease_factory)
    await _cancel(router, order_id, backend_lease_factory=backend_lease_factory)

    order_buckets = {key[2]: bucket.tokens for key, bucket in limiter._buckets.items() if key[1] == "order"}
    assert order_buckets == {"NSE": pytest.approx(7.0)}


async def test_cancel_of_a_bfo_order_uses_the_bse_budget(*, backend_lease_factory) -> None:
    limiter = _ExchangeSpyLimiter()
    router = _router(_FakeAdapter(), rate_limiter=limiter, backend_lease_factory=backend_lease_factory)
    order_id = await _place(router, "BFO", backend_lease_factory=backend_lease_factory)
    await _cancel(router, order_id, backend_lease_factory=backend_lease_factory)
    assert limiter.orders == ["BFO", "BFO"]
    assert order_venue(limiter.orders[-1]) == "BSE"


async def test_cancel_of_an_unknown_order_spends_both_nse_and_bse(*, backend_lease_factory) -> None:
    clock = types.SimpleNamespace(now=0.0)

    async def _sleep(seconds: float) -> None:
        clock.now += seconds

    limiter = BrokerRateLimiter({}, clock=lambda: clock.now, sleep=_sleep)
    router = _router(_FakeAdapter(), rate_limiter=limiter, backend_lease_factory=backend_lease_factory)
    await _cancel(router, "OID-NOT-PLACED-HERE", backend_lease_factory=backend_lease_factory)

    order_buckets = {key[2]: bucket.tokens for key, bucket in limiter._buckets.items() if key[1] == "order"}
    assert order_buckets == {"NSE": pytest.approx(9.0), "BSE": pytest.approx(9.0)}


async def test_live_modify_and_cancel_throttle_refusals_use_action_messages(
    *, backend_lease_factory
) -> None:
    class _RefuseLimiter:
        def admit_order(self, broker_id: str, *, exchange=None, action: str = "place") -> None:
            raise order_rate_exceeded(action=action)

    adapter = _FakeAdapter()
    router = _router(adapter, rate_limiter=_RefuseLimiter(), backend_lease_factory=backend_lease_factory)

    place_order = _order()
    with pytest.raises(OrderBudgetExceeded) as place:
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=place_order,
            safety_ctx=_mint(place_order, backend_lease_factory=backend_lease_factory),
        )
    assert str(place.value) == (
        "Regulation · Not placed. Limit is 10 orders per second per exchange. Retry in 1 second."
    )

    with pytest.raises(OrderBudgetExceeded) as modify:
        await _modify(router, "OID-1", backend_lease_factory=backend_lease_factory)
    assert str(modify.value) == (
        "Regulation · Not modified. Limit is 10 orders per second per exchange. Retry in 1 second."
    )

    with pytest.raises(OrderBudgetExceeded) as cancel:
        await _cancel(router, "OID-1", backend_lease_factory=backend_lease_factory)
    assert str(cancel.value) == (
        "Regulation · Not cancelled. Limit is 10 orders per second per exchange. Retry in 1 second."
    )
    assert adapter.placed == []
    assert adapter.modified == []
    assert adapter.cancelled == []


async def test_dhan_order_budget_names_the_refused_action_and_never_refuses_a_cancel(
    *, backend_lease_factory
) -> None:
    adapter = _FakeAdapter()
    router = _router(adapter, backend_lease_factory=backend_lease_factory)
    for _ in range(10):
        router._order_budget.record("dhan", now=time.monotonic())

    place_order = _order()
    with pytest.raises(OrderBudgetExceeded) as place:
        await router.place_order(
            _request_ctx(),
            adapter_id="dhan",
            account_id="acct-1",
            order=place_order,
            safety_ctx=_mint(place_order, backend_lease_factory=backend_lease_factory),
        )
    assert str(place.value) == "Dhan · Not placed. Limit is 10 orders per second. Retry in 1 second."

    with pytest.raises(OrderBudgetExceeded) as modify:
        await _modify(router, "OID-1", backend_lease_factory=backend_lease_factory)
    assert str(modify.value) == "Dhan · Not modified. Limit is 10 orders per second. Retry in 1 second."
    assert adapter.placed == []
    assert adapter.modified == []

    await _cancel(router, "OID-1", backend_lease_factory=backend_lease_factory)
    assert adapter.cancelled == ["OID-1"]
