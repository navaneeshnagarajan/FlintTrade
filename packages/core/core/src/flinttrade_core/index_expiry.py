"""Weekly and monthly expiry days for Nifty and Sensex.

Nifty weeklies fall on Tuesday and Sensex weeklies on Thursday. The monthly
contract is the last of that same weekday. A holiday moves the expiry to the
previous trading day.
"""

from __future__ import annotations

from calendar import day_name
from collections.abc import Collection
from datetime import date, timedelta

# Monday is 0, matching datetime.date.weekday.
NIFTY_WEEKLY_WEEKDAY = 1
SENSEX_WEEKLY_WEEKDAY = 3

HOLIDAY_EXPIRY_NOTE = (
    "If the expiry day is a trading holiday, expiry moves to the previous trading day"
)


def weekday_name(weekday: int) -> str:
    """English name of a weekday, Monday through Sunday."""
    if weekday not in range(7):
        raise ValueError(f"weekday must be 0..6, got {weekday}")
    return day_name[weekday]


def previous_trading_day(day: date, holidays: Collection[date] = ()) -> date:
    """Return day, or the previous weekday that is not a holiday."""
    closed = set(holidays)
    cursor = day
    while cursor.weekday() >= 5 or cursor in closed:
        cursor -= timedelta(days=1)
    return cursor
