"""The PC's RAM as a new process may count on it: one reader for the hub and for the tools' launchers, which import
it into their own Pythons (stdlib only).

Windows: GlobalMemoryStatusEx. Linux: /proc/meminfo - and inside a container, where that file is the host's, no more
than the container's own: its cgroup's limit (version 2's memory.max, version 1's memory.limit_in_bytes), and of that
what the cgroup does not hold besides its file cache, which the kernel gives back on demand (as Windows counts its
standby list as available) - but for the tmpfs files and shared memory counted in that cache, which it keeps.
"""

from __future__ import annotations

import ctypes
import os
from pathlib import Path

MEMINFO = Path("/proc/meminfo")
# A cgroup's limit, what it uses and its statistics: version 2's files, then version 1's.
CGROUPS = ((Path("/sys/fs/cgroup/memory.max"), Path("/sys/fs/cgroup/memory.current"),
            Path("/sys/fs/cgroup/memory.stat")),
           (Path("/sys/fs/cgroup/memory/memory.limit_in_bytes"), Path("/sys/fs/cgroup/memory/memory.usage_in_bytes"),
            Path("/sys/fs/cgroup/memory/memory.stat")))


class _MemoryStatus(ctypes.Structure):
    """Windows' MEMORYSTATUSEX."""
    _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


def total_and_free() -> tuple[int, int] | None:
    """(The RAM in all, the RAM free for new processes), in bytes; None when the system does not say."""
    try:
        return _windows() if os.name == "nt" else linux()
    except (OSError, ValueError, AttributeError):
        return None


def _windows() -> tuple[int, int] | None:
    status = _MemoryStatus()
    status.dwLength = ctypes.sizeof(_MemoryStatus)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return int(status.ullTotalPhys), int(status.ullAvailPhys)


def linux() -> tuple[int, int]:
    """MemTotal and MemAvailable of MEMINFO, each no more than the container's cgroup leaves (the module's words)."""
    info = {key: int(value.split()[0]) * 1024 for key, value in
            (line.split(":", 1) for line in MEMINFO.read_text().splitlines() if ":" in line)}
    total, free = info.get("MemTotal", 0), info.get("MemAvailable", info.get("MemFree", 0))
    for limit_file, usage_file, stat_file in CGROUPS:
        try:
            limit = limit_file.read_text().strip()
        except OSError:
            continue
        if limit.isdigit() and int(limit) < total:
            total = int(limit)
            try:
                used = int(usage_file.read_text().strip())
                stat = dict(line.split() for line in stat_file.read_text().splitlines() if len(line.split()) == 2)
                free = min(free, max(0, total - (used - _given_back(stat))))
            except (OSError, ValueError):
                free = min(free, total)
        break
    return total, free


def _given_back(stat: dict[str, str]) -> int:
    """What the kernel gives back of a cgroup's use on demand: its file cache without the tmpfs files and shared
    memory counted in it (version 2's names, else version 1's)."""
    cache, shared = ("file", "shmem") if "file" in stat else ("total_cache", "total_shmem")
    return max(0, int(stat.get(cache, 0)) - int(stat.get(shared, 0)))


def free_mb() -> int | None:
    """The RAM free for new processes, in MB; None when the system does not say."""
    both = total_and_free()
    return None if both is None else both[1] // 2 ** 20


def total_mb() -> int | None:
    """The PC's RAM as Windows counts it (ullTotalPhys): what is installed less what the hardware keeps for itself,
    so a little under the 16 / 24 / 32 GB on the box. None when the system does not say."""
    both = total_and_free()
    return None if both is None else both[0] // 2 ** 20
