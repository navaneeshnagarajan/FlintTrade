"""The repository identity lives in one core definition."""

from __future__ import annotations

import json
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


def _digit_groups(value: int) -> str:
    """Match a numeric id written plainly or with Python underscore separators."""
    digits = str(value)
    groups = [digits[max(len(digits) - end - 3, 0):len(digits) - end] for end in range(0, len(digits), 3)]
    return "_?".join(reversed(groups))


_ACCEPTED_OWNERS = "|".join(re.escape(owner) for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES)
_OWNER_IDS = "|".join(_digit_groups(owner_id) for _owner, owner_id in ACCEPTED_REPOSITORY_IDENTITIES)
_REPO_PATH = re.compile(
    "(?:" + "|".join(re.escape(prefix) for prefix in _HOST_PREFIXES) + ")"
    rf"(?:{_ACCEPTED_OWNERS})(?=/)"
    rf"|(?:{_ACCEPTED_OWNERS})/{re.escape(REPO_NAME)}"
    rf"|(?<![\w-])(?:{_ACCEPTED_OWNERS}|{_OWNER_IDS})(?![\w-])"
)

# The core definition of the repository identity, and this test, which pins the expected values.
_CORE_IDENTITY = (
    "packages/core/design-system/src/repository.json",
    "tests/test_repository_identity.py",
)

# Repository paths only, for checks that already verify a bare owner field against core.
_REPO_URL_PATH = re.compile(
    "(?:" + "|".join(re.escape(prefix) for prefix in _HOST_PREFIXES) + ")"
    rf"(?:{_ACCEPTED_OWNERS})(?=/)"
    rf"|(?:{_ACCEPTED_OWNERS})/{re.escape(REPO_NAME)}"
)

_PREVIOUS_OWNERS = "|".join(
    re.escape(owner) for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES if owner != CANONICAL_OWNER
)
_PREVIOUS_OWNER_IDS = "|".join(
    _digit_groups(owner_id) for owner, owner_id in ACCEPTED_REPOSITORY_IDENTITIES if owner != CANONICAL_OWNER
)
# Previous owner only. Markdown and MDX may link to the current owner.
_PREVIOUS_OWNER = re.compile(rf"(?<![\w-])(?:{_PREVIOUS_OWNERS}|{_PREVIOUS_OWNER_IDS})(?![\w-])")

_CANONICAL_OWNER_PATHS = {
    *(prefix + CANONICAL_OWNER for prefix in _HOST_PREFIXES),
    REPO_SLUG,
}

# These name a GitHub user who approves or reviews, not where the repository lives.
_PEOPLE = (
    ".github/CODEOWNERS",  # names the account that owns review of each path
    "brokers.lock",  # approved_by records the person who approved each broker entry
)

# These tests spell out owner names and ids to check lookalikes and mixed pairs.
_IDENTITY_TESTS = (
    "packages/apps/desktop/electron/repository-identity.test.ts",
    "packages/apps/desktop/electron/shell-attestation.test.ts",
    "packages/apps/desktop/electron/source-provenance.test.ts",
    "scripts/__tests__/test_recover_release_please_overflow.py",
)

# These pin the owner and are tested against core by test_installer_owner_fields_match_the_canonical_owner.
_OWNER_PINS = (
    "infra/install/install-docker.sh",
    "infra/install/install-native.sh",
    "infra/scripts/setup-production.sh",
    "scripts/install/flinttrade-install.sh",
    "scripts/install/flinttrade-install.ps1",
    "scripts/install/flinttrade-web-install.sh",
    "scripts/install/flinttrade-web-install.ps1",
)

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
    return (
        rel == "docs.json"
        or rel.startswith("docs/")
        or rel.endswith(".md")
        or rel.endswith(".mdx")
    )


def test_repository_paths_are_not_hand_written_outside_core() -> None:
    allowed = set(_DOCS_PENDING) | set(_CANONICAL_LITERALS) | set(_CORE_IDENTITY) | set(_PEOPLE) | set(_IDENTITY_TESTS) | set(_OWNER_PINS)
    offenders = [
        rel
        for rel, text in _tracked_text()
        if rel not in allowed and (_PREVIOUS_OWNER if _is_docs(rel) else _REPO_PATH).search(text)
    ]
    assert offenders == []


def test_docs_allowlist_is_only_pending_site_and_docs() -> None:
    tracked = dict(_tracked_text())
    present = {rel for rel, text in tracked.items() if _is_docs(rel) and _PREVIOUS_OWNER.search(text)}
    assert present == set(_DOCS_PENDING)
    assert all(_is_docs(rel) for rel in _DOCS_PENDING)


def test_literal_repository_paths_use_the_canonical_owner() -> None:
    for rel in _CANONICAL_LITERALS:
        text = (_ROOT / rel).read_text(encoding="utf-8")
        matches = list(_REPO_URL_PATH.finditer(text))
        assert matches, rel
        assert {match.group(0) for match in matches} <= _CANONICAL_OWNER_PATHS
        previous_owners = [owner for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES if owner != CANONICAL_OWNER]
        for owner in previous_owners:
            assert f"{owner}/{REPO_NAME}" not in text
            assert f"github.com/{owner}" not in text


def test_installer_owner_fields_match_the_canonical_owner() -> None:
    core = json.loads((_ROOT / "packages/core/design-system/src/repository.json").read_text(encoding="utf-8"))
    owner_pattern = re.compile(r'(?:REPO_OWNER|\$RepoOwner)\s*=\s*"([^"]+)"')
    name_pattern = re.compile(r'(?:REPO_NAME|\$RepoName)\s*=\s*"([^"]+)"')
    for rel in _OWNER_PINS:
        text = (_ROOT / rel).read_text(encoding="utf-8")
        owners = owner_pattern.findall(text)
        assert owners == [core["canonical_owner"]], rel
        names = name_pattern.findall(text)
        assert names in ([], [core["name"]]), rel
        assert not _REPO_URL_PATH.search(text), rel


def test_cla_config_repo_owner_matches_the_canonical_owner() -> None:
    core = json.loads((_ROOT / "packages/core/design-system/src/repository.json").read_text(encoding="utf-8"))
    text = (_ROOT / ".github/cla-config.yml").read_text(encoding="utf-8")
    assert re.findall(r"^repo_owner:\s*(\S+)\s*$", text, re.MULTILINE) == [core["canonical_owner"]]
