"""Proje dosya yükleme/indirme: auth, uzantı allowlist, CRUD, izolasyon."""
import io

import pytest

import file_routes


def _project(client, headers, name="FP"):
    return client.post("/api/projects", json={"name": name}, headers=headers).json()["id"]


# ── _safe_filename birim ──────────────────────────────────────────────────────
def test_safe_filename_strips_path():
    assert file_routes._safe_filename("../../etc/passwd") == "passwd"
    assert file_routes._safe_filename("/abs/yol/x.png") == "x.png"
    assert file_routes._safe_filename("") == "file"


# ── upload auth ───────────────────────────────────────────────────────────────
def test_upload_requires_auth(client):
    r = client.post("/api/projects/x/files", files={"file": ("a.png", b"x", "image/png")})
    assert r.status_code == 401


# ── upload uzantı allowlist ───────────────────────────────────────────────────
def test_upload_rejects_executable_extension(client, admin_headers):
    pid = _project(client, admin_headers)
    r = client.post(f"/api/projects/{pid}/files",
                    files={"file": ("evil.html", b"<script>x</script>", "text/html")},
                    headers=admin_headers)
    assert r.status_code == 400


def test_upload_rejects_js(client, admin_headers):
    pid = _project(client, admin_headers)
    r = client.post(f"/api/projects/{pid}/files",
                    files={"file": ("x.js", b"alert(1)", "application/javascript")},
                    headers=admin_headers)
    assert r.status_code == 400


def test_upload_accepts_image(client, admin_headers):
    pid = _project(client, admin_headers)
    r = client.post(f"/api/projects/{pid}/files",
                    files={"file": ("frame.png", b"\x89PNG\r\n\x1a\n", "image/png")},
                    headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["file_type"] == "image"


def test_upload_accepts_video(client, admin_headers):
    pid = _project(client, admin_headers)
    r = client.post(f"/api/projects/{pid}/files",
                    files={"file": ("clip.mp4", b"\x00\x00\x00\x18ftyp", "video/mp4")},
                    headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["file_type"] == "video"


# ── upload/list/download/delete CRUD ──────────────────────────────────────────
def test_file_crud_roundtrip(client, admin_headers):
    pid = _project(client, admin_headers)
    up = client.post(f"/api/projects/{pid}/files",
                     files={"file": ("a.png", b"PNGDATA", "image/png")}, headers=admin_headers)
    fid = up.json()["id"]
    # list
    files = client.get(f"/api/projects/{pid}/files", headers=admin_headers).json()
    assert any(f["id"] == fid for f in files)
    # download
    dl = client.get(f"/api/projects/{pid}/files/{fid}/data", headers=admin_headers)
    assert dl.status_code == 200 and dl.content == b"PNGDATA"
    # delete → 204
    de = client.delete(f"/api/projects/{pid}/files/{fid}", headers=admin_headers)
    assert de.status_code == 204
    assert client.get(f"/api/projects/{pid}/files/{fid}/data", headers=admin_headers).status_code == 404


def test_upload_to_other_users_project_404(client, admin_headers, user_headers):
    admin_pid = _project(client, admin_headers)
    r = client.post(f"/api/projects/{admin_pid}/files",
                    files={"file": ("a.png", b"x", "image/png")}, headers=user_headers)
    assert r.status_code == 404   # başka kullanıcının projesi
