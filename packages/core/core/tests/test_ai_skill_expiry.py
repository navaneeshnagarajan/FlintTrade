"""AI skill expiry days must follow the core index expiry rule."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

from flinttrade_core.index_expiry import (
    HOLIDAY_EXPIRY_NOTE,
    NIFTY_WEEKLY_WEEKDAY,
    SENSEX_WEEKLY_WEEKDAY,
    previous_trading_day,
    weekday_name,
)

_REPO = Path(__file__).resolve().parents[4]
_SKILLS = _REPO / "packages" / "services" / "ai" / "skills"
_NIFTY = weekday_name(NIFTY_WEEKLY_WEEKDAY)
_SENSEX = weekday_name(SENSEX_WEEKLY_WEEKDAY)


def _skill(name: str) -> str:
    return (_SKILLS / name).read_text(encoding="utf-8")


def test_expiry_day_trading_matches_the_core_rule() -> None:
    text = _skill("expiry_day_trading.md")
    assert f"**Weekly Nifty 50 (NSE):** Every {_NIFTY}" in text
    assert f"**Weekly Sensex (BSE):** Every {_SENSEX}" in text
    assert f"**Monthly NSE contracts:** Last {_NIFTY} of the month" in text
    assert f"**Monthly BSE contracts:** Last {_SENSEX} of the month" in text
    assert HOLIDAY_EXPIRY_NOTE in text


def test_indian_market_hours_matches_the_core_rule() -> None:
    text = _skill("indian_market_hours.md")
    assert f"**Weekly expiry:** {_NIFTY} for Nifty 50 (NSE), {_SENSEX} for Sensex (BSE)" in text
    assert f"**Monthly expiry:** Last {_NIFTY} of the month for NSE, last {_SENSEX} for BSE" in text
    assert HOLIDAY_EXPIRY_NOTE in text


def test_iron_condor_weekly_days_match_the_core_rule() -> None:
    text = _skill("iron_condor_management.md")
    assert f"({_NIFTY} for Nifty, {_SENSEX} for Sensex)" in text
    assert f"typical weekly ({_NIFTY} expiry)" in text


def test_a_closed_expiry_moves_to_the_previous_trading_day() -> None:
    scheduled = date(2026, 8, 3)
    while scheduled.weekday() != NIFTY_WEEKLY_WEEKDAY:
        scheduled += timedelta(days=1)
    assert previous_trading_day(scheduled, holidays=()) == scheduled
    shifted = previous_trading_day(scheduled, holidays={scheduled})
    assert shifted < scheduled
    assert shifted.weekday() < 5
    assert shifted == previous_trading_day(shifted, holidays=())
