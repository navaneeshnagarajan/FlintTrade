"""Docs parity: USER_GUIDE.md quotes the Practice market-exit refusal from core.

The sentence lives in the ``messages`` block of
``flinttrade_core/data/order_rules.json`` as ``practice_exit_no_live_price``.
The order route returns it with HTTP 400 and the code
``practice_exit_no_live_price`` when a Practice MARKET exit has no live price,
and Positions shows a Limit exit button beside it, so the user guide must
quote the same text and name that button.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
USER_GUIDE = ROOT / "docs" / "USER_GUIDE.md"
ORDER_RULES = ROOT / "packages" / "core" / "core" / "src" / "flinttrade_core" / "data" / "order_rules.json"


def _messages() -> dict[str, str]:
    return json.loads(ORDER_RULES.read_text(encoding="utf-8"))["messages"]


def test_user_guide_quotes_practice_exit_no_live_price() -> None:
    guide = USER_GUIDE.read_text(encoding="utf-8")
    quoted = "`" + _messages()["practice_exit_no_live_price"] + "`"
    assert quoted in guide, (
        "docs/USER_GUIDE.md does not quote order_rules.json messages.practice_exit_no_live_price"
    )


def test_user_guide_names_limit_exit() -> None:
    guide = USER_GUIDE.read_text(encoding="utf-8")
    assert "Limit exit" in guide, "docs/USER_GUIDE.md does not name the Limit exit button"
