"""Rejected, unconfirmed and legacy account rows across a real process restart.

Each phase runs in its own process that exits without a clean shutdown. These
are synthetic fixtures with an inert HTTP transport, not broker qualification.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.integration

_ROOT = Path(__file__).resolve().parents[4]
_ROUTE = "/api/v1/native/accounts/dhan/Synthetic"

_CHILD = """
import json, os, sys
from pathlib import Path
from uuid import uuid4
sys.path.insert(0, sys.argv[1])
from packages.core.core.tests.test_account_setup_rejection import _child
_child(*sys.argv[2:])
"""


def _child(workspace: str, phase: str, actions: str) -> None:
    """Run one process: build the app, replay the actions, report each reply, exit hard."""
    import importlib.util
    import os
    from uuid import uuid4

    import requests

    from flinttrade_core import auth_routes
    from flinttrade_core.app import _get_master_password, create_flask_app
    from flinttrade_core.backend_instance import acquire_backend_instance_lease
    from flinttrade_core.workspace_migrations import default_workspace_config, write_workspace_config
    from packages.core.core.tests.test_account_setup_production import _PROFILE_VALIDITY, connect

    phase, _, broker = phase.partition("_")
    broker = broker or "dhan"
    route = f"/api/v1/native/accounts/{broker}/Synthetic"
    path = Path(workspace)
    path.mkdir(mode=0o700, exist_ok=True)
    password = path / "master_password"
    if not password.exists():
        password.write_text("synthetic-password")
        password.chmod(0o600)
    os.environ["FLINTTRADE_WORKSPACE_DIR"] = str(path)
    mode = {"value": "ok"}
    calls: list[str] = []

    def send(session, request, **kwargs):
        calls.append(mode["value"])
        if mode["value"] == "timeout":
            raise requests.Timeout("synthetic no reply")
        response = requests.Response()
        if mode["value"] == "rejected":
            response.status_code = 401
            body = {
                "errorType": "Invalid_Authentication",
                "errorCode": "DH-901",
                "errorMessage": "Client ID or user generated access token is invalid or expired.",
            }
        else:
            response.status_code = 200
            body = {
                "dhanClientId": "Synthetic",
                "availabelBalance": 1000.0,
                "sodLimit": 1000.0,
                "utilizedAmount": 0.0,
                "tokenValidity": _PROFILE_VALIDITY,
            }
        response._content = json.dumps(body).encode()
        return response

    requests.Session.send = send

    import httpx

    kotak_mode = {"value": "ok"}
    kotak_ucc = {"value": "KN1"}

    def kotak_send(client, request, **kwargs):
        calls.append("httpx")
        path = request.url.path
        if path.endswith("tradeApiLogin"):
            if kotak_mode["value"] == "timeout":
                raise httpx.ConnectTimeout("synthetic no reply", request=request)
            data = {"token": "synthetic-view", "sid": "synthetic-sid", "ucc": kotak_ucc["value"],
                    "kType": "View", "status": "success"}
        elif path.endswith("tradeApiValidate"):
            data = {"token": "synthetic-trade", "sid": "synthetic-sid", "ucc": kotak_ucc["value"], "kType": "Trade",
                    "status": "success", "baseUrl": "https://example.invalid", "dataCenter": "synthetic"}
        elif path.endswith("get-client-ip"):
            return httpx.Response(
                200, request=request, json={"status": "success", "stCode": 1000, "data": [{"ip": "192.0.2.1"}]}
            )
        else:
            data = {"configs": {}}
        return httpx.Response(200, request=request, json={"data": data})

    httpx.Client.send = kotak_send
    if phase == "legacy":
        spec = importlib.util.spec_from_file_location("_rejection_fixtures", _ROOT / "tests/credential_fixtures.py")
        fixtures = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fixtures)
        fixtures.legacy_vault(
            path / "credentials.db",
            _get_master_password(),
            account_id="Synthetic",
            broker=broker,
            credentials={"client_id": "Synthetic", "access_token": "old-synthetic"},
        )
        config = default_workspace_config()
        config["brokers"]["registered"] = [f"{broker}:Synthetic"]
        write_workspace_config(path, config, expected_version=None)
    lease = acquire_backend_instance_lease()
    app = create_flask_app(backend_lease_proof=lease.proof)
    setup = app.extensions["flinttrade.account_setup"]
    setup.reconnect_cooldown = 0.0
    if phase in {"managed", "legacy"}:
        app.config["AUTH_SERVICE"].setup_account("operator", "operator@example.test", "synthetic-password")
    with app.app_context():
        token = auth_routes._create_token("operator", mode="explore")
    client = app.test_client()

    def headers():
        return {"Authorization": f"Bearer {token}", "Idempotency-Key": str(uuid4())}

    from flinttrade_core.broker_identity import BrokerSelector

    selector = BrokerSelector(broker, "Synthetic")
    report = []
    for action in actions.split(","):
        name, _, outcome = action.partition(":")
        mode["value"] = outcome or "ok"
        calls.clear()
        if name == "connect":
            response = connect(app, token)
        elif name == "reconnect":
            response = client.post(f"{route}/login", json={}, headers=headers())
        elif name == "relogin":
            fresh = {"client_id": "Synthetic", "access_token": "new-synthetic"}
            response = client.post(f"{route}/login", json={"credentials": fresh}, headers=headers())
        elif name in {"kotak_connect", "kotak_new"}:
            kotak_ucc["value"] = "KN1" if name == "kotak_connect" else "KN2"
            kotak_mode["value"] = outcome or "ok"
            response = client.post(
                "/api/v1/native/accounts",
                json={
                    "adapter_id": "kotakneo",
                    "account_id": kotak_ucc["value"],
                    "credentials": {
                        "consumer_key": "synthetic-key",
                        "mobile_number": "+910000000000",
                        "ucc": kotak_ucc["value"],
                        "totp": "000000",
                        "mpin": "000000",
                    },
                },
                headers=headers(),
            )
        elif name in {"kotak_relogin", "kotak_disconnect"}:
            kotak_ucc["value"] = "KN1"
            kotak_mode["value"] = outcome or "ok"
            kotak_route = "/api/v1/native/accounts/kotakneo/KN1"
            if name == "kotak_disconnect":
                response = client.delete(kotak_route, json={}, headers=headers())
            else:
                fresh = {
                    "consumer_key": "synthetic-key",
                    "mobile_number": "+910000000000",
                    "ucc": "KN1",
                    "totp": "000000",
                    "mpin": "000000",
                }
                response = client.post(f"{kotak_route}/login", json={"credentials": fresh}, headers=headers())
        elif name == "cooldown":
            setup.reconnect_cooldown = float(outcome)
            continue
        elif name == "wait":
            import time

            time.sleep(float(outcome))
            continue
        elif name == "connect_upstox":
            response = client.post(
                "/api/v1/native/accounts",
                json={"adapter_id": "upstox", "account_id": "U1", "credentials": {"access_token": "synthetic"}},
                headers=headers(),
            )
        elif name == "disconnect":
            response = client.delete(route, json={}, headers=headers())
        else:
            continue
        state = setup.credentials.selector_state(selector)
        listed = client.get("/api/v1/native/accounts", headers=headers()).json["data"]["accounts"]
        row = next((item for item in listed if item["account_id"] == "Synthetic"), None)
        report.append(
            {
                "action": name,
                "status": response.status_code,
                "body": response.json,
                "retry_after": response.headers.get("Retry-After"),
                "provider_calls": len(calls),
                "listed": row is not None,
                "sign_in": None if row is None else row.get("sign_in"),
                "signins": {f"{item['adapter_id']}:{item['account_id']}": item.get("sign_in") for item in listed},
                "credential_present": state.present,
                "held": setup.store.active_operation(setup.store.owner_capability(lease.proof)) is not None,
            }
        )
    print("REPORT " + json.dumps(report), flush=True)
    os._exit(0)


def _run(workspace: Path, phase: str, *actions: str) -> list[dict]:
    result = subprocess.run(
        [sys.executable, "-B", "-c", _CHILD, str(_ROOT), str(workspace), phase, ",".join(actions)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    lines = [line for line in result.stdout.splitlines() if line.startswith("REPORT ")]
    assert result.returncode == 0 and lines, result.stdout[-2000:] + result.stderr[-2000:]
    return json.loads(lines[-1].removeprefix("REPORT "))


def _split(workspace: Path, restart: bool, phase: str, first: list[str], then: list[str]) -> list[dict]:
    """Run the follow-up actions in the same process, or in a fresh one after a restart."""
    if restart:
        return _run(workspace, phase, *first) + _run(workspace, "reopen", *then)
    return _run(workspace, phase, *first, *then)


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    return tmp_path / "workspace"


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_rejected_token_allows_disconnect_then_connect(workspace: Path, restart: bool) -> None:
    """A rejected token is a definite refusal: it holds nothing, and the account can be replaced."""
    _run(workspace, "managed", "connect")
    reports = _split(workspace, restart, "reopen", ["reconnect:rejected"], ["disconnect", "connect"])
    rejected, disconnect, connect = reports
    assert rejected["status"] == 200
    assert rejected["body"]["receipt"]["state"] == "rejected"
    assert rejected["body"]["receipt"]["reason"] == "authentication_rejected"
    assert rejected["body"]["receipt"]["credentialGeneration"] is None
    assert rejected["body"]["runtimeStatus"] == "session_unavailable"
    assert rejected["provider_calls"] == 1
    assert rejected["credential_present"] and not rejected["held"]
    assert rejected["sign_in"] == "rejected"
    assert disconnect["status"] == 200
    assert disconnect["body"]["runtimeStatus"] == "removed"
    assert disconnect["provider_calls"] == 0
    assert not disconnect["credential_present"] and not disconnect["listed"]
    assert connect["status"] == 200
    assert connect["body"]["receipt"]["state"] == "committed"
    assert connect["credential_present"] and not connect["held"]


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_unconfirmed_sign_in_stays_held_and_blocks_disconnect(workspace: Path, restart: bool) -> None:
    """No reply from the broker is not a rejection: the hold survives and Disconnect is refused."""
    _run(workspace, "managed", "connect")
    reports = _split(workspace, restart, "reopen", ["reconnect:timeout"], ["disconnect"])
    unconfirmed, disconnect = reports
    assert unconfirmed["status"] == 200
    assert unconfirmed["body"]["receipt"]["state"] == "authentication_unknown"
    assert unconfirmed["body"]["runtimeStatus"] == "blocked"
    assert unconfirmed["held"]
    assert disconnect["status"] in (409, 503)
    assert disconnect["body"]["error"] in {"account_setup_conflict", "broker_account_cutover_unavailable"}
    assert disconnect["provider_calls"] == 0
    assert disconnect["credential_present"] and disconnect["held"]
    assert unconfirmed["sign_in"] == disconnect["sign_in"] == "unconfirmed"


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_unconfirmed_sign_in_can_be_retried_by_reconnect(workspace: Path, restart: bool) -> None:
    """Reconnect re-runs sign-in from a held unconfirmed state, and only sign-in."""
    _run(workspace, "managed", "connect")
    reports = _split(workspace, restart, "reopen", ["reconnect:timeout"], ["reconnect:ok"])
    unconfirmed, retry = reports
    assert unconfirmed["held"]
    assert retry["status"] == 200
    assert retry["body"]["receipt"]["state"] == "committed"
    assert retry["body"]["receipt"]["credentialGeneration"] == 2
    assert retry["body"]["runtimeStatus"] == "session_present"
    assert retry["provider_calls"] == 1
    assert retry["credential_present"] and not retry["held"]
    assert retry["sign_in"] is None


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
@pytest.mark.parametrize(
    "outcome,state,held",
    [("timeout", "authentication_unknown", True), ("rejected", "rejected", False)],
)
def test_failed_retry_follows_the_normal_rules(
    workspace: Path, restart: bool, outcome: str, state: str, held: bool
) -> None:
    """A retry with no reply stays held, and a rejected retry releases the hold."""
    _run(workspace, "managed", "connect")
    reports = _split(workspace, restart, "reopen", ["reconnect:timeout"], [f"reconnect:{outcome}", "disconnect"])
    retry, disconnect = reports[1:]
    assert retry["body"]["receipt"]["state"] == state
    assert retry["provider_calls"] == 1
    assert retry["held"] is held
    if held:
        assert disconnect["status"] in (409, 503)
        assert disconnect["credential_present"]
    else:
        assert disconnect["status"] == 200
        assert disconnect["body"]["runtimeStatus"] == "removed"


_STATES = {
    "healthy": ("managed", ["connect"]),
    "rejected": ("managed", ["connect", "reconnect:rejected"]),
    "unconfirmed": ("managed", ["connect", "reconnect:timeout"]),
    "legacy": ("legacy", []),
    "driverless_upstox": ("legacy_upstox", []),
    "driverless_groww": ("legacy_groww", []),
}


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
@pytest.mark.parametrize("state", list(_STATES))
def test_every_account_state_has_an_action_that_succeeds(workspace: Path, state: str, restart: bool) -> None:
    """No account state, before or after a restart, leaves the operator without a way forward."""
    phase, prepare = _STATES[state]
    actions = ["reconnect:ok"] if state == "healthy" else ["disconnect"]
    if state == "unconfirmed":
        actions = ["disconnect", "reconnect:ok"]
    if restart:
        _run(workspace, phase, *prepare)
        reports = _run(workspace, "reopen" + phase.partition("legacy")[2], *actions)
    else:
        reports = _run(workspace, phase, *prepare, *actions)[len(prepare) :]
    assert len(reports) == len(actions)
    assert any(report["status"] == 200 for report in reports), reports
    if state == "unconfirmed":
        blocked, retried = reports
        assert blocked["status"] == 409
        assert retried["status"] == 200 and retried["body"]["receipt"]["state"] == "committed"


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_an_unconfirmed_account_does_not_block_other_accounts(workspace: Path, restart: bool) -> None:
    """Kotak unconfirmed leaves a healthy Dhan account and a new connect fully working."""
    prepare = ["connect", "kotak_connect", "kotak_relogin:timeout"]
    follow = ["reconnect", "kotak_new", "disconnect"]
    reports = _split(workspace, restart, "managed", prepare, follow)
    unconfirmed = reports[len(prepare) - 1]
    assert unconfirmed["signins"]["kotakneo:KN1"] == "unconfirmed", unconfirmed["body"]
    reconnect, new, disconnect = reports[len(prepare) :]
    assert reconnect["status"] == 200, reconnect["body"]
    assert new["status"] == 200 and new["body"]["receipt"]["state"] == "committed", new["body"]
    assert disconnect["status"] == 200, disconnect["body"]
    assert disconnect["signins"]["kotakneo:KN1"] == "unconfirmed"


def test_disconnect_of_an_unconfirmed_account_is_refused_the_same_way_after_a_restart(workspace: Path) -> None:
    prepare = ["kotak_connect", "kotak_relogin:timeout"]
    (*_, same) = _run(workspace.parent / "wsa", "managed", *prepare, "kotak_disconnect")
    _run(workspace.parent / "wsb", "managed", *prepare)
    (after,) = _run(workspace.parent / "wsb", "reopen", "kotak_disconnect")
    assert (same["status"], same["body"]) == (after["status"], after["body"])
    assert same["status"] == 409


def test_a_second_reconnect_inside_the_cooldown_is_refused_with_a_retry_after(workspace: Path) -> None:
    reports = _run(
        workspace,
        "managed",
        "connect",
        "kotak_connect",
        "cooldown:30",
        "reconnect",
        "reconnect",
        "kotak_relogin",
        "disconnect",
    )
    *_, first, second, other, disconnect = reports
    assert first["status"] == 200, first["body"]
    assert second["status"] == 429 and second["body"]["error"] == "account_reconnect_cooldown"
    assert 1 <= second["body"]["retry_after"] <= 30
    assert second["retry_after"] == str(second["body"]["retry_after"])
    assert second["provider_calls"] == 0
    assert other["status"] == 200, other["body"]
    assert disconnect["status"] == 200, disconnect["body"]


def test_a_reconnect_is_accepted_again_when_the_cooldown_has_passed(workspace: Path) -> None:
    *_, first, second = _run(workspace, "managed", "connect", "cooldown:1", "reconnect", "wait:1.2", "reconnect")
    assert (first["status"], second["status"]) == (200, 200)


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_an_unconfirmed_account_still_refuses_its_own_disconnect(workspace: Path, restart: bool) -> None:
    prepare = ["kotak_connect", "kotak_relogin:timeout", "kotak_new"]
    (*_, refused) = _split(workspace, restart, "managed", prepare, ["kotak_disconnect"])
    assert refused["status"] == 409, refused["body"]
    assert refused["signins"]["kotakneo:KN1"] == "unconfirmed"


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_a_broker_without_a_setup_driver_cannot_reach_an_unconfirmed_state(workspace: Path, restart: bool) -> None:
    """Sign-in for a broker with no driver is refused before the ledger, so nothing is held."""
    if restart:
        _run(workspace, "managed", "connect")
        (refused,) = _run(workspace, "reopen", "connect_upstox")
    else:
        refused = _run(workspace, "managed", "connect", "connect_upstox")[-1]
    assert refused["status"] in (400, 409, 503), refused
    assert refused["provider_calls"] == 0
    assert not refused["held"]


@pytest.mark.unit
def test_only_unambiguous_replies_count_as_rejection() -> None:
    """Dhan DH-901 and a Kotak Neo HTTP 401 reject; every other failure stays unconfirmed."""
    import requests

    from flinttrade_core.account_setup_drivers import _dhan_rejected_token

    profile = "Failed to fetch user profile: "
    assert _dhan_rejected_token(Exception(profile + "{'errorType': 'Invalid_Authentication', 'errorCode': 'DH-901'}"))
    assert not _dhan_rejected_token(Exception(profile + "{'errorType': 'Invalid_Access', 'errorCode': 'DH-902'}"))
    assert not _dhan_rejected_token(Exception(profile + "{'errorType': 'Rate_Limit', 'errorCode': 'DH-904'}"))
    assert not _dhan_rejected_token(Exception(profile + "not a reply with DH-901"))
    assert not _dhan_rejected_token(Exception("Failed to fetch funds: {'errorCode': 'DH-901'}"))
    assert not _dhan_rejected_token(requests.Timeout("synthetic no reply"))


@pytest.mark.unit
@pytest.mark.parametrize(
    "body",
    [
        "{'errorCode': 'DH-901', 'detail': '" + "a" * 200_000 + "'}",
        "(" * 500 + ")" * 500,
        "[" * 100_000,
        "{'errorCode': 'DH-901'",
    ],
    ids=["oversized", "deeply_nested", "unterminated_nesting", "truncated"],
)
def test_an_oversized_or_unparseable_dhan_reply_stays_unconfirmed(body: str) -> None:
    from flinttrade_core.account_setup_drivers import _dhan_rejected_token

    assert not _dhan_rejected_token(Exception("Failed to fetch user profile: " + body))


@pytest.mark.unit
def test_kotak_rejection_rules_are_exact() -> None:
    import requests

    from flinttrade_core.account_setup_drivers import _kotak_rejected_credentials
    from flinttrade_core.exceptions import CredentialsInvalid, SessionExpired

    assert _kotak_rejected_credentials(CredentialsInvalid("rejected", broker_id="kotakneo", broker_code="401"))
    assert not _kotak_rejected_credentials(CredentialsInvalid("rejected", broker_id="kotakneo", broker_code="403"))
    assert not _kotak_rejected_credentials(CredentialsInvalid("did not succeed", broker_id="kotakneo"))
    assert not _kotak_rejected_credentials(SessionExpired("expired", broker_id="kotakneo", broker_code="401"))
    assert not _kotak_rejected_credentials(requests.Timeout("synthetic no reply"))


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_legacy_row_allows_disconnect_without_authentication(workspace: Path, restart: bool) -> None:
    """A migrated row is removed on Disconnect with no credentials and no broker call."""
    if restart:
        _run(workspace, "legacy", "list")
        (disconnect,) = _run(workspace, "reopen", "disconnect")
    else:
        (disconnect,) = _run(workspace, "legacy", "disconnect")
    assert disconnect["status"] == 200, disconnect["body"]
    assert disconnect["body"]["receipt"]["kind"] == "remove"
    assert disconnect["body"]["receipt"]["state"] == "committed"
    assert disconnect["body"]["runtimeStatus"] == "removed"
    assert disconnect["provider_calls"] == 0
    assert not disconnect["credential_present"] and not disconnect["held"]


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
@pytest.mark.parametrize("broker", ["upstox", "groww"])
def test_a_legacy_row_without_a_sign_in_driver_is_removed_locally(workspace: Path, broker: str, restart: bool) -> None:
    """Disconnect removes the row from FlintTrade only, with no broker call, before and after a restart."""
    if restart:
        _run(workspace, f"legacy_{broker}", "list")
        (disconnect,) = _run(workspace, f"reopen_{broker}", "disconnect")
    else:
        (disconnect,) = _run(workspace, f"legacy_{broker}", "disconnect")
    assert disconnect["status"] == 200, disconnect["body"]
    assert disconnect["provider_calls"] == 0
    assert not disconnect["listed"] and not disconnect["credential_present"]
    assert not any(key.startswith(broker) for key in disconnect["signins"])


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "after_restart"])
def test_legacy_row_rejected_token_allows_disconnect(workspace: Path, restart: bool) -> None:
    """Fresh credentials on a migrated row follow the same rejection rule as a managed row."""
    if restart:
        _run(workspace, "legacy", "list")
        phase = "reopen"
    else:
        phase = "legacy"
    reconnect, disconnect = _run(workspace, phase, "relogin:rejected", "disconnect")
    assert reconnect["body"]["receipt"]["state"] == "rejected", reconnect["body"]
    assert disconnect["body"]["runtimeStatus"] == "removed"
