"""Omni-Texture's detail pass (adapters/omnitexture_detail.py): which of a job's props it takes, and how - the card
lent, a kind's network loaded once, every picture that went onto a model made larger beside it, each result composed
again behind the card. The network's program and the composing are stand-ins here (the worker's side:
tests/bake/test_omnitexture_worker.py; the result composed again: test_omnitexture_hub.py)."""

from __future__ import annotations

import asyncio
import contextlib
import re
import time
from pathlib import Path
from typing import Any, AsyncIterator

import pytest

from spellcast import paths, projects
from spellcast.adapters import omnitexture, omnitexture_detail
from spellcast.adapters.base import AfterContext, BatchItem, StageError

OT = "omnitexture/ot_001"


def _item(tmp_path: Path, prop_id: str, detail: str | None = "upscaled", **block: Any) -> BatchItem:
    """A prop a job painted: the front and the front right together in a sheet, with their lighting taken off, and
    the back alone, which went on as painted."""
    prop_dir = tmp_path / prop_id
    for folder, name in (("sheets/1", "projected.png"), ("sheets/1", "answer.png"), ("views/1-back", "answer.png")):
        (prop_dir / OT / folder).mkdir(parents=True, exist_ok=True)
        (prop_dir / OT / folder / name).write_bytes(b"picture")
    views = [f"{OT}/views/{name}" for name in ("0-front", "2-front_right", "1-back")]
    settings = {"chosen": True, **({"detail": detail} if detail else {})}
    made = {"settings": settings, "glb": f"{OT}/omnitexture.glb", "source_mesh": "mesh/mesh.glb",
            "views": [f"{view}/answer.png" for view in views], "projected": [f"{view}/projected.png" for view in views[:2]],
            "layers": [f"{view}/layer.webp" for view in views], "sheets": [{"folder": f"{OT}/sheets/1", "views": views[:2]}],
            "stats": {"seconds": 100.0, "seed": 7}, "stale": False, "steps": [], "repaints": [], "bases": [], **block}
    return BatchItem(prop_id=prop_id, prop={"id": prop_id, "mesh": {"glb": "mesh/mesh.glb"}, "omnitexture": made},
                     params=dict(settings), prop_dir=prop_dir)


