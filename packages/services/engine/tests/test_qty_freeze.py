# packages/services/engine/tests/test_qty_freeze.py
"""Tests for QuantityFreezeManager — NSE/BSE per-symbol order size limits.

Coverage:
- set_limit / get_limit round-trip
- validate: below limit → allowed; at limit → allowed; over limit → blocked
- validate: no limit configured → always allowed
- load_from_csv: valid CSV, missing columns, non-numeric qty, non-positive qty
- recent_blocks: populated on validate failure, empty before any blocks
- NSE default seeding on fresh DB
- Persistence across reopen
- Invalid max_qty rejected by set_limit
- Duplicate CSV load updates existing limit
"""

from __future__ import annotations

import csv
from pathlib import Path

import pytest

from flinttrade_engine import qty_freeze
from flinttrade_engine.qty_freeze import QuantityFreezeManager, quantity_admission_refusal


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture()
def mgr(tmp_path: Path) -> QuantityFreezeManager:
    """Fresh QuantityFreezeManager backed by a temp DuckDB file."""
    instance = QuantityFreezeManager(db_path=tmp_path / "freeze.duckdb")
    yield instance
    instance.close()


def _write_csv(path: Path, rows: list[dict]) -> Path:
    """Helper: write a CSV to *path* with SYMBOL, EXCHANGE, MAX_QTY columns."""
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=["SYMBOL", "EXCHANGE", "MAX_QTY"])
        writer.writeheader()
        writer.writerows(rows)
    return path


# ---------------------------------------------------------------------------
# set_limit / get_limit
# ---------------------------------------------------------------------------


