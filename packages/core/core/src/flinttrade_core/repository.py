"""Accepted GitHub identities for this repository.

The design-system ``repository.json`` is the only definition. Owner and owner
id match as a pair, character for character. A different owner id for a known
owner is not that repository.
"""

from __future__ import annotations

import json
from pathlib import Path

_PATH = Path(__file__).resolve().parents[3] / "design-system" / "src" / "repository.json"


def _load() -> tuple[str, int, str, tuple[tuple[str, int], ...]]:
    data = json.loads(_PATH.read_text(encoding="utf-8"))
    name = data["name"]
    repository_id = data["id"]
    canonical_owner = data["canonical_owner"]
    raw_owners = data["owners"]
    if not isinstance(name, str) or "/" in name or not name:
        raise RuntimeError("repository name is invalid")
    if not isinstance(repository_id, int) or repository_id <= 0:
        raise RuntimeError("repository id is invalid")
    if not isinstance(canonical_owner, str) or not isinstance(raw_owners, list) or not raw_owners:
        raise RuntimeError("repository owners are invalid")
    owners: list[tuple[str, int]] = []
    seen_owners: set[str] = set()
    seen_ids: set[int] = set()
    for entry in raw_owners:
        if not isinstance(entry, dict):
            raise RuntimeError("repository owner entry is invalid")
        owner = entry.get("owner")
        owner_id = entry.get("owner_id")
        if not isinstance(owner, str) or not owner or "/" in owner or owner != owner.strip():
            raise RuntimeError("repository owner is invalid")
        if not isinstance(owner_id, int) or owner_id <= 0:
            raise RuntimeError("repository owner id is invalid")
        if owner in seen_owners or owner_id in seen_ids:
            raise RuntimeError("repository owners must be unique")
        seen_owners.add(owner)
        seen_ids.add(owner_id)
        owners.append((owner, owner_id))
    if canonical_owner not in seen_owners:
        raise RuntimeError("canonical repository owner is not an accepted owner")
    return name, repository_id, canonical_owner, tuple(owners)


REPO_NAME, REPO_ID, CANONICAL_OWNER, ACCEPTED_REPOSITORY_IDENTITIES = _load()
CANONICAL_OWNER_ID = next(owner_id for owner, owner_id in ACCEPTED_REPOSITORY_IDENTITIES if owner == CANONICAL_OWNER)
REPO_SLUG = f"{CANONICAL_OWNER}/{REPO_NAME}"
REPO_URL = f"https://github.com/{REPO_SLUG}"
REPO_GIT_URL = f"{REPO_URL}.git"
REPO_OWNER_URL = f"https://github.com/{CANONICAL_OWNER}"
REPO_API_ROOT = f"https://api.github.com/repos/{REPO_SLUG}"


def _owner_id_text(owner_id: int | str) -> str | None:
    if isinstance(owner_id, bool):
        return None
    if isinstance(owner_id, int):
        if owner_id <= 0:
            return None
        return str(owner_id)
    if isinstance(owner_id, str) and owner_id.isdecimal() and not owner_id.startswith("0"):
        return owner_id
    return None


def match_repository_identity(owner: str, owner_id: int | str) -> tuple[str, int] | None:
    """Return the accepted pair when both fields match one entry exactly."""
    owner_id_text = _owner_id_text(owner_id)
    if owner_id_text is None:
        return None
    for known_owner, known_id in ACCEPTED_REPOSITORY_IDENTITIES:
        if owner == known_owner and owner_id_text == str(known_id):
            return (known_owner, known_id)
    return None


def accepted_git_urls() -> tuple[str, ...]:
    return tuple(f"https://github.com/{owner}/{REPO_NAME}.git" for owner, _owner_id in ACCEPTED_REPOSITORY_IDENTITIES)


def is_accepted_git_url(value: str) -> bool:
    return value in accepted_git_urls()


__all__ = [
    "ACCEPTED_REPOSITORY_IDENTITIES",
    "CANONICAL_OWNER",
    "CANONICAL_OWNER_ID",
    "REPO_API_ROOT",
    "REPO_GIT_URL",
    "REPO_ID",
    "REPO_NAME",
    "REPO_OWNER_URL",
    "REPO_SLUG",
    "REPO_URL",
    "accepted_git_urls",
    "is_accepted_git_url",
    "match_repository_identity",
]
