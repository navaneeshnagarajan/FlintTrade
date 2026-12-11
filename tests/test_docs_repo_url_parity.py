"""Docs parity: the top-level docs link to the canonical repository from core.

The repository identity lives in `packages/core/design-system/src/repository.json`.
README, CONTRIBUTING, SECURITY and the install options page are plain Markdown, so
they cannot import it. This test builds the canonical URL from that file and holds
every GitHub link to FlintTrade in those pages to it.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
IDENTITY = ROOT / "packages" / "core" / "design-system" / "src" / "repository.json"
DOCS = (
    "README.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/setup/install-options.md",
)

_IDENTITY = json.loads(IDENTITY.read_text(encoding="utf-8"))
REPO_NAME: str = _IDENTITY["name"]
OWNER: str = _IDENTITY["canonical_owner"]
REPO_URL = f"https://github.com/{OWNER}/{REPO_NAME}"

# github.com/<owner>/FlintTrade, the raw and API hosts, and shields.io github/<kind>/<owner>/FlintTrade.
_REPO_REFERENCE = re.compile(
    r"(?:github\.com/(?:repos/)?|raw\.githubusercontent\.com/|img\.shields\.io/github/[\w-]+/)"
    r"(?P<owner>[\w.-]+)/(?P<repo>" + re.escape(REPO_NAME) + r")(?![\w-])",
    re.IGNORECASE,
)


def _text(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def test_canonical_url_is_built_from_core() -> None:
    assert REPO_URL == "https://github.com/ChurtLabs/FlintTrade"


@pytest.mark.parametrize("rel", DOCS)
def test_every_repository_link_names_the_canonical_owner(rel: str) -> None:
    references = [(m.group("owner"), m.group("repo")) for m in _REPO_REFERENCE.finditer(_text(rel))]
    assert references, f"{rel} has no link to the repository"
    assert {ref for ref in references if ref != (OWNER, REPO_NAME)} == set()


@pytest.mark.parametrize("rel", DOCS)
def test_no_previous_owner_is_named(rel: str) -> None:
    previous = [entry["owner"] for entry in _IDENTITY["owners"] if entry["owner"] != OWNER]
    text = _text(rel).lower()
    assert [owner for owner in previous if owner.lower() in text] == []


@pytest.mark.parametrize("rel", DOCS)
def test_page_links_the_canonical_url(rel: str) -> None:
    assert REPO_URL in _text(rel)
