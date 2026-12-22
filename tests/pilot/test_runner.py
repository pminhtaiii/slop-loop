"""Exercise the offline pilot exactly as a maintainer would."""

import json
from pathlib import Path
import subprocess
import sys

PILOT = Path(__file__).resolve().parents[2] / "scripts" / "pilot"


def run(folder, *args, expected=0):
    result = subprocess.run(
        [sys.executable, PILOT / "store.py", *args],
        cwd=folder, capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == expected, result.stdout + result.stderr
    return result.stdout + result.stderr


def test_list(tmp_path):
    assert run(tmp_path, "list").splitlines() == [
        "pricing", "double-discount", "checkout", "checkout-resolved",
        "withdrawn", "unsupported",
    ]
    cases = json.loads((PILOT / "cases.json").read_text())
    assert cases["checkout"]["body"] == cases["checkout-resolved"]["body"]
    assert not cases["checkout"]["comments"]
    assert cases["checkout-resolved"]["comments"]


def test_reset(tmp_path):
    revision = run(tmp_path, "reset").strip()
    assert len(bytes.fromhex(revision)) == 32
    first, second = [tmp_path / "pilot-store" / slot for slot in ("a", "b")]
    assert sorted(p.name for p in first.iterdir()) == [
        "discounts.py", "orders.py", "pricing.py", "test_store.py",
    ]
    original = (second / "orders.py").read_bytes()
    (first / "orders.py").write_text("changed")
    (first / "extra.py").touch()
    assert (second / "orders.py").read_bytes() == original
    assert run(tmp_path, "reset").strip() == revision
    assert (first / "orders.py").read_bytes() == original
    assert not (first / "extra.py").exists()


def test_replay(tmp_path):
    run(tmp_path, "reset")
    for slot in ("a", "b"):
        result = run(tmp_path, "replay", slot, expected=1)
        assert "assert 810 == 900" in result
        assert "1 failed, 2 passed" in result


def test_refuse_before_pytest(tmp_path):
    assert "Missing" in run(tmp_path, "replay", "a", expected=1)
    run(tmp_path, "reset")
    path = tmp_path / "pilot-store" / "a" / "orders.py"
    path.write_text("raise RuntimeError('executed dirty target')")
    assert run(tmp_path, "replay", "a", expected=1).strip() == "Store revision mismatch"


def test_unmanaged(tmp_path):
    folder = tmp_path / "pilot-store"
    folder.mkdir()
    (folder / "keep").touch()
    assert "Unmanaged" in run(tmp_path, "reset", expected=1)
    assert (folder / "keep").exists()
