"""Whose certificates Spellcast3D's HTTPS trusts (spellcast/certs.py): the system's plus the list that ships with
Python's packages - for its own downloads, and for the Python programs it starts on Windows - and what the artist is
told when a certificate is refused all the same. No test here uses the network."""

from __future__ import annotations

import os
import ssl
import sys
import urllib.error
from pathlib import Path

import pytest

from spellcast import certs, paths
from spellcast.install import components, preflight
from spellcast.install.runner import Ctx, InstallError, Output

REFUSAL = ("[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: unable to get issuer certificate "
           "(_ssl.c:1006)")


def _site_packages(home: Path) -> Path:
    if os.name == "nt":
        return home / "Lib" / "site-packages"
    return home / "lib" / f"python{sys.version_info[0]}.{sys.version_info[1]}" / "site-packages"


def _list(home: Path, package: str) -> Path:
    path = _site_packages(home) / package / "cacert.pem"
    path.parent.mkdir(parents=True)
    path.write_text("# a list\n", encoding="utf-8")
    return path


def test_an_environments_list_is_certifis_else_its_pips(tmp_path: Path) -> None:
    assert certs.bundle(tmp_path / "none") is None
    pips = _list(tmp_path / "venv", "pip/_vendor/certifi")
    assert certs.bundle(tmp_path / "venv") == pips
    own = _list(tmp_path / "venv", "certifi")
    assert certs.bundle(tmp_path / "venv") == own, "the file the venv's requests and httpx read"


def test_the_own_downloads_trust_the_system_and_every_shipped_list(monkeypatch: pytest.MonkeyPatch) -> None:
    shipped = certs.shipped()
    assert shipped and all(path.is_file() for path in shipped), "the hub's venv has certifi (requirements-hub.txt)"
    assert len(shipped) == len(set(shipped))
    certs.context.cache_clear()
    made = certs.context()
    assert made.verify_mode == ssl.CERT_REQUIRED and made.check_hostname
    assert len(made.get_ca_certs()) > 100 and len(made.get_ca_certs()) >= len(ssl.create_default_context().get_ca_certs())
    assert certs.context() is made, "made once a process"
    # a list that cannot be read costs nothing: the system's certificates are what there was before
    monkeypatch.setattr(certs, "shipped", lambda: [Path("no/such/list.pem"), Path(__file__)])
    certs.context.cache_clear()
    assert certs.context().verify_mode == ssl.CERT_REQUIRED
    certs.context.cache_clear()


