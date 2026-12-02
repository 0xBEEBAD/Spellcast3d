"""The hub's side of sculpting (the 3D stage's Smooth and Sharpen brushes): a model's file takes the shape the page
sends and nothing else of it changes (glbshape), the model as it was made is kept for "Reset shape", and what was
made from the model is out of date."""

from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any, Iterator

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from spellcast import glbshape
from spellcast import server as server_mod
from spellcast import projects as projects_mod
from spellcast.projects import MADE_AGAIN, MODEL_IN_USE, UNSCULPTED, ProjectStore
from spellcast.server import create_app
from test_core import FakeAdapter, make_settings

MODEL = "mesh/mesh.glb"


def glb_bytes(positions: list[float], normals: list[float] | None, extra: bytes = b"UVS+TEXTURE!",
              stride: int | None = None) -> bytes:
    """A GLB of one mesh: `extra` bytes first (what a model keeps beside its shape), then positions, then normals."""
    count = len(positions) // 3
    body = extra + struct.pack(f"<{len(positions)}f", *positions)
    views = [{"buffer": 0, "byteOffset": len(extra), "byteLength": count * 12, **({"byteStride": stride} if stride else {})}]
    accessors: list[dict[str, Any]] = [{"bufferView": 0, "componentType": 5126, "count": count, "type": "VEC3",
                                        "min": [min(positions[a::3]) for a in range(3)],
                                        "max": [max(positions[a::3]) for a in range(3)]}]
    attributes = {"POSITION": 0}
    if normals is not None:
        views.append({"buffer": 0, "byteOffset": len(body), "byteLength": count * 12})
        accessors.append({"bufferView": 1, "componentType": 5126, "count": count, "type": "VEC3"})
        attributes["NORMAL"] = 1
        body += struct.pack(f"<{len(normals)}f", *normals)
    body += b"\x00" * (-len(body) % 4)
    doc = {"asset": {"version": "2.0"}, "buffers": [{"byteLength": len(body)}], "bufferViews": views,
           "accessors": accessors, "meshes": [{"primitives": [{"attributes": attributes}]}]}
    text = json.dumps(doc).encode("utf-8")
    text += b" " * (-len(text) % 4)
    return b"".join((struct.pack("<III", glbshape.GLB_MAGIC, 2, 28 + len(text) + len(body)),
                     struct.pack("<II", len(text), glbshape.JSON_CHUNK), text,
                     struct.pack("<II", len(body), glbshape.BIN_CHUNK), body))


def with_description(raw: bytes, doc: dict[str, Any]) -> bytes:
    """The GLB `raw` with `doc` as its description (its data part as it is)."""
    where = glbshape.layout(raw)
    text = json.dumps(doc).encode("utf-8")
    text += b" " * (-len(text) % 4)
    return b"".join((struct.pack("<III", glbshape.GLB_MAGIC, 2, 0), struct.pack("<II", len(text), glbshape.JSON_CHUNK),
                     text, raw[where.bin_start - 8:]))


TRIANGLE = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
UP = [0.0, 0.0, 1.0] * 3
floats = lambda values: struct.pack(f"<{len(values)}f", *values)      # noqa: E731


def test_a_glb_takes_a_new_shape_and_keeps_everything_else() -> None:
    raw = glb_bytes(TRIANGLE, UP)
    moved = [0.0, 0.0, 0.5, 1.0, 0.0, 0.0, 0.0, 2.0, -0.25]
    tilted = [0.0, 1.0, 0.0] * 3
    out = glbshape.reshaped(raw, floats(moved), floats(tilted))
    where = glbshape.layout(out)
    assert out[where.position[0]:where.position[0] + 36] == floats(moved)
    assert where.normal is not None and out[where.normal[0]:where.normal[0] + 36] == floats(tilted)
    assert out[where.bin_start:where.bin_start + 12] == b"UVS+TEXTURE!"
    assert struct.unpack_from("<I", out, 8)[0] == len(out) and len(out) % 4 == 0
    # the positions' bounds follow the shape: viewers frame the model by them
    accessor = where.doc["accessors"][where.position_accessor]
    assert accessor["min"] == [0.0, 0.0, -0.25] and accessor["max"] == [1.0, 2.0, 0.5]
    assert where.doc["bufferViews"] == glbshape.layout(raw).doc["bufferViews"]
    # a model without normals takes positions alone, whatever normals come with them
    bare = glbshape.reshaped(glb_bytes(TRIANGLE, None), floats(moved), floats(tilted))
    assert glbshape.layout(bare).normal is None