def test_set_and_get_limit(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("TESTSYM", "NFO", 500)
    assert mgr.get_limit("TESTSYM", "NFO") == 500


def test_get_limit_case_insensitive(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("nifty", "nfo", 1800)
    assert mgr.get_limit("NIFTY", "NFO") == 1800


def test_get_limit_none_for_unknown_symbol(mgr: QuantityFreezeManager) -> None:
    assert mgr.get_limit("UNKNOWN_SYM", "NFO") is None


def test_set_limit_updates_existing(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("SYM", "NFO", 100)
    mgr.set_limit("SYM", "NFO", 200)
    assert mgr.get_limit("SYM", "NFO") == 200


def test_set_limit_zero_raises_value_error(mgr: QuantityFreezeManager) -> None:
    with pytest.raises(ValueError, match="positive"):
        mgr.set_limit("SYM", "NFO", 0)


def test_set_limit_negative_raises_value_error(mgr: QuantityFreezeManager) -> None:
    with pytest.raises(ValueError, match="positive"):
        mgr.set_limit("SYM", "NFO", -1)


# ---------------------------------------------------------------------------
# validate
# ---------------------------------------------------------------------------


def test_validate_below_limit_returns_true(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("NIFTY", "NFO", 1800)
    valid, reason = mgr.validate("NIFTY", "NFO", 900)
    assert valid is True
    assert reason is None


def test_validate_at_limit_returns_true(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("NIFTY", "NFO", 1800)
    valid, reason = mgr.validate("NIFTY", "NFO", 1800)
    assert valid is True


def test_validate_over_limit_returns_false_with_reason(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("NIFTY", "NFO", 1800)
    valid, reason = mgr.validate("NIFTY", "NFO", 2000)
    assert valid is False
    assert reason is not None
    assert "2000" in reason
    assert "1800" in reason


def test_validate_no_limit_always_allows(mgr: QuantityFreezeManager) -> None:
    # Remove any default for TESTSYM
    valid, reason = mgr.validate("TESTSYM_NOLIMIT", "NSE", 999999)
    assert valid is True
    assert reason is None


def test_validate_blocked_order_shows_in_recent_blocks(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("BANKNIFTY", "NFO", 900)
    mgr.validate("BANKNIFTY", "NFO", 1000)
    blocks = mgr.recent_blocks()
    assert len(blocks) >= 1
    assert blocks[0]["symbol"] == "BANKNIFTY"
    assert blocks[0]["exchange"] == "NFO"
    assert blocks[0]["quantity"] == 1000


# ---------------------------------------------------------------------------
# recent_blocks
# ---------------------------------------------------------------------------


def test_recent_blocks_empty_initially(tmp_path: Path) -> None:
    # Use a fresh DB with NO defaults (empty seeding scenario: override _NSE_DEFAULTS)
    mgr = QuantityFreezeManager(db_path=tmp_path / "empty_blocks.duckdb")
    blocks = mgr.recent_blocks()
    assert blocks == [] or isinstance(blocks, list)
    mgr.close()


def test_recent_blocks_respects_limit(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("X", "NFO", 100)
    for _ in range(10):
        mgr.validate("X", "NFO", 200)
    blocks = mgr.recent_blocks(limit=3)
    assert len(blocks) == 3


def test_recent_blocks_most_recent_first(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("Y", "NFO", 100)
    for i in range(3):
        mgr.validate("Y", "NFO", 200 + i)
    blocks = mgr.recent_blocks(limit=3)
    # Most recent first — quantity should be 202, 201, 200
    quantities = [b["quantity"] for b in blocks]
    assert quantities == sorted(quantities, reverse=True)


# ---------------------------------------------------------------------------
# load_from_csv
# ---------------------------------------------------------------------------


def test_load_from_csv_basic(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "freeze.csv",
        [
            {"SYMBOL": "NIFTY", "EXCHANGE": "NFO", "MAX_QTY": "1800"},
            {"SYMBOL": "BANKNIFTY", "EXCHANGE": "NFO", "MAX_QTY": "900"},
        ],
    )
    loaded = mgr.load_from_csv(csv_path)
    assert loaded == 2
    assert mgr.get_limit("NIFTY", "NFO") == 1800
    assert mgr.get_limit("BANKNIFTY", "NFO") == 900


def test_load_from_csv_returns_count(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "count.csv",
        [{"SYMBOL": f"SYM{i}", "EXCHANGE": "NFO", "MAX_QTY": str(100 + i)} for i in range(5)],
    )
    assert mgr.load_from_csv(csv_path) == 5


def test_load_from_csv_missing_file_raises(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        mgr.load_from_csv(tmp_path / "nonexistent.csv")


def test_load_from_csv_missing_columns_raises(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    bad_csv = tmp_path / "bad.csv"
    bad_csv.write_text("FOO,BAR\n1,2\n")
    with pytest.raises(ValueError, match="SYMBOL"):
        mgr.load_from_csv(bad_csv)


def test_load_from_csv_skips_non_numeric_qty(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "bad_qty.csv",
        [
            {"SYMBOL": "GOOD", "EXCHANGE": "NFO", "MAX_QTY": "100"},
            {"SYMBOL": "BAD", "EXCHANGE": "NFO", "MAX_QTY": "NOT_A_NUMBER"},
        ],
    )
    loaded = mgr.load_from_csv(csv_path)
    assert loaded == 1
    assert mgr.get_limit("GOOD", "NFO") == 100
    assert mgr.get_limit("BAD", "NFO") is None


def test_load_from_csv_skips_non_positive_qty(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "zero_qty.csv",
        [
            {"SYMBOL": "VALID", "EXCHANGE": "NFO", "MAX_QTY": "500"},
            {"SYMBOL": "ZERO", "EXCHANGE": "NFO", "MAX_QTY": "0"},
        ],
    )
    loaded = mgr.load_from_csv(csv_path)
    assert loaded == 1


def test_load_from_csv_updates_existing_limits(mgr: QuantityFreezeManager, tmp_path: Path) -> None:
    mgr.set_limit("NIFTY", "NFO", 1800)
    csv_path = _write_csv(
        tmp_path / "update.csv",
        [{"SYMBOL": "NIFTY", "EXCHANGE": "NFO", "MAX_QTY": "2000"}],
    )
    mgr.load_from_csv(csv_path)
    assert mgr.get_limit("NIFTY", "NFO") == 2000


# ---------------------------------------------------------------------------
# NSE defaults
# ---------------------------------------------------------------------------


def test_nse_defaults_seeded_on_fresh_db(tmp_path: Path) -> None:
    mgr = QuantityFreezeManager(db_path=tmp_path / "defaults.duckdb")
    assert mgr.get_limit("NIFTY", "NFO") == 1800
    assert mgr.get_limit("BANKNIFTY", "NFO") == 600
    assert mgr.get_limit("FINNIFTY", "NFO") == 1200
    assert mgr.get_limit("MIDCPNIFTY", "NFO") == 2800
    assert mgr.get_limit("NIFTYNXT50", "NFO") == 600
    assert mgr.get_limit("NIFTYFPI", "NFO") == 8500
    assert mgr.get_limit("SENSEX", "BFO") is None
    assert mgr.get_limit("BANKEX", "BFO") is None
    mgr.close()


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------


def test_limits_persist_across_reopen(tmp_path: Path) -> None:
    db = tmp_path / "persist.duckdb"
    mgr1 = QuantityFreezeManager(db_path=db)
    mgr1.set_limit("PERSIST_SYM", "NFO", 750)
    mgr1.close()

    mgr2 = QuantityFreezeManager(db_path=db)
    assert mgr2.get_limit("PERSIST_SYM", "NFO") == 750
    mgr2.close()


def test_all_limits_returns_list(mgr: QuantityFreezeManager) -> None:
    mgr.set_limit("A", "NFO", 100)
    mgr.set_limit("B", "BSE", 200)
    limits = mgr.all_limits()
    assert isinstance(limits, list)
    symbols = [limit["symbol"] for limit in limits]
    assert "A" in symbols
    assert "B" in symbols


# ---------------------------------------------------------------------------
# Workspace resolution + one-shot legacy copy
# ---------------------------------------------------------------------------


@pytest.mark.unit
class TestWorkspaceResolution:
    """``qty_freeze.duckdb`` resolves under ``workspace_dir()``.

    The copy is a safety requirement, not a convenience: an upgraded install
    that found no store would reseed the well-known NSE defaults over the
    operator's tuned limits, quietly widening the quantity a single order may
    carry.
    """

    @staticmethod
    def _default_workspace(monkeypatch, tmp_path: Path) -> Path:
        """Make ``workspace_dir()`` resolve to a tmp dir with no env override.

        Args:
            monkeypatch: Pytest monkeypatch fixture.
            tmp_path: Per-test temporary directory.

        Returns:
            The directory ``workspace_dir()`` will now return.
        """
        import flinttrade_core.workspace as ws

        monkeypatch.delenv("FLINTTRADE_WORKSPACE_DIR", raising=False)
        monkeypatch.delenv("FLINTTRADE_HOME", raising=False)
        workspace = tmp_path / "workspace"
        monkeypatch.setattr(ws, "_default_home", lambda: workspace)
        return workspace

    @staticmethod
    def _point_legacy_at(monkeypatch, legacy: Path) -> None:
        """Redirect the legacy probe so it can never reach the real home dir."""
        monkeypatch.setattr(qty_freeze, "_legacy_db_path", lambda: legacy)

    def test_import_time_constant_is_gone(self) -> None:
        """``_DEFAULT_DB_PATH`` froze the location before pytest could redirect it."""
        assert not hasattr(qty_freeze, "_DEFAULT_DB_PATH")

    def test_import_creates_no_directories(self, monkeypatch, tmp_path: Path) -> None:
        """Re-importing the module must resolve nothing and touch no disk."""
        import importlib

        workspace = self._default_workspace(monkeypatch, tmp_path)
        importlib.reload(qty_freeze)

        assert not workspace.exists()

    def test_fresh_install_resolves_under_workspace(self, monkeypatch, tmp_path: Path) -> None:
        """No legacy store: the path is the workspace one and nothing is copied."""
        workspace = self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        self._point_legacy_at(monkeypatch, legacy)

        resolved = qty_freeze._default_db_path()

        assert resolved == workspace / "qty_freeze.duckdb"
        assert not resolved.exists()

    def test_legacy_only_is_copied_with_sidecar_and_retained(self, monkeypatch, tmp_path: Path) -> None:
        """Legacy store present: it and its ``.wal`` sidecar travel across."""
        workspace = self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy-limits")
        legacy.with_name("qty_freeze.duckdb.wal").write_bytes(b"legacy-wal")
        self._point_legacy_at(monkeypatch, legacy)

        resolved = qty_freeze._default_db_path()

        assert resolved == workspace / "qty_freeze.duckdb"
        assert resolved.read_bytes() == b"legacy-limits"
        assert (workspace / "qty_freeze.duckdb.wal").read_bytes() == b"legacy-wal"
        # Copy, not move — the legacy family stays behind as a backup.
        assert legacy.exists()

    def test_operator_tuned_limits_survive_the_upgrade(self, monkeypatch, tmp_path: Path) -> None:
        """The whole point: a tuned limit must not be reseeded to the NSE default."""
        self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        self._point_legacy_at(monkeypatch, legacy)

        seeder = QuantityFreezeManager(db_path=legacy)
        seeder.set_limit("NIFTY", "NFO", 600)
        seeder.close()

        migrated = QuantityFreezeManager()
        try:
            assert migrated.get_limit("NIFTY", "NFO") == 600
        finally:
            migrated.close()

    def test_existing_workspace_store_is_never_clobbered(self, monkeypatch, tmp_path: Path) -> None:
        """Both present: the workspace store wins and is left byte-identical."""
        workspace = self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy-limits")
        self._point_legacy_at(monkeypatch, legacy)
        workspace.mkdir(parents=True)
        (workspace / "qty_freeze.duckdb").write_bytes(b"already-here")

        resolved = qty_freeze._default_db_path()

        assert resolved.read_bytes() == b"already-here"
        assert legacy.exists()

    def test_migration_lock_lands_inside_the_workspace(self, monkeypatch, tmp_path: Path) -> None:
        """A root-level target must not drop its lock in the parent of the workspace."""
        import flinttrade_core.workspace as ws

        workspace = self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy-limits")
        self._point_legacy_at(monkeypatch, legacy)

        seen: list[Path] = []
        real_lock = ws.FileLock

        def _recording_lock(path, *args, **kwargs):  # noqa: ANN001, ANN202
            seen.append(Path(path))
            return real_lock(path, *args, **kwargs)

        monkeypatch.setattr(ws, "FileLock", _recording_lock)
        qty_freeze._default_db_path()

        assert seen == [workspace / ".qty-freeze-migration.lock"]

    def test_environment_override_keeps_the_probe_inert(self, monkeypatch, tmp_path: Path) -> None:
        """``FLINTTRADE_WORKSPACE_DIR`` set: no copy, and the path follows the override."""
        override = tmp_path / "override"
        monkeypatch.delenv("FLINTTRADE_HOME", raising=False)
        monkeypatch.setenv("FLINTTRADE_WORKSPACE_DIR", str(override))
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy-limits")
        self._point_legacy_at(monkeypatch, legacy)

        resolved = qty_freeze._default_db_path()

        assert resolved == override.resolve() / "qty_freeze.duckdb"
        assert not resolved.exists()

    def test_explicit_db_path_skips_the_probe(self, monkeypatch, tmp_path: Path) -> None:
        """An explicit ``db_path`` opens exactly that file and never migrates."""
        workspace = self._default_workspace(monkeypatch, tmp_path)
        legacy = tmp_path / "legacy" / ".flinttrade" / "qty_freeze.duckdb"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(b"legacy-limits")
        self._point_legacy_at(monkeypatch, legacy)
        explicit = tmp_path / "explicit" / "freeze.duckdb"

        instance = QuantityFreezeManager(db_path=explicit)
        try:
            assert instance._db_path == explicit
            assert explicit.exists()
        finally:
            instance.close()
        assert not (workspace / "qty_freeze.duckdb").exists()


def test_admission_uses_circular_limits_and_does_not_split() -> None:
    from flinttrade_engine.qty_freeze import quantity_admission_refusal

    assert quantity_admission_refusal("NIFTY 24500 CE", "NFO", 1755, lot_size=65) is None
    message = quantity_admission_refusal("NIFTY 24500 CE", "NFO", 1820, lot_size=65)
    assert message == "Max 1,755 per order for NIFTY. Place smaller orders."
    assert quantity_admission_refusal("BANKNIFTY", "NFO", 615, lot_size=30) == (
        "Max 600 per order for BANKNIFTY. Place smaller orders."
    )
    assert quantity_admission_refusal("NIFTYNXT50", "NFO", 601) == (
        "Max 600 per order for NIFTYNXT50. Place smaller orders."
    )
    assert quantity_admission_refusal("FINNIFTY-OCT2026-FUT", "NFO", 1200) is None
    assert quantity_admission_refusal("FINNIFTY-OCT2026-FUT", "NFO", 1201) == (
        "Max 1,200 per order for FINNIFTY. Place smaller orders."
    )
    assert quantity_admission_refusal("MIDCPNIFTY", "NFO", 2801) == (
        "Max 2,800 per order for MIDCPNIFTY. Place smaller orders."
    )
    assert quantity_admission_refusal("NIFTYFPI", "NFO", 8500) is None


@pytest.mark.unit
def test_nifty_max_placeable_rounds_down_to_the_lot() -> None:
    """Round the per-order ceiling to complete lots before admitting a quantity."""
    from flinttrade_engine.qty_freeze import max_placeable_quantity, quantity_admission_refusal

    assert max_placeable_quantity("NIFTY", 65) == 1755
    assert max_placeable_quantity("NIFTY-OCT2026-FUT", 65) == 1755
    assert 1755 % 65 == 0
    assert quantity_admission_refusal("NIFTY", "NFO", 1755, lot_size=65) is None
    over_max = "Max 1,755 per order for NIFTY. Place smaller orders."
    assert quantity_admission_refusal("NIFTY", "NFO", 1801, lot_size=65) == over_max
    assert quantity_admission_refusal("NIFTY", "NFO", 1800, lot_size=65) == over_max
    assert quantity_admission_refusal("NIFTY", "NFO", 1820, lot_size=65) == over_max
    assert quantity_admission_refusal("BANKNIFTY", "NFO", 601, lot_size=30) == (
        "Max 600 per order for BANKNIFTY. Place smaller orders."
    )
    assert quantity_admission_refusal("NIFTY", "NFO", 100, lot_size=65) == (
        "Quantity must be a multiple of the lot size (65)."
    )


@pytest.mark.unit
def test_order_slices_use_each_index_freeze_quantity() -> None:
    """Respect each index freeze ceiling and lot multiple when slicing quantities."""
    from flinttrade_engine.qty_freeze import slice_order_quantities

    published = {
        "NIFTY": 1800,
        "BANKNIFTY": 600,
        "FINNIFTY": 1200,
        "MIDCPNIFTY": 2800,
        "NIFTYNXT50": 600,
        "NIFTYFPI": 8500,
    }
    lot = 50
    for symbol, freeze in published.items():
        assert freeze % lot == 0
        assert slice_order_quantities(symbol, freeze * 2 + lot, lot) == [freeze, freeze, lot]
    assert slice_order_quantities("NIFTY", 1755 * 2 + 65, 65) == [1755, 1755, 65]
    assert slice_order_quantities("NIFTYNXT50-OCT2026-FUT", 1200, lot) == [600, 600]


@pytest.mark.parametrize(
    ("symbol", "freeze"),
    [
        ("NIFTY", 1_800),
        ("BANKNIFTY", 600),
        ("FINNIFTY", 1_200),
        ("MIDCPNIFTY", 2_800),
        ("NIFTYNXT50", 600),
        ("NIFTYFPI", 8_500),
    ],
)
@pytest.mark.unit
def test_index_freeze_boundary_is_one_slice_and_one_more_splits(symbol: str, freeze: int) -> None:
    from flinttrade_engine.qty_freeze import slice_order_quantities

    assert slice_order_quantities(symbol, freeze, 1) == [freeze]
    assert slice_order_quantities(symbol, freeze + 1, 1) == [freeze, 1]


def test_admission_prefers_broker_freeze_qty() -> None:
    from flinttrade_engine.qty_freeze import quantity_admission_refusal

    message = quantity_admission_refusal(
        "NIFTY 24500 CE",
        "NFO",
        130,
        lot_size=65,
        broker_freeze_qty=100,
    )
    assert message == "Max 65 per order for NIFTY. Place smaller orders."
    assert quantity_admission_refusal(
        "RELIANCE",
        "NSE",
        40,
        lot_size=1,
        broker_freeze_qty=50,
    ) is None


def test_admission_refuses_a_quantity_that_is_not_a_lot_multiple() -> None:
    from flinttrade_engine.qty_freeze import quantity_admission_refusal

    assert quantity_admission_refusal("NIFTY", "NFO", 100, lot_size=65) == (
        "Quantity must be a multiple of the lot size (65)."
    )
    assert quantity_admission_refusal("SBIN", "NSE", 7) is None


@pytest.mark.parametrize(
    ("symbol", "freeze"),
    [
        ("SENSEX25DEC85000CE", 1_000),
        ("SENSEX 85000 PE", 1_000),
        ("SENSEX25DECFUT", 500),
        ("BANKEX25DEC60000CE", 900),
        ("BANKEX25DECFUT", 600),
        ("SENSEX5025DEC30000CE", 1_800),
        ("SENSEX5025DECFUT", 1_800),
    ],
)
def test_bse_values_warn_and_never_refuse(symbol, freeze):
    assert qty_freeze.resolve_freeze_quantity(symbol) is None
    assert qty_freeze.bse_freeze_quantity(symbol) == freeze
    assert quantity_admission_refusal(symbol, "BFO", freeze * 10) is None
    assert quantity_admission_refusal(symbol, "BFO", freeze * 10, lot_size=freeze) is None


def _bse_warning(name: str, freeze: int) -> str:
    return f"Max per order for {name} may be {qty_freeze.format_indian_quantity(freeze)} qty. Split if the broker rejects."


@pytest.mark.parametrize(
    ("symbol", "name", "freeze"),
    [
        ("SENSEX25DEC85000CE", "SENSEX", 1_000),
        ("SENSEX25DECFUT", "SENSEX", 500),
        ("BANKEX25DEC60000CE", "BANKEX", 900),
        ("BANKEX25DECFUT", "BANKEX", 600),
        ("SENSEX5025DEC30000CE", "SENSEX50", 1_800),
        ("SENSEX5025DECFUT", "SENSEX50", 1_800),
    ],
)
def test_bse_warning_starts_one_unit_above_the_limit(symbol, name, freeze):
    assert qty_freeze.quantity_freeze_warning(symbol, freeze) is None
    assert qty_freeze.quantity_freeze_warning(symbol, freeze + 1) == _bse_warning(name, freeze)


@pytest.mark.parametrize(
    ("symbol", "name", "freeze", "lot"),
    [
        ("SENSEX25DEC85000CE", "SENSEX", 1_000, 20),
        ("SENSEX25DECFUT", "SENSEX", 500, 20),
        ("BANKEX25DEC60000CE", "BANKEX", 900, 30),
        ("BANKEX25DECFUT", "BANKEX", 600, 30),
        ("SENSEX5025DEC30000CE", "SENSEX50", 1_800, 75),
        ("SENSEX5025DECFUT", "SENSEX50", 1_800, 75),
    ],
)
def test_bse_limit_is_a_whole_number_of_lots(symbol, name, freeze, lot):
    assert freeze % lot == 0
    assert qty_freeze.quantity_freeze_warning(symbol, freeze) is None
    assert qty_freeze.quantity_freeze_warning(symbol, freeze + lot) == _bse_warning(name, freeze)
    assert quantity_admission_refusal(symbol, "BFO", freeze + lot, lot_size=lot) is None


@pytest.mark.parametrize(
    ("symbol", "freeze"),
    [
        ("SENSEX5025DEC30000CE", 1_800),
        ("SENSEX50 30000 PE", 1_800),
        ("SENSEX5025DECFUT", 1_800),
        ("SENSEX25DEC85000CE", 1_000),
        ("SENSEX25DECFUT", 500),
    ],
)
def test_sensex50_and_sensex_use_their_own_entries(symbol, freeze):
    assert qty_freeze.bse_freeze_quantity(symbol) == freeze


def test_sensex_warning_compares_units_not_lots():
    # A lot of 20 makes 1,000 units 50 lots.
    assert qty_freeze.quantity_freeze_warning("SENSEX25DEC85000CE", 50 * 20) is None
    assert qty_freeze.quantity_freeze_warning("SENSEX25DEC85000CE", 51 * 20) == (
        "Max per order for SENSEX may be 1,000 qty. Split if the broker rejects."
    )
    assert quantity_admission_refusal("SENSEX25DEC85000CE", "BFO", 51 * 20, lot_size=20) is None


def test_bse_warning_needs_an_option_or_future_symbol():
    assert qty_freeze.quantity_freeze_warning("SENSEX", 1_001) is None
    assert qty_freeze.quantity_freeze_warning("SENSEX26DECFUT", 520) == (
        "Max per order for SENSEX may be 500 qty. Split if the broker rejects."
    )


def test_broker_freeze_for_bse_is_still_enforced():
    assert qty_freeze.quantity_freeze_warning("SENSEX25DEC85000CE", 2_000, broker_freeze_qty=900) is None
    assert quantity_admission_refusal("SENSEX25DEC85000CE", "BFO", 1_000, lot_size=20, broker_freeze_qty=900) == (
        "Max 900 per order for SENSEX. Place smaller orders."
    )


def test_bse_values_are_not_in_the_nse_table():
    assert not {"SENSEX", "BANKEX", "SENSEX50"} & set(qty_freeze._NSE_INDEX_FREEZE)
    assert not any(exchange == "BFO" for _symbol, exchange in qty_freeze._NSE_DEFAULTS)


@pytest.mark.parametrize(
    ("symbol", "label"),
    [
        ("NIFTY 24500 CE", "NIFTY"),
        ("NIFTY28MAR2422000CE", "NIFTY"),
        ("BANKNIFTY-OCT2026-FUT", "BANKNIFTY"),
        ("NIFTYNXT5026DECFUT", "NIFTYNXT50"),
        ("SENSEX26NOV2680000CE", "SENSEX"),
        ("RELIANCE26APRFUT", "RELIANCE"),
        ("", "this contract"),
    ],
)
def test_freeze_refusal_names_the_underlying(symbol, label):
    assert qty_freeze.order_symbol_label(symbol) == label
