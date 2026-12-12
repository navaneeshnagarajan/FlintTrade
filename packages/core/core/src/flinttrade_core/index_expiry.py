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


def last_weekday_of_month(year: int, month: int, weekday: int) -> date:
    """Return the last given weekday (Monday is 0) of a calendar month."""
    if weekday not in range(7):
        raise ValueError(f"weekday must be 0..6, got {weekday}")
    following = date(year + month // 12, month % 12 + 1, 1)
    cursor = following - timedelta(days=1)
    while cursor.weekday() != weekday:
        cursor -= timedelta(days=1)
    return cursor


# NSE derivatives expire on Tuesday and BSE derivatives on Thursday.
EXPIRY_WEEKDAY_BY_EXCHANGE = {
    "NFO": NIFTY_WEEKLY_WEEKDAY,
    "NSE_FNO": NIFTY_WEEKLY_WEEKDAY,
    "BFO": SENSEX_WEEKLY_WEEKDAY,
    "BSE_FNO": SENSEX_WEEKLY_WEEKDAY,
}


def contract_expiry_date(expiry: str, exchange: str) -> date | None:
    """Return the expiry date of an option or future contract code.

    ``expiry`` is ``DDMMMYY`` (a dated weekly or monthly contract) or
    ``MMMYY`` (a monthly contract). A monthly code is the last expiry weekday
    of that month on its exchange, before any holiday move: a holiday only
    moves expiry earlier, so the date returned is never before the real one.
    ``None`` when the code or the exchange is not one of these.
    """
    from .symbol_utils import parse_expiry  # noqa: PLC0415

    text = str(expiry or "").strip().upper()
    if len(text) in (6, 7) and text[0].isdigit():
        try:
            return parse_expiry(text, formats=("DDMMMYY",))
        except ValueError:
            return None
    weekday = EXPIRY_WEEKDAY_BY_EXCHANGE.get(str(exchange or "").strip().upper())
    if weekday is None or len(text) != 5 or not text[3:].isdigit():
        return None
    try:
        first = parse_expiry("01" + text, formats=("DDMMMYY",))
    except ValueError:
        return None
    return last_weekday_of_month(first.year, first.month, weekday)
