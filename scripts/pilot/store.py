"""Reset or replay the pinned offline reference store in the current directory."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = Path.cwd() / "pilot-store"
FILES = ("discounts.py", "orders.py", "pricing.py", "test_store.py")
REVISION = "765e94aaddea6c05ee36dccd34d25a14ad78f2aaea722a0e53c977aac469f444"


def verified(folder):
    """Read a bounded snapshot of the pinned four files, normalizing CRLF."""
    if folder.is_symlink() or folder.is_junction() or not folder.is_dir():
        raise SystemExit("Missing or unsafe store target")
    entries = {p.name for p in folder.iterdir()}
    if folder == HERE / "target":
        entries.discard("__pycache__")
    if entries != set(FILES):
        raise SystemExit("Store target file mismatch")
    data = {}
    for name in FILES:
        path = folder / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 4096:
            raise SystemExit("Unsafe store file")
        data[name] = path.read_bytes().replace(b"\r\n", b"\n").decode("ascii")
    if hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest() != REVISION:
        raise SystemExit("Store revision mismatch")
    return data


def stage(folder, data):
    folder.mkdir()
    for name, text in data.items():
        (folder / name).write_bytes(text.encode("ascii"))


def reset():
    data = verified(HERE / "target")
    if ROOT.is_symlink() or ROOT.is_junction():
        raise SystemExit("Unsafe store root")
    if ROOT.exists():
        marker = ROOT / ".pilot"
        if marker.is_symlink() or not marker.is_file() or marker.read_bytes() != b"store-v1":
            raise SystemExit("Unmanaged store root")
        # Move aside edited files without recursively deleting operator data.
        previous = Path(tempfile.mkdtemp(prefix="previous-store-", dir=ROOT.parent))
        ROOT.rename(previous / ROOT.name)
    ROOT.mkdir()
    (ROOT / ".pilot").write_bytes(b"store-v1")
    for slot in ("a", "b"):
        stage(ROOT / slot, data)
        verified(ROOT / slot)
    print(REVISION)


def replay(slot):
    if ROOT.is_symlink() or ROOT.is_junction():
        raise SystemExit("Unsafe store root")
    data = verified(ROOT / slot)
    # Run only the verified bytes, insulated from changes after the read.
    with tempfile.TemporaryDirectory() as temp:
        sandbox = Path(temp)
        stage(sandbox / "store", data)
        (sandbox / "test_discount.py").write_text(
            "from orders import Store\n\n"
            "def test_discount_once():\n"
            "    assert Store().checkout([500, 500], 'SAVE10') == 900\n",
            encoding="ascii",
        )
        (sandbox / "pytest.ini").write_text("[pytest]\npythonpath = store\n")
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider",
             "-c", "pytest.ini", "--noconftest", "store/test_store.py", "test_discount.py"],
            cwd=sandbox, timeout=20,
            env={**{k: os.environ[k] for k in ("SYSTEMROOT", "TEMP", "TMP") if k in os.environ},
                 "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1"},
        )
        raise SystemExit(result.returncode)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    commands.add_parser("reset")
    commands.add_parser("replay").add_argument("slot", choices=["a", "b"])
    args = parser.parse_args()
    if args.command == "list":
        print(*json.loads((HERE / "cases.json").read_text()), sep="\n")
    elif args.command == "reset":
        reset()
    else:
        replay(args.slot)


if __name__ == "__main__":
    main()
