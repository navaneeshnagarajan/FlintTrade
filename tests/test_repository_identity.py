"""The repository identity lives in one core definition."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

from flinttrade_core.repository import (
    ACCEPTED_REPOSITORY_IDENTITIES,
    CANONICAL_OWNER,
    CANONICAL_OWNER_ID,
    REPO_GIT_URL,
    REPO_ID,
    REPO_NAME,
    REPO_SLUG,
    REPO_URL,
    match_repository_identity,
)


def test_canonical_identity_is_the_current_repository() -> None:
    assert REPO_NAME == "FlintTrade"
    assert REPO_ID == 1_182_820_588
    assert CANONICAL_OWNER == "ChurtLabs"
    assert CANONICAL_OWNER_ID == 367_113_466
    assert REPO_SLUG == f"{CANONICAL_OWNER}/{REPO_NAME}"
    assert REPO_URL == f"https://github.com/{REPO_SLUG}"
    assert REPO_GIT_URL == f"{REPO_URL}.git"
    assert ACCEPTED_REPOSITORY_IDENTITIES == (
        ("navaneeshnagarajan", 259_833_042),
        ("ChurtLabs", 367_113_466),
    )


@pytest.mark.parametrize(
    ("owner", "owner_id"),
    [
        ("ChurtLabs", 367_113_466),
        ("navaneeshnagarajan", 259_833_042),
    ],
)
def test_exact_owner_pairs_match(owner: str, owner_id: int) -> None:
    assert match_repository_identity(owner, owner_id) == (owner, owner_id)


@pytest.mark.parametrize(
    ("owner", "owner_id"),
    [
        ("churtlabs", 367_113_466),
        ("CHURTLABS", 367_113_466),
        ("ChurtLabs-evil", 367_113_466),
        ("xChurtLabs", 367_113_466),
        ("ChurtLab", 367_113_466),
        ("Churt-Labs", 367_113_466),
        ("navaneeshnagarajan2", 259_833_042),
        ("xnavaneeshnagarajan", 259_833_042),
        ("navaneeshnagarajan-x", 259_833_042),
        ("ChurtLabs", 259_833_042),
        ("navaneeshnagarajan", 367_113_466),
        ("ChurtLabs", 0),
        ("", 367_113_466),
    ],
)
def test_lookalike_and_mixed_pairs_are_refused(owner: str, owner_id: int) -> None:
    assert match_repository_identity(owner, owner_id) is None


_ROOT = Path(__file__).resolve().parents[1]
_HOST_PREFIXES = ("github.com/", "api.github.com/repos/", "codeload.github.com/", "raw.githubusercontent.com/")
_ACCEPTED_OWNERS = "|".join(re.escape(owner) for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES)
_REPO_PATH = re.compile(
    "(?:" + "|".join(re.escape(prefix) for prefix in _HOST_PREFIXES) + ")"
    rf"(?:{_ACCEPTED_OWNERS})(?=/)"
    rf"|(?:{_ACCEPTED_OWNERS})/{re.escape(REPO_NAME)}"
)
_CANONICAL_OWNER_PATHS = {
    *(prefix + CANONICAL_OWNER for prefix in _HOST_PREFIXES),
    REPO_SLUG,
}

# Docs still names the previous repository path. Remove a path when that copy is gone.
_DOCS_PENDING = (
    ".github/CODE_OF_CONDUCT.md",
    "changelog.md",
    "code-of-conduct.md",
    "contributing.md",
    "docs.json",
    "docs/DESKTOP.md",
    "docs/USER_GUIDE.md",
    "docs/contributing.mdx",
    "docs/getting-started.mdx",
    "docs/index.mdx",
    "docs/safety.mdx",
    "docs/setup/QUICKSTART.md",
    "docs/setup/linux.md",
    "docs/setup/macos.md",
    "docs/setup/raspberry-pi.md",
    "docs/setup/windows.md",
    "packages/apps/desktop/README.md",
    "packages/apps/site/README.md",
    "packages/apps/site/scripts/rewrite-repository-links.test.mjs",
    "packages/apps/site/src/app/api/desktop-release/route.test.ts",
    "packages/apps/site/src/app/download/page.tsx",
    "packages/apps/site/src/components/site-header.tsx",
    "packages/apps/site/src/lib/desktop-release.fixtures.ts",
    "packages/apps/site/src/lib/desktop-release.test.ts",
    "packages/apps/site/src/lib/docs-page-pilot.test.ts",
    "packages/apps/site/src/lib/install-script-routes.test.ts",
    "packages/apps/site/src/lib/install-script-routes.ts",
    "packages/apps/site/src/lib/layout.shared.test.ts",
    "packages/apps/site/src/lib/layout.shared.tsx",
    "packages/apps/site/src/lib/rewrite-repository-links.test.ts",
    "packages/apps/terminal/README.md",
    "packages/core/core/README.md",
    "packages/core/data/README.md",
    "packages/core/design-system/README.md",
    "packages/core/historical/README.md",
    "packages/core/indicators/README.md",
    "packages/core/ticks/README.md",
    "packages/integrations/gateway/README.md",
    "packages/integrations/webhooks/README.md",
    "packages/services/ai/README.md",
    "packages/services/automation/README.md",
    "packages/services/backtest/README.md",
    "packages/services/ditto/README.md",
    "packages/services/engine/README.md",
    "packages/services/journal/README.md",
    "packages/services/screener/README.md",
    "readme.md",
    "security.md",
)

# GitHub, snapshots and the recorded inventory cannot import the constant.
# Every repository path in them is the canonical owner.
_CANONICAL_LITERALS = (
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/cla-config.yml",
    "packages/apps/terminal/src/components/teasers/__tests__/__snapshots__/FeatureLockCard.test.tsx.snap",
    "packages/apps/terminal/src/components/teasers/__tests__/__snapshots__/FeatureTeaser.test.tsx.snap",
    "packages/apps/terminal/src/components/teasers/__tests__/__snapshots__/RoadmapBadge.test.tsx.snap",
    "packages/integrations/gateway/tests/fixtures/order_feature_inventory.json",
)


def _tracked_text() -> list[tuple[str, str]]:
    result = subprocess.run(["git", "ls-files"], cwd=_ROOT, check=True, capture_output=True, text=True)
    found: list[tuple[str, str]] = []
    for rel in result.stdout.splitlines():
        path = _ROOT / rel
        if not path.is_file():
            continue
        found.append((rel, path.read_text(encoding="utf-8", errors="ignore")))
    return found


def _is_docs(rel: str) -> bool:
    if rel == "packages/apps/site/src/lib/desktop-release.ts":
        return False
    return (
        rel == "docs.json"
        or rel.startswith("docs/")
        or rel.startswith("packages/apps/site/")
        or rel.endswith(".md")
        or rel.endswith(".mdx")
    )


def test_repository_paths_are_not_hand_written_outside_core() -> None:
    allowed = set(_DOCS_PENDING) | set(_CANONICAL_LITERALS)
    offenders = [rel for rel, text in _tracked_text() if rel not in allowed and _REPO_PATH.search(text)]
    assert offenders == []


def test_docs_allowlist_is_only_pending_site_and_docs() -> None:
    present = {rel for rel, text in _tracked_text() if _is_docs(rel) and _REPO_PATH.search(text)}
    assert present == set(_DOCS_PENDING)
    assert all(_is_docs(rel) for rel in _DOCS_PENDING)


def test_literal_repository_paths_use_the_canonical_owner() -> None:
    for rel in _CANONICAL_LITERALS:
        text = (_ROOT / rel).read_text(encoding="utf-8")
        matches = list(_REPO_PATH.finditer(text))
        assert matches, rel
        assert {match.group(0) for match in matches} <= _CANONICAL_OWNER_PATHS
        previous_owners = [owner for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES if owner != CANONICAL_OWNER]
        for owner in previous_owners:
            assert f"{owner}/{REPO_NAME}" not in text
            assert f"github.com/{owner}" not in text


def test_installer_owner_fields_match_the_canonical_owner() -> None:
    from flinttrade_core.repository import CANONICAL_OWNER, REPO_NAME

    scripts = (
        "infra/install/install-docker.sh",
        "infra/install/install-native.sh",
        "infra/scripts/setup-production.sh",
        "scripts/install/flinttrade-install.sh",
        "scripts/install/flinttrade-web-install.sh",
        "scripts/install/flinttrade-install.ps1",
        "scripts/install/flinttrade-web-install.ps1",
    )
    owner_pattern = re.compile(r'(?:REPO_OWNER|\$RepoOwner)\s*=\s*"([^"]+)"')
    name_pattern = re.compile(r'(?:REPO_NAME|\$RepoName)\s*=\s*"([^"]+)"')
    for rel in scripts:
        text = (_ROOT / rel).read_text(encoding="utf-8")
        assert owner_pattern.findall(text) == [CANONICAL_OWNER], rel
        assert name_pattern.findall(text) == [REPO_NAME], rel
        assert not _REPO_PATH.search(text), rel
