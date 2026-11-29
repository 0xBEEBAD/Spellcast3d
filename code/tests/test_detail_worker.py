"""The detail pass's own program (launchers/detail_worker.py): the upscaling network as its file names its layers,
a picture taken through it tile by tile, and the hold that keeps a larger picture to the one it was made from. On
the CPU, with a network of one block: no weights are needed.

Runs in the pixal3d venv, with pytest from code/logs/profiling/pytools:
    set PYTHONPATH=code\\logs\\profiling\\pytools
    code\\venvs\\pixal3d\\Scripts\\python.exe -m pytest -p no:cacheprovider code\\tests\\test_detail_worker.py -q
Skipped in the hub venv (no torch).
"""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import pytest

from spellcast import paths
from spellcast.adapters import omnitexture, omnitexture_detail
from spellcast.install import models

torch = pytest.importorskip("torch")
if str(paths.LAUNCHERS) not in sys.path:     # the launchers are top-level modules of their folder
    sys.path.insert(0, str(paths.LAUNCHERS))
import detail_worker as dw  # noqa: E402


def test_the_hub_and_the_program_agree_on_the_kinds_the_scale_and_the_file() -> None:
    assert set(dw.KINDS) == set(omnitexture_detail.NETWORKS) and dw.SCALE == omnitexture.DETAIL_SCALE
    assert (dw.UPSCALER,) == omnitexture_detail.NETWORKS[dw.UPSCALED].files == (models.DETAIL_UPSCALER,)
    assert paths.MODELS_DETAIL / dw.UPSCALER == paths.MODELS_QWEN / next(iter(models.DETAIL_PINS))
    # SeedVR2's files where the install puts them (install/models.py) and the hub looks for them
    seedvr2 = f"{dw.SEEDVR2}/"
    assert {f"{seedvr2}{dw.SEEDVR2_DIT}", f"{seedvr2}{dw.SEEDVR2_VAE}", *(seedvr2 + w for w in dw.SEEDVR2_WHEELS),
            f"{seedvr2}{dw.SEEDVR2_RUNNER}/inference_cli.py"} == set(omnitexture_detail.NETWORKS[dw.DETAILED].files)
    assert models.SEEDVR2_CODE == f"detail/{dw.SEEDVR2}/{dw.SEEDVR2_RUNNER}"


