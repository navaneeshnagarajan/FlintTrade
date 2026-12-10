"""Regression tests for Identity H8 CLA GPG binding.

The gate is for external contributor pull requests. Push-to-main after a
cursor[bot] squash-merge must not treat the merger as a CLA subject.
"""

from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess

import pytest
import yaml

REPO = pathlib.Path(__file__).resolve().parents[2]


def _auto_attested_contributors() -> list[str]:
    cfg = yaml.safe_load((REPO / ".github" / "cla-config.yml").read_text(encoding="utf-8"))
    return [
        str(c["github_username"])
        for c in cfg.get("contributors", [])
        if "auto-attestation" in str(c.get("notes", ""))
    ]


def _load_checker():
    spec = importlib.util.spec_from_file_location(
        "check_cla_gpg_binding", REPO / "scripts" / "check-cla-gpg-binding.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _clear_author_env(monkeypatch) -> None:
    for key in ("PR_AUTHOR", "GITHUB_ACTOR", "GITHUB_EVENT_NAME", "GITHUB_BASE_REF"):
        monkeypatch.delenv(key, raising=False)


@pytest.mark.unit
def test_push_event_with_cursor_bot_actor_is_not_enforced(monkeypatch, capsys) -> None:
    """Reproduce the 2026-08-23 main Supply Chain failure and require skip."""
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    monkeypatch.setenv("GITHUB_ACTOR", "cursor[bot]")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")

    assert checker.main() == 0
    assert "CLA binding not enforced" in capsys.readouterr().out


@pytest.mark.unit
def test_schedule_event_does_not_use_github_actor(monkeypatch, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    monkeypatch.setenv("GITHUB_ACTOR", "github-actions[bot]")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "schedule")

    assert checker.main() == 0
    assert "CLA binding not enforced" in capsys.readouterr().out


@pytest.mark.unit
def test_external_pr_author_without_cla_record_fails(monkeypatch, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    monkeypatch.setenv("PR_AUTHOR", "external-contributor")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")

    assert checker.main() == 1
    assert "unsigned_cla" in capsys.readouterr().err


@pytest.mark.unit
def test_owner_record_auto_attests_on_pull_request(monkeypatch, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    attested = _auto_attested_contributors()
    assert len(attested) == 1
    monkeypatch.setenv("PR_AUTHOR", attested[0])
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")

    assert checker.main() == 0
    assert "auto-attested" in capsys.readouterr().out


@pytest.mark.unit
def test_local_github_actor_fallback_still_resolves_owner(monkeypatch, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    attested = _auto_attested_contributors()
    assert len(attested) == 1
    monkeypatch.setenv("GITHUB_ACTOR", attested[0])

    assert checker.main() == 0
    assert "auto-attested" in capsys.readouterr().out


@pytest.mark.unit
def test_supply_chain_cla_job_requires_external_fork_pull_request() -> None:
    """Pin the workflow `if:` so push-to-main cannot re-arm Identity H8."""
    workflow = (REPO / ".github" / "workflows" / "supply-chain.yml").read_text(encoding="utf-8")
    assert "cla-gpg-binding:" in workflow
    assert (
        "if: ${{ github.event_name == 'pull_request' && !github.event.pull_request.draft && "
        "github.event.pull_request.head.repo.full_name != github.repository }}"
    ) in workflow


def _write_config(tmp_path, contributors: str, repo_owner: str = "example-org"):
    config = tmp_path / "cla-config.yml"
    config.write_text(f"repo_owner: {repo_owner}\ncontributors:\n{contributors}", encoding="utf-8")
    return config


_ATTESTED_PERSON = """  - github_username: listed-maintainer
    gpg_fingerprint: ""
    notes: recorded explicitly as repo-owner auto-attestation
"""
_PLAIN_PERSON = """  - github_username: listed-contributor
    gpg_fingerprint: ""
    notes: signed by commenting
"""


@pytest.mark.unit
def test_listed_auto_attested_contributor_passes_when_repo_owner_differs(monkeypatch, tmp_path, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    monkeypatch.setattr(checker, "CLA_CONFIG", _write_config(tmp_path, _ATTESTED_PERSON))
    monkeypatch.setenv("PR_AUTHOR", "listed-maintainer")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")

    assert checker.main() == 0
    assert "auto-attested" in capsys.readouterr().out


@pytest.mark.unit
def test_repo_owner_without_auto_attested_entry_does_not_skip(monkeypatch, tmp_path, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    monkeypatch.setattr(checker, "CLA_CONFIG", _write_config(tmp_path, _PLAIN_PERSON, repo_owner="listed-contributor"))
    monkeypatch.setenv("PR_AUTHOR", "listed-contributor")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")

    assert checker.main() == 1
    assert "missing_gpg_fingerprint" in capsys.readouterr().err


@pytest.mark.unit
def test_config_path_from_env_wins_over_the_checked_out_copy(monkeypatch, tmp_path, capsys) -> None:
    checker = _load_checker()
    _clear_author_env(monkeypatch)
    head_config = tmp_path / "head" / "cla-config.yml"
    head_config.parent.mkdir()
    head_config.write_text("contributors:\n" + _ATTESTED_PERSON.replace("listed-maintainer", "fork-author"), encoding="utf-8")
    base_config = tmp_path / "base" / "cla-config.yml"
    base_config.parent.mkdir()
    base_config.write_text("contributors: []\n", encoding="utf-8")
    monkeypatch.setattr(checker, "CLA_CONFIG", head_config)
    monkeypatch.setenv("CLA_CONFIG_PATH", str(base_config))
    monkeypatch.setenv("PR_AUTHOR", "fork-author")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")

    assert checker.main() == 1
    assert "unsigned_cla" in capsys.readouterr().err


def _cla_job() -> dict:
    workflow = yaml.safe_load((REPO / ".github" / "workflows" / "supply-chain.yml").read_text(encoding="utf-8"))
    return workflow["jobs"]["cla-gpg-binding"]


@pytest.mark.unit
def test_supply_chain_cla_job_checks_out_the_base_commit() -> None:
    steps = _cla_job()["steps"]
    checkouts = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
    assert len(checkouts) == 1
    assert checkouts[0]["with"]["ref"] == "${{ github.event.pull_request.base.sha }}"
    runs = [s for s in steps if "check-cla-gpg-binding.py" in str(s.get("run", ""))]
    assert len(runs) == 1
    assert "python scripts/check-cla-gpg-binding.py" in runs[0]["run"]
    assert runs[0]["env"]["CLA_CONFIG_PATH"] == "${{ github.workspace }}/.github/cla-config.yml"
    assert runs[0]["env"]["PR_HEAD_SHA"] == "${{ github.event.pull_request.head.sha }}"
    fetch = [s for s in steps if "pull/" in str(s.get("run", "")) and "/head" in str(s.get("run", ""))]
    assert len(fetch) == 1


def _git(cwd, *args: str) -> str:
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.test", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.test"}
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True, env={**os.environ, **env}).stdout.strip()


@pytest.mark.unit
def test_commit_range_uses_the_pull_request_head_when_checked_out_at_base(monkeypatch, tmp_path) -> None:
    checker = _load_checker()
    _git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "a").write_text("a")
    _git(tmp_path, "add", "a")
    _git(tmp_path, "commit", "-q", "-m", "base")
    base = _git(tmp_path, "rev-parse", "HEAD")
    _git(tmp_path, "update-ref", "refs/remotes/origin/main", base)
    _git(tmp_path, "checkout", "-q", "-b", "pr")
    (tmp_path / "b").write_text("b")
    _git(tmp_path, "add", "b")
    _git(tmp_path, "commit", "-q", "-m", "pr commit")
    pr_head = _git(tmp_path, "rev-parse", "HEAD")
    _git(tmp_path, "checkout", "-q", "main")

    monkeypatch.setattr(checker, "REPO", tmp_path)
    monkeypatch.setenv("GITHUB_BASE_REF", "main")
    monkeypatch.setenv("PR_HEAD_SHA", pr_head)

    assert checker._commit_range() == [pr_head]
