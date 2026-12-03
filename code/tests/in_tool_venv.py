"""Runs pytest with a tool's interpreter: tests of a launcher that need the tool's packages (numpy, torch, trimesh)
skip in the hub's environment, which has none of them. pytest and the hub's packages come from the hub's environment,
last on the path, so the tool's own versions win.

    code\\venvs\\pixal3d\\Scripts\\python.exe code\\tests\\in_tool_venv.py code\\tests\\test_refine_hub.py
"""
import sys
from pathlib import Path

HUB = Path(__file__).resolve().parents[1] / "venvs" / "hub"
sys.path += [str(found) for found in (*HUB.glob("Lib/site-packages"), *HUB.glob("lib/python*/site-packages"))]

import pytest  # noqa: E402  (found on the path made above)

sys.exit(pytest.main(["-p", "no:cacheprovider", *sys.argv[1:]]))
