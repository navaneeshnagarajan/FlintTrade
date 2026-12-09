"""Regression checks for support-sensitive public repository surfaces."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CURRENT_ELECTRON_GUIDANCE = (
    Path("packages/apps/desktop/README.md"),
    Path("readme.md"),
    Path("docs/ARCHITECTURE.md"),
    Path("docs/DEVELOPER_GUIDE.md"),
)
ELECTRON_CI_GUIDANCE = Path("docs/CI.md")
TEXT_SUFFIXES = {
    ".css",
    ".html",
    ".js",
    ".json",
    ".jsx",
    ".md",
    ".mdx",
    ".mjs",
    ".py",
    ".toml",
    ".ts",
    ".tsx",
    ".txt",
    ".yml",
    ".yaml",
}


def _tracked_text_files() -> list[Path]:
    result = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    paths: list[Path] = []
    for raw in result.stdout.splitlines():
        path = ROOT / raw
        if not path.is_file():
            continue
        if path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        if "/src/generated/" in path.as_posix():
            continue
        if path.name.endswith((".lock", ".snap")):
            continue
        paths.append(path)
    return paths


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="ignore")


def test_no_disabled_github_discussions_links_in_tracked_public_text() -> None:
    """Discussions is disabled for this repo, so public links must not point there."""
    forbidden = "https://github.com/navaneeshnagarajan/FlintTrade/" + "discussions"
    offenders = [path.relative_to(ROOT).as_posix() for path in _tracked_text_files() if forbidden in _read(path)]

    assert offenders == []


def test_api_reference_does_not_document_direct_live_order_curl() -> None:
    """Docs may list APIs, but example order requests must use the practice path."""
    api_doc = _read(ROOT / "docs/API.md")
    direct_live_order_curl = "curl -X POST http://127.0.0.1:5000/api/v1/" + "placeorder"
    concrete_option_symbol = "NIFTY28MAY" + "24850CE"

    assert direct_live_order_curl not in api_doc
    assert concrete_option_symbol not in api_doc
    assert "This example is for a locally issued **Practice-mode** FlintTrade session JWT." in api_doc


def test_api_reference_documents_broker_mcp_as_metadata_only() -> None:
    """The broker MCP catalogue must stay public and non-executable."""
    api_doc = _read(ROOT / "docs/API.md")

    assert "`broker/mcp` (**GET**)" in api_doc
    assert "Broker-hosted MCP setup catalogue" in api_doc
    assert "Metadata only" in api_doc
    assert "does not proxy MCP tool calls" in api_doc
    assert "gate_order" in api_doc
    assert "BrokerRouter" in api_doc


def test_api_reference_documents_native_broker_surface_boundaries() -> None:
    """Native broker routes must document the 503/409 freeze, not a live session."""
    api_doc = _read(ROOT / "docs/API.md")

    assert "Native broker connect and reads (`/api/v1/native/*`)" in api_doc
    assert "`native/brokers` (**GET**)" in api_doc
    assert "`native/accounts` (**POST**)" in api_doc
    assert "`native/oauth/start` (**POST**)" in api_doc
    assert "`native/oauth/callback` (**GET**)" in api_doc
    assert "`native/postbacks/<adapter_id>` (**POST**)" in api_doc
    assert "`native/accounts/<adapter>/<account>/<kind>` (**GET**)" in api_doc
    assert "`native/accounts/<adapter>/<account>/set-primary` (**POST**)" in api_doc
    assert "connectable=false" in api_doc
    assert "Account and market-data reads" in api_doc
    assert "return `409` with zero provider calls" in api_doc
    assert "broker_account_cutover_unavailable" in api_doc
    assert "connected, non-read-only native session" in api_doc
    assert "They are not a working operator path" in api_doc
    assert "require a live native session" not in api_doc


def test_user_guide_documents_indstocks_dashboard_reset_cycle() -> None:
    """Public broker docs should match the INDstocks dashboard reset semantics."""
    guide = _read(ROOT / "docs/USER_GUIDE.md")
    stale_indstocks_phrase = "INDmoney uses a dashboard-generated " + "24-hour token"

    assert "daily 06:00 IST dashboard cycle" in guide
    assert stale_indstocks_phrase not in guide


def test_chat_live_read_behaviour_is_stated_in_product_language() -> None:
    """Chat may analyse Practice fills without treating suggestions as live orders."""
    guide = _read(ROOT / "docs/USER_GUIDE.md")
    changelog = _read(ROOT / "changelog.md")
    roadmap = _read(ROOT / "ROADMAP.md")

    for text in (guide, changelog, roadmap):
        assert "native live-read feeds" in text
        assert "Suggest stays labelled illustrative" in text
        assert "profitable alphas are not a release criterion" in text
        assert "FT-" not in text

    assert "never shows green **Connected** without a real LLM" in guide
    assert "never shows green **Connected** without a real LLM" in changelog
    assert "never shows green Connected without a real LLM" in roadmap
    assert "Live order placement stays disabled unless it is explicitly unlocked" in roadmap


def test_operator_docs_state_native_broker_http_freeze() -> None:
    """Operator docs must state the 503/409 responses, not a working native path."""
    guide = _read(ROOT / "docs/USER_GUIDE.md")
    changelog = _read(ROOT / "changelog.md")
    roadmap = _read(ROOT / "ROADMAP.md")

    assert "broker_account_cutover_unavailable" in guide
    assert "Do not treat" in guide and "as a working operator path" in guide
    assert "return `503`" in guide
    assert "return `409`" in guide
    assert "Broker sessions are not available in the terminal" in changelog
    assert "broker_account_cutover_unavailable" in changelog
    assert "Broker writes return 503 and broker reads return 409" in roadmap
    assert "Task 9D" not in guide
    assert "Task 9D" not in changelog
    assert "Task 9D" not in roadmap


def test_public_site_labels_demo_as_exploration_not_live() -> None:
    """The hosted demo is a no-install exploration and should not be labelled live."""
    site_sources = [
        ROOT / "packages/apps/site/src/app/page.tsx",
        ROOT / "packages/apps/site/src/app/demo/page.tsx",
        ROOT / "packages/apps/site/src/components/site-header.tsx",
    ]
    combined = "\n".join(_read(path) for path in site_sources)
    live_demo_title = "Live " + "Demo"
    live_demo_phrase = "live " + "demo"

    assert live_demo_title not in combined
    assert live_demo_phrase not in combined
    assert "Sandbox Demo" not in combined
    assert "Demo (example data)" in combined
    assert "Install the web app" in combined
    assert "Start exploring — no install needed" not in combined


def test_public_descriptions_preserve_trading_software_identity() -> None:
    """Policy cleanup must not erase what the project actually is."""
    surfaces = {
        "README": ROOT / "readme.md",
        "docs index": ROOT / "docs/README.md",
        "site home": ROOT / "packages/apps/site/src/app/page.tsx",
        "site metadata": ROOT / "packages/apps/site/src/app/layout.tsx",
        "desktop metadata": ROOT / "packages/apps/desktop/package.json",
        "project config": ROOT / "flint.toml",
    }
    combined = "\n".join(_read(path) for path in surfaces.values())

    assert "market workflow workspace" not in combined
    assert "market workflow software" not in combined
    assert "self-hosted trading software" in combined
    assert "manual, automated, algorithmic, and AI-assisted workflows" in _read(surfaces["README"])
    home = _read(surfaces["site home"])
    layout = _read(surfaces["site metadata"])
    assert "{BRAND_VALUE_LINE}" in home
    assert "manual orders, automation, and AI-assisted workflows" not in home
    assert "description: BRAND_VALUE_LINE" in layout
    assert "built with Python, React, TypeScript, and Rust" not in layout


def test_current_electron_guidance_describes_the_stable_release_gate() -> None:
    """Current guidance must describe repository behaviour, not external release status."""
    # This exact current-guidance set deliberately excludes PLAN.md, which is a
    # live status ledger, and docs/releases/, which is historical.
    violations: dict[str, list[str]] = {}
    unstable_status_patterns = {
        "current publication status": re.compile(r"\bpublished yet\b", re.IGNORECASE),
        "future first-release prediction": re.compile(r"\bfirst release\b", re.IGNORECASE),
        "branch deployment prediction": re.compile(r"\bthis branch\b.{0,80}\bdeployed\b", re.IGNORECASE | re.DOTALL),
        "current deployment assertion": re.compile(r"\bcurrently deployed\b", re.IGNORECASE),
        "retired beta install reference": re.compile(r"\bbeta\.13\b", re.IGNORECASE),
    }

    for relative_path in CURRENT_ELECTRON_GUIDANCE:
        content = _read(ROOT / relative_path)
        issues = [label for label, pattern in unstable_status_patterns.items() if pattern.search(content)]
        if not re.search(r"source-built web[ -]app", content, re.IGNORECASE):
            issues.append("missing distinct source-built web-app path")
        if not re.search(r"four\s+(?:canonical\s+)?(?:Electron\s+)?installers", content, re.IGNORECASE):
            issues.append("missing four-installer gate")
        if "SHA256SUMS.txt" not in content:
            issues.append("missing checksum-set gate")
        if not re.search(
            r"Tauri(?:\s+and\s+|/)PyInstaller\s+assets?\s+(?:never|do\s+not)\s+satisfy",
            content,
            re.IGNORECASE,
        ):
            issues.append("missing retired-asset rejection")
        if issues:
            violations[relative_path.as_posix()] = issues

    ci_content = _read(ROOT / ELECTRON_CI_GUIDANCE)
    ci_issues = [label for label, pattern in unstable_status_patterns.items() if pattern.search(ci_content)]
    for required in ("manual dispatch only", "four Electron installers", "SHA256SUMS.txt", "empty release target"):
        if required not in ci_content:
            ci_issues.append(f"missing CI contract: {required}")
    if ci_issues:
        violations[ELECTRON_CI_GUIDANCE.as_posix()] = ci_issues

    assert violations == {}


_COPY_TS = ROOT / "packages/core/design-system/src/brand/copy.ts"
_BRAND_LINE_NAMES = ("BRAND_VALUE_LINE", "BRAND_MODES_LINE")
_OLD_BRAND_VARIANTS = (
    "built with Python, React, TypeScript, and Rust",
    "with native backend",
    "manual orders, automation, and AI-assisted workflows",
    "Practice mode and example data work without a broker",
    "Practice mode works without a broker",
    "for local research, simulated",
    "the open-source self-hosted trading software monorepo",
    "Practice and Live use a connected broker's market data.",
    "Practice fills at a live price or the last stored close.",
    "Practice fills at a connected broker's live price during market hours.",
    "Practice fills at the live price from a connected broker.",
    "use Explore and Practice modes",
)
_MODES_SURFACES = (
    ROOT / "readme.md",
    ROOT / "ROADMAP.md",
    ROOT / "contributing.md",
)
_SITE_HOME = ROOT / "packages/apps/site/src/app/page.tsx"


def _brand_lines() -> dict[str, str]:
    """Read the product lines from design-system copy, the only copy of them."""
    found = dict(
        re.findall(
            r'^export const (BRAND_(?:VALUE|MODES)_LINE) = "([^"]*)";$',
            _read(_COPY_TS),
            re.MULTILINE,
        )
    )
    missing = [name for name in _BRAND_LINE_NAMES if name not in found]
    assert missing == [], f"copy.ts is missing {missing}"
    return found


def _old_variant_hits(path: Path) -> list[str]:
    relative = path.relative_to(ROOT).as_posix()
    hits: list[str] = []
    for number, line in enumerate(_read(path).splitlines(), start=1):
        for variant in _OLD_BRAND_VARIANTS:
            if variant in line:
                hits.append(f"{relative}:{number}: {variant}")
    return hits


def _generated_package_readmes() -> list[Path]:
    return sorted(
        path
        for path in (ROOT / "packages").rglob("README.md")
        if "Part of [FlintTrade]" in _read(path)
    )


def test_brand_lines_are_read_from_copy_ts() -> None:
    """Product lines live in copy.ts. Docs and generated blurbs must match them."""
    lines = _brand_lines()
    value = lines["BRAND_VALUE_LINE"]
    modes = lines["BRAND_MODES_LINE"]
    problems: list[str] = []

    flint_line = _read(ROOT / "flint.toml").splitlines()[7]
    if flint_line != f'description = "{value}"':
        problems.append(f"flint.toml:8: {flint_line}")
    html_line = _read(ROOT / "packages/apps/terminal/index.html").splitlines()[19]
    if f'content="{value}"' not in html_line:
        problems.append(f"packages/apps/terminal/index.html:20: {html_line.strip()}")

    prose = [*_MODES_SURFACES, *_generated_package_readmes()]
    for path in prose:
        relative = path.relative_to(ROOT).as_posix()
        text = _read(path)
        if value not in text:
            problems.append(f"{relative}: missing BRAND_VALUE_LINE")
        if path in _MODES_SURFACES and modes not in text:
            problems.append(f"{relative}: missing BRAND_MODES_LINE")
        problems.extend(_old_variant_hits(path))

    problems.extend(_old_variant_hits(_SITE_HOME))

    apply_version = ROOT / "scripts/apply-version.py"
    apply_text = _read(apply_version)
    if "packages/core/design-system/src/brand/copy.ts" not in apply_text:
        problems.append("scripts/apply-version.py: does not read brand/copy.ts")
    if "BRAND_MODES_LINE" not in apply_text:
        problems.append("scripts/apply-version.py: does not use BRAND_MODES_LINE")
    problems.extend(_old_variant_hits(apply_version))

    generators = (
        ROOT / "scripts/generate-package-readmes.py",
        ROOT / "packages/apps/site/scripts/generate-content.mjs",
    )
    for path in generators:
        relative = path.relative_to(ROOT).as_posix()
        text = _read(path)
        if "packages/core/design-system/src/brand/copy.ts" not in text:
            problems.append(f"{relative}: does not read brand/copy.ts")
        if "BRAND_VALUE_LINE" not in text:
            problems.append(f"{relative}: does not use BRAND_VALUE_LINE")
        problems.extend(_old_variant_hits(path))

    assert problems == []
