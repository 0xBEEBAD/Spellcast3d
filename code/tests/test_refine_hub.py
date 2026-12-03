"""3D-Refine, the hub's side: a 3D job with the parameter "refine" asks Hi3D for its last passes over the prop's model
(adapters/pixal3d.py), the model as it was is kept for the way back (ProjectStore.unrefine), and "refine" is a stage
of the page, not of the hub."""

from __future__ import annotations

import asyncio
import importlib.util
import sys
import types
from pathlib import Path
from typing import Any

import pytest

from spellcast import paths
from spellcast.adapters import pixal3d
from spellcast.adapters.base import StageError
from spellcast.adapters.pixal3d import REFINE_NO_FRONT, REFINE_NO_MODEL, REFINE_OLDER_PICTURE, Pixal3DAdapter
from spellcast.projects import (MADE_AGAIN, REFINE_PASSES, UNREFINED, UNSCULPTED, ProjectError, ProjectStore, mesh_grid,
                                mesh_source, refine_passes)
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
                                               "source": mesh_source(store.get_prop("P", pid)["images"]),
                                               "stats": {"seconds": 200.0, "seed": 77, "views": 1, "mode": "single"},
                                               **mesh})
    return store, pid, folder


IMPORTED = "mesh/imported_001.glb"
OWN = glb_bytes(TRIANGLE, UP, extra=b"THE-ARTISTS-OWN")


def own_prop(tmp_path: Path, maps: list[dict[str, Any]] | None = None, front: bool = True) -> tuple[ProjectStore, str, Path]:
    """A prop whose 3D model is the artist's own, imported (with a picture of its own sliced into views as well, which
    a refinement never goes by), and - `front` - a Front picture given in the slot 3D-Refine and Omni-Texture share."""
    store, pid, folder = a_prop(tmp_path)
    picture = store.get_prop("P", pid)["images"]["chosen"]
    store.set_views("P", pid, [{"view": "front", "src": picture, "rect": None},
                               {"view": "back", "src": picture, "rect": None}])
    (folder / IMPORTED).write_bytes(OWN)
    (folder / MODEL).unlink()
    store.apply_stage_patch("P", pid, "mesh", {
        "glb": IMPORTED, "source": "mesh/import_001/dragon.obj", "stats": {"seconds": 0.5, "vertices": 3, "faces": 1},
        "imported": {"materials": [{"name": "default", "maps": maps or []}], "warnings": []}})
    if front:
        store.give_omnitexture_example("P", pid, "front", PNG)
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
    adapter.check_settings("mesh", {"refine": True})
    for wrong in (False, 1, 2, "yes", [1536]):
        with pytest.raises(StageError, match="either refines"):
            adapter.check_settings("mesh", {"refine": wrong})


