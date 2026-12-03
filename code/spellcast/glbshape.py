"""A GLB's shape rewritten in place: the positions and normals of its vertices, as the page's Smooth and Sharpen
brushes left them (static/js/sculpt.js). Nothing else of the file changes - its triangles, UVs and textures are the
bytes they were - and the positions' bounds in its JSON follow, because viewers frame a model by them.

Only the plain layout is rewritten: one mesh of one primitive whose POSITION (and NORMAL, when it has one) are
tightly packed 32-bit floats, as Pixal3D's models and the models imported here are stored.
"""

from __future__ import annotations

import json
import math
import struct
from array import array
from dataclasses import dataclass
from typing import Any

GLB_MAGIC = 0x46546C67
JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942
FLOAT = 5126
# A vertex may end up this many times the model's own size away from its box and no further: a shape sent with
# wild numbers in it (a page gone wrong) is refused rather than written.
REACH = 2.0


class ShapeError(ValueError):
    """The file is not a GLB this module rewrites, or the shape sent does not fit it."""


@dataclass
class Layout:
    """Where a GLB keeps its shape: the JSON, the byte ranges of the positions and the normals in the file."""

    doc: dict[str, Any]
    bin_start: int                  # of the binary chunk's data, in the file
    bin_length: int
    vertices: int
    position: tuple[int, int]       # (offset in the file, byte length)
    normal: tuple[int, int] | None
    position_accessor: int
    normal_accessor: int | None


def layout(raw: bytes) -> Layout:
    """Where `raw` (a GLB's bytes) keeps its shape. ShapeError when it is not laid out plainly, or not rightly."""
    try:
        return _layout(raw)
    except (KeyError, IndexError, TypeError, AttributeError, struct.error) as e:
        raise ShapeError("The model file's description does not hold together.") from e


def _layout(raw: bytes) -> Layout:
    if len(raw) < 28 or struct.unpack_from("<I", raw, 0)[0] != GLB_MAGIC:
        raise ShapeError("The model file is not a GLB.")
    json_length, json_kind = struct.unpack_from("<II", raw, 12)
    if json_kind != JSON_CHUNK or 20 + json_length + 8 > len(raw):
        raise ShapeError("The model file's first part is not its description.")
    try:
        doc = json.loads(raw[20:20 + json_length])
    except ValueError as e:
        raise ShapeError("The model file's description cannot be read.") from e
    bin_length, bin_kind = struct.unpack_from("<II", raw, 20 + json_length)
    bin_start = 20 + json_length + 8
    if bin_kind != BIN_CHUNK or bin_start + bin_length > len(raw):
        raise ShapeError("The model file has no data part.")
    meshes = doc.get("meshes") or []
    if len(meshes) != 1 or len(meshes[0].get("primitives") or []) != 1:
        raise ShapeError("The model is made of several parts; only a model in one piece can be sculpted.")
    attributes = meshes[0]["primitives"][0].get("attributes") or {}

    def floats(name: str) -> tuple[int, int, int] | None:
        """(accessor index, offset in the file, vertices) of a tightly packed float VEC3 attribute."""
        if name not in attributes:
            return None
        accessor = doc["accessors"][attributes[name]]
        view = doc["bufferViews"][accessor.get("bufferView", -1)] if "bufferView" in accessor else None
        plain = view is not None and accessor.get("componentType") == FLOAT and accessor.get("type") == "VEC3" \
            and "sparse" not in accessor and view.get("byteStride") in (None, 12) and view.get("buffer", 0) == 0 \
            and "extensions" not in view and "uri" not in doc["buffers"][0]
        if not plain:
            raise ShapeError(f"The model keeps its {name.lower()}s in a way that cannot be rewritten here.")
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        if offset + accessor["count"] * 12 > bin_length:
            raise ShapeError("The model file is cut short.")
        return attributes[name], bin_start + offset, accessor["count"]

    position = floats("POSITION")
    if position is None:
        raise ShapeError("The model has no vertices.")
    normal = floats("NORMAL")
    if normal is not None and (normal[2] != position[2] or normal[0] == position[0]):
        raise ShapeError("The model's normals do not match its vertices.")
    return Layout(doc, bin_start, bin_length, position[2], (position[1], position[2] * 12),
                  (normal[1], normal[2] * 12) if normal else None, position[0], normal[0] if normal else None)


def reshaped(raw: bytes, positions: bytes, normals: bytes | None) -> bytes:
    """`raw` with its vertices at `positions` (little-endian float32 x, y, z each) and, when the file has normals,
    `normals` in their place. ShapeError when the counts differ, a number is not finite, or a vertex lies absurdly
    far outside the model's own box."""
    where = layout(raw)
    if len(positions) != where.position[1]:
        raise ShapeError(f"The shape sent has {len(positions) // 12} vertices, the model {where.vertices}.")
    if where.normal is not None and (normals is None or len(normals) != where.normal[1]):
        raise ShapeError("The shape sent has no normals for the model's vertices.")
    values = array("f")
    values.frombytes(positions)
    if struct.pack("<f", 1.0) != struct.pack("=f", 1.0):
        values.byteswap()
    low = [min(values[axis::3]) for axis in range(3)]
    high = [max(values[axis::3]) for axis in range(3)]
    if not math.isfinite(sum(values)):          # (a sum carries any NaN or infinity among them)
        raise ShapeError("The shape sent holds numbers that are not positions.")
    accessor = where.doc["accessors"][where.position_accessor]
    old_low, old_high = accessor.get("min"), accessor.get("max")
    if isinstance(old_low, list) and isinstance(old_high, list) and len(old_low) == 3 and len(old_high) == 3:
        size = max(h - lo for lo, h in zip(old_low, old_high)) or 1.0
        if any(lo < o - REACH * size for lo, o in zip(low, old_low)) \
                or any(h > o + REACH * size for h, o in zip(high, old_high)):
            raise ShapeError("The shape sent lies far outside the model.")
    if where.normal is not None:
        normal_values = array("f")
        normal_values.frombytes(normals or b"")
        if struct.pack("<f", 1.0) != struct.pack("=f", 1.0):
            normal_values.byteswap()
        if not math.isfinite(sum(normal_values)):
            raise ShapeError("The shape sent holds normals that are not numbers.")
        declared = where.doc["accessors"][where.normal_accessor]
        if "min" in declared or "max" in declared:      # (bounds a file gives its normals follow them)
            declared["min"] = [min(normal_values[axis::3]) for axis in range(3)]
            declared["max"] = [max(normal_values[axis::3]) for axis in range(3)]
    accessor["min"], accessor["max"] = low, high
    body = bytearray(raw[where.bin_start:where.bin_start + where.bin_length])
    start = where.position[0] - where.bin_start
    body[start:start + len(positions)] = positions
    if where.normal is not None and normals is not None:
        start = where.normal[0] - where.bin_start
        body[start:start + len(normals)] = normals
    text = json.dumps(where.doc, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    text += b" " * (-len(text) % 4)
    body += b"\x00" * (-len(body) % 4)
    total = 12 + 8 + len(text) + 8 + len(body)
    return b"".join((struct.pack("<III", GLB_MAGIC, 2, total), struct.pack("<II", len(text), JSON_CHUNK), text,
                     struct.pack("<II", len(body), BIN_CHUNK), bytes(body)))
