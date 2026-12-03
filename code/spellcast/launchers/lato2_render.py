"""The picture LATO.2 is conditioned on, drawn with plain torch instead of Open3D, for lato2_server.py.

LATO.2 looks at one white-model view of the input (y up, camera at azimuth 45 / elevation 30, black background,
cropped to the object with 1.2 padding, 518 x 518) and encodes it with DINOv2 (dataset/voxel_dataset.py
_render_image). Upstream draws it with Open3D's OffscreenRenderer, which cannot work on Windows: Open3D's Python
binding always asks for EGL headless rendering, compiled for Linux only ("EGL Headless is not supported on this
platform", Open3D 0.17-0.19 alike).

The user's earlier Windows port (Pixal3D-stableprojectorz branch llm-experiments-sept2026, lato2_render_patch.py)
drew it with nvdiffrast. Here the launchers' own z-buffer (zbuffer.py) does the same job, so that LATO.2 - MIT, like
its weights - is not made non-commercial in practice by nvdiffrast's licence. The picture is drawn at twice the size
and averaged down, and it is then resized to 518 px by the crop anyway.

The framing is upstream's own: the camera placement (_orbit_eye) and the crop to the object
(_crop_resize_to_object) are LATO.2's functions (dataset/mesh_render.py), so only the shading differs: a Lambertian
sun from Open3D's sun direction plus an ambient term, approximating Filament's sun + image-based light on the grey
(0.78, 0.78, 0.82) material (the branch's constants).

Needs LATO.2's repo on sys.path; numpy / torch at call time only.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from zbuffer import look_at, perspective, rasterize    # launchers/ (this script's folder)

# Linear-space shading, tuned on the branch to approximate Open3D's sun_intensity=90000 / ambient_intensity=32000.
AMBIENT = 0.35
GAMMA = 2.2
# LATO.2's conditioning view (dataset/voxel_dataset.py _render_image, scripts/e2e_inference.py defaults).
IMG_RES = 518
AZIMUTH = 45.0
ELEVATION = 30.0
MESH_COLOR = (0.78, 0.78, 0.82)
BG_COLOR = (0.0, 0.0, 0.0)
CROP_PADDING = 1.2
CAMERA_DISTANCE = 1.8        # WhiteModelRenderer's defaults
FOV = 50.0                   # vertical, degrees
SUPERSAMPLE = 2              # drawn at 2x and averaged down: smooth silhouettes


def render_condition(vertices: Any, faces: Any, device: Any = "cuda", img_res: int = IMG_RES,
                     azimuth: float = AZIMUTH, elevation: float = ELEVATION) -> Any:
    """The (img_res, img_res, 3) uint8 view LATO.2 conditions on, of the mesh (vertices in its [-0.5, 0.5] frame,
    y up): what WhiteModelRenderer(img_res, mesh_color=MESH_COLOR, bg_color=BG_COLOR, up_axis="y",
    add_ground=False, crop_to_object=True, crop_padding=1.2).render(..., azimuths=[45], elevations=[30]) gives."""
    import numpy as np
    from dataset.mesh_render import WhiteModelRenderer, _orbit_eye   # LATO.2 (MIT)

    vertices = np.asarray(vertices, dtype=np.float64)
    center = (vertices.min(axis=0) + vertices.max(axis=0)) / 2.0
    eye, up = _orbit_eye(center, CAMERA_DISTANCE, azimuth, elevation, "y")
    rgb, mask = shade(vertices, np.asarray(faces), eye, center, up, img_res, device)
    crop = SimpleNamespace(img_res=img_res, crop_padding=CROP_PADDING)   # all _crop_resize_to_object reads
    return np.ascontiguousarray(WhiteModelRenderer._crop_resize_to_object(crop, rgb, mask))


def shade(vertices: Any, faces: Any, eye: Any, center: Any, up: Any, img_res: int, device: Any = "cuda",
          mesh_color: tuple[float, float, float] = MESH_COLOR,
          bg_color: tuple[float, float, float] = BG_COLOR) -> tuple[Any, Any]:
    """(rgb uint8 (img_res, img_res, 3), object mask bool (img_res, img_res)), rows top to bottom."""
    import numpy as np
    import torch

    dev = torch.device(device)
    verts = torch.as_tensor(np.ascontiguousarray(vertices), dtype=torch.float32, device=dev)
    tris = torch.as_tensor(np.ascontiguousarray(faces), dtype=torch.long, device=dev).reshape(-1, 3)

    # smooth vertex normals (area weighted), like Open3D's compute_vertex_normals()
    v0, v1, v2 = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    face_n = torch.linalg.cross(v1 - v0, v2 - v0)
    normals = torch.zeros_like(verts)
    for i in range(3):
        normals.index_add_(0, tris[:, i], face_n)
    normals = torch.nn.functional.normalize(normals, dim=1)

    mvp = perspective(FOV, 1.0, 0.05, 100.0) @ look_at(np.asarray(eye), np.asarray(center), np.asarray(up))
    clip = torch.cat([verts, torch.ones_like(verts[:, :1])], dim=1) @ torch.as_tensor(mvp, dtype=torch.float32,
                                                                                      device=dev).T
    size = img_res * SUPERSAMPLE
    tri_id, bary = rasterize(clip, tris, size)
    covered = tri_id >= 0

    # Open3D's sun for up = y shines along (0.35, -1, 0.35); light arrives from the opposite direction
    sun = np.array([0.35, -1.0, 0.35])
    light = torch.as_tensor(-sun / np.linalg.norm(sun), dtype=torch.float32, device=dev)
    color = torch.as_tensor(bg_color, dtype=torch.float32, device=dev).repeat(size, size, 1)
    if bool(covered.any()):
        corners = tris[tri_id[covered]]                                       # (P, 3)
        n = (normals[corners] * bary[covered][..., None]).sum(1)
        n = torch.nn.functional.normalize(n, dim=-1)
        ndl = torch.clamp((n * light).sum(-1, keepdim=True), 0.0, 1.0)
        color[covered] = torch.as_tensor(mesh_color, dtype=torch.float32, device=dev) * (AMBIENT + (1 - AMBIENT) * ndl)
    # average SUPERSAMPLE x SUPERSAMPLE blocks in linear space, then gamma
    color = torch.nn.functional.avg_pool2d(color.permute(2, 0, 1)[None], SUPERSAMPLE)[0].permute(1, 2, 0)
    coverage = torch.nn.functional.avg_pool2d(covered.float()[None, None], SUPERSAMPLE)[0, 0]
    srgb = torch.clamp(color, 0.0, 1.0) ** (1.0 / GAMMA)
    rgb = (srgb * 255.0).round().clamp(0, 255).to(torch.uint8).cpu().numpy()
    return rgb, (coverage > 0).cpu().numpy()