class Pass:
    """What a pass did, in order (`events`), with stand-ins for the network's program and the composing."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, ready: tuple[str, ...] = ("upscaled",)) -> None:
        self.events: list[tuple[Any, ...]] = []
        self.finished: dict[str, dict[str, Any] | None] = {}
        self.warnings: dict[str, str] = {}
        self.fail: set[str] = set()         # the props whose pictures the network cannot make larger
        self.broken: set[str] = set()       # ... whose results cannot be composed again
        self.cancel_after: int | None = None    # the job is cancelled once this many pictures are larger
        self.bold: list[float] = []             # the boldness each picture was made larger with
        events, fail, bold = self.events, self.fail, self.bold

        class Network:
            def __init__(self) -> None:
                events.append(("started",))

            def call(self, request: dict[str, Any]) -> dict[str, Any]:
                picture = Path(request.get("picture", ""))
                events.append((request["cmd"], request.get("kind") or "/".join(picture.parts[-6:])))
                if "boldness" in request:
                    bold.append(request["boldness"])
                if request["cmd"] == "enlarge":
                    if picture.parts[-6] in fail:
                        raise StageError("The graphics card ran out of memory.")
                    Path(request["out"]).write_bytes(b"larger " + picture.read_bytes())
                return {}

            def alive(self) -> bool:
                return True

            def stop(self) -> None:
                events.append(("stopped",))

        def enlarged(prop_dir: Path, prop: dict[str, Any], kind: str, cancelled: Any = None) -> dict[str, Any]:
            events.append(("composed", prop["id"], kind))
            if prop["id"] in self.broken:
                raise StageError("Its views were laid out otherwise.")
            prop["omnitexture"]["glb"] = "omnitexture/ot_002/omnitexture.glb"   # (whatever it shows from here on)
            return {"glb": "omnitexture/ot_002/omnitexture.glb", "steps": [f"{OT}/omnitexture.glb"]}

        monkeypatch.setattr(omnitexture_detail, "DetailWorker", Network)
        monkeypatch.setattr(omnitexture, "enlarged", enlarged)
        monkeypatch.setattr(omnitexture, "free_ram_mb", lambda: None)
        monkeypatch.setattr(omnitexture_detail, "available", lambda kind: kind in ready)

    def context(self) -> AfterContext:
        @contextlib.asynccontextmanager
        async def lend_card(words: str) -> AsyncIterator[None]:
            self.events.append(("lent", words))
            yield
            self.events.append(("back",))

        async def finish(prop_id: str, patch: dict[str, Any] | None) -> None:
            self.finished[prop_id] = patch

        def cancelled() -> bool:
            larger = sum(1 for event in self.events if event[0] == "enlarge")
            return self.cancel_after is not None and larger >= self.cancel_after

        return AfterContext(project="P", stage="omnitexture", settings={}, cancelled=cancelled,
                            update=lambda prop_id, state, fraction, words: self.events.append((state, prop_id, words)),
                            finish=finish, warn=self.warnings.__setitem__,
                            set_part=lambda part, current: self.events.append(("part", part and part["position"], current)),
                            lend_card=lend_card)

    def run(self, items: list[BatchItem]) -> None:
        asyncio.run(omnitexture_detail.run(self.context(), items))


def test_a_job_takes_the_painted_props_that_ask_for_more_detail_through_the_pass(tmp_path: Path) -> None:
    """Not a prop left as painted, a masked repaint, a prop with only its own texture, or one whose 3D model was
    made again meanwhile."""
    asks, original, unset = _item(tmp_path, "a"), _item(tmp_path, "b", "original"), _item(tmp_path, "c", None)
    repaint = _item(tmp_path, "d")
    repaint.params["retouch"] = {"mask": "m.png"}
    assert [item.prop_id for item in omnitexture_detail.afterwards(
        [asks, original, unset, repaint, _item(tmp_path, "e", views=[]), _item(tmp_path, "f", stale=True),
         _item(tmp_path, "g", "detailed")])] == ["a", "g"]
    assert projects.OMNITEXTURE_DETAILS[0] == "original" and set(omnitexture_detail.NETWORKS) == set(
        projects.OMNITEXTURE_DETAILS[1:])
    assert projects.check_omnitexture_settings({"detail": "upscaled"}) == {"detail": "upscaled"}
    assert projects.check_omnitexture_settings({"detail_boldness": 0.5}) == {"detail_boldness": 0.5}
    assert projects.check_omnitexture_settings({"detail_boldness": 0.8}) == {"detail_boldness": 0.5}, "50 % at most"
    for wrong in (1.5, -0.1, "0.5", True, None):
        with pytest.raises(projects.ProjectError, match="boldness"):
            projects.check_omnitexture_settings({"detail_boldness": wrong})
    with pytest.raises(projects.ProjectError, match="not a detail"):
        projects.check_omnitexture_settings({"detail": "8k"})


def test_the_detail_and_its_boldness_are_the_projects_detailed_until_another_is_picked(tmp_path: Path) -> None:
    """One for all the props of a project (the page's "Global Render Settings"): "detailed" at a quarter's
    boldness until the artist picks another; picked on one prop, every prop has it, and so has a prop added later.
    A project saved while each prop had its own keeps what its props agree on."""
    import json

    store = projects.ProjectStore(tmp_path / "projects")
    project = store.create_project("Props")["id"]
    first, second = (store.add_prop(project, name)["id"] for name in ("Mech", "Dragon"))

    def asked() -> list[tuple[Any, Any]]:
        return [(prop["omnitexture"]["settings"]["detail"], prop["omnitexture"]["settings"]["detail_boldness"])
                for prop in store.get_project(project)["props"]]

    assert asked() == [("detailed", 0.25)] * 2
    answer = store.patch_prop(project, first, {"omnitexture": {"settings": {"detail": "upscaled"}}})
    assert answer["omnitexture"]["settings"]["detail"] == "upscaled"
    assert asked() == [("upscaled", 0.25)] * 2, "the other prop too"
    store.patch_prop(project, second, {"omnitexture": {"settings": {"detail_boldness": 0.4, "chosen": True}}})
    assert asked() == [("upscaled", 0.4)] * 2
    chosen = [prop["omnitexture"]["settings"]["chosen"] for prop in store.get_project(project)["props"]]
    assert chosen == [False, True], "whether a prop is chosen stays its own"
    assert store.add_prop(project, "Crate")["omnitexture"]["settings"]["detail"] == "upscaled"
    assert store.ensure_draft(project)["omnitexture"]["settings"]["detail_boldness"] == 0.4
    assert store.get_project(project)["omnitexture"] == {"detail": "upscaled", "detail_boldness": 0.4,
                                                         "depth_power": 1.0, "depth_occlusion": False}

    # How the depth map Qwen-Image is shown is drawn is the project's too: its power, and its shading.
    def drawn() -> list[tuple[Any, Any]]:
        return [(prop["omnitexture"]["settings"]["depth_power"], prop["omnitexture"]["settings"]["depth_occlusion"])
                for prop in store.get_project(project)["props"]]

    store.patch_prop(project, second, {"omnitexture": {"settings": {"depth_power": 2.5, "depth_occlusion": True}}})
    assert set(drawn()) == {(2.5, True)} and store.get_project(project)["omnitexture"]["depth_power"] == 2.5
    for unknown in ({"depth_power": 0.5}, {"depth_power": 9}, {"depth_power": "2"}, {"depth_power": True},
                    {"depth_occlusion": 1}):
        with pytest.raises(projects.ProjectError):
            store.patch_prop(project, first, {"omnitexture": {"settings": unknown}})
    assert set(drawn()) == {(2.5, True)}, "every prop, the one added after and the draft too"

    # A file from before the detail was the project's: what its props agree on, else "detailed".
    file = store.project_dir(project) / "project.json"

    def saved_with(*details: str | None) -> list[tuple[Any, Any]]:
        data = json.loads(file.read_text(encoding="utf-8"))
        data.pop("omnitexture", None)
        data["props"] = data["props"][:len(details)]
        for prop, detail in zip(data["props"], details):
            prop["omnitexture"]["settings"] = {"chosen": False, **({"detail": detail} if detail else {})}
        file.write_text(json.dumps(data), encoding="utf-8")
        return asked()

    assert saved_with("original", None) == [("original", 0.25)] * 2
    assert saved_with("original", "upscaled") == [("detailed", 0.25)] * 2
    assert saved_with(None, None) == [("detailed", 0.25)] * 2
    assert saved_with("8k", "upscaled") == [("upscaled", 0.25)] * 2

    # A file from while the page offered a guide - the model's normal map as picture 1 - names none any more: a job
    # would take it from the prop's settings, and nothing on the page sets it back.
    data = json.loads(file.read_text(encoding="utf-8"))
    data["omnitexture"] = {"detail": "upscaled", "show": "normal"}
    for prop in data["props"]:
        prop["omnitexture"]["settings"]["show"] = "normal"
    file.write_text(json.dumps(data), encoding="utf-8")
    loaded = store.get_project(project)
    assert "show" not in loaded["omnitexture"]
    assert [prop["omnitexture"]["settings"] for prop in loaded["props"]] \
        == [{"chosen": False, "detail": "upscaled", "detail_boldness": 0.25, "depth_power": 1.0,
             "depth_occlusion": False}] * 2


def test_the_pass_has_the_card_loads_its_network_once_and_composes_each_prop_again(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Qwen-Image is off the card first; the network is loaded once for both props; of each prop, every picture as
    it went onto the model - the sheet's without its lighting, the back's painting - is made larger and kept beside
    it under the kind's name; each result is composed again from those; the card comes back last."""
    made = Pass(monkeypatch)
    made.run([_item(tmp_path, "a"), _item(tmp_path, "b")])
    done = [event for event in made.events if event[0] in ("lent", "started", "load", "enlarge", "composed", "stopped", "back")]
    assert done[0] == ("lent", omnitexture_detail.LENT) and done[-1] == ("back",)
    assert done[1:5] == [("started",), ("load", "upscaled"), ("enlarge", f"a/{OT}/sheets/1/projected.png"),
                         ("enlarge", f"a/{OT}/views/1-back/answer.png")]
    assert [event for event in done if event[0] in ("started", "load")] == [("started",), ("load", "upscaled")]
    assert {event[1:] for event in done if event[0] == "composed"} == {("a", "upscaled"), ("b", "upscaled")}
    assert done.index(("stopped",)) > done.index(("enlarge", f"b/{OT}/views/1-back/answer.png"))
    for prop_id in "ab":
        folder = tmp_path / prop_id / OT
        assert (folder / "sheets/1/upscaled.png").read_bytes() == b"larger picture"
        assert (folder / "views/1-back/upscaled.png").is_file() and not list(folder.rglob("*.tmp.png"))
        patch = made.finished[prop_id]
        assert patch is not None and patch["glb"] == "omnitexture/ot_002/omnitexture.glb"
        assert patch["stats"]["seed"] == 7 and patch["stats"]["seconds"] == 100.0 and patch["stats"]["detail_seconds"] >= 0
    assert made.warnings == {}
    # What the artist reads meanwhile: the step and its prop, then each prop's own words.
    assert [event[1:] for event in made.events if event[0] == "part"] == [(1, "a"), (2, "b"), (None, None)]
    said = [event[2] for event in made.events if event[:2] == ("working", "a")]
    assert said == ["Upscaling the painted views (1 of 2)…", "Upscaling the painted views (2 of 2)…",
                    omnitexture_detail.COMPOSING]


def test_the_passes_program_is_started_while_the_job_paints_and_the_pass_takes_it(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Started and told to read its kinds' code before the card is lent; the pass loads into that one. A job that
    ends without a pass stops it. Nothing is started for a job no prop of which asks, nor with the RAM short."""
    made = Pass(monkeypatch)
    items = [_item(tmp_path, "a"), _item(tmp_path, "b", detail=None)]
    over = omnitexture_detail.ahead(items)
    assert over is not None
    made.run(items[:1])
    done = [event for event in made.events if event[0] in ("lent", "started", "prepare", "load", "stopped")]
    assert done == [("started",), ("prepare", "upscaled"), ("lent", omnitexture_detail.LENT), ("load", "upscaled"),
                    ("stopped",)]
    over()
    assert made.events.count(("stopped",)) == 1, "the pass took it: nothing left to stop"

    made.events.clear()
    over = omnitexture_detail.ahead(items)              # ... and the job is cancelled before any pass
    over()
    for _ in range(200):
        if ("stopped",) in made.events:
            break
        time.sleep(0.01)
    assert [event[0] for event in made.events] == ["started", "prepare", "stopped"]
    made.events.clear()
    made.run(items[:1])
    assert made.events.count(("started",)) == 1, "none left over from that job: the pass starts its own"

    assert omnitexture_detail.ahead(items[1:]) is None
    repaint = _item(tmp_path, "c")
    repaint.params["retouch"] = {"mask": "m.png"}
    assert omnitexture_detail.ahead([repaint]) is None
    monkeypatch.setattr(omnitexture, "free_ram_mb", lambda: omnitexture_detail.AHEAD_RAM_MB - 1)
    assert omnitexture_detail.ahead(items) is None


def test_each_props_pictures_are_made_larger_with_its_own_boldness(tmp_path: Path,
                                                                  monkeypatch: pytest.MonkeyPatch) -> None:
    made = Pass(monkeypatch)
    plain, bolder = _item(tmp_path, "a"), _item(tmp_path, "b")
    bolder.params["detail_boldness"] = 0.75
    made.run([plain, bolder])
    assert made.bold == [0.25, 0.25, 0.5, 0.5], "two pictures a prop: 25 % unless set, 50 % at most"
    assert [omnitexture.detail_boldness(p) for p in (None, {}, {"detail_boldness": 0}, {"detail_boldness": 2},
                                                     {"detail_boldness": "1"})] == [0.25, 0.25, 0.0, 0.5, 0.25]


def test_a_prop_the_pass_cannot_improve_keeps_its_result_and_the_others_go_on(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    made = Pass(monkeypatch)
    made.fail.add("a")
    made.broken.add("b")
    made.run([_item(tmp_path, "a"), _item(tmp_path, "b"), _item(tmp_path, "c"), _item(tmp_path, "d", "detailed")])
    assert made.finished["a"] is None and made.finished["b"] is None and made.finished["d"] is None
    assert made.finished["c"] is not None
    assert re.search(r"not made larger. The graphics card ran out of memory. This prop keeps", made.warnings["a"])
    assert re.search(r"could not be put onto the model. Its views were laid out otherwise. This prop keeps", made.warnings["b"])
    assert made.warnings["d"] == omnitexture_detail.NOT_HERE and "c" not in made.warnings
    assert ("composed", "a", "upscaled") not in made.events and not (tmp_path / "a" / OT / "sheets/1/upscaled.png").exists()
    assert not any(event[0] == "enlarge" and event[1].startswith("d/") for event in made.events)


def test_a_cancel_ends_the_pass_and_leaves_the_props_as_painted(tmp_path: Path,
                                                                monkeypatch: pytest.MonkeyPatch) -> None:
    made = Pass(monkeypatch)
    made.cancel_after = 1               # in the middle of the first prop
    made.run([_item(tmp_path, "a"), _item(tmp_path, "b")])
    assert made.finished == {} and made.warnings == {}
    assert not any(event[0] == "composed" for event in made.events)
    assert made.events[-1] == ("back",) and ("stopped",) in made.events


def test_a_kind_is_ready_with_its_file_and_the_venv_that_runs_it(tmp_path: Path,
                                                                monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(paths, "MODELS_DETAIL", tmp_path / "detail")
    monkeypatch.setattr(paths, "venv_python", lambda venv: tmp_path / venv / "python.exe")
    ready = lambda: {kind["kind"]: kind["ready"] for kind in omnitexture_detail.kinds()}     # noqa: E731
    assert ready() == {"original": True, "upscaled": False, "detailed": False}
    (tmp_path / "detail").mkdir()
    for name in omnitexture_detail.NETWORKS["upscaled"].files:
        (tmp_path / "detail" / name).write_bytes(b"weights")
    assert ready()["upscaled"] is False, "without Pixal3D's venv nothing runs it"
    (tmp_path / paths.PIXAL3D).mkdir()
    (tmp_path / paths.PIXAL3D / "python.exe").write_bytes(b"")
    assert ready() == {"original": True, "upscaled": True, "detailed": False}
    assert omnitexture_detail.DetailWorker.venv == paths.PIXAL3D
    assert (paths.LAUNCHERS / omnitexture_detail.DetailWorker.script).is_file()


def test_the_plan_a_jobs_worker_kept_goes_once_the_pass_is_over_or_never_comes(tmp_path: Path,
                                                                              monkeypatch: pytest.MonkeyPatch) -> None:
    """The job's worker keeps its plan beside the model of a prop that asks for detail, for the pass's worker; it
    is a large file, gone when the pass ends - however it ends - and for a prop the pass does not take."""
    made = Pass(monkeypatch)
    took, fails, left = _item(tmp_path, "a"), _item(tmp_path, "b"), _item(tmp_path, "c", stale=True)
    made.fail.add("b")
    plans = [omnitexture.kept_plan(item.prop_dir, f"{OT}/omnitexture.glb") for item in (took, fails, left)]
    assert plans[0] == tmp_path / "a" / OT / omnitexture.PLAN
    for plan in plans:
        plan.write_bytes(b"plan")
    items = omnitexture_detail.afterwards([took, fails, left])
    assert [plan.is_file() for plan in plans] == [True, True, False]
    made.run(items)
    assert not any(plan.exists() for plan in plans)
