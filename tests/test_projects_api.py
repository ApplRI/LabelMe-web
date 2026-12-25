"""DB proje CRUD + kullanıcılar-arası izolasyon (IDOR koruması)."""
import pytest


def _create(client, headers, name="P1"):
    r = client.post("/api/projects", json={"name": name}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["id"]


# ── Auth ──────────────────────────────────────────────────────────────────────
def test_projects_require_auth(client):
    assert client.get("/api/projects").status_code == 401
    assert client.post("/api/projects", json={"name": "x"}).status_code == 401


# ── CRUD ──────────────────────────────────────────────────────────────────────
def test_create_and_list(client, admin_headers):
    pid = _create(client, admin_headers, "Proje A")
    r = client.get("/api/projects", headers=admin_headers)
    assert r.status_code == 200
    ids = [p["id"] for p in r.json()]
    assert pid in ids


def test_get_single(client, admin_headers):
    pid = _create(client, admin_headers)
    r = client.get(f"/api/projects/{pid}", headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["id"] == pid


def test_update(client, admin_headers):
    pid = _create(client, admin_headers, "eski")
    r = client.put(f"/api/projects/{pid}", json={"name": "yeni"}, headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["name"] == "yeni"


def test_delete_returns_204(client, admin_headers):
    pid = _create(client, admin_headers)
    r = client.delete(f"/api/projects/{pid}", headers=admin_headers)
    assert r.status_code == 204
    assert r.content == b""   # 204 gövdesiz
    assert client.get(f"/api/projects/{pid}", headers=admin_headers).status_code == 404


def test_get_nonexistent_404(client, admin_headers):
    assert client.get("/api/projects/yok-boyle-id", headers=admin_headers).status_code == 404


# ── Kullanıcılar-arası izolasyon (IDOR) ───────────────────────────────────────
def test_user_cannot_see_other_users_projects(client, admin_headers, user_headers):
    admin_pid = _create(client, admin_headers, "admin-projesi")
    # demo listesinde admin'in projesi GÖRÜNMEMELİ
    mine = client.get("/api/projects", headers=user_headers).json()
    assert all(p["id"] != admin_pid for p in mine)


def test_user_cannot_get_other_users_project(client, admin_headers, user_headers):
    admin_pid = _create(client, admin_headers, "gizli")
    assert client.get(f"/api/projects/{admin_pid}", headers=user_headers).status_code == 404


def test_user_cannot_update_other_users_project(client, admin_headers, user_headers):
    admin_pid = _create(client, admin_headers)
    r = client.put(f"/api/projects/{admin_pid}", json={"name": "hack"}, headers=user_headers)
    assert r.status_code == 404


def test_user_cannot_delete_other_users_project(client, admin_headers, user_headers):
    admin_pid = _create(client, admin_headers)
    assert client.delete(f"/api/projects/{admin_pid}", headers=user_headers).status_code == 404