def test_the_passes_are_the_props_own_and_begin_at_the_grid_its_model_was_made_at(tmp_path: Path) -> None:
    """mesh.settings.refine_passes, each pass named by the grid it ends at; the artist picks one pass, at 1024 or 1536
    (refining again goes through it once more). Unset: one pass at the model's own grid, so a model made at 1024 stays
    at 1024. A model made at 1536 is never taken back to 1024, whatever was picked; two passes picked before count as
    none."""
    store, pid, folder = a_prop(tmp_path)

    def made_at(resolution: int | None, quality: int = 1536, picked: list[int] | None = None) -> dict[str, Any]:
        stats = {"seed": 77} if resolution is None else {"seed": 77, "resolution": resolution}
        return {"glb": MODEL, "stats": stats, "settings": {"resolution": quality, "refine_passes": picked}}

    assert [mesh_grid(made_at(r)) for r in (1024, 1536, 1280, None)] == [1024, 1536, 1536, 1536]
    assert mesh_grid(made_at(None, quality=1024)) == 1024, "a model from before its grid was noted: its prop's Quality"
    assert refine_passes(made_at(1024)) == (1024,) and refine_passes(made_at(1536)) == (1536,)
    for picked in ((1024,), (1536,)):
        assert refine_passes(made_at(1024, picked=list(picked))) == picked
        assert refine_passes(made_at(1536, picked=list(picked))) == (1536,)
    for picked in ([512], [1024, 1536], [1536, 1536]):
        assert refine_passes(made_at(1024, picked=picked)) == (1024,), picked
    # saved by the page, checked, the prop's alone
    picked = store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": [1536]}}})
    assert picked["mesh"]["settings"]["refine_passes"] == [1536]
    assert store.add_prop("P", "Next")["mesh"]["settings"]["refine_passes"] is None
    for wrong in ([1536, 1024], [2048], 1536, [1024, 1536, 1536]):
        with pytest.raises(ProjectError, match="no passes 3D-Refine knows"):
            store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": wrong}}})
    # the request: the prop's pass, its grid as its quality
    adapter = Pixal3DAdapter()
    body = adapter._request(store.get_prop("P", pid), {"refine": True}, folder).body
    assert (body["refine_passes"], body["resolution"]) == ([1536], 1536)
    small = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "source": store.get_prop("P", pid)["mesh"]["source"],
                                                       "stats": {"seed": 77, "resolution": 1024}})
    store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": None}}})
    body = adapter._request(store.get_prop("P", pid), {"refine": True, "resolution": 1536}, folder).body
    assert (body["refine_passes"], body["resolution"]) == ([1024], 1024), small["mesh"]["stats"]


def test_a_refining_request_names_the_model_and_keeps_what_it_was_made_with(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    adapter = Pixal3DAdapter()
    prop = store.get_prop("P", pid)
    plain = adapter._request(prop, {"seed": 5, "resolution": 1024}, folder).body
    assert "refine_from" not in plain and plain["geometry"] == "pixal3d" and plain["resolution"] == 1024
    asked = adapter._request(prop, {"seed": 5, "resolution": 1024, "refine": True, "textured": True}, folder)
    body = asked.body
    assert body["refine_from"] == str((folder / MODEL).resolve()) and body["refine_passes"] == [1536]
    assert (body["geometry"], body["resolution"], body["textured"]) == ("hi3d", 1536, True)
    assert body["seed"] == 77, "the model's own seed: its texture is drawn as before"
    assert Path(body["out_path"]) != folder / MODEL, "the model stays until the refined one is complete"
    # a model made without its texture is refined without one; a model that knows no seed takes the job's
    bare = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "textured": False, "stats": {"seed": None}})
    body = adapter._request(bare, {"seed": 5, "refine": True}, folder).body
    assert (body["textured"], body["seed"], body["refine_passes"]) == (False, 5, [1536])
    # the job asks for the shape alone ("Skip Textures"): a textured model is refined without its texture
    body = adapter._request(prop, {"refine": True, "textured": False}, folder).body
    assert body["textured"] is False and body["refine_passes"] == [1536]
    # nothing to refine
    (folder / MODEL).unlink()
    with pytest.raises(StageError) as said:
        adapter._request(store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL}), {"refine": True}, folder)
    assert str(said.value) == REFINE_NO_MODEL


class Batch:
    """What the adapter's _complete asks of a batch: the prop's patch into the store, or why it failed."""

    def __init__(self, store: ProjectStore) -> None:
        self.store, self.failed = store, []

    async def finish(self, prop_id: str, patch: dict[str, Any]) -> None:
        self.store.apply_stage_patch("P", prop_id, "mesh", patch)

    def fail(self, prop_id: str, words: str) -> None:
        self.failed.append(words)

    def update(self, *said: Any) -> None:
        pass


