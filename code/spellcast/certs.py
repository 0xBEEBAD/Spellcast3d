"""Whose certificates Spellcast3D's HTTPS trusts: the system's, and the list of certificate authorities that ships
with Python's packages (certifi's: Mozilla's list). STDLIB ONLY (the installer downloads with it).

Why both. Python on Windows reads Windows' certificate stores as they stand, and Windows fills its root store on
demand: a root is fetched when one of Windows' OWN programs first needs it, while the intermediates it has met stay
cached. A site whose intermediate is cached and whose root was never fetched then fails in Python alone - "certificate
verify failed: unable to get issuer certificate" - though every browser opens it (seen with github.com). certifi's
list holds the roots themselves; the system's holds what an administrator or a scanning antivirus added. Together they
verify what either would.

- context(), urlopen(): the downloads this package makes itself (install/models.py, install/preflight.py).
- child_env(): the Python programs it starts (a tool's own installer, torch.hub inside a tool), through
  paths.clean_env.
- refused(), REFUSED_WORDS: an artist's words for a certificate that is refused all the same.
"""

from __future__ import annotations

import functools
import os
import ssl
import sys
import urllib.request
from pathlib import Path
from typing import Any

from . import paths

# What Python's ssl says in every certificate failure, whatever the cause.
REFUSED = "CERTIFICATE_VERIFY_FAILED"
REFUSED_WORDS = ("This computer refused the security certificate of a download site (the lines above name the site), "
                 "so nothing could be downloaded from it. The internet connection itself works. Mostly a program "
                 "that inspects secure connections is in the way - an antivirus's web or HTTPS scanning, a company "
                 "proxy, a VPN: pause it, or try another network. Then start Spellcast3D again; finished downloads "
                 "are kept.")


def refused(text: object) -> bool:
    """Does an error's text (or a line a program printed) tell of a refused certificate."""
    return REFUSED in str(text)


def bundle(python_home: Path) -> Path | None:
    """The list of certificate authorities in a Python environment (a venv, or the base Python): certifi's when the
    environment has it - the very file its requests / httpx use - else the copy inside its pip. None: neither."""
    packages = (python_home / "Lib" / "site-packages" if os.name == "nt" else
                python_home / "lib" / f"python{sys.version_info[0]}.{sys.version_info[1]}" / "site-packages")
    for found in (packages / "certifi" / "cacert.pem", packages / "pip" / "_vendor" / "certifi" / "cacert.pem"):
        if found.is_file():
            return found
    return None


def shipped() -> list[Path]:
    """The lists this copy of Spellcast3D has, for its own downloads: the hub venv's (its pin moves with every
    release), the running Python's (the installer runs on the base Python, before there is a hub venv) and the
    portable git's."""
    found = [bundle(paths.venv_dir(paths.HUB)), bundle(Path(sys.prefix)),
             paths.PORTABLE_GIT_DIR / "mingw64" / "etc" / "ssl" / "certs" / "ca-bundle.crt"]
    return list(dict.fromkeys(path for path in found if path is not None and path.is_file()))


@functools.cache
def context() -> ssl.SSLContext:
    """The system's certificates and shipped()'s (made once a process). A list that cannot be read is left out:
    the system's alone is what there was before."""
    made = ssl.create_default_context()
    for path in shipped():
        try:
            made.load_verify_locations(cafile=str(path))
        except (OSError, ssl.SSLError):
            pass
    return made


def urlopen(request: urllib.request.Request | str, timeout: float) -> Any:
    """urllib.request.urlopen with context()."""
    return urllib.request.urlopen(request, timeout=timeout, context=context())


def child_env(venv_id: str | None) -> dict[str, str]:
    """What makes a Python program started in a venv trust that venv's list too (SSL_CERT_FILE: Python on Windows
    adds the file to the Windows stores' certificates; the libraries that read the variable instead of certifi's
    file get the same file). Windows alone: elsewhere the variable would stand in for the system's own file."""
    if os.name != "nt" or venv_id is None:
        return {}
    found = bundle(paths.venv_dir(venv_id))
    return {"SSL_CERT_FILE": str(found)} if found is not None else {}
