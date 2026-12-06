"""The decoders' recorded spconv kernel choices (code/pixal3d/pixal3d/modules/sparse/conv/spconv_choices.py) on the
CPU, with a stand-in for spconv's tuner: restore() says whether the record's choices are in force - after the
restore that put them back, after an earlier one (Hi3D's restore shares the cache), and not without a record - and
conv_spconv warns only when they are not.

Runs in the pixal3d venv, with the card hidden (see test_pixal3d_boxes.py). Skipped in the hub venv (no torch) and
where spconv is not installed.
"""

from __future__ import annotations

import sys
import threading
import types
from typing import Any

import pytest

from spellcast import paths

pytest.importorskip("torch")
pytest.importorskip("spconv.pytorch")
sys.path.insert(0, str(paths.PIXAL3D_DIR))
from pixal3d import calibration                                       # noqa: E402
from pixal3d.modules.sparse.conv import conv_spconv as cs             # noqa: E402
from pixal3d.modules.sparse.conv import spconv_choices as sc          # noqa: E402

ARCH = (7, 5)
KEYS = [[1, 1, 1, 64, 32, *ARCH, 0, True], [1, 1, 1, 128, 64, *ARCH, 0, True]]
WARNING = "no recorded spconv kernel choices for the decoders"


class Tuner:
    """spconv.algo.CONV's part the choices use: its kernels, its lock and its cache."""

    def __init__(self) -> None:
        self.all_desps = ["kernel-a", "kernel-b"]
        self.lock = threading.Lock()
        self.kc_forward_cache: dict[tuple, Any] = {}


def _record(arch: tuple[int, int] = ARCH) -> dict[str, Any]:
    return {"ok": True, "arch": list(arch),
            "entries": [{"key": key, "algo": algo, "splitk": 1} for key, algo in zip(KEYS, ["kernel-a", "kernel-b"])]}


@pytest.fixture
def card(monkeypatch: pytest.MonkeyPatch) -> Any:
    """A fresh process on a card whose decoders time spconv's kernels: its tuner, and the record's sections by name
    (`records`, None for a section not recorded)."""
    tuner = Tuner()
    records: dict[str, Any] = {sc.SECTION: _record(), sc.HI3D_SECTION: None}
    algo = types.ModuleType("spconv.algo")
    algo.BestConvAlgoByProfile = lambda desp, arch, splitk=1: (desp, arch, splitk)
    monkeypatch.setitem(sys.modules, "spconv.algo", algo)
    monkeypatch.setattr(sc, "_tuner", lambda: tuner)
    monkeypatch.setattr(sc, "_arch", lambda: ARCH)
    monkeypatch.setattr(sc, "use_python_tuner", lambda: None)
    monkeypatch.setattr(sc, "applies", lambda: True)
    monkeypatch.setattr(sc, "_in_force", None)
    monkeypatch.setattr(calibration, "section", lambda name, device=None: records[name])
    return types.SimpleNamespace(tuner=tuner, records=records)


def test_the_first_restore_puts_the_choices_back_and_says_they_are_in_force(card: Any) -> None:
    assert sc.restore() is True
    assert len(card.tuner.kc_forward_cache) == len(KEYS)
    assert sc.restore() is True                                     # the second: already in force


def test_choices_an_earlier_restore_put_back_are_in_force(card: Any) -> None:
    sc.restore_section(_record())                                   # Hi3D's restore, the same cache
    assert sc.restore() is True


def test_no_record_or_another_cards_is_no_choice_in_force(card: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    card.records[sc.SECTION] = None
    assert sc.restore() is False and not card.tuner.kc_forward_cache
    monkeypatch.setattr(sc, "_in_force", None)
    card.records[sc.SECTION] = _record(arch=(8, 6))
    assert sc.restore() is False and not card.tuner.kc_forward_cache


def _note(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cs, "_noted", False)
    monkeypatch.setattr(cs, "path", lambda: "igemm")
    monkeypatch.setattr(cs, "BOXES", False)
    cs._note_choices()


def test_the_warning_is_given_only_without_the_choices(card: Any, monkeypatch: pytest.MonkeyPatch,
                                                      capsys: pytest.CaptureFixture[str]) -> None:
    sc.restore_section(_record())                                   # in place before the decoders' first call
    _note(monkeypatch)
    assert WARNING not in capsys.readouterr().out
    monkeypatch.setattr(sc, "_in_force", None)
    card.tuner.kc_forward_cache.clear()
    card.records[sc.SECTION] = None
    _note(monkeypatch)
    assert WARNING in capsys.readouterr().out
