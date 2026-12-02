"""3D-Refine, the hub's side: a 3D job with the parameter "refine" asks Hi3D for its last passes over the prop's model
(adapters/pixal3d.py), the model as it was is kept for the way back (ProjectStore.unrefine), and "refine" is a stage
of the page, not of the hub."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

from spellcast import paths
from spellcast.adapters import pixal3d
from spellcast.adapters.base import StageError
from spellcast.adapters.pixal3d import REFINE_IMPORTED, REFINE_NO_MODEL, Pixal3DAdapter
from spellcast.projects import MADE_AGAIN, UNREFINED, UNSCULPTED, ProjectError, ProjectStore
from test_core import PNG
from test_sculpt_hub import MODEL, TRIANGLE, UP, glb_bytes, hub  # noqa: F401  (the fixture)

MADE = glb_bytes(TRIANGLE, UP, extra=b"AS-IT-WAS-MADE")
REFINED = glb_bytes(TRIANGLE, UP, extra=b"REFINED-BY-HI3D")


def a_prop(tmp_path: Path, **mesh: Any) -> tuple[ProjectStore, str, Path]:
    """A prop with a picture and a 3D model made here from it."""
    store = ProjectStore(tmp_path / "projects")
    store.create_project("P")
    pid = store.add_prop("P", "Castle")["id"]
    store.add_images("P", pid, [(PNG, "front.png")])
    folder = store.prop_dir("P", pid)
    (folder / "mesh").mkdir(parents=True, exist_ok=True)
    (folder / MODEL).write_bytes(MADE)
    store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "geometry": "pixal3d", "textured": True,
                                               "stats": {"seconds": 200.0, "seed": 77, "views": 1, "mode": "single"},
                                               **mesh})
    return store, pid, folder


def test_refine_is_a_stage_of_the_page_whose_work_is_the_3d_stages(tmp_path: Path) -> None:
    assert "refine" in paths.PAGE_STAGES and "refine" not in paths.STAGE_TOOLS and "refine" not in dict(paths.STAGES)
    assert paths.PAGE_STAGES.index("refine") == paths.PAGE_STAGES.index("mesh") + 1
    assert paths.SKIPPABLE_STAGES[0] == "refine"
    store, _pid, _folder = a_prop(tmp_path)
    # the page may stand in it: a project saved there opens there
    store.patch_ui("P", {"ui": {"stage": "refine"}})
    assert ProjectStore(tmp_path / "projects").get_project("P")["ui"]["stage"] == "refine"
    adapter = Pixal3DAdapter()
    adapter.check_settings("mesh", {"refine": 1})
    adapter.check_settings("mesh", {"refine": 2})
    for wrong in (0, 3, "1", True):
        with pytest.raises(StageError, match="one pass or two"):
            adapter.check_settings("mesh", {"refine": wrong})


def test_a_refining_request_names_the_model_and_keeps_what_it_was_made_with(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    adapter = Pixal3DAdapter()
    prop = store.get_prop("P", pid)
    plain = adapter._request(prop, {"seed": 5, "resolution": 1024}, folder).body
    assert "refine_from" not in plain and plain["geometry"] == "pixal3d" and plain["resolution"] == 1024
    asked = adapter._request(prop, {"seed": 5, "resolution": 1024, "refine": 2, "textured": True}, folder)
    body = asked.body
    assert body["refine_from"] == str((folder / MODEL).resolve()) and body["refine_passes"] == 2
    assert (body["geometry"], body["resolution"], body["textured"]) == ("hi3d", pixal3d.REFINE_RESOLUTION, True)
    assert body["seed"] == 77, "the model's own seed: its texture is drawn as before"
    assert Path(body["out_path"]) != folder / MODEL, "the model stays until the refined one is complete"
    # a model made without its texture is refined without one; a model that knows no seed takes the job's
    bare = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "textured": False, "stats": {"seed": None}})
    body = adapter._request(bare, {"seed": 5, "refine": 1}, folder).body
    assert (body["textured"], body["seed"], body["refine_passes"]) == (False, 5, 1)
    # the job asks for the shape alone ("Without textures"): a textured model is refined without its texture
    body = adapter._request(prop, {"refine": 1, "textured": False}, folder).body
    assert body["textured"] is False and body["refine_passes"] == 1
    # nothing to refine
    imported = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "imported": {"materials": []}})
    with pytest.raises(StageError) as said:
        adapter._request(imported, {"refine": 1}, folder)
    assert str(said.value) == REFINE_IMPORTED
    (folder / MODEL).unlink()
    with pytest.raises(StageError) as said:
        adapter._request(store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL}), {"refine": 1}, folder)
    assert str(said.value) == REFINE_NO_MODEL


def refined_once(store: ProjectStore, pid: str, folder: Path, passes: int = 1) -> dict[str, Any]:
    """What the adapter does when Pixal3D has saved a refined model (_complete without the batch around it)."""
    adapter = Pixal3DAdapter()
    prop = store.get_prop("P", pid)
    request = adapter._request(prop, {"refine": passes}, folder)
    request.partial.write_bytes(REFINED + bytes([passes]))
    if not request.out.with_name(UNREFINED).is_file():
        import shutil

        shutil.copy2(request.out, request.out.with_name(UNREFINED))
    request.partial.replace(request.out)
    result = {"seconds": 500.0, "seed": request.body["seed"], "views": 1, "mode": "single", "textured": True}
    return store.apply_stage_patch("P", pid, "mesh", adapter._result(prop, request, result))


def test_the_refined_model_takes_the_models_place_and_the_original_is_kept_once(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    store.apply_stage_patch("P", pid, "retopo", {"obj": "retopo/mesh.obj", "stats": {"vertices": 2000}})
    mesh = refined_once(store, pid, folder)["mesh"]
    assert mesh["glb"] == MODEL and (folder / MODEL).read_bytes() == REFINED + b"\x01"
    assert (folder / "mesh" / UNREFINED).read_bytes() == MADE and mesh["unrefined"] == f"mesh/{UNREFINED}"
    assert mesh["geometry"] == "pixal3d", "the model stays the one its geometry made"
    assert mesh["refined"] == {"passes": 1, "before": {"stats": {"seconds": 200.0, "seed": 77, "views": 1, "mode": "single"},
                                                       "geometry": "pixal3d", "textured": True}}
    assert mesh["stats"]["seconds"] == 500.0
    assert store.get_prop("P", pid)["retopo"]["stale"] is True, "what was made from the model is of an older one"
    # refined once more: the passes add up, the original stays the model before the first time
    mesh = refined_once(store, pid, folder, passes=2)["mesh"]
    assert mesh["refined"]["passes"] == 3 and mesh["refined"]["before"]["stats"]["seconds"] == 200.0
    assert (folder / "mesh" / UNREFINED).read_bytes() == MADE
    # a model made anew: nothing of the refinement is its
    (folder / MODEL).write_bytes(MADE)
    fresh = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "geometry": "pixal3d", "stats": {"seed": 1}})["mesh"]
    assert fresh.get("refined") is None and fresh.get("unrefined") is None
    assert not (folder / "mesh" / UNREFINED).exists()


def test_back_to_the_original(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    with pytest.raises(Exception, match="nothing refined it"):
        store.unrefine("P", pid, MODEL)
    refined_once(store, pid, folder)
    with pytest.raises(Exception) as said:
        store.unrefine("P", pid, "mesh/another.glb")
    assert MADE_AGAIN in str(said.value) or getattr(said.value, "status_code", 0) in (404, 409)
    back = store.unrefine("P", pid, MODEL)["mesh"]
    assert (folder / MODEL).read_bytes() == MADE and not (folder / "mesh" / UNREFINED).exists()
    assert back.get("refined") is None and back.get("unrefined") is None
    assert back["stats"]["seconds"] == 200.0 and back["geometry"] == "pixal3d" and back["textured"] is True


def test_back_to_the_original_takes_the_refined_models_sculpting_with_it(tmp_path: Path) -> None:
    """The brushes changed the refined model: the copy kept for "Reset shape" is the refined model's, and goes with
    it - the original has the shape it was made with, and nothing of another model lies beside it."""
    store, pid, folder = a_prop(tmp_path)
    refined_once(store, pid, folder)
    (folder / "mesh" / UNSCULPTED).write_bytes(REFINED)
    with store._editing("P") as project:
        mesh = next(p for p in project["props"] if p["id"] == pid)["mesh"]
        mesh.update(sculpted=1, unsculpted=f"mesh/{UNSCULPTED}")
    back = store.unrefine("P", pid, MODEL)["mesh"]
    assert back.get("sculpted") is None and back.get("unsculpted") is None
    assert sorted(f.name for f in (folder / "mesh").iterdir()) == [Path(MODEL).name]


def test_the_tick_beside_a_prop_is_a_setting_of_its_own_that_no_job_takes_for_the_passes(tmp_path: Path) -> None:
    """mesh.settings.refine_chosen: false at first, saved by the page, never inherited by the next prop - and not
    "refine", which a 3D job reads from the prop's settings under its own parameters."""
    store, pid, folder = a_prop(tmp_path)
    assert store.get_prop("P", pid)["mesh"]["settings"]["refine_chosen"] is False
    ticked = store.patch_prop("P", pid, {"mesh": {"settings": {"refine_chosen": True}}})
    assert ticked["mesh"]["settings"]["refine_chosen"] is True
    assert ProjectStore(tmp_path / "projects").get_prop("P", pid)["mesh"]["settings"]["refine_chosen"] is True
    with pytest.raises(ProjectError, match="chosen for 3D-Refine or not"):
        store.patch_prop("P", pid, {"mesh": {"settings": {"refine_chosen": "yes"}}})
    assert store.add_prop("P", "Next")["mesh"]["settings"]["refine_chosen"] is False
    # a job made of the ticked prop's settings alone makes its model; only the job's own "refine" refines it
    settings = store.get_prop("P", pid)["mesh"]["settings"]
    adapter = Pixal3DAdapter()
    adapter.check_settings("mesh", settings)
    assert "refine_from" not in adapter._request(store.get_prop("P", pid), dict(settings), folder).body


