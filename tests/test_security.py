"""Çapraz-kesit güvenlik: gövde boyut limiti, /docs (dev), settings parse."""
import pytest

import server
import settings


# ── İstek gövde boyut limiti (RAM DoS koruması) ───────────────────────────────
def test_oversized_body_rejected_413(client, monkeypatch):
    monkeypatch.setattr(server, "_MAX_BODY", 50)   # 50 bayt sınır
    big = "x" * 500
    r = client.post("/api/auth/login", data=big,
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_normal_body_allowed(client, monkeypatch):
    monkeypatch.setattr(server, "_MAX_BODY", 10_000)
    r = client.post("/api/auth/login", json={"username": "admin", "password": "dev-admin-pass"})
    assert r.status_code == 200


# ── /docs geliştirmede açık (üretimde kapalı — server.py mantığı) ─────────────
def test_docs_available_in_dev(client):
    assert client.get("/openapi.json").status_code == 200


# ── settings CORS parse ───────────────────────────────────────────────────────
def test_cors_wildcard(monkeypatch):
    monkeypatch.setenv("LABELME_ALLOWED_ORIGINS", "*")
    assert settings.cors_origins_from_env() == ["*"]


def test_cors_comma_list_normalized(monkeypatch):
    monkeypatch.setenv("LABELME_ALLOWED_ORIGINS", "https://a.com/, https://b.com")
    out = settings.cors_origins_from_env()
    assert "https://a.com" in out and "https://b.com" in out


def test_cors_default_includes_hilab(monkeypatch):
    monkeypatch.delenv("LABELME_ALLOWED_ORIGINS", raising=False)
    out = settings.cors_origins_from_env()
    assert any("hilab.yildiz.edu.tr" in o for o in out)


def test_normalize_origin_strips_trailing_slash():
    assert settings._normalize_origin("https://x.com/") == "https://x.com"


# ── Frontend statik servis ────────────────────────────────────────────────────
def test_index_served(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "<html" in r.text.lower() or "<!doctype" in r.text.lower()
