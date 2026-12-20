# Replay the Python store

Use Python 3.12+ with pytest 8+ installed locally. From the repository root,
run the following in PowerShell. Use a private scratch directory outside
the repository for the two copies so other test discovery stays separate.

```powershell
$runner = (Resolve-Path scripts/pilot/store.py).Path
$work = New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
Push-Location $work
python $runner list
python $runner reset
python $runner replay a
python $runner replay b
Pop-Location
```

Reset writes two independent stores under `pilot-store/a` and `pilot-store/b`
and prints their pinned SHA-256 revision. It hashes a sorted JSON object of
filenames and ASCII contents with CRLF normalized to LF. Another reset moves
the previous managed pair into a sibling `previous-store-*` directory and
starts fresh. Keep the scratch folder private and remove it when finished.

Replay runs pytest on a fresh snapshot of the chosen copy only if it matches
the pin. The expected baseline exits 1 with two passing tests and one
assertion failure for double-discount (810 cents instead of 900). A refusal
before pytest has no test summary and does not count as reproduction.
Use `python -m pytest -q tests/pilot/test_runner.py` at the repository root
to test the runner itself. That suite should exit 0.

Only the four target files belong in a store checkout. The runner owns the
independent failing check. Keep `cases.json` outside the checkout and expose
only a selected body and its ordered comments to a model. The expected
fields are for evaluation. This offline fixture has no GitHub or model calls.