@pytest.mark.parametrize("positions, normals, words", [
    (floats(TRIANGLE[:6]), floats(UP[:6]), "has 2 vertices, the model 3"),
    (floats(TRIANGLE), None, "no normals"),
    (floats([float("nan"), *TRIANGLE[1:]]), floats(UP), "not positions"),
    (floats([float("inf"), *TRIANGLE[1:]]), floats(UP), "not positions"),
    (floats([50.0, *TRIANGLE[1:]]), floats(UP), "far outside the model"),
    (floats(TRIANGLE), floats([float("nan"), *UP[1:]]), "normals that are not numbers"),
])
def test_a_shape_that_does_not_fit_is_refused(positions: bytes, normals: bytes | None, words: str) -> None:
    with pytest.raises(glbshape.ShapeError, match=words):
        glbshape.reshaped(glb_bytes(TRIANGLE, UP), positions, normals)


def test_only_a_plainly_laid_out_glb_is_rewritten() -> None:
    with pytest.raises(glbshape.ShapeError, match="not a GLB"):
        glbshape.layout(b"not a model at all, just some bytes!")
    with pytest.raises(glbshape.ShapeError, match="cannot be rewritten"):
        glbshape.layout(glb_bytes(TRIANGLE, UP, stride=16))
    raw = glb_bytes(TRIANGLE, UP)
    where = glbshape.layout(raw)
    two = dict(where.doc, meshes=where.doc["meshes"] * 2)
    text = json.dumps(two).encode("utf-8")
    text += b" " * (-len(text) % 4)
    several = struct.pack("<III", glbshape.GLB_MAGIC, 2, 0) + struct.pack("<II", len(text), glbshape.JSON_CHUNK) + text \
        + raw[where.bin_start - 8:]
    with pytest.raises(glbshape.ShapeError, match="several parts"):
        glbshape.layout(several)


# ---- the routes ------------------------------------------------------------------------------------------

@pytest.fixture
def hub(tmp_path: Path) -> Iterator[tuple[FastAPI, TestClient, str]]:
    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text("<h1>Spellcast3D</h1>", encoding="utf-8")
    adapters = {"forge": FakeAdapter("forge", "images", True, tmp_path),
                "pixal3d": FakeAdapter("pixal3d", "mesh", True, tmp_path)}
    app = create_app(adapters, settings=make_settings(tmp_path), store=ProjectStore(tmp_path / "projects"),
                     static_dir=static, logs_dir=tmp_path / "logs", gpu_probe=lambda: None)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        client.post("/api/projects", json={"name": "Demo"})
        yield app, client, client.post("/api/projects/Demo/props", json={"name": "Knight"}).json()["id"]


def give_model(store: ProjectStore, pid: str, raw: bytes) -> Path:
    file = store.prop_dir("Demo", pid) / MODEL
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(raw)
    store.apply_stage_patch("Demo", pid, "mesh", {"glb": MODEL})
    return file


def put_shape(client: TestClient, pid: str, body: bytes, glb: str = MODEL, vertices: int = 3) -> httpx.Response:
    return client.put(f"/api/projects/Demo/props/{pid}/mesh/shape", content=body,
                      params={"glb": glb, "vertices": vertices}, headers={"content-type": "application/octet-stream"})