def refined_once(store: ProjectStore, pid: str, folder: Path, passes: list[int] | None = None, textured: bool = True,
                 saved: bool = True, monkeypatch: pytest.MonkeyPatch | None = None) -> dict[str, Any]:
    """Pixal3D has saved a refined model: the adapter's own _complete puts it in the model's place -> the prop.
    passes: the prop's pick (None: its model's own grid). saved False: the model's file cannot be replaced just then
    (another program holds it)."""
    adapter, batch = Pixal3DAdapter(), Batch(store)
    prop = store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": passes}}})
    request = adapter._request(prop, {"refine": True, "textured": textured}, folder)
    request.partial.write_bytes(REFINED + bytes([len(request.body["refine_passes"])]))
    if not saved:
        assert monkeypatch is not None

        def held(*args: Any, **kwargs: Any) -> None:
            raise PermissionError(13, "used by another process")

        monkeypatch.setattr(pixal3d.os, "replace", held)
    item = types.SimpleNamespace(prop=prop, prop_id=pid, prop_dir=folder)
    result = {"seconds": 500.0, "seed": request.body["seed"], "views": 1, "mode": "single", "textured": textured,
              "resolution": request.body["resolution"]}
    asyncio.run(adapter._complete(batch, item, request, result))
    if not saved:
        monkeypatch.undo()
        request.partial.unlink()
        assert batch.failed and "open in another program" in batch.failed[0]
    else:
        assert not batch.failed, batch.failed
    return store.get_prop("P", pid)


def test_the_refined_model_takes_the_models_place_and_the_original_is_kept_once(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    store.apply_stage_patch("P", pid, "retopo", {"obj": "retopo/mesh.obj", "stats": {"vertices": 2000}})
    mesh = refined_once(store, pid, folder)["mesh"]
    assert mesh["glb"] == MODEL and (folder / MODEL).read_bytes() == REFINED + b"\x01"
    assert (folder / "mesh" / UNREFINED).read_bytes() == MADE and mesh["unrefined"] == f"mesh/{UNREFINED}"
    assert mesh["geometry"] == "pixal3d", "the model stays the one its geometry made"
    assert mesh["refined"] == {"passes": [1536], "before": {
        "stats": {"seconds": 200.0, "seed": 77, "views": 1, "mode": "single"}, "geometry": "pixal3d", "textured": True,
        "source": store.get_prop("P", pid)["images"]["chosen"]}}
    assert (mesh["stats"]["seconds"], mesh["stats"]["resolution"]) == (500.0, 1536)
    assert store.get_prop("P", pid)["retopo"]["stale"] is True, "what was made from the model is of an older one"
    # refined once more: its pass follows the first one, the original stays the model before the first time
    mesh = refined_once(store, pid, folder, passes=[1536])["mesh"]
    assert mesh["refined"]["passes"] == [1536, 1536] and mesh["refined"]["before"]["stats"]["seconds"] == 200.0
    assert (folder / "mesh" / UNREFINED).read_bytes() == MADE
    # a model made anew: nothing of the refinement is its
    (folder / MODEL).write_bytes(MADE)
    fresh = store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "geometry": "pixal3d", "stats": {"seed": 1}})["mesh"]
    assert fresh.get("refined") is None and fresh.get("unrefined") is None
    assert not (folder / "mesh" / UNREFINED).exists()


def test_back_to_the_original(tmp_path: Path) -> None:
    store, pid, folder = a_prop(tmp_path)
    with pytest.raises(ProjectError, match="nothing refined it"):
        store.unrefine("P", pid, MODEL)
    # refined without its texture: the model's record says so, and the original's own comes back with it
    refined = refined_once(store, pid, folder, textured=False)["mesh"]
    assert refined["textured"] is False and refined["refined"]["before"]["textured"] is True
    with pytest.raises(ProjectError) as said:
        store.unrefine("P", pid, "mesh/another.glb")
    assert str(said.value) == MADE_AGAIN and said.value.status_code == 409
    back = store.unrefine("P", pid, MODEL)["mesh"]
    assert (folder / MODEL).read_bytes() == MADE and not (folder / "mesh" / UNREFINED).exists()
    assert back.get("refined") is None and back.get("unrefined") is None
    assert (back["stats"]["seconds"], back["geometry"], back["textured"], back["source"]) == (
        200.0, "pixal3d", True, store.get_prop("P", pid)["images"]["chosen"])