def test_a_sheets_figures_are_found_from_its_depth_picture_each_with_room_around_it() -> None:
    """The figures stand apart on the sheet: each one's crop holds its outline and FIGURE_AROUND beyond it (inside
    the sheet), its sides whole multiples of FIGURE_STEP; a speck is none; the mask is the figure's alone."""
    import numpy as np

    outline = np.zeros((512, 640), bool)
    outline[40:300, 30:200] = True              # a figure
    outline[100:460, 380:620] = True            # another, reaching the right edge's room
    outline[480:484, 10:14] = True              # a speck
    found = dw.figures(outline)
    assert len(found) == 2
    for (left, top, right, bottom, mask), (y0, y1, x0, x1) in zip(found, ((40, 300, 30, 200), (100, 460, 380, 620))):
        assert (right - left) % dw.FIGURE_STEP == 0 and (bottom - top) % dw.FIGURE_STEP == 0
        assert left <= max(0, x0 - dw.FIGURE_AROUND) and right >= min(640, x1 + dw.FIGURE_AROUND)
        assert top <= max(0, y0 - dw.FIGURE_AROUND) and bottom >= min(512, y1 + dw.FIGURE_AROUND)
        assert 0 <= left and right <= 640 and 0 <= top and bottom <= 512 and mask.shape == (bottom - top, right - left)
        assert mask[(y0 + y1) // 2 - top, (x0 + x1) // 2 - left] and mask.sum() < mask.size
    assert not found[0][4][:, -1].any(), "the other figure is not in this one's mask"


def test_the_detailed_kind_keeps_the_given_pictures_broad_tone() -> None:
    """toned(): a picture redrawn a little brighter and tinted comes back in the given one's tone, made small again,
    while what it drew sharper stays."""
    torch.manual_seed(4)
    small = torch.nn.functional.interpolate(torch.rand(1, 3, 12, 12), size=(64, 64), mode="bicubic").clamp(0, 1)
    edges = (torch.rand(1, 3, 128, 128) > 0.97).float() * 0.3
    fine = torch.nn.functional.interpolate(small, scale_factor=2, mode="bicubic") * 1.1 + 0.05 + edges
    toned = dw.toned(small, fine)
    again = lambda picture: torch.nn.functional.interpolate(picture, scale_factor=0.5, mode="area")     # noqa: E731
    assert (again(fine) - small).mean().abs() > 0.05 and (again(toned) - small).mean().abs() < 0.01
    assert (toned - fine).abs().max() < 0.2, "only the broad tone moves: the sharp marks stay"


def test_the_network_reads_a_file_with_the_first_esrgans_layer_names(tmp_path: Path) -> None:
    """The file names its layers as the first ESRGAN did (model.0, model.1.sub.<block>.RDB<n>.conv<m>.0, ...) and
    keeps them in half precision: read into the network's own layers, it computes what the network it came from
    does."""
    from safetensors.torch import save_file

    torch.manual_seed(1)
    net = dw.Upscaler().eval()
    outer = {ours: theirs for theirs, ours in dw.Upscaler._OUTER.items()}
    named = {}
    for key, tensor in net.state_dict().items():
        layer, _, kind = key.rpartition(".")
        if layer in outer:
            named[f"{outer[layer]}.{kind}"] = tensor.half()
        else:
            _body, block, _dense, dense, _convs, conv = layer.split(".")
            named[f"model.1.sub.{block}.RDB{int(dense) + 1}.conv{int(conv) + 1}.0.{kind}"] = tensor.half()
    assert len(named) == 702
    save_file(named, str(tmp_path / dw.UPSCALER))
    read = dw.Upscaler.from_file(tmp_path / dw.UPSCALER)
    picture = torch.rand(1, 3, 24, 16)
    with torch.inference_mode():
        net.load_state_dict({key: tensor.half().float() for key, tensor in net.state_dict().items()})
        assert torch.equal(read(picture), net(picture)) and read(picture).shape == (1, 3, 48, 32)


def test_a_picture_goes_through_the_network_in_tiles_that_meet_without_a_seam(monkeypatch: pytest.MonkeyPatch) -> None:
    """With enough of its surroundings a tile computes what the whole picture does: no seam where two meet."""
    torch.manual_seed(2)
    network = dw.Upscaled.__new__(dw.Upscaled)
    network.half, network.net = False, dw.Upscaler(blocks=1).eval()
    monkeypatch.setattr(dw, "TILE", 32)
    monkeypatch.setattr(dw, "AROUND", 40)
    picture = torch.rand(1, 3, 96, 80)
    with torch.inference_mode():
        whole, tiled = network.net(picture), network.enlarge(picture)
        assert tiled.shape == (1, 3, 192, 160) and torch.allclose(tiled, whole, atol=1e-5)
        monkeypatch.setattr(dw, "AROUND", 2)
        assert not torch.allclose(network.enlarge(picture), whole, atol=1e-3), "too little around a tile shows"


def test_a_larger_picture_held_to_its_own_keeps_only_what_is_finer_than_its_pixels() -> None:
    """A network that also brightens and tints: made small again, the picture held is the one given - and the
    network's grain, which a picture of the smaller size cannot show, is still there."""
    torch.manual_seed(3)
    small = torch.nn.functional.interpolate(torch.rand(1, 3, 12, 12), size=(48, 48), mode="bicubic").clamp(0, 1)
    grain = (torch.rand(1, 3, 96, 96) - 0.5) * 0.2
    fine = torch.nn.functional.interpolate(small, scale_factor=2, mode="bicubic") * 1.15 + 0.04 + grain
    held = dw.held(small, fine)
    again = lambda picture: torch.nn.functional.interpolate(picture, scale_factor=0.5, mode="area")     # noqa: E731
    assert (again(fine) - small).abs().mean() > 0.05
    assert (again(held) - small).abs().mean() < 0.004, "within a level of the picture given"
    within = lambda picture: (picture - torch.nn.functional.interpolate(again(picture), scale_factor=2)).std()  # noqa: E731
    assert within(held) > 0.8 * within(fine), "the detail finer than the smaller picture's pixels stays"


def test_the_program_answers_one_line_a_request_and_says_what_it_cannot_do() -> None:
    asked = io.StringIO("\n".join(json.dumps(request) for request in (
        {"cmd": "enlarge", "picture": "a.png", "out": "b.png"}, {"cmd": "load", "kind": "8k", "models": "."},
        {"cmd": "quit"}, {"cmd": "load", "kind": "upscaled", "models": "."})) + "\n")
    answered = io.StringIO()
    assert dw.main(asked, answered) == 0
    first, second = (json.loads(line) for line in answered.getvalue().splitlines())
    assert "'enlarge' before 'load'" in first["error"] and "unknown kind '8k'" in second["error"]
