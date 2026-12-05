"""spellcast/ram.py: the PC's RAM as the hub and every launcher count it - on Linux no more than a container's own."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from spellcast import ram
from spellcast.adapters import omnitexture

GIB = 2 ** 30
HOST = "MemTotal:       67108864 kB\nMemFree:         1048576 kB\nMemAvailable:   41943040 kB\nCached: 9 kB\n"


def machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, version: int | None = None, limit: str = "",
            used: int | None = None, cache: int = 0, shared: int = 0) -> None:
    """A Linux machine of 64 GiB with 40 GiB available - and, with `version`, inside a container whose cgroup of
    that version says `limit`, uses `used` bytes (None: unreadable) and holds `cache` bytes of them as file cache,
    `shared` of those as tmpfs files and shared memory."""
    tmp_path.mkdir(exist_ok=True)
    meminfo = tmp_path / "meminfo"
    meminfo.write_text(HOST)
    monkeypatch.setattr(ram, "MEMINFO", meminfo)
    groups = tuple((tmp_path / f"v{v}" / "limit", tmp_path / f"v{v}" / "usage", tmp_path / f"v{v}" / "stat")
                   for v in (2, 1))
    monkeypatch.setattr(ram, "CGROUPS", groups)
    if version is None:
        return
    limit_file, usage_file, stat_file = groups[0 if version == 2 else 1]
    limit_file.parent.mkdir()
    limit_file.write_text(limit + "\n")
    if used is not None:
        usage_file.write_text(f"{used}\n")
        names = ("file", "shmem") if version == 2 else ("total_cache", "total_shmem")
        stat_file.write_text(f"anon 5\n{names[0]} {cache}\n{names[1]} {shared}\nslab 7\n")


def test_a_pc_has_what_its_meminfo_says(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    machine(tmp_path, monkeypatch)
    assert ram.linux() == (64 * GIB, 40 * GIB)


@pytest.mark.parametrize("version", [2, 1])
def test_a_container_has_no_more_than_its_cgroup_leaves(tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                        version: int) -> None:
    """The host's /proc/meminfo shows through a container, so a tool that went by it took RAM the container did not
    have. Its limit is the total; free is the limit less what the cgroup holds besides its file cache, which the
    kernel gives back on demand."""
    machine(tmp_path, monkeypatch, version, limit=str(16 * GIB), used=10 * GIB, cache=3 * GIB)
    assert ram.linux() == (16 * GIB, 9 * GIB)


@pytest.mark.parametrize("version", [2, 1])
def test_shared_memory_in_the_file_cache_is_not_free(tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                     version: int) -> None:
    """A cgroup counts tmpfs files and shared memory with its file cache, and the kernel does not give those back."""
    machine(tmp_path, monkeypatch, version, limit=str(16 * GIB), used=10 * GIB, cache=3 * GIB, shared=2 * GIB)
    assert ram.linux() == (16 * GIB, 7 * GIB)


def test_a_cgroup_without_a_limit_of_its_own_changes_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    machine(tmp_path, monkeypatch, 2, limit="max", used=10 * GIB)
    assert ram.linux() == (64 * GIB, 40 * GIB)
    machine(tmp_path / "one", monkeypatch, 1, limit="9223372036854771712", used=10 * GIB)       # version 1's "none"
    assert ram.linux() == (64 * GIB, 40 * GIB)


def test_a_limit_whose_use_cannot_be_read_still_bounds_what_is_free(tmp_path: Path,
                                                                    monkeypatch: pytest.MonkeyPatch) -> None:
    machine(tmp_path, monkeypatch, 2, limit=str(16 * GIB))
    assert ram.linux() == (16 * GIB, 16 * GIB)


def test_the_host_never_looks_freer_than_it_is(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    machine(tmp_path, monkeypatch, 2, limit=str(48 * GIB), used=2 * GIB)
    assert ram.linux() == (48 * GIB, 40 * GIB)


def test_megabytes_and_an_unreadable_machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    machine(tmp_path, monkeypatch, 2, limit=str(16 * GIB), used=10 * GIB, cache=3 * GIB)
    monkeypatch.setattr(ram, "os", SimpleNamespace(name="posix"))      # (the module's own view of the system)
    assert (ram.total_mb(), ram.free_mb()) == (16 * 1024, 9 * 1024)
    monkeypatch.setattr(ram, "MEMINFO", tmp_path / "missing")
    assert ram.total_and_free() is None and ram.free_mb() is None and ram.total_mb() is None


def test_omni_texture_reads_the_same_ram() -> None:
    assert omnitexture.free_ram_mb is ram.free_mb
