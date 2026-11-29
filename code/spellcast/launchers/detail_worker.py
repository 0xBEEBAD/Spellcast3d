"""The Omni-Texture stage's detail pass: a network makes a picture that went onto a model twice as large.

Runs in Pixal3D's venv (PyTorch, on the graphics card), started by the hub (adapters/omnitexture_detail.py) once
a job's props are painted and Qwen-Image has left the card. One request a line on stdin (JSON), one answer a line
on stdout ({"ok": true, ...} or {"error", "kind"}); its log goes to stderr.

    {"cmd": "load", "kind": "upscaled", "models": <paths.MODELS_DETAIL>}
        -> that kind's network on the card -> {"kind", "half": whether it computes in half precision}
    {"cmd": "enlarge", "picture": <.png>, "out": <.png>}
        -> the picture at twice its size, held to the one given (held) -> {"picture": out, "size": [w, h]}
    {"cmd": "quit"}

"upscaled" is 2xLexicaRRDBNet_Sharp (Philip Hofmann, CC BY 4.0): an ESRGAN network trained on generated pictures
without any damage to repair, so it sharpens edges and grain and leaves the rest alone. It invents nothing a
picture does not hint at.
"""

from __future__ import annotations

import json
import re
import sys
import time
import traceback
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image

UPSCALED, SCALE = "upscaled", 2
UPSCALER = "2xLexicaRRDBNet_Sharp.safetensors"
# A picture goes through the network in tiles (the card's memory stays under 1 GB whatever the picture's size), each
# with this much of its surroundings: two tiles then agree within a level where they meet.
TILE, AROUND = 512, 64


class RequestError(Exception):
    """The hub asked for something that cannot be done (the artist's words)."""


class _Dense(nn.Module):
    def __init__(self, width: int, grow: int) -> None:
        super().__init__()
        self.convs = nn.ModuleList(nn.Conv2d(width + i * grow, grow if i < 4 else width, 3, 1, 1) for i in range(5))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        seen = [x]
        for conv in self.convs[:4]:
            seen.append(F.leaky_relu(conv(torch.cat(seen, 1)), 0.2))
        return self.convs[4](torch.cat(seen, 1)) * 0.2 + x


class _Block(nn.Module):
    def __init__(self, width: int, grow: int) -> None:
        super().__init__()
        self.dense = nn.Sequential(*(_Dense(width, grow) for _ in range(3)))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.dense(x) * 0.2 + x


