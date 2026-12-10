"""One Practice market pricing rule for every place path.

Desk Order Pad and Settings → Practice Mode both reach
``POST /api/v1/orders/place``. A typed number is not a second rule. The fill
price is the live price, when the request marks ``price_basis`` as ``ltp``.
Any other MARKET order is refused with one plain sentence.

An F&O option outside the existing market-hours session is refused before
the live price is used. No Practice path fills at a sample, fixed reference
or stored price.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("flinttrade.data.practice_price")

PRICE_SOURCE_LTP = "ltp"

OPTION_PRICE_STALE = "Option prices go stale outside market hours. Try again when the market opens."


def practice_price_unavailable(symbol: str) -> str:
    """Plain refusal when a Practice market order has no live price to fill at."""
    from flinttrade_core.order_rules import table_messages  # noqa: PLC0415

    name = str(symbol).strip().upper() or "this symbol"
    return table_messages()["practice_price_unavailable"].format(symbol=name)


@dataclass(frozen=True)
class PracticeMarketPrice:
    """Resolved Practice MARKET fill at a live price."""

    price: float
    price_source: str


def practice_market_is_open(exchange: str, symbol: str) -> bool:
    """Whether the running scheduler's session, including its exit window, is active.

    Session times, exchange holidays, and broker special sessions stay on
    the scheduler already loaded into ``app.config["TIME_SCHEDULER"]``.
    A fresh clock has none of that calendar, so this does not build one.
    With no running scheduler the session is closed and an option is refused.
    An option price stays usable through square-off. A new order is still
    refused by admission when the entry gate has closed.
    """
    scheduler = _runtime_scheduler()
    if scheduler is None:
        return False
    try:
        return bool(scheduler.session_active(exchange, symbol=symbol or None))
    except Exception:
        logger.debug(
            "Practice market-hours check failed for %s %s",
            exchange,
            symbol,
            exc_info=True,
        )
        return False


def _runtime_scheduler() -> Any | None:
    """Return the app's populated scheduler, or nothing when it is missing."""
    try:
        from flask import current_app, has_app_context
    except Exception:
        return None
    if not has_app_context():
        return None
    scheduler = current_app.config.get("TIME_SCHEDULER")
    if not callable(getattr(scheduler, "session_active", None)):
        return None
    return scheduler


def resolve_practice_market_price(
    *,
    symbol: str,
    exchange: str = "",
    request_price: float,
    price_basis: str | None,
    market_open: Callable[[str, str], bool] | None = None,
) -> PracticeMarketPrice | str:
    """Resolve one Practice MARKET price, or return the plain refusal sentence.

    A positive request price counts only when ``price_basis`` is ``ltp``.
    Any other number on the request (including a price typed in Settings) is
    ignored so both place paths share this rule. Options outside market hours
    are refused even when a live price exists.
    """
    name = str(symbol).strip().upper()
    venue = str(exchange).strip().upper()
    if _is_option(name) and not _session_open(venue, name, market_open):
        return OPTION_PRICE_STALE

    basis = str(price_basis or "").strip().lower()
    try:
        quoted = float(request_price)
    except (TypeError, ValueError, OverflowError):
        quoted = 0.0
    if basis == "ltp" and math.isfinite(quoted) and quoted > 0:
        return PracticeMarketPrice(price=quoted, price_source=PRICE_SOURCE_LTP)

    return practice_price_unavailable(name)


def _session_open(
    exchange: str,
    symbol: str,
    market_open: Callable[[str, str], bool] | None,
) -> bool:
    is_open = market_open or practice_market_is_open
    try:
        return bool(is_open(exchange, symbol))
    except Exception:
        logger.debug("Practice market-hours check failed for %s %s", exchange, symbol, exc_info=True)
        return False


def _is_option(symbol: str) -> bool:
    from flinttrade_core.symbol_utils import parse_option_symbol

    return parse_option_symbol(symbol) is not None
