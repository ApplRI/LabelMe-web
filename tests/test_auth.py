"""Auth katmanı: login, JWT doğrulama, rol gate, rate-limit, hash yükseltme."""
import hashlib
import time

import pytest
from jose import jwt

import auth
import db


# ── Login ─────────────────────────────────────────────────────────────────────
def test_login_success_returns_token_and_role(client):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "dev-admin-pass"})
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer"
    assert body["role"] == "admin"
    assert body["username"] == "admin"
    assert len(body["access_token"]) > 20


def test_login_wrong_password_401(client):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "nope"})
    assert r.status_code == 401


def test_login_unknown_user_401(client):
    r = client.post("/api/auth/login", json={"username": "ghost", "password": "x"})
    assert r.status_code == 401


def test_default_user_can_login(client):
    r = client.post("/api/auth/login", json={"username": "demo", "password": "dev-user-pass"})
    assert r.status_code == 200
    assert r.json()["role"] == "user"


# ── JWT içeriği ───────────────────────────────────────────────────────────────
def test_jwt_has_exp_iat_and_user_id(client, admin_token):
    payload = jwt.decode(admin_token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
    assert "exp" in payload and "iat" in payload
    assert payload["user_id"]
    assert payload["role"] == "admin"


def test_tampered_token_rejected(client, admin_token):
    bad = admin_token[:-3] + ("aaa" if not admin_token.endswith("aaa") else "bbb")
    r = client.get("/models", headers={"Authorization": f"Bearer {bad}"})
    assert r.status_code == 401


def test_token_signed_with_wrong_secret_rejected(client):
    forged = jwt.encode({"user_id": "x", "role": "admin"}, "WRONG_SECRET", algorithm=auth.ALGORITHM)
    r = client.get("/models", headers={"Authorization": f"Bearer {forged}"})
    assert r.status_code == 401


def test_deleted_user_token_rejected(client, admin_token):
    # admin token geçerli ama kullanıcı DB'den silinirse 401 olmalı
    s = db.SessionLocal()
    try:
        s.query(db.User).filter(db.User.username == "admin").delete()
        s.commit()
    finally:
        s.close()
    r = client.get("/models", headers={"Authorization": f"Bearer {admin_token}"})
    assert r.status_code == 401


def test_no_token_401(client):
    assert client.get("/models").status_code == 401


# ── register kapalı ───────────────────────────────────────────────────────────
def test_public_register_forbidden(client):
    r = client.post("/api/auth/register", json={"username": "x", "password": "y"})
    assert r.status_code == 403


# ── Admin create-user ─────────────────────────────────────────────────────────
def test_create_user_requires_admin(client, user_headers):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "yeni", "password": "secret6", "role": "user"},
                    headers=user_headers)
    assert r.status_code == 403   # normal kullanıcı admin değil


def test_create_user_requires_auth(client):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "yeni", "password": "secret6"})
    assert r.status_code == 401


def test_admin_creates_user_then_can_login(client, admin_headers):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "arac", "password": "guclu6", "role": "user"},
                    headers=admin_headers)
    assert r.status_code == 200, r.text
    assert client.post("/api/auth/login",
                       json={"username": "arac", "password": "guclu6"}).status_code == 200


def test_create_user_short_password_rejected(client, admin_headers):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "kisa", "password": "abc"},
                    headers=admin_headers)
    assert r.status_code == 400
    assert "6" in r.json()["detail"]


