"""The release version surfaces are listed once, in check-version-consistency.py.

scripts/apply-version.py writes those files and must read their paths from the
checker, so the writer and the checker cannot drift apart.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APPLY = (ROOT / "scripts" / "apply-version.py").read_text(encoding="utf-8")


def test_apply_version_names_no_version_surface_itself() -> None:
    literals = re.findall(r"""["'](?:VERSION|flint\.toml|packages/[^"']+|docs/releases[^"']*)["']""", APPLY)
    assert literals == []


def test_apply_version_reads_every_surface_from_the_checker() -> None:
    for name in (
        "VERSION_FILE",
        "FLINT_TOML",
        "PACKAGE_JSONS",
        "pyproject_paths()",
        "CARGO_MANIFESTS",
        "CARGO_LOCKS",
        "TICK_ENGINE_INIT",
        "CURRENT_TAG_FILES",
        "release_note_path(",
        "SITE_GENERATOR",
    ):
        assert f"_checker.{name}" in APPLY, name
