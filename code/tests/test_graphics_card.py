"""A PC with several NVIDIA cards: which one the tools use (gpu.pick), how they are shown it (gpu.tools_env, through
paths.clean_env) and the config file's graphics_card line."""

from __future__ import annotations

import pytest

from spellcast import config, gpu, paths

LAPTOP = [gpu.GpuInfo(0, "NVIDIA GeForce RTX 2060", 7.5, 6144, 0, "621.24", "GPU-2060"),
          gpu.GpuInfo(1, "NVIDIA GeForce RTX 4080", 8.9, 16376, 656, "621.24", "GPU-4080")]
TWINS = [gpu.GpuInfo(0, "NVIDIA GeForce GTX 1070", 6.1, 8192, 0, "580.1", "GPU-a"),
         gpu.GpuInfo(1, "NVIDIA GeForce GTX 1070", 6.1, 8192, 0, "580.1", "GPU-b")]


@pytest.fixture
def cards(monkeypatch: pytest.MonkeyPatch):
    """Sets the PC's cards, the config file's wish and the artist's own CUDA_VISIBLE_DEVICES."""
    def give(gpus: list[gpu.GpuInfo], wanted: str = gpu.AUTO, own: str | None = None) -> None:
        monkeypatch.setattr(gpu, "query_gpus", lambda timeout=10.0: list(gpus))
        monkeypatch.setattr(config, "graphics_card", lambda: wanted)
        if own is None:
            monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False)
        else:
            monkeypatch.setenv("CUDA_VISIBLE_DEVICES", own)
        gpu.tools_env.cache_clear()
    yield give
    gpu.tools_env.cache_clear()


def test_the_card_with_the_most_video_memory_is_used_and_card_0_among_equals(cards) -> None:
    assert gpu.AUTO == config.GRAPHICS_CARD_AUTO
    cards(LAPTOP)
    assert gpu.primary_gpu() is not None and gpu.primary_gpu().name.endswith("4080")
    assert gpu.tools_env() == {"CUDA_VISIBLE_DEVICES": "GPU-4080"}, "by UUID: CUDA and nvidia-smi number cards differently"
    assert paths.clean_env()["CUDA_VISIBLE_DEVICES"] == "GPU-4080", "every tool and installer step is shown that card"
    cards(TWINS)
    assert gpu.primary_gpu().index == 0 and gpu.tools_env() == {"CUDA_VISIBLE_DEVICES": "GPU-a"}


def test_a_pc_with_one_card_or_none_is_left_as_it_was(cards) -> None:
    cards(LAPTOP[:1])
    assert gpu.primary_gpu().index == 0 and gpu.tools_env() == {}
    assert "CUDA_VISIBLE_DEVICES" not in paths.clean_env()
    cards([])
    assert gpu.primary_gpu() is None and gpu.tools_env() == {}


def test_the_config_file_numbers_another_card(cards) -> None:
    cards(LAPTOP, wanted="0")
    assert gpu.primary_gpu().name.endswith("2060") and gpu.tools_env() == {"CUDA_VISIBLE_DEVICES": "GPU-2060"}
    cards(LAPTOP, wanted="5")       # a card that is not there: as auto
    assert gpu.primary_gpu().name.endswith("4080")


def test_the_artists_own_cuda_visible_devices_stands(cards) -> None:
    cards(LAPTOP, own="0")
    assert gpu.primary_gpu().name.endswith("2060")
    assert gpu.tools_env() == {"CUDA_DEVICE_ORDER": "PCI_BUS_ID"}, "their number is read in nvidia-smi's order"
    assert paths.clean_env()["CUDA_VISIBLE_DEVICES"] == "0"
    cards(LAPTOP, own="GPU-2060")
    assert gpu.primary_gpu().name.endswith("2060")


def test_the_graphics_card_line_of_the_config_file() -> None:
    assert config.parse("backend = qwen\n").graphics_card == "auto"
    assert config.parse("backend = qwen\ngraphics_card = 1\n").graphics_card == "1"
    assert config.parse("backend = qwen\ngraphics_card = AUTO   ; the default\n").graphics_card == "auto"
    wrong = config.parse("backend = qwen\ngraphics_card = the fast one\n")
    assert wrong.graphics_card == "auto" and wrong.backend == "qwen" and "neither auto nor" in wrong.problems[0]
    twice = config.parse("backend = qwen\ngraphics_card = 0\ngraphics_card = 1\n")
    assert twice.graphics_card == "auto" and "more than one graphics_card line" in twice.problems[0]
    assert "graphics_card = auto" in paths.CONFIG_TEMPLATE.read_text(encoding="utf-8")
    assert config.parse(paths.CONFIG_TEMPLATE.read_text(encoding="utf-8")).problems == ()
