"""The pnpm version has one home: the root package.json ``packageManager`` field.

CI's pnpm/action-setup reads that field. Install, setup and compose files read
it at run time instead of carrying a second copy of the version, which goes
stale when the pin moves.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[1]

_SHELL_SCRIPTS = (
    "infra/install/install-native.sh",
    "infra/install/update.sh",
    "infra/scripts/setup.sh",
    "scripts/install/flinttrade-install.sh",
    "scripts/install/flinttrade-web-install.sh",
)
_POWERSHELL_SCRIPTS = (
    "scripts/install/flinttrade-install.ps1",
    "scripts/install/flinttrade-web-install.ps1",
)
_PYTHON_SCRIPTS = (
    "scripts/ft.py",
    "scripts/apply-site-url.py",
)
_COMPOSE_FILES = ("docker-compose.yml",)
_BOOTSTRAP_FILES = (
    "packages/apps/desktop/resources/bootstrap/flinttrade-bootstrap.sh",
    "packages/apps/desktop/resources/bootstrap/flinttrade-bootstrap.ps1",
    "packages/apps/desktop/scripts/generate-bootstrap-tool-manifest.mjs",
)
_ALL_FILES = _SHELL_SCRIPTS + _POWERSHELL_SCRIPTS + _PYTHON_SCRIPTS + _COMPOSE_FILES + _BOOTSTRAP_FILES

# A literal pnpm version written into a file: ``pnpm@10.34.5``, ``pnpm 10.34.5``,
# or an assignment such as ``PINNED_PNPM_VERSION="10.34.5"``.
_LITERAL_PNPM_VERSION = re.compile(
    r"""pnpm[@ ]v?\d+\.\d+\.\d+"""
    r"""|(?:PINNED_PNPM_VERSION|PinnedPnpmVersion|pnpmVersion)\s*=\s*["']\d+\.\d+\.\d+["']"""
    r"""|(?:pnpm_version_expected|PnpmVersion)\s*(?:=|-[a-z]+)\s*["']\d+\.\d+\.\d+["']"""
)


def _read(rel: str) -> str:
    return (_REPO_ROOT / rel).read_text(encoding="utf-8")


def _package_manager_version(repo: Path) -> str:
    package_manager = json.loads((repo / "package.json").read_text(encoding="utf-8"))["packageManager"]
    pin = package_manager.split("+", 1)[0]
    assert pin.startswith("pnpm@"), package_manager
    return pin.removeprefix("pnpm@")


def _checkout(tmp_path: Path, version: str = "7.6.5") -> Path:
    checkout = tmp_path / "checkout"
    checkout.mkdir()
    (checkout / "package.json").write_text(
        json.dumps({"packageManager": f"pnpm@{version}+sha512.{'0' * 128}"}), encoding="utf-8"
    )
    return checkout


def _bash(command: str, path: str | None = None) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    if path is not None:
        env["PATH"] = path
    return subprocess.run(["bash", "-c", command], capture_output=True, text=True, check=False, env=env)


@pytest.mark.unit
@pytest.mark.parametrize("rel", _ALL_FILES)
def test_no_hard_coded_pnpm_version(rel: str) -> None:
    hits = [
        f"{rel}:{number}: {line.strip()}"
        for number, line in enumerate(_read(rel).splitlines(), start=1)
        if _LITERAL_PNPM_VERSION.search(line)
    ]
    assert not hits, "pnpm version written down outside package.json packageManager:\n" + "\n".join(hits)


@pytest.mark.unit
@pytest.mark.parametrize("rel", _ALL_FILES)
def test_file_reads_package_manager_field(rel: str) -> None:
    text = _read(rel)
    assert "packageManager" in text or "flinttrade_pinned_pnpm_version" in text, (
        f"{rel} does not derive the pnpm version from package.json packageManager"
    )


def _extract_function(rel: str, name: str) -> str:
    match = re.search(
        rf"^{re.escape(name)}\(\) \{{\n.*?^\}}\n", _read(rel), re.MULTILINE | re.DOTALL
    )
    assert match, f"{rel} does not define {name}()"
    return match.group(0)


_TOOLS_WITHOUT_NODE_OR_PYTHON = ("bash", "sh", "grep", "sed", "awk", "head", "cut", "tr", "cat")


def _minimal_path(tmp_path: Path) -> str:
    import shutil

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    for tool in _TOOLS_WITHOUT_NODE_OR_PYTHON:
        found = shutil.which(tool)
        if found and not (bin_dir / tool).exists():
            (bin_dir / tool).symlink_to(found)
    return bin_dir.as_posix()


@pytest.mark.unit
@pytest.mark.parametrize("rel", ("infra/scripts/production-contract.sh",))
def test_shell_reader_returns_checkout_package_manager(rel: str, tmp_path: Path) -> None:
    """The reader works with neither node nor python3 on PATH, as on a fresh machine."""
    checkout = _checkout(tmp_path)
    function = _extract_function(rel, "flinttrade_pinned_pnpm_version")
    result = _bash(
        function + f"\nflinttrade_pinned_pnpm_version {checkout.as_posix()}",
        path=_minimal_path(tmp_path),
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == "7.6.5"


@pytest.mark.unit
@pytest.mark.parametrize("rel", _SHELL_SCRIPTS)
def test_shell_scripts_use_the_shared_reader(rel: str) -> None:
    text = _read(rel)
    defines_own = re.search(r"^flinttrade_pinned_pnpm_version\(\)", text, re.MULTILINE) is not None
    sources_contract = "production-contract.sh" in text
    assert defines_own or sources_contract, f"{rel} neither defines nor sources the pnpm reader"
    assert not (defines_own and sources_contract), f"{rel} has two pnpm readers"


def _load(rel: str, name: str):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, _REPO_ROOT / rel)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.unit
def test_ft_runner_reads_package_manager(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    module = _load("scripts/ft.py", "ft_under_test")
    monkeypatch.setattr(module, "REPO_ROOT", _checkout(tmp_path))
    assert module.pinned_pnpm_version() == "7.6.5"


@pytest.mark.unit
def test_apply_site_url_reads_package_manager(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    module = _load("scripts/apply-site-url.py", "apply_site_url_under_test")
    monkeypatch.setattr(module, "ROOT", _checkout(tmp_path))
    assert "pnpm@7.6.5 " in module.regenerate_site_command()