def test_api_back_to_the_original_not_under_a_job(hub: Any, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    app, client, pid = hub
    store = app.state.hub.store
    folder = store.prop_dir("Demo", pid)
    (folder / "mesh").mkdir(parents=True, exist_ok=True)
    (folder / MODEL).write_bytes(REFINED)
    (folder / "mesh" / UNREFINED).write_bytes(MADE)
    store.apply_stage_patch("Demo", pid, "mesh", {"glb": MODEL, "unrefined": f"mesh/{UNREFINED}",
                                                  "refined": {"passes": 1, "before": {"geometry": "pixal3d"}}})
    url = f"/api/projects/Demo/props/{pid}/mesh/unrefine"
    monkeypatch.setattr(app.state.hub.jobs, "active_props", lambda project, stage: {pid} if stage == "mesh" else set())
    assert client.post(url, params={"glb": MODEL}).status_code == 423 and (folder / MODEL).read_bytes() == REFINED
    monkeypatch.setattr(app.state.hub.jobs, "active_props", lambda project, stage: set())
    done = client.post(url, params={"glb": MODEL})
    assert done.status_code == 200 and done.json()["mesh"].get("refined") is None
    assert (folder / MODEL).read_bytes() == MADE
    assert client.post(url, params={"glb": MODEL}).status_code == 404


# ---- the launcher ----------------------------------------------------------------------------------------

def launcher() -> Any:
    name = "pixal3d_server_for_refine"
    if name not in sys.modules:
        sys.path.insert(0, str(paths.LAUNCHERS))
        spec = importlib.util.spec_from_file_location(name, paths.LAUNCHERS / "pixal3d_server.py")
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    return sys.modules[name]


def test_the_launcher_reads_a_model_made_here_and_refuses_another(tmp_path: Path) -> None:
    trimesh = pytest.importorskip("trimesh")
    server = launcher()
    made = tmp_path / "made.glb"
    trimesh.Trimesh(vertices=[[0.4, -0.4, 0.0], [-0.4, 0.3, 0.2], [0.0, 0.0, -0.45], [0.2, 0.2, 0.2]],
                    faces=[[0, 1, 2], [0, 2, 3]], process=False).export(made)
    points, faces = server.mesh_to_refine(str(made))
    assert points.shape == (4, 3) and points.dtype.name == "float32" and faces.shape == (2, 3) and faces.dtype.name == "int32"
    assert abs(float(points[0][0]) - 0.4) < 1e-6 and abs(float(points[2][2]) + 0.45) < 1e-6, "the file's points as they are"
    big = tmp_path / "imported.glb"
    trimesh.Trimesh(vertices=[[3.0, 0, 0], [0, 2.0, 0], [0, 0, 1.0]], faces=[[0, 1, 2]], process=False).export(big)
    with pytest.raises(ValueError, match="not a model made here"):
        server.mesh_to_refine(str(big))
    payload = type("Payload", (), {"refine_from": str(made), "refine_passes": 2})()
    assert server.refining(payload) == {"refine_passes": 2}
    assert server.refining(type("Payload", (), {"refine_from": None, "refine_passes": 1})()) == {}
    assert tuple(server.REFINE_PASSES) == tuple(pixal3d.REFINE_PASSES)
