"""The developer check of the staged engine's store (spellcast/profiling/p3d_checks/check_store.py) runs against the
Pixal3D checkout's present store: its full-drive check hands the store a RAM reader (store.read_ram_with).

Runs in the pixal3d venv, with the card hidden (see test_pixal3d_boxes.py). Skipped in the hub venv (no torch).
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from spellcast import paths

pytest.importorskip("torch")
CHECK = Path(__file__).resolve().parents[1] / "spellcast" / "profiling" / "p3d_checks" / "check_store.py"


def test_the_full_drive_check_passes_on_the_checkouts_store() -> None:
    run = subprocess.run([sys.executable, str(CHECK), "--repo", str(paths.PIXAL3D_DIR), "--only", "full_disk"],
                         capture_output=True, text=True, timeout=600, env={**os.environ, "CUDA_VISIBLE_DEVICES": "-1"})
    assert run.returncode == 0 and "PASSED: all" in run.stdout, run.stdout[-3000:] + run.stderr[-3000:]
