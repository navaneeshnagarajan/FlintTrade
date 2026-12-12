"""Docs parity: Practice market orders with no live price.

The two refusal sentences live in the `messages` block of
`flinttrade_core/data/order_rules.json`. USER_GUIDE quotes them as the order route
returns them, and API.md shows them only as the `{symbol}` template from core.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORDER_RULES = ROOT / "packages" / "core" / "core" / "src" / "flinttrade_core" / "data" / "order_rules.json"
USER_GUIDE = ROOT / "docs" / "USER_GUIDE.md"
API_DOC = ROOT / "docs" / "API.md"

_MESSAGES: dict[str, str] = json.loads(ORDER_RULES.read_text(encoding="utf-8"))["messages"]
_TICK = chr(96)


def test_user_guide_quotes_both_no_live_price_refusals() -> None:
    guide = USER_GUIDE.read_text(encoding="utf-8")
    for key in ("practice_price_unavailable", "practice_no_live_price"):
        assert _TICK + _MESSAGES[key] + _TICK in guide, f"USER_GUIDE.md does not quote messages.{key}"


def test_user_guide_says_a_market_order_needs_a_live_price() -> None:
    guide = USER_GUIDE.read_text(encoding="utf-8")
    assert "fills at once when a live price is available" in guide
    assert (
        "A market order that carries the last price while no broker is connected is refused with "
        "`No live price for {symbol}. Connect a broker.`"
    ) in guide
    assert (
        "If that order is a market exit, or any market exit has no live price, it is refused with "
        "`practice_exit_no_live_price` and `No live price for {symbol}. Use a limit exit.`"
    ) in guide
    for stale in (
        "fills at once at the last price",
        "Refused with no live price.",
        "A market exit with no live price is refused too.",
    ):
        assert stale not in guide


def test_api_reference_does_not_copy_a_refusal_with_a_symbol_filled_in() -> None:
    text = API_DOC.read_text(encoding="utf-8")
    prefix = "No live price for "
    assert prefix in text
    assert re.findall(re.escape(prefix) + r"(?!\{symbol\})\S+", text) == []