def test_the_installers_downloads_go_through_that_context(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[object] = []

    def opened(request: object, timeout: float, context: object = None) -> object:
        asked.append(context)
        raise urllib.error.URLError(REFUSAL)

    monkeypatch.setattr(certs.urllib.request, "urlopen", opened)
    assert certs.refused(preflight._reachable("https://github.com/"))
    assert asked == [certs.context()]
    for module in ("install/models.py", "install/preflight.py"):
        source = (paths.PACKAGE / module).read_text(encoding="utf-8")
        assert "urllib.request.urlopen(" not in source, f"{module} opens a URL without certs.urlopen"


def test_a_python_program_started_on_windows_trusts_its_venvs_list_too(tmp_path: Path,
                                                                     monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(paths, "VENVS", tmp_path)
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    assert certs.child_env(None) == {} and certs.child_env("tool") == {}, "no venv, or a venv without a list"
    own = _list(tmp_path / "tool", "certifi")
    if os.name != "nt":
        # elsewhere the variable would stand in for the system's own file of certificates
        assert certs.child_env("tool") == {} and "SSL_CERT_FILE" not in paths.clean_env("tool")
        return
    assert certs.child_env("tool") == {"SSL_CERT_FILE": str(own)}
    assert paths.clean_env("tool")["SSL_CERT_FILE"] == str(own)
    assert "SSL_CERT_FILE" not in paths.clean_env(None)
    monkeypatch.setenv("SSL_CERT_FILE", r"C:\company\roots.pem")
    assert paths.clean_env("tool")["SSL_CERT_FILE"] == r"C:\company\roots.pem", "the artist's own stands"


def test_a_refused_certificate_is_not_called_a_connection_problem(monkeypatch: pytest.MonkeyPatch) -> None:
    assert certs.refused(REFUSAL) and certs.refused(urllib.error.URLError(REFUSAL)) and not certs.refused("timed out")
    assert preflight._advice(REFUSAL) == certs.REFUSED_WORDS
    assert preflight._advice("timed out") == "Check your connection, VPN or firewall and start again."
    monkeypatch.setattr(preflight, "_reachable", lambda url: REFUSAL if "pypi" in url else None)
    report = preflight.Report()
    preflight._check_internet(report, [])
    assert len(report.fatal) == 1 and "unable to get issuer certificate" in report.fatal[0]
    assert "antivirus" in report.fatal[0] and "Check your connection" not in report.fatal[0]


def _ctx(tmp_path: Path) -> tuple[Ctx, list[str]]:
    said: list[str] = []
    out = Output(transient=False)
    out.line = said.append          # type: ignore[method-assign]
    out.log_only = lambda text: None    # type: ignore[method-assign]
    return Ctx(out=out, dry_run=False, base_python=Path(sys.executable)), said


def test_a_command_that_fails_after_a_refused_certificate_says_so(tmp_path: Path) -> None:
    """Not "a download was interrupted, start again": starting again changes nothing about a certificate."""
    ctx, _said = _ctx(tmp_path)
    program = (f"print('Download failed: <urlopen error {REFUSAL}>')\n"
               "print('\\n'.join('Trying the next mirror...' for _ in range(80)))\n"      # far above the last lines
               "raise SystemExit(1)")
    with pytest.raises(InstallError) as failed:
        ctx.run([sys.executable, "-c", program], cwd=tmp_path, env=dict(os.environ), fail="generic words")
    assert failed.value.reason == certs.REFUSED_WORDS
    with pytest.raises(InstallError) as failed:
        ctx.run([sys.executable, "-c", "raise SystemExit(1)"], cwd=tmp_path, env=dict(os.environ), fail="generic words")
    assert failed.value.reason == "generic words", "the mark of one command does not stay for the next"
    ctx.run([sys.executable, "-c", f"print({REFUSAL!r})"], cwd=tmp_path, env=dict(os.environ), fail="generic words")


def test_pixal3d_names_the_servers_its_installer_downloads_from(monkeypatch: pytest.MonkeyPatch,
                                                              tmp_path: Path) -> None:
    pixal3d = next(c for c in components.COMPONENTS if c.id == paths.PIXAL3D)
    there = tmp_path / "python.exe"
    there.write_text("", encoding="utf-8")
    monkeypatch.setattr(paths, "venv_python", lambda venv_id: there)
    monkeypatch.setattr(type(pixal3d), "missing_files", lambda self: [])
    assert pixal3d.download_hosts() == set(), "installed and whole: nothing to reach"
    monkeypatch.setattr(type(pixal3d), "missing_files", lambda self: ["MoGe-2"])
    assert pixal3d.download_hosts() == {"huggingface.co"}
    monkeypatch.setattr(type(pixal3d), "missing_files", lambda self: ["DINOv3", "Pixal3D"])
    assert pixal3d.download_hosts() == {"github.com", "huggingface.co"}
    monkeypatch.setattr(type(pixal3d), "missing_files", lambda self: [])
    monkeypatch.setattr(paths, "venv_python", lambda venv_id: tmp_path / "no-venv" / "python.exe")
    assert pixal3d.download_hosts() == {"github.com"}, "a new venv: the big wheels that are not kept in git"
    assert pixal3d.download_hosts() <= set(components.PROBE_URLS)
