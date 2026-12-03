"""The artist's own 3D model, refined by Hi3D (pixal3d_server.BatchHooks, a request's refine_imported). No picture made
it, so the launcher draws it for its texture: fitted into the engine's cube - centred, its largest side FIT - and seen
through the multi-view rig's cameras (CAMERA; the engine's frame is the GLB's, front towards +Z; azimuth 90 from +X, as
pixal3d_mv.camera_to_world), in its own colours - base colour maps and factors - under a soft light, on black. The
pictures' pixel-aligned conditioning then sees the model exactly where it lies, from the front alone or from all four
sides (pixal3d_mv.VIEW_ORDER) for the multi-view models. The refined model goes back to the place and size the
artist's model had (back_in_place).

numpy / torch / trimesh / Pillow at call time only.
"""

from __future__ import annotations

import functools
import math
import os
from dataclasses import dataclass
from typing import Any

import pixal3d_mv                                       # launchers/ (this script's folder)
from zbuffer import look_at, perspective, rasterize

# The model's largest side in the engine's cube of 1. The rig's camera shows the cube's middle at 1/1.1 of the frame,
# so the nearest corners of a model this large stay inside it.
FIT = 0.9
CAMERA = {"camera_angle_x": pixal3d_mv.MV_CAMERA_ANGLE_X, "distance": pixal3d_mv.MV_CAMERA_DISTANCE, "mesh_scale": 1.0}
SIZE = pixal3d_mv.VIEW_SIZE         # the picture's side, as a framed picture's
SUPERSAMPLE = 2                     # drawn at twice the size and averaged down: smooth outlines
MAP_SIDE = 2048                     # a base colour map is read at most this large: the picture shows nothing finer
AMBIENT = 0.45                      # linear light everywhere, the rest from LIGHT: the shape Hi3D reads
# The texture's picture is lit more softly: drawn as lit as Hi3D's, its shading came back in the texture as colour
# (beige walls made grey stone).
TEXTURE_AMBIENT = 0.8
LIGHT = (-0.35, 0.55, 1.0)          # towards the light: above the camera, a little to its left
GAMMA = 2.2
# Fewer (triangle, pixel) pairs a pass than zbuffer's default: the drawing shares the card with the cut-out's network.
CANDIDATES = 1 << 21


@dataclass
class OwnModel:
    """The artist's model as it is drawn and refined, every part (primitive) of it in one mesh."""
    points: Any         # [V, 3] float32, fitted into the cube
    normals: Any        # [V, 3] float32, the file's own (or worked out where it has none)
    faces: Any          # [F, 3] int32
    uv: Any             # [V, 2] float32, v upwards (trimesh's); 0 where a part has no UVs
    part: Any           # [F] int32: the part each face belongs to
    looks: list         # per part: (base colour map [H, W, 3] uint8 or None, linear factor (r, g, b))
    centre: Any         # [3] float64: the middle of the model's box, in its own units
    scale: float        # cube units per unit of the model


def _parts(path: str, materials: bool) -> list[Any]:
    """The model's meshes with their nodes' transforms applied; none without faces."""
    import trimesh

    scene = trimesh.load(path, force="scene", process=False, skip_materials=not materials)
    return [mesh for mesh in scene.dump() if isinstance(mesh, trimesh.Trimesh) and len(mesh.faces)]


def _frame(points: Any) -> tuple[Any, float]:
    """(the middle of the points' box, the scale that makes its largest side FIT). ValueError for a model of no size."""
    low, high = points.min(axis=0), points.max(axis=0)
    side = float((high - low).max())
    if not side > 0:
        raise ValueError("it has no size")
    return (low + high) / 2.0, FIT / side


