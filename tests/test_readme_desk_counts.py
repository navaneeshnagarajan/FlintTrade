"""README desk counts must match the terminal source that defines them."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
TERMINAL_SRC = ROOT / "packages" / "apps" / "terminal" / "src"


def _readme_count(label: str) -> int:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    match = re.search(rf"\|\s*\*\*(\d+) {re.escape(label)}\*\*\s*\|", readme)
    assert match, f"README.md desk table has no '**<n> {label}**' row"
    return int(match.group(1))


def _workspace_count() -> int:
    text = (TERMINAL_SRC / "layout" / "appCatalog.ts").read_text(encoding="utf-8")
    block = re.search(r"export const APPS = \[(.*?)\] as const;", text, re.DOTALL)
    assert block, "APPS not found in appCatalog.ts"
    return len(re.findall(r"\{\s*id:\s*\"", block.group(1)))


def _widget_count() -> int:
    text = (TERMINAL_SRC / "layout" / "widgetFactory.tsx").read_text(encoding="utf-8")
    return len(re.findall(r"^\s+[A-Za-z0-9_]+: lazy\(", text, re.MULTILINE))


def _timeframe_count() -> int:
    text = (TERMINAL_SRC / "widgets" / "analysis" / "Chart" / "ChartWidget.tsx").read_text(encoding="utf-8")
    block = re.search(r"const STATIC_INTERVALS: IntervalOption\[\] = \[(.*?)\];", text, re.DOTALL)
    assert block, "STATIC_INTERVALS not found in ChartWidget.tsx"
    return len(re.findall(r"\{\s*label:", block.group(1)))


@pytest.mark.unit
@pytest.mark.parametrize(
    ("label", "source"),
    [
        ("workspaces", _workspace_count),
        ("widgets", _widget_count),
        ("chart timeframes", _timeframe_count),
    ],
)
def test_readme_desk_count_matches_source(label: str, source) -> None:
    expected = source()
    assert expected > 0, f"could not count {label} in the terminal source"
    assert _readme_count(label) == expected, (
        f"README.md says {_readme_count(label)} {label}; the terminal source defines {expected}"
    )
