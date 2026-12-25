"""Sandbox dosya uç noktaları: auth + path-traversal sınırı (LABELME_PROJECTS_ROOT)."""
import json

import pytest


# ── Auth zorunlu ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("method,path", [
    ("get", "/projects/browse"),
    ("get", "/projects/list?base_dir=."),
    ("get", "/projects/image?path=x.png"),
])
def test_sandbox_get_requires_auth(client, method, path):
    assert getattr(client, method)(path).status_code == 401


def test_open_requires_auth(client):
    assert client.post("/projects/open", json={"project_dir": "x"}).status_code == 401


def test_save_requires_auth(client):
    assert client.post("/projects/save", json={"project_dir": "x", "project": {}}).status_code == 401


# ── browse / list / open / image happy-path ───────────────────────────────────
def test_browse_root(client, admin_headers, sample_data):
    # v12.5: gezgin VERİ kökünü (LABELME_DATA_ROOT) listeler; projeler /projects/list ile
    r = client.get("/projects/browse", headers=admin_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["parent"] is None   # kökün üstüne çıkış yok
    assert any(d["name"] == "deney1" for d in body["dirs"])


def test_open_project_reads_meta_and_images(client, admin_headers, sample_project):
    r = client.post("/projects/open", json={"project_dir": str(sample_project)}, headers=admin_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["meta"]["name"] == "A"
    assert body["image_count"] == 2
    assert body["meta_error"] is None


def test_open_corrupt_project_json_sets_meta_error(client, admin_headers, tmp_paths):
    pdir = tmp_paths["projects_root"] / "bozuk"
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "project.json").write_text("{ bozuk json :::", encoding="utf-8")
    r = client.post("/projects/open", json={"project_dir": str(pdir)}, headers=admin_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["meta"] == {}
    assert body["meta_error"] is not None   # SESSİZCE yutulmuyor


def test_serve_image_ok(client, admin_headers, sample_project):
    img = sample_project / "img1.png"
    r = client.get(f"/projects/image?path={img}", headers=admin_headers)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/")


def test_save_then_open_roundtrip(client, admin_headers, tmp_paths):
    pdir = tmp_paths["projects_root"] / "kayit"
    data = {"name": "Kayit", "labels": ["a", "b"]}
    r = client.post("/projects/save", json={"project_dir": str(pdir), "project": data}, headers=admin_headers)
    assert r.status_code == 200
    r2 = client.post("/projects/open", json={"project_dir": str(pdir)}, headers=admin_headers)
    assert r2.json()["meta"] == data


# ── PATH TRAVERSAL — sandbox dışı 403 ─────────────────────────────────────────
def test_browse_outside_root_403(client, admin_headers):
    assert client.get("/projects/browse?path=/etc", headers=admin_headers).status_code == 403


def test_image_outside_root_403(client, admin_headers):
    assert client.get("/projects/image?path=/etc/hosts", headers=admin_headers).status_code == 403


def test_open_traversal_dotdot_403(client, admin_headers, tmp_paths):
    escape = str(tmp_paths["projects_root"] / ".." / ".." / "etc")
    assert client.post("/projects/open", json={"project_dir": escape}, headers=admin_headers).status_code == 403


def test_save_outside_root_403(client, admin_headers):
    r = client.post("/projects/save", json={"project_dir": "/tmp/evil_escape", "project": {"x": 1}},
                    headers=admin_headers)
    assert r.status_code == 403


# ── image query-param token (img src başlık gönderemez) ───────────────────────
def test_image_accepts_access_token_query(client, admin_token, sample_project):
    img = sample_project / "img1.png"
    # Başlık YOK, token query'de → auth geçer
    r = client.get(f"/projects/image?path={img}&access_token={admin_token}")
    assert r.status_code == 200


def test_image_bad_query_token_401(client, sample_project):
    img = sample_project / "img1.png"
    r = client.get(f"/projects/image?path={img}&access_token=sahte.token.degeri")
    assert r.status_code == 401
