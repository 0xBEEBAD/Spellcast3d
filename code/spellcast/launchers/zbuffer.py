"""A small z-buffer rasterizer in plain torch, for the launchers that draw a picture of a mesh: LATO.2's conditioning
view (lato2_render.py) and the front view of the artist's own model that Hi3D refines (own_model.py).

Plain torch instead of nvdiffrast: nvdiffrast's licence (NVIDIA Source Code License) allows non-commercial use only,
and torch runs on every GPU the venvs' torch supports (and on the CPU) without another compiled wheel. It has no
antialiasing of its own: draw at a multiple of the size and average down.

numpy / torch at call time only.
"""

from __future__ import annotations

import math
from typing import Any

# Candidate (triangle, pixel) pairs tested per pass: about 60 bytes each, so 8M keep a pass near 0.5 GB.
CANDIDATES_PER_PASS = 1 << 23


def rasterize(clip: Any, tris: Any, size: int, candidates: int = CANDIDATES_PER_PASS) -> tuple[Any, Any]:
    """A plain z-buffer: clip-space vertices (V, 4) and triangles (F, 3) -> for every pixel of a size x size image
    (rows top to bottom, pixel centres at half-integers) the nearest triangle covering it (-1: none) and its
    perspective-correct barycentric weights (size, size, 3). Both windings are drawn (no culling), like the
    renderers it stands in for. Work goes in passes of `candidates` (triangle, pixel) pairs."""
    import torch

    dev = clip.device
    w = clip[:, 3]
    ok_vert = w > 1e-6
    safe_w = torch.where(ok_vert, w, torch.ones_like(w))
    x = (clip[:, 0] / safe_w * 0.5 + 0.5) * size             # pixel units, 0 at the left edge
    y = (0.5 - clip[:, 1] / safe_w * 0.5) * size             # 0 at the top edge (image rows)
    z = clip[:, 2] / safe_w                                  # NDC depth: affine in screen space

    xs, ys = x[tris], y[tris]                                # (F, 3)
    area = (xs[:, 1] - xs[:, 0]) * (ys[:, 2] - ys[:, 0]) - (xs[:, 2] - xs[:, 0]) * (ys[:, 1] - ys[:, 0])
    # pixel centres (i + 0.5) inside each triangle's box
    x0 = torch.ceil(xs.min(1).values - 0.5).clamp(min=0).long()
    x1 = torch.floor(xs.max(1).values - 0.5).clamp(max=size - 1).long()
    y0 = torch.ceil(ys.min(1).values - 0.5).clamp(min=0).long()
    y1 = torch.floor(ys.max(1).values - 0.5).clamp(max=size - 1).long()
    live = ok_vert[tris].all(1) & (area.abs() > 1e-12) & (x1 >= x0) & (y1 >= y0)
    ids = live.nonzero(as_tuple=True)[0]
    width = (x1 - x0 + 1)[ids]
    counts = width * (y1 - y0 + 1)[ids]

    empty = torch.iinfo(torch.int64).max
    best = torch.full((size * size,), empty, dtype=torch.int64, device=dev)
    depth_scale = float(1 << 30)
    start = 0
    total = len(ids)
    ends = torch.cumsum(counts, 0)
    while start < total:
        # the triangles whose candidates fit into this pass (at least one)
        base = int(ends[start - 1]) if start else 0
        stop = int(torch.searchsorted(ends, base + candidates, right=True))
        stop = max(stop, start + 1)
        seg = slice(start, stop)
        tri = torch.repeat_interleave(torch.arange(start, stop, device=dev), counts[seg])
        local = torch.arange(base, base + len(tri), device=dev) - (ends[tri] - counts[tri])   # pixel in its box
        f = ids[tri]
        px = x0[f] + local % width[tri]
        py = y0[f] + torch.div(local, width[tri], rounding_mode="floor")
        b = _barycentric(xs[f], ys[f], area[f], px.float() + 0.5, py.float() + 0.5)
        inside = (b >= 0).all(1)
        depth = (b * z[tris[f]]).sum(1)
        inside &= (depth >= -1.0) & (depth <= 1.0)
        key = ((depth[inside] * 0.5 + 0.5) * depth_scale).long() * (1 << 32) + f[inside]
        best.scatter_reduce_(0, (py * size + px)[inside], key, reduce="amin")
        start = stop

    hit = best != empty
    tri_id = torch.full((size * size,), -1, dtype=torch.long, device=dev)
    tri_id[hit] = best[hit] & 0xFFFFFFFF
    bary = torch.zeros((size * size, 3), dtype=torch.float32, device=dev)
    if bool(hit.any()):
        pix = hit.nonzero(as_tuple=True)[0]
        f = tri_id[pix]
        b = _barycentric(xs[f], ys[f], area[f], (pix % size).float() + 0.5,
                         torch.div(pix, size, rounding_mode="floor").float() + 0.5).clamp(min=0)
        b = b / safe_w[tris[f]]                                  # perspective-correct weights
        bary[pix] = b / b.sum(1, keepdim=True).clamp(min=1e-12)
    return tri_id.reshape(size, size), bary.reshape(size, size, 3)


def _barycentric(xs: Any, ys: Any, area: Any, px: Any, py: Any) -> Any:
    """Screen-space barycentric weights of the points (px, py) in the triangles (xs, ys) of signed `area`
    (any winding: the weights are positive inside)."""
    import torch

    w0 = (xs[:, 1] - px) * (ys[:, 2] - py) - (xs[:, 2] - px) * (ys[:, 1] - py)
    w1 = (xs[:, 2] - px) * (ys[:, 0] - py) - (xs[:, 0] - px) * (ys[:, 2] - py)
    w2 = (xs[:, 0] - px) * (ys[:, 1] - py) - (xs[:, 1] - px) * (ys[:, 0] - py)
    return torch.stack([w0, w1, w2], dim=1) / area[:, None]


def look_at(eye: Any, center: Any, up: Any) -> Any:
    """World -> camera (OpenGL: the camera looks down -z)."""
    import numpy as np

    fwd = center - eye
    fwd = fwd / max(np.linalg.norm(fwd), 1e-12)
    right = np.cross(fwd, up)
    n = np.linalg.norm(right)
    if n < 1e-9:     # looking straight along `up`: any stable basis
        right = np.cross(fwd, np.roll(up, 1))
        n = np.linalg.norm(right)
    right = right / max(n, 1e-12)
    view = np.eye(4, dtype=np.float64)
    view[0, :3], view[1, :3], view[2, :3] = right, np.cross(right, fwd), -fwd
    view[:3, 3] = -view[:3, :3] @ eye
    return view


def perspective(fov_deg: float, aspect: float, near: float, far: float) -> Any:
    """OpenGL projection for a vertical field of view in degrees."""
    import numpy as np

    f = 1.0 / math.tan(math.radians(fov_deg) / 2.0)
    proj = np.zeros((4, 4), dtype=np.float64)
    proj[0, 0] = f / aspect
    proj[1, 1] = f
    proj[2, 2] = (far + near) / (near - far)
    proj[2, 3] = 2.0 * far * near / (near - far)
    proj[3, 2] = -1.0
    return proj