def test_api_sculpting_goes_into_the_model_and_back(hub: Any) -> None:
    app, client, pid = hub
    store = app.state.hub.store
    shape = floats([0.0, 0.0, 0.2, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]) + floats(UP)
    none = put_shape(client, pid, shape)
    assert none.status_code == 404 and "no 3D model" in none.json()["detail"]
    made = glb_bytes(TRIANGLE, UP)
    file = give_model(store, pid, made)
    # what was made from the model, and its snapshot
    prop_dir = store.prop_dir("Demo", pid)
    (prop_dir / "retopo").mkdir()
    (prop_dir / "retopo" / "retopo.obj").write_text("v 0 0 0\n", encoding="utf-8")
    store.apply_stage_patch("Demo", pid, "retopo", {"obj": "retopo/retopo.obj", "source": MODEL})
    store.apply_stage_patch("Demo", pid, "projection", {"glb": "projection/bake_001/projection.glb"})
    store.set_thumb("Demo", pid, "mesh", b"RIFF....WEBP", None, None)

    assert put_shape(client, pid, shape, glb="mesh/older.glb").json()["detail"] == MADE_AGAIN
    assert put_shape(client, pid, shape[:-4]).status_code == 422
    assert put_shape(client, pid, shape, vertices=2).status_code in (413, 422)
    far = put_shape(client, pid, floats([99.0, *TRIANGLE[1:]]) + floats(UP))
    assert far.status_code == 422 and "far outside the model" in far.json()["detail"] and "Reload the page" in far.json()["detail"]
    assert file.read_bytes() == made and not (file.parent / UNSCULPTED).exists()

    saved = put_shape(client, pid, shape)
    assert saved.status_code == 200, saved.text
    prop = saved.json()
    assert isinstance(prop["mesh"]["sculpted"], int) and prop["mesh"]["unsculpted"] == f"mesh/{UNSCULPTED}"
    assert prop["retopo"]["stale"] is True and prop["projection"]["stale"] is True and "mesh" not in prop["thumbs"]
    where = glbshape.layout(file.read_bytes())
    assert file.read_bytes()[where.position[0]:where.position[0] + 36] == shape[:36]
    assert (file.parent / UNSCULPTED).read_bytes() == made
    # a second save keeps the model as it was MADE, not as it was sculpted first
    again = put_shape(client, pid, floats([0.0, 0.0, 0.4, *TRIANGLE[3:]]) + floats(UP)).json()
    assert again["mesh"]["sculpted"] > prop["mesh"]["sculpted"] and (file.parent / UNSCULPTED).read_bytes() == made

    url = f"/api/projects/Demo/props/{pid}/mesh/shape"
    assert client.delete(url, params={"glb": "mesh/older.glb"}).status_code == 409
    back = client.delete(url, params={"glb": MODEL})
    assert back.status_code == 200 and "sculpted" not in back.json()["mesh"] and "unsculpted" not in back.json()["mesh"]
    assert file.read_bytes() == made and not (file.parent / UNSCULPTED).exists()
    assert client.delete(url, params={"glb": MODEL}).status_code == 404

    # a new 3D model has no sculpting, whatever the one before it had - nor that one's original beside it
    put_shape(client, pid, shape)
    assert (file.parent / UNSCULPTED).exists()
    store.apply_stage_patch("Demo", pid, "mesh", {"glb": MODEL})
    assert not {"sculpted", "unsculpted"} & set(store.get_prop("Demo", pid)["mesh"])
    assert not (file.parent / UNSCULPTED).exists()


def test_the_model_as_it_was_made_survives_a_save_or_a_reset_that_failed_half_way(hub: Any,
                                                                                   monkeypatch: pytest.MonkeyPatch) -> None:
    app, client, pid = hub
    store = app.state.hub.store
    made = glb_bytes(TRIANGLE, UP)
    file = give_model(store, pid, made)
    kept = file.parent / UNSCULPTED
    shape = floats([0.0, 0.0, 0.2, *TRIANGLE[3:]]) + floats(UP)
    real = projects_mod._shape_changed
    fail = {"left": 1}

    def breaks_once(prop: dict[str, Any], sculpted: bool) -> None:
        if fail["left"]:
            fail["left"] -= 1
            raise RuntimeError("the hub stopped here")
        real(prop, sculpted)

    monkeypatch.setattr(projects_mod, "_shape_changed", breaks_once)
    # a save that dies after the model's file is written: the original is kept AND recorded, so the save asked
    # again does not take the sculpted file for the original
    with pytest.raises(RuntimeError):
        put_shape(client, pid, shape)
    assert file.read_bytes() != made and kept.read_bytes() == made
    assert store.get_prop("Demo", pid)["mesh"]["unsculpted"] == f"mesh/{UNSCULPTED}"
    assert put_shape(client, pid, shape).status_code == 200
    assert kept.read_bytes() == made
    # a reset that dies after the model's file is back: asked again, it finishes
    fail["left"] = 1
    url = f"/api/projects/Demo/props/{pid}/mesh/shape"
    with pytest.raises(RuntimeError):
        client.delete(url, params={"glb": MODEL})
    assert kept.exists() and store.get_prop("Demo", pid)["mesh"].get("unsculpted")
    back = client.delete(url, params={"glb": MODEL})
    assert back.status_code == 200 and file.read_bytes() == made and not kept.exists()
    assert "unsculpted" not in back.json()["mesh"]