def test_the_artists_own_model_is_refined_by_its_front_picture_and_a_drawing_of_it(tmp_path: Path) -> None:
    """An imported model has no picture it was made from: Hi3D reads its shape by the Front picture the artist gave
    (shape_picture; none given: no refinement), and Pixal3D draws the model for the texture (refine_imported, the
    model's file as that picture's source) - never the prop's own pictures. Its passes may be any, 1536 at first; a
    texture is made again where its import found a base colour map. Refined, it stays the artist's model - the import's
    record and source kept, the file refined kept as the original - and goes back to it."""
    adapter = Pixal3DAdapter()
    bare, bpid, bfolder = own_prop(tmp_path / "bare", front=False)
    with pytest.raises(StageError) as said:
        adapter._request(bare.get_prop("P", bpid), {"refine": True}, bfolder)
    assert str(said.value) == REFINE_NO_FRONT
    store, pid, folder = own_prop(tmp_path)
    body = adapter._request(store.get_prop("P", pid), {"seed": 5, "refine": True}, folder).body
    model = str((folder / IMPORTED).resolve())
    assert (body["image_path"], body["refine_from"], body["refine_imported"]) == (model, model, True)
    given = folder / store.get_prop("P", pid)["omnitexture"]["settings"]["examples"]["front"]
    assert body["shape_picture"] == str(given.resolve()) and given.read_bytes() == PNG
    assert (body["views"], body["views_dir"], body["refine_passes"], body["resolution"]) == (None, None, [1536], 1536)
    assert (body["textured"], body["seed"]) == (False, 5), "no map of its own: its shape alone, the job's seed"
    asked = launcher().BatchItem.model_validate({"id": pid, **body})       # what the 3D generator's route parses
    assert launcher().validate(asked) is None and asked.refine_imported is True
    store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": [1024]}}})
    assert adapter._request(store.get_prop("P", pid), {"refine": True}, folder).body["refine_passes"] == [1024]
    assert "refine_imported" not in adapter._request(store.get_prop("P", pid), {"seed": 5}, folder).body
    textured, tpid, tfolder = own_prop(tmp_path / "t", maps=[{"key": "m0", "role": "basecolor"}])
    assert adapter._request(textured.get_prop("P", tpid), {"refine": True}, tfolder).body["textured"] is True
    assert adapter._request(textured.get_prop("P", tpid), {"refine": True, "textured": False}, tfolder).body["textured"] is False
    # refined: the artist's model still, its original the file that was refined
    store.patch_prop("P", pid, {"mesh": {"settings": {"refine_passes": None}}})
    was = store.get_prop("P", pid)["mesh"]
    mesh = refined_once(store, pid, folder, textured=False)["mesh"]
    assert mesh["glb"] == MODEL and (folder / MODEL).read_bytes().startswith(REFINED)
    assert (folder / "mesh" / UNREFINED).read_bytes() == OWN
    assert (mesh["imported"], mesh["source"], mesh["refined"]["passes"]) == (was["imported"], was["source"], [1536])
    again = adapter._request(store.get_prop("P", pid), {"refine": True}, folder).body
    assert again["refine_imported"] is True and again["refine_from"] == str((folder / MODEL).resolve())
    back = store.unrefine("P", pid, MODEL)["mesh"]
    assert (folder / MODEL).read_bytes() == OWN and back["imported"] == was["imported"]
    assert (back["stats"], back["source"]) == (was["stats"], was["source"])