def test_create_user_short_username_rejected(client, admin_headers):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "ab", "password": "guclu6"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_create_user_invalid_role_rejected(client, admin_headers):
    r = client.post("/api/auth/admin/create-user",
                    json={"username": "rolsuz", "password": "guclu6", "role": "superadmin"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_create_duplicate_username_rejected(client, admin_headers):
    payload = {"username": "ikiz", "password": "guclu6", "role": "user"}
    assert client.post("/api/auth/admin/create-user", json=payload, headers=admin_headers).status_code == 200
    assert client.post("/api/auth/admin/create-user", json=payload, headers=admin_headers).status_code == 400


# ── Rate-limit (brute force) ──────────────────────────────────────────────────
def test_login_rate_limit_returns_429(client, monkeypatch):
    monkeypatch.setattr(auth, "_LOGIN_MAX_FAILS", 3)
    auth._login_fails.clear()
    for _ in range(3):
        assert client.post("/api/auth/login", json={"username": "admin", "password": "x"}).status_code == 401
    # eşik aşıldı → 429
    assert client.post("/api/auth/login", json={"username": "admin", "password": "x"}).status_code == 429


def test_rate_limit_does_not_block_other_user(client, monkeypatch):
    monkeypatch.setattr(auth, "_LOGIN_MAX_FAILS", 2)
    auth._login_fails.clear()
    for _ in range(2):
        client.post("/api/auth/login", json={"username": "admin", "password": "x"})
    # farklı kullanıcı anahtarı → engellenmez
    assert client.post("/api/auth/login",
                       json={"username": "demo", "password": "dev-user-pass"}).status_code == 200


# ── Legacy SHA-256 hash yükseltme ─────────────────────────────────────────────
def test_legacy_sha256_hash_accepted_and_upgraded(client):
    # Eski tarz SHA-256 hash'li kullanıcı oluştur
    s = db.SessionLocal()
    try:
        legacy = db.User(username="eski", role="user",
                         password_hash=hashlib.sha256("parola1".encode()).hexdigest())
        s.add(legacy)
        s.commit()
    finally:
        s.close()
    # Login başarılı olmalı (geriye dönük uyumluluk)
    assert client.post("/api/auth/login", json={"username": "eski", "password": "parola1"}).status_code == 200
    # ve hash bcrypt'e yükseltilmeli
    s = db.SessionLocal()
    try:
        u = s.query(db.User).filter(db.User.username == "eski").first()
        assert u.password_hash.startswith("$2")
    finally:
        s.close()


# ── verify_password birim ─────────────────────────────────────────────────────
def test_verify_password_bcrypt_roundtrip():
    h = auth.get_password_hash("Sifre123")
    assert h.startswith("$2")
    assert auth.verify_password("Sifre123", h) is True
    assert auth.verify_password("yanlis", h) is False


def test_verify_password_empty_hash_false():
    assert auth.verify_password("x", "") is False
    assert auth.verify_password("x", None) is False


# ── Parola değiştirme (kendi) ─────────────────────────────────────────────────
def test_change_password_success_then_login_with_new(client, user_headers):
    r = client.post("/api/auth/change-password", headers=user_headers,
                    json={"current_password": "dev-user-pass", "new_password": "Yeni1234"})
    assert r.status_code == 200, r.text
    assert client.post("/api/auth/login", json={"username": "demo", "password": "dev-user-pass"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "demo", "password": "Yeni1234"}).status_code == 200


def test_change_password_wrong_current_400(client, user_headers):
    r = client.post("/api/auth/change-password", headers=user_headers,
                    json={"current_password": "yanlis", "new_password": "Yeni1234"})
    assert r.status_code == 400
    assert client.post("/api/auth/login", json={"username": "demo", "password": "dev-user-pass"}).status_code == 200


def test_change_password_short_new_400(client, admin_headers):
    r = client.post("/api/auth/change-password", headers=admin_headers,
                    json={"current_password": "dev-admin-pass", "new_password": "abc"})
    assert r.status_code == 400


def test_change_password_requires_auth(client):
    r = client.post("/api/auth/change-password",
                    json={"current_password": "x", "new_password": "Yeni1234"})
    assert r.status_code == 401


# ── Admin: kullanıcı listesi + parola sıfırlama ──────────────────────────────
def test_admin_list_users(client, admin_headers):
    r = client.get("/api/auth/admin/users", headers=admin_headers)
    assert r.status_code == 200
    names = {u["username"]: u["role"] for u in r.json()}
    assert names == {"admin": "admin", "demo": "user"}
    assert all("password" not in u and "password_hash" not in u for u in r.json())


def test_admin_list_users_requires_admin(client, user_headers):
    assert client.get("/api/auth/admin/users", headers=user_headers).status_code == 403


def test_admin_set_password_for_user(client, admin_headers):
    r = client.post("/api/auth/admin/set-password", headers=admin_headers,
                    json={"username": "demo", "new_password": "Sifir123"})
    assert r.status_code == 200, r.text
    assert client.post("/api/auth/login", json={"username": "demo", "password": "Sifir123"}).status_code == 200


def test_admin_set_password_for_self_admin(client, admin_headers):
    r = client.post("/api/auth/admin/set-password", headers=admin_headers,
                    json={"username": "admin", "new_password": "Admin999!"})
    assert r.status_code == 200, r.text
    assert client.post("/api/auth/login", json={"username": "admin", "password": "Admin999!"}).status_code == 200


def test_admin_set_password_unknown_user_404(client, admin_headers):
    r = client.post("/api/auth/admin/set-password", headers=admin_headers,
                    json={"username": "yok", "new_password": "Sifir123"})
    assert r.status_code == 404


def test_admin_set_password_short_400(client, admin_headers):
    r = client.post("/api/auth/admin/set-password", headers=admin_headers,
                    json={"username": "demo", "new_password": "ab"})
    assert r.status_code == 400


def test_admin_set_password_requires_admin(client, user_headers):
    r = client.post("/api/auth/admin/set-password", headers=user_headers,
                    json={"username": "admin", "new_password": "Hack1234"})
    assert r.status_code == 403
    assert client.post("/api/auth/login", json={"username": "admin", "password": "dev-admin-pass"}).status_code == 200
