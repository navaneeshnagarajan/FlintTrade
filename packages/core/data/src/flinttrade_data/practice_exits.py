"""Server-side Practice exits: stop loss, target and trailing stop.

The rules here are pure. :class:`~flinttrade_data.sandbox_engine.SandboxEngine`
stores the exits, feeds them live marks from ``process_tick`` and places the
exit fill in the same transaction that marks the exit as triggered, so an exit
fires at most once and still holds after a restart.

Two scopes exist:

* ``leg`` — one position (symbol, exchange, product). ``stop`` and ``target``
  are prices. ``trail`` is a distance in price points from the best price seen
  since the exit was set.
* ``position`` — a group of legs closed together. ``stop`` is the most combined
  open P&L may lose and ``target`` the combined open P&L to take, both in
  rupees. ``trail`` is a rupee give-back from the best combined P&L seen.

An exit is only an instruction to close what is open when it triggers. The
quantity is read at that moment, so a position that grew or partly closed is
closed in full, and a position that is already flat retires its exit.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

SCOPE_LEG = "leg"
SCOPE_POSITION = "position"

STATUS_ACTIVE = "ACTIVE"
STATUS_TRIGGERED = "TRIGGERED"
STATUS_CLOSED = "CLOSED"
STATUS_CANCELLED = "CANCELLED"

REASON_STOP = "stop"
REASON_TARGET = "target"
REASON_TRAIL = "trail"

EXIT_STRATEGY = "EXIT"

EXITS_DDL = """
CREATE TABLE IF NOT EXISTS exits (
    exit_id         TEXT PRIMARY KEY,
    scope           TEXT NOT NULL CHECK (scope IN ('leg', 'position')),
    legs            TEXT NOT NULL,
    side            INTEGER NOT NULL DEFAULT 0,
    stop            REAL,
    target          REAL,
    trail           REAL,
    trail_ref       REAL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE', 'TRIGGERED', 'CLOSED', 'CANCELLED')),
    reason          TEXT,
    trigger_value   REAL,
    exit_order_ids  TEXT NOT NULL DEFAULT '[]',
    created_at      REAL NOT NULL,
    updated_at      REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exits_status ON exits (status) WHERE status = 'ACTIVE';
"""


#: Fixed refusal sentences by code. Routes show these, never exception text.
REFUSALS: dict[str, str] = {
    "not_a_number": "Levels must be numbers.",
    "not_positive": "Levels must be above 0.",
    "nothing_set": "Set a stop loss, a target or a trailing stop.",
    "no_position": "No open position to protect.",
    "no_live_price": "Exits need a live price. Try again when the price updates.",
    "long_stop_above": "Stop loss must be below the live price for a long position.",
    "short_stop_below": "Stop loss must be above the live price for a short position.",
    "long_target_below": "Target must be above the live price for a long position.",
    "short_target_above": "Target must be below the live price for a short position.",
    "trail_too_wide": "Trailing stop must be smaller than the live price.",
    "pnl_past_stop": "Open P&L is already past that stop loss. Set one beyond it.",
    "pnl_past_target": "Open P&L is already past that target. Set one beyond it.",
    "bad_leg": "Each leg needs a symbol, an exchange and a product.",
    "no_legs": "Choose at least one open position.",
    "leg_not_open": "A chosen position is no longer open.",
    "leg_no_price": "A chosen position needs a live price. Try again when the price updates.",
    "not_active": "Only an active exit can be removed.",
    "not_found": "Exit not found.",
    "bad_scope": "Scope must be leg or position.",
}


class ExitRuleError(ValueError):
    """An exit that cannot be honoured.

    ``code`` names a fixed sentence in :data:`REFUSALS` for callers to show.
    The exception text may add detail, such as the live price, for logs.
    """

    def __init__(self, code: str, detail: str | None = None) -> None:
        self.code = code if code in REFUSALS else "nothing_set"
        super().__init__(detail or REFUSALS[self.code])


def refusal_sentence(exc: ExitRuleError) -> str:
    """The fixed sentence for a refusal code, never text taken from the exception."""
    for code, sentence in REFUSALS.items():
        if code == exc.code:
            return sentence
    return REFUSALS["nothing_set"]


def _optional_positive(value: Any, name: str) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ExitRuleError("not_a_number", f"{name} must be a number.")
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ExitRuleError("not_a_number", f"{name} must be a number.") from exc
    if not math.isfinite(number) or number <= 0:
        raise ExitRuleError("not_positive", f"{name} must be above 0.")
    return number


@dataclass(frozen=True)
class ExitLevels:
    """Validated levels for one exit. At least one is set."""

    stop: float | None
    target: float | None
    trail: float | None


def leg_levels(*, side: int, mark: float, stop: Any, target: Any, trail: Any) -> ExitLevels:
    """Validate a leg exit against the current mark.

    ``side`` is ``1`` for a long position and ``-1`` for a short one.
    """
    levels = ExitLevels(
        stop=_optional_positive(stop, "Stop loss"),
        target=_optional_positive(target, "Target"),
        trail=_optional_positive(trail, "Trailing stop"),
    )
    if levels.stop is None and levels.target is None and levels.trail is None:
        raise ExitRuleError("nothing_set")
    if side not in (1, -1):
        raise ExitRuleError("no_position")
    if not math.isfinite(mark) or mark <= 0:
        raise ExitRuleError("no_live_price")
    if levels.stop is not None:
        if side == 1 and levels.stop >= mark:
            raise ExitRuleError("long_stop_above", f"Stop loss must be below the live price {mark:.2f} for a long position.")
        if side == -1 and levels.stop <= mark:
            raise ExitRuleError("short_stop_below", f"Stop loss must be above the live price {mark:.2f} for a short position.")
    if levels.target is not None:
        if side == 1 and levels.target <= mark:
            raise ExitRuleError("long_target_below", f"Target must be above the live price {mark:.2f} for a long position.")
        if side == -1 and levels.target >= mark:
            raise ExitRuleError("short_target_above", f"Target must be below the live price {mark:.2f} for a short position.")
    if levels.trail is not None and levels.trail >= mark:
        raise ExitRuleError("trail_too_wide", f"Trailing stop must be smaller than the live price {mark:.2f}.")
    return levels


def position_levels(*, pnl: float, stop: Any, target: Any, trail: Any) -> ExitLevels:
    """Validate a position exit against the current combined open P&L."""
    levels = ExitLevels(
        stop=_optional_positive(stop, "Stop loss"),
        target=_optional_positive(target, "Target"),
        trail=_optional_positive(trail, "Trailing stop"),
    )
    if levels.stop is None and levels.target is None and levels.trail is None:
        raise ExitRuleError("nothing_set")
    if levels.stop is not None and pnl <= -levels.stop:
        raise ExitRuleError("pnl_past_stop", f"Open P&L is already {pnl:.2f}. Set a stop loss beyond it.")
    if levels.target is not None and pnl >= levels.target:
        raise ExitRuleError("pnl_past_target", f"Open P&L is already {pnl:.2f}. Set a target beyond it.")
    return levels


def leg_trail_ref(side: int, previous: float | None, mark: float) -> float:
    """Best price seen for a leg: the high for a long, the low for a short."""
    if previous is None:
        return mark
    return max(previous, mark) if side == 1 else min(previous, mark)


def leg_effective_stop(side: int, stop: float | None, trail: float | None, trail_ref: float | None) -> float | None:
    """The tighter of the fixed stop and the trailing stop, or ``None``."""
    trailing: float | None = None
    if trail is not None and trail_ref is not None:
        trailing = trail_ref - trail if side == 1 else trail_ref + trail
    candidates = [level for level in (stop, trailing) if level is not None]
    if not candidates:
        return None
    return max(candidates) if side == 1 else min(candidates)


def leg_trigger(
    *,
    side: int,
    mark: float,
    stop: float | None,
    target: float | None,
    trail: float | None,
    trail_ref: float | None,
) -> str | None:
    """Return why a leg exit fires at ``mark``, or ``None``.

    A stop is checked before a target, so a gap through both reads as a stop.
    """
    effective = leg_effective_stop(side, stop, trail, trail_ref)
    if effective is not None and ((side == 1 and mark <= effective) or (side == -1 and mark >= effective)):
        fixed_hit = stop is not None and ((side == 1 and mark <= stop) or (side == -1 and mark >= stop))
        return REASON_STOP if fixed_hit else REASON_TRAIL
    if target is not None and ((side == 1 and mark >= target) or (side == -1 and mark <= target)):
        return REASON_TARGET
    return None


def position_trigger(
    *,
    pnl: float,
    stop: float | None,
    target: float | None,
    trail: float | None,
    trail_ref: float | None,
) -> str | None:
    """Return why a position exit fires at combined open P&L ``pnl``, or ``None``."""
    if stop is not None and pnl <= -stop:
        return REASON_STOP
    if trail is not None and trail_ref is not None and pnl <= trail_ref - trail:
        return REASON_TRAIL
    if target is not None and pnl >= target:
        return REASON_TARGET
    return None