def test_a_front_picture_given_is_what_hi3d_reads_the_shape_of_a_model_made_here_by(tmp_path: Path) -> None:
    """A model made here is refined by its own picture until the artist gives another in the Front slot: then Hi3D
    reads the shape by that one, and the texture still by the prop's own (image_path stays it)."""
    store, pid, folder = a_prop(tmp_path)
    adapter = Pixal3DAdapter()
    body = adapter._request(store.get_prop("P", pid), {"refine": True}, folder).body
    assert "shape_picture" not in body and "refine_imported" not in body
    own_picture = body["image_path"]
    store.give_omnitexture_example("P", pid, "front", PNG + b"another")
    body = adapter._request(store.get_prop("P", pid), {"refine": True}, folder).body
    assert Path(body["shape_picture"]).read_bytes() == PNG + b"another" and body["image_path"] == own_picture
    assert "shape_picture" not in adapter._request(store.get_prop("P", pid), {"seed": 1}, folder).body, "3D alone: no"


def test_api_the_front_picture_stays_while_a_3d_job_of_the_prop_waits_or_runs(hub: Any,  # noqa: F811
                                                                              monkeypatch: pytest.MonkeyPatch) -> None:
    app, client, pid = hub
    url = f"/api/projects/Demo/props/{pid}/omnitexture/examples"
    monkeypatch.setattr(app.state.hub.jobs, "active_props", lambda project, stage: {pid} if stage == "mesh" else set())
    assert client.put(f"{url}/front", content=PNG).status_code == 409
    assert client.delete(f"{url}/front").status_code == 409
    assert client.put(f"{url}/back", content=PNG).status_code == 200, "Omni-Texture's other sides: no 3D job reads them"
    monkeypatch.setattr(app.state.hub.jobs, "active_props", lambda project, stage: set())
    assert client.put(f"{url}/front", content=PNG).status_code == 200


def test_a_model_of_an_older_picture_is_not_refined(tmp_path: Path) -> None:
    """Hi3D carves a model by its picture: with another picture chosen since, the model is made again first (as the
    3D stage says of it), and no refinement calls it up to date."""
    store, pid, folder = a_prop(tmp_path)
    store.add_images("P", pid, [(PNG, "another.png")])
    prop = store.get_prop("P", pid)
    newer = next(c for c in prop["images"]["candidates"] if c != prop["mesh"]["source"])
    prop = store.select_image("P", pid, newer)
    with pytest.raises(StageError) as said:
        Pixal3DAdapter()._request(prop, {"refine": 1}, folder)
    assert str(said.value) == REFINE_OLDER_PICTURE


def test_the_kept_original_is_the_records_never_a_file_left_behind(tmp_path: Path,
                                                                   monkeypatch: pytest.MonkeyPatch) -> None:
    """A refinement whose save failed leaves the copy of the model beside it and no word of it in the record. The
    model made again is another one: its refinement keeps THAT model, and a model made anew takes the stray file
    away whatever the record says."""
    store, pid, folder = a_prop(tmp_path)
    kept = folder / "mesh" / UNREFINED
    mesh = refined_once(store, pid, folder, saved=False, monkeypatch=monkeypatch)["mesh"]
    assert kept.read_bytes() == MADE and mesh.get("unrefined") is None and mesh.get("refined") is None
    again = MADE + b"-AGAIN"
    (folder / MODEL).write_bytes(again)
    kept.write_bytes(MADE)      # (as if the model made again had not taken it away)
    with store._editing("P") as project:
        next(p for p in project["props"] if p["id"] == pid)["mesh"]["stats"]["seed"] = 78
    refined_once(store, pid, folder)
    assert kept.read_bytes() == again, "the original of the model that was refined"
    store.unrefine("P", pid, MODEL)
    kept.write_bytes(MADE)
    store.apply_stage_patch("P", pid, "mesh", {"glb": MODEL, "geometry": "pixal3d", "stats": {"seed": 1}})
    assert not kept.exists()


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


