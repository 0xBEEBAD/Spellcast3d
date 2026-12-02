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
from spellcast.projects import MADE_AGAIN, UNSCULPTED, ProjectStore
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

    # a new 3D model has no sculpting, whatever the one before it had
    put_shape(client, pid, shape)
    store.apply_stage_patch("Demo", pid, "mesh", {"glb": MODEL})
    assert not {"sculpted", "unsculpted"} & set(store.get_prop("Demo", pid)["mesh"])


def test_api_no_sculpting_under_a_job_of_the_prop(hub: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    app, client, pid = hub
    state = app.state.hub
    file = give_model(state.store, pid, glb_bytes(TRIANGLE, UP))
    before = file.read_bytes()
    monkeypatch.setattr(state.jobs, "active_props", lambda project, stage: {pid} if stage == "retopo" else set())
    busy = put_shape(client, pid, floats(TRIANGLE) + floats(UP))
    assert busy.status_code == 409 and "being worked on" in busy.json()["detail"] and file.read_bytes() == before
    assert client.delete(f"/api/projects/Demo/props/{pid}/mesh/shape", params={"glb": MODEL}).status_code == 409
    monkeypatch.setattr(server_mod, "MAX_SHAPE_VERTICES", 2)
    assert put_shape(client, pid, floats(TRIANGLE) + floats(UP)).status_code == 413