def _look(mesh: Any) -> tuple[Any, tuple[float, float, float]]:
    """A part's base colour: its map (RGB, at most MAP_SIDE a side) and its factor, linear."""
    import numpy as np
    from PIL import Image

    material = getattr(mesh.visual, "material", None)
    factor = np.asarray(getattr(material, "baseColorFactor", None) if material is not None else None, dtype=np.float64)
    factor = factor.reshape(-1)[:3] if factor.size >= 3 else np.ones(3)
    if factor.max() > 1.0:              # (trimesh keeps the factor as bytes)
        factor = factor / 255.0
    image = getattr(material, "baseColorTexture", None) if material is not None else None
    if image is None:
        return None, tuple(float(c) for c in factor)
    image = image.convert("RGB")
    if max(image.size) > MAP_SIDE:
        unit = MAP_SIDE / max(image.size)
        image = image.resize((max(1, round(image.width * unit)), max(1, round(image.height * unit))),
                             Image.Resampling.LANCZOS)
    return np.array(image, dtype=np.uint8), tuple(float(c) for c in factor)


def read(path: str) -> OwnModel:
    """The model of a GLB the hub converted the artist's model into, fitted into the cube. ValueError for a file with
    no faces or of no size."""
    import numpy as np

    parts = _parts(path, materials=True)
    if not parts:
        raise ValueError("it has no faces")
    points, normals, faces, uvs, part, looks = [], [], [], [], [], []
    offset = 0
    for index, mesh in enumerate(parts):
        count = len(mesh.vertices)
        points.append(np.asarray(mesh.vertices, dtype=np.float64))
        normals.append(np.asarray(mesh.vertex_normals, dtype=np.float32))
        faces.append(np.asarray(mesh.faces, dtype=np.int64) + offset)
        uv = getattr(mesh.visual, "uv", None)
        uvs.append(np.asarray(uv, dtype=np.float32) if uv is not None and len(uv) == count
                   else np.zeros((count, 2), np.float32))
        part.append(np.full(len(mesh.faces), index, np.int32))
        looks.append(_look(mesh))
        offset += count
    every = np.concatenate(points)
    centre, scale = _frame(every)
    return OwnModel(points=((every - centre) * scale).astype(np.float32), normals=np.concatenate(normals),
                    faces=np.concatenate(faces).astype(np.int32), uv=np.concatenate(uvs), part=np.concatenate(part),
                    looks=looks, centre=centre, scale=scale)


def place(path: str) -> tuple[Any, float]:
    """(centre, scale) of the model in that file, as read() fits it: its points alone are read."""
    stat = os.stat(path)
    return _placed(path, stat.st_size, stat.st_mtime_ns)


@functools.lru_cache(maxsize=8)
def _placed(path: str, size: int, changed: int) -> tuple[Any, float]:
    import numpy as np

    return _frame(np.concatenate([np.asarray(mesh.vertices, dtype=np.float64) for mesh in _parts(path, False)]))


def back_in_place(rotation: Any, centre: Any, scale: float) -> tuple[tuple[float, ...], ...]:
    """The 4x4 the refined model's GLB is given: `rotation` (the launcher's turn of a decoded mesh into the GLB's
    frame), then out of the cube, back to the size and place of the artist's model."""
    import numpy as np

    back = np.diag([1.0 / scale] * 3 + [1.0])
    back[:3, 3] = centre
    return tuple(tuple(float(x) for x in row) for row in back @ np.asarray(rotation, dtype=np.float64))