def test_the_launcher_and_the_hub_agree_on_a_refining_request() -> None:
    server = launcher()
    assert tuple(server.REFINE_PASSES) == REFINE_PASSES
    asked = types.SimpleNamespace(refine_from="C:/projects/P/props/p_1/mesh/mesh.glb", refine_passes=[1024, 1536])
    assert server.refining(asked) == {"refine_passes": (1024, 1536)}
    assert server.refining(types.SimpleNamespace(refine_from=None, refine_passes=[])) == {}
    # the model to refine is held to the hub's projects folder, as the pictures are
    root = Path("C:/projects").resolve()
    request = server.GenerateRequest(image_path=str(root / "a.png"), out_path=str(root / "a.glb"))
    assert server.outside_projects(request, root) is False
    assert server.outside_projects(request.model_copy(update={"refine_from": str(root / "P" / "mesh.glb")}), root) is False
    assert server.outside_projects(request.model_copy(update={"refine_from": "C:/elsewhere/mesh.glb"}), root) is True


def test_the_launcher_draws_the_artists_own_model_and_puts_the_refined_one_back_in_its_place(tmp_path: Path) -> None:
    """refine_imported: only with a model to refine and no views; nothing is opened ahead for it (its picture is
    drawn); the camera is the rig's; the GLB's turn ends with the way out of the cube back to the model's own place."""
    server = launcher()
    import own_model

    root = Path("C:/projects").resolve()
    model = tmp_path / "own.glb"
    model.write_bytes(OWN)
    asked = server.GenerateRequest(image_path=str(model), out_path=str(tmp_path / "out.glb"), geometry="hi3d",
                                   resolution=1536, refine_from=str(model), refine_passes=[1536], refine_imported=True)
    assert server.validate(asked) is None
    for wrong in ({"refine_from": None, "refine_passes": []}, {"views": [server.ViewSpec(image_path=str(model))]}):
        assert "drawn for its picture" in server.validate(asked.model_copy(update=wrong))
    assert server.picture_openers(asked, False) == []
    # the front picture Hi3D reads the shape by: there, inside the projects, and part of what the result is made from
    front = tmp_path / "front-0a1b2c.png"
    front.write_bytes(PNG)
    with_front = asked.model_copy(update={"shape_picture": str(front)})
    assert server.validate(with_front) is None
    assert "front picture" in server.validate(asked.model_copy(update={"shape_picture": str(tmp_path / "gone.png")}))
    assert "front picture" in server.validate(with_front.model_copy(update={"refine_from": None, "refine_passes": [],
                                                                            "refine_imported": False}))
    assert server.outside_projects(with_front.model_copy(update={"image_path": str(root / "a.glb"),
        "out_path": str(root / "a.glb"), "refine_from": str(root / "a.glb"), "shape_picture": "C:/elsewhere/f.png"}), root)
    hooks = server.BatchHooks.__new__(server.BatchHooks)
    hooks.still_there = lambda req: None
    assert hooks.camera(types.SimpleNamespace(payload=asked), None, None) == own_model.CAMERA
    assert own_model.CAMERA["camera_angle_x"] == pytest.approx(0.3490658503988659)
    # the fingerprint knows a drawn picture from a refinement of a model made here
    plain = asked.model_copy(update={"refine_imported": False})
    # a textured one is drawn from the four sides where the multi-view models are here; a shape alone, from the front
    assert [server.drawn_all_round(asked, several) for several in (True, False)] == [True, False]
    assert server.drawn_all_round(asked.model_copy(update={"textured": False}), True) is False
    assert server.drawn_all_round(plain, True) is False
    samplers = {"ss": {}, "shape": {}, "tex": {}}
    assert server.fingerprint(asked, 1, False, samplers, 1) != server.fingerprint(plain, 1, False, samplers, 1)
    assert server.fingerprint(asked, 1, False, samplers, 1) != server.fingerprint(with_front, 1, False, samplers, 1)
    assert server.outside_projects(asked.model_copy(update={"image_path": "C:/elsewhere/own.glb"}), root) is True
    # fitted into the cube, and from there back to its own place and size
    np = pytest.importorskip("numpy")
    centre, scale = own_model._frame(np.array([[1.0, 2.0, 3.0], [5.0, 2.5, 4.0], [3.0, 4.0, 3.5]]))
    assert list(centre) == [3.0, 3.0, 3.5] and scale == pytest.approx(0.9 / 4.0)
    turn = np.array(own_model.back_in_place(server.GLB_ROTATION, centre, scale))
    cube = (np.array([5.0, 2.5, 4.0]) - centre) * scale         # a point of the model, fitted into the cube
    decoded = np.linalg.inv(np.array(server.GLB_ROTATION, dtype=float)) @ np.append(cube, 1.0)   # as the engine has it
    assert np.allclose((turn @ decoded)[:3], [5.0, 2.5, 4.0]), "back at its own place and size"
    with pytest.raises(ValueError, match="no size"):
        own_model._frame(np.zeros((3, 3)))