class Upscaler(nn.Module):
    """ESRGAN's RRDBNet for twice the size: the picture folded to half its side (pixel unshuffle), 23 blocks, two
    doublings."""

    def __init__(self, width: int = 64, blocks: int = 23, grow: int = 32) -> None:
        super().__init__()
        self.first = nn.Conv2d(3 * SCALE * SCALE, width, 3, 1, 1)
        self.body = nn.Sequential(*(_Block(width, grow) for _ in range(blocks)))
        self.after = nn.Conv2d(width, width, 3, 1, 1)
        self.up = nn.ModuleList(nn.Conv2d(width, width, 3, 1, 1) for _ in range(2))
        self.high = nn.Conv2d(width, width, 3, 1, 1)
        self.last = nn.Conv2d(width, 3, 3, 1, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.first(F.pixel_unshuffle(x, SCALE))
        x = x + self.after(self.body(x))
        for up in self.up:
            x = F.leaky_relu(up(F.interpolate(x, scale_factor=2, mode="nearest")), 0.2)
        return self.last(F.leaky_relu(self.high(x), 0.2))

    # The file's names (the first ESRGAN's) for the layers above.
    _OUTER = {"model.0": "first", "model.1.sub.23": "after", "model.3": "up.0", "model.6": "up.1", "model.8": "high",
              "model.10": "last"}
    _INNER = re.compile(r"model\.1\.sub\.(\d+)\.RDB(\d)\.conv(\d)\.0\.(weight|bias)")

    @classmethod
    def from_file(cls, path: Path) -> "Upscaler":
        from safetensors.torch import load_file

        named = {}
        for key, tensor in load_file(str(path)).items():
            inner = cls._INNER.fullmatch(key)
            if inner:
                block, dense, conv, kind = inner.groups()
                named[f"body.{block}.dense.{int(dense) - 1}.convs.{int(conv) - 1}.{kind}"] = tensor
            else:
                layer, _, kind = key.rpartition(".")
                named[f"{cls._OUTER[layer]}.{kind}"] = tensor
        net = cls()
        net.load_state_dict({key: tensor.float() for key, tensor in named.items()}, strict=True)
        return net.eval()


def half_precision() -> bool:
    """Whether the card computes right, and faster, in half precision: an RTX card (the GTX 16xx make NaNs of it,
    the GTX 10xx are slower in it)."""
    return torch.cuda.get_device_capability()[0] >= 7 and "GTX" not in torch.cuda.get_device_name().upper()


class Upscaled:
    """The "upscaled" kind."""

    def __init__(self, models: Path) -> None:
        self.half = half_precision()
        net = Upscaler.from_file(models / UPSCALER).to("cuda", memory_format=torch.channels_last)
        self.net = net.half() if self.half else net

    def enlarge(self, picture: torch.Tensor) -> torch.Tensor:
        """The picture (1 x 3 x h x w on the card, 0..1; both sides even) at twice its size, tile by tile."""
        h, w = picture.shape[2:]
        x = picture.half() if self.half else picture
        made = torch.empty((1, 3, h * SCALE, w * SCALE), dtype=x.dtype, device=x.device)
        for top in range(0, h, TILE):
            for left in range(0, w, TILE):
                bottom, right = min(h, top + TILE), min(w, left + TILE)
                t, l = max(0, top - AROUND), max(0, left - AROUND)
                part = self.net(x[:, :, t:min(h, bottom + AROUND), l:min(w, right + AROUND)]
                                .contiguous(memory_format=torch.channels_last))
                made[:, :, top * SCALE:bottom * SCALE, left * SCALE:right * SCALE] = \
                    part[:, :, (top - t) * SCALE:(bottom - t) * SCALE, (left - l) * SCALE:(right - l) * SCALE]
        return made.float()


KINDS = {UPSCALED: Upscaled}
HOLDS = 2       # the steps `held` takes: after two, the picture made small again is the one given within a level


def held(small: torch.Tensor, fine: torch.Tensor) -> torch.Tensor:
    """A network's picture `fine` held to the picture `small` it was made from (1 x 3 x h x w each, 0..1):
    whatever a picture of the smaller size can show - a colour, a brightness, where a shape lies - is the smaller
    one's again, and only what is finer than its pixels stays the network's. So a view projected from it meets the
    views beside it as the smaller one did. Back-projection: what `fine` made that small lacks of `small`,
    enlarged smoothly, is added."""
    for _ in range(HOLDS):
        lacks = small - F.interpolate(fine, scale_factor=1 / SCALE, mode="area")
        fine = fine + F.interpolate(lacks, scale_factor=SCALE, mode="bicubic", align_corners=False)
    return fine


@torch.inference_mode()
def enlarge(network: Any, picture: Path, out: Path) -> dict[str, Any]:
    with Image.open(picture) as opened:
        given = np.array(opened.convert("RGB"))
    h, w = given.shape[:2]
    if h % SCALE or w % SCALE:                       # (a sheet's sides are multiples of 32)
        given = np.pad(given, ((0, h % SCALE), (0, w % SCALE), (0, 0)), mode="edge")
    small = torch.from_numpy(given).to("cuda").permute(2, 0, 1)[None].float() / 255.0
    fine = held(small, network.enlarge(small))
    made = (fine[0, :, :h * SCALE, :w * SCALE].clamp_(0, 1) * 255.0).round_().to(torch.uint8)
    out.parent.mkdir(parents=True, exist_ok=True)
    # (the one wait for the card: the picture is needed now)
    Image.fromarray(made.permute(1, 2, 0).cpu().numpy()).save(out, compress_level=1)
    return {"picture": str(out), "size": [w * SCALE, h * SCALE]}


def _answer(stream, message: dict[str, Any]) -> None:
    stream.write(json.dumps(message) + "\n")
    stream.flush()


def main(stdin=sys.stdin, stdout=sys.stdout) -> int:
    network: Any = None
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        started = time.perf_counter()
        try:
            request = json.loads(line)
            cmd = request.get("cmd") if isinstance(request, dict) else None
            if cmd == "quit":
                break
            if cmd == "load":
                kind = str(request.get("kind"))
                if kind not in KINDS:
                    raise RequestError(f"unknown kind {kind!r}")
                network = None                       # (the one before leaves the card first)
                torch.cuda.empty_cache()
                network = KINDS[kind](Path(request["models"]))
                answer = {"kind": kind, "half": network.half}
            elif cmd == "enlarge":
                if network is None:
                    raise RequestError("'enlarge' before 'load'")
                answer = enlarge(network, Path(request["picture"]), Path(request["out"]))
            else:
                raise RequestError(f"unknown command {cmd!r}")
            _answer(stdout, {"ok": True, "seconds": round(time.perf_counter() - started, 2), **answer})
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            _answer(stdout, {"error": "The graphics card ran out of memory while the pictures were made larger. "
                                      "Close other programs that use it and try again.", "kind": "user"})
        except Exception as exc:  # a bug: the artist gets one line, the log the traceback
            traceback.print_exc(file=sys.stderr)
            _answer(stdout, {"error": f"The pictures could not be made larger ({type(exc).__name__}: {exc}). The "
                                      "details are in code/logs/hub.log.", "kind": "internal"})
    return 0


if __name__ == "__main__":
    sys.exit(main())