def draw(model: OwnModel, device: str = "cuda", size: int = SIZE, ambient: float = AMBIENT,
         azimuth: int = 0) -> tuple[Any, Any]:
    """The model through CAMERA turned to `azimuth` (0 the front), `ambient` of its light everywhere, the rest from
    LIGHT turned with the camera: (an RGB picture on black, as a cut-out picture is laid on it; the same as RGBA, its
    alpha the model's coverage), `size` a side."""
    import numpy as np
    import torch
    from PIL import Image

    dev = torch.device(device)
    verts = torch.as_tensor(model.points, device=dev)
    tris = torch.as_tensor(model.faces, dtype=torch.long, device=dev)
    a = math.radians(azimuth)
    turn = np.array([[math.cos(a), 0.0, math.sin(a)], [0.0, 1.0, 0.0], [-math.sin(a), 0.0, math.cos(a)]])
    eye = turn @ np.array([0.0, 0.0, CAMERA["distance"]])          # 90: from +X
    mvp = perspective(math.degrees(CAMERA["camera_angle_x"]), 1.0, 0.05, 100.0) \
        @ look_at(eye, np.zeros(3), np.array([0.0, 1.0, 0.0]))
    clip = torch.cat([verts, torch.ones_like(verts[:, :1])], dim=1) @ torch.as_tensor(mvp, dtype=torch.float32,
                                                                                      device=dev).T
    big = size * SUPERSAMPLE
    tri_id, bary = rasterize(clip, tris, big, CANDIDATES)
    covered = tri_id >= 0
    colour = torch.zeros((big, big, 3), dtype=torch.float32, device=dev)
    if bool(covered.any()):
        faces, weights = tri_id[covered], bary[covered]
        corners = tris[faces]
        at = (verts[corners] * weights[..., None]).sum(1)
        normal = torch.nn.functional.normalize(
            (torch.as_tensor(model.normals, device=dev)[corners] * weights[..., None]).sum(1), dim=-1)
        towards_eye = torch.as_tensor(eye, dtype=torch.float32, device=dev) - at
        normal = torch.where((normal * towards_eye).sum(-1, keepdim=True) < 0, -normal, normal)   # both sides lit
        light = torch.nn.functional.normalize(torch.as_tensor(turn @ np.array(LIGHT), dtype=torch.float32, device=dev),
                                              dim=0)
        lit = ambient + (1.0 - ambient) * (normal * light).sum(-1, keepdim=True).clamp(0.0, 1.0)
        colour[covered] = _base_colour(model, corners, faces, weights, dev) * lit
    coverage = torch.nn.functional.avg_pool2d(covered.float()[None, None], SUPERSAMPLE)[0, 0]
    colour = torch.nn.functional.avg_pool2d(colour.permute(2, 0, 1)[None], SUPERSAMPLE)[0].permute(1, 2, 0)
    straight = (colour / coverage.clamp(min=1e-6)[..., None]).clamp(0.0, 1.0) ** (1.0 / GAMMA)
    alpha = coverage[..., None]
    rgba = torch.cat([straight, alpha], dim=-1)
    rgba = (rgba * 255.0).round().clamp(0, 255).to(torch.uint8).cpu().numpy()
    on_black = (straight * alpha * 255.0).round().clamp(0, 255).to(torch.uint8).cpu().numpy()
    return Image.fromarray(on_black, "RGB"), Image.fromarray(rgba, "RGBA")


def _base_colour(model: OwnModel, corners: Any, faces: Any, weights: Any, dev: Any) -> Any:
    """The linear base colour at each drawn pixel: its part's factor times its map (sRGB), sampled at the pixel's UV
    (repeating, as glTF's default wrap)."""
    import torch

    part = torch.as_tensor(model.part, device=dev)[faces]
    uv = (torch.as_tensor(model.uv, device=dev)[corners] * weights[..., None]).sum(1)
    out = torch.empty((len(faces), 3), dtype=torch.float32, device=dev)
    for index, (image, factor) in enumerate(model.looks):
        mine = part == index
        if not bool(mine.any()):
            continue
        colour = torch.tensor(factor, dtype=torch.float32, device=dev).expand(int(mine.sum()), 3)
        if image is not None:
            # The map with one texel of its far side round it: a tap at a wrap mixes what glTF's repeat mixes (past the
            # map's edge grid_sample has black, which drew a dark line wherever a tiled map wraps).
            height, width = image.shape[:2]
            texture = torch.nn.functional.pad(torch.as_tensor(image, device=dev).permute(2, 0, 1)[None],
                                              (1, 1, 1, 1), mode="circular").float() / 255.0
            st = uv[mine] - torch.floor(uv[mine])
            grid = torch.stack([(st[:, 0] * width + 1.0) / (width + 2) * 2.0 - 1.0,
                                ((1.0 - st[:, 1]) * height + 1.0) / (height + 2) * 2.0 - 1.0], dim=-1)[None, None]
            sampled = torch.nn.functional.grid_sample(texture, grid, mode="bilinear", align_corners=False)[0, :, 0]
            colour = colour * sampled.T.clamp(0.0, 1.0) ** GAMMA
        out[mine] = colour
    return out