def test_the_drawn_picture_shows_the_model_where_the_engine_projects_it_in_its_own_colours(tmp_path: Path) -> None:
    """own_model.read / draw on a square with a map red above and blue below: the map the right way up, the factor
    over it, the square's corners where the engine's front-view projection puts them, and place() agreeing with read()."""
    trimesh = pytest.importorskip("trimesh")        # (the 3D tool's own venv has trimesh and torch; the hub's has not)
    pytest.importorskip("torch")
    import math

    import numpy as np
    from PIL import Image

    import own_model

    picture = Image.new("RGB", (8, 8), (255, 0, 0))
    picture.paste((0, 0, 255), (0, 4, 8, 8))
    square = trimesh.Trimesh(vertices=[[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], faces=[[0, 1, 2], [0, 2, 3]],
                             visual=trimesh.visual.TextureVisuals(uv=[[0, 0], [1, 0], [1, 1], [0, 1]], image=picture),
                             process=False)
    square.apply_translation([10.0, 0.0, -4.0])
    path = tmp_path / "square.glb"
    square.export(path)
    model = own_model.read(str(path))
    assert np.allclose(model.centre, [10.0, 0.0, -4.0]) and model.scale == pytest.approx(0.45)
    assert own_model.place(str(path))[1] == pytest.approx(model.scale)
    device = "cuda" if __import__("torch").cuda.is_available() else "cpu"
    rgb, rgba = own_model.draw(model, device=device, size=256)
    pixels = np.asarray(rgb).astype(int)
    assert pixels[60, 128, 0] > 150 > pixels[60, 128, 2] and pixels[196, 128, 2] > 150 > pixels[196, 128, 0], "red above"
    f = 128 / math.tan(own_model.CAMERA["camera_angle_x"] / 2)
    edge = f * 0.45 / own_model.CAMERA["distance"] + 128
    alpha = np.asarray(rgba)[:, :, 3]
    covered = np.argwhere(alpha[128] > 127)
    assert abs(covered.max() + 1 - edge) <= 1.0 and abs(256 - edge - covered.min()) <= 1.0


def test_the_launcher_prepares_the_artists_own_model_from_the_front_or_all_round(tmp_path: Path,
                                                                                  monkeypatch: pytest.MonkeyPatch) -> None:
    """BatchHooks.own_picture: for a multi-view prop the four sides drawn as RGBA views, front first, each named by
    its direction; else the front as RGB on black; the shape's picture the front drawing where none was given; the
    model fitted into the cube."""
    trimesh = pytest.importorskip("trimesh")
    torch = pytest.importorskip("torch")
    import dataclasses

    server = launcher()

    @dataclasses.dataclass
    class Prepared:                     # (pixal3d.staged.types.Prepared's fields)
        images: list
        meta: dict
        cutout: Any = None
        mesh: Any = None

    monkeypatch.setattr(server, "staged_module", lambda: types.SimpleNamespace(Prepared=Prepared, PropFailed=RuntimeError))
    model = tmp_path / "own.glb"
    box = trimesh.creation.box(extents=[2.0, 4.0, 1.0])
    box.apply_translation([5.0, 0.0, 0.0])
    box.export(model)
    payload = server.GenerateRequest(image_path=str(model), out_path=str(tmp_path / "out.glb"), geometry="hi3d",
                                     resolution=1536, refine_from=str(model), refine_passes=[1536], refine_imported=True)
    hooks = server.BatchHooks.__new__(server.BatchHooks)
    hooks.ahead = server.OpenAhead()
    hooks.still_there = lambda req: None
    draw, device = server.own_model.draw, "cuda" if torch.cuda.is_available() else "cpu"
    monkeypatch.setattr(server.own_model, "draw", lambda drawn, **kwargs: draw(drawn, device=device, size=64, **kwargs))
    all_round = hooks.own_picture(types.SimpleNamespace(id="p_1", multi=True, payload=payload), matte=None)
    assert all_round.meta == {"azimuths": [0, 90, 180, 270]} and [im.mode for im in all_round.images] == ["RGBA"] * 4
    assert all_round.cutout.mode == "RGBA" and float(abs(all_round.mesh[0]).max()) == pytest.approx(0.45, abs=1e-6)
    front = hooks.own_picture(types.SimpleNamespace(id="p_1", multi=False, payload=payload), matte=None)
    assert front.meta == {} and [im.mode for im in front.images] == ["RGB"]


def test_the_four_sides_are_drawn_through_the_multi_view_cameras(tmp_path: Path) -> None:
    """own_model.draw(azimuth=...) against the rig as the engine projects a view (pixal3d_mv.camera_to_world, the grid's
    world frame (x, -z, y)): an L-shaped model's points land on each side's drawing, and not on it mirrored."""
    trimesh = pytest.importorskip("trimesh")
    pytest.importorskip("torch")
    import math

    import numpy as np

    import own_model
    import pixal3d_mv

    parts = [trimesh.creation.box(extents=[1.0, 1.0, 1.0]), trimesh.creation.box(extents=[0.2, 0.6, 0.2])]
    parts[1].apply_translation([0.3, 0.75, 0.3])           # a post on top, right and front: no side is its mirror
    path = tmp_path / "l.glb"
    trimesh.util.concatenate(parts).export(path)
    model = own_model.read(str(path))
    device = "cuda" if __import__("torch").cuda.is_available() else "cpu"
    f = 128 / math.tan(pixal3d_mv.MV_CAMERA_ANGLE_X / 2)
    corners = model.points[model.faces].astype(np.float64)        # points inside every face, off the outlines
    p = np.concatenate([corners.mean(axis=1), (corners * [[0.6], [0.2], [0.2]]).sum(axis=1)])
    world = np.stack([p[:, 0], -p[:, 2], p[:, 1], np.ones(len(p))], axis=1)
    for azimuth in pixal3d_mv.VIEW_ORDER:
        alpha = np.asarray(own_model.draw(model, device=device, size=256, azimuth=azimuth)[1])[:, :, 3] > 127
        cam = (np.linalg.inv(np.array(pixal3d_mv.camera_to_world(azimuth))) @ world.T).T
        x = np.clip((f * cam[:, 0] / -cam[:, 2] + 128).astype(int), 0, 255)
        y = np.clip((-f * cam[:, 1] / -cam[:, 2] + 128).astype(int), 0, 255)
        on, mirrored = alpha[y, x].mean(), alpha[:, ::-1][y, x].mean()
        assert on > 0.97 and mirrored < on - 0.05, (azimuth, on, mirrored)


def test_the_launcher_reads_a_model_made_here_and_refuses_another(tmp_path: Path) -> None:
    trimesh = pytest.importorskip("trimesh")        # (the 3D tool's own venv has it; the hub's does not)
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