def test_a_model_file_another_program_holds_is_tried_again_later(hub: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    app, client, pid = hub
    made = glb_bytes(TRIANGLE, UP)
    file = give_model(app.state.hub.store, pid, made)

    def held(path: Path, data: bytes) -> None:
        raise PermissionError(13, "The process cannot access the file because it is being used by another process")

    monkeypatch.setattr(projects_mod, "_write_bytes_atomic", held)
    answer = put_shape(client, pid, floats([0.0, 0.0, 0.2, *TRIANGLE[3:]]) + floats(UP))
    assert answer.status_code == 423 and answer.json()["detail"] == MODEL_IN_USE and file.read_bytes() == made


def test_a_model_file_that_does_not_hold_together_is_refused_not_a_crash(hub: Any) -> None:
    app, client, pid = hub
    raw = glb_bytes(TRIANGLE, UP)
    doc = glbshape.layout(raw).doc
    shape = floats(TRIANGLE) + floats(UP)
    for broken in ({"accessors": []}, {"bufferViews": "none"}, {"meshes": [{"primitives": [{}]}]},
                   {"buffers": [{"byteLength": 1, "uri": "elsewhere.bin"}]}):
        give_model(app.state.hub.store, pid, with_description(raw, {**doc, **broken}))
        answer = put_shape(client, pid, shape)
        assert answer.status_code == 422, (broken, answer.text)
    # one accessor for both the places and the normals is no layout to write two things into
    shared = json.loads(json.dumps(doc))
    shared["meshes"][0]["primitives"][0]["attributes"]["NORMAL"] = 0
    with pytest.raises(glbshape.ShapeError):
        glbshape.layout(with_description(raw, shared))


def test_bounds_a_file_gives_its_normals_follow_them() -> None:
    raw = glb_bytes(TRIANGLE, UP)
    doc = json.loads(json.dumps(glbshape.layout(raw).doc))
    doc["accessors"][1]["min"], doc["accessors"][1]["max"] = [0.0, 0.0, 1.0], [0.0, 0.0, 1.0]
    turned = floats([0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0])
    out = glbshape.layout(glbshape.reshaped(with_description(raw, doc), floats(TRIANGLE), turned))
    assert out.doc["accessors"][1]["min"] == [0.0, 0.0, 0.0] and out.doc["accessors"][1]["max"] == [1.0, 1.0, 1.0]
    # ... and a file that gives none still has none
    assert "min" not in glbshape.layout(glbshape.reshaped(raw, floats(TRIANGLE), floats(UP))).doc["accessors"][1]


def test_api_no_sculpting_under_a_job_of_the_prop(hub: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    app, client, pid = hub
    state = app.state.hub
    file = give_model(state.store, pid, glb_bytes(TRIANGLE, UP))
    before = file.read_bytes()
    monkeypatch.setattr(state.jobs, "active_props", lambda project, stage: {pid} if stage == "retopo" else set())
    busy = put_shape(client, pid, floats(TRIANGLE) + floats(UP))
    # 423, not 409: the page keeps the shape and sends it again once the job is over
    assert busy.status_code == 423 and "being worked on" in busy.json()["detail"] and file.read_bytes() == before
    assert client.delete(f"/api/projects/Demo/props/{pid}/mesh/shape", params={"glb": MODEL}).status_code == 423
    monkeypatch.setattr(server_mod, "MAX_SHAPE_VERTICES", 2)
    assert put_shape(client, pid, floats(TRIANGLE) + floats(UP)).status_code == 413
