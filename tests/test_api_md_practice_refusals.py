"""Docs parity: API.md section 6.1 quotes the Practice no-live-price refusals from core.

Both sentences live in the ``messages`` block of
``flinttrade_core/data/order_rules.json``. The order route returns them verbatim
with HTTP 400, so the API reference must quote the same text:

  * ``practice_price_unavailable``: a Practice market order with no live price;
  * ``practice_no_live_price``: a Practice market order marked ``price_basis``
    ``ltp`` while no broker is connected.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
API_DOC = ROOT / "docs" / "API.md"
ORDER_RULES = ROOT / "packages" / "core" / "core" / "src" / "flinttrade_core" / "data" / "order_rules.json"

_SECTION_START = re.compile(r"^### 6\.1\b", re.MULTILINE)
_NEXT_HEADING = re.compile(r"^#{2,3} ", re.MULTILINE)


def _section_6_1() -> str:
    text = API_DOC.read_text(encoding="utf-8")
    start = _SECTION_START.search(text)
    assert start is not None, "docs/API.md has no '### 6.1' heading"
    following = _NEXT_HEADING.search(text, start.end())
    return text[start.start() : following.start() if following else len(text)]


def _messages() -> dict[str, str]:
    return json.loads(ORDER_RULES.read_text(encoding="utf-8"))["messages"]


def test_api_reference_quotes_both_practice_no_live_price_refusals() -> None:
    section = _section_6_1()
    messages = _messages()
    for key in ("practice_price_unavailable", "practice_no_live_price"):
        quoted = "`" + messages[key] + "`"
        assert quoted in section, f"API.md 6.1 does not quote order_rules.json messages.{key}"


def test_api_reference_has_no_last_stored_close_fill() -> None:
    section = _section_6_1().lower()
    for stale in ("last stored close", "last_close", "simulated at last close"):
        assert stale not in section, f"API.md 6.1 still describes a last-close fill: {stale!r}"
