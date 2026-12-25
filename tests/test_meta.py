"""Meta uç noktaları: /health, /config, /models, /model-labels, /api/set_model_dir."""
import pytest


# ── /health açık + minimal ────────────────────────────────────────────────────
def test_health_open_and_minimal(client):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    # Güvenlik: env modu ve mutlak model yolu SIZDIRILMAZ
    assert "env" not in body
    assert "model_dir" not in body


# ── /config auth gerektirir ───────────────────────────────────────────────────
def test_config_requires_auth(client):
    assert client.get("/config").status_code == 401


def test_config_with_token(client, admin_headers):
    r = client.get("/config", headers=admin_headers)
    assert r.status_code == 200
    assert "model_dir" in r.json()


# ── /models auth + yalnız .pt/.pth ────────────────────────────────────────────
def test_models_requires_auth(client):
    assert client.get("/models").status_code == 401


def test_models_lists_only_pt_pth(client, admin_headers, tmp_paths):
    # conftest model dir'ine bir .onnx + .txt ekle — listede GÖRÜNMEMELİ
    (tmp_paths["model_dir"] / "ghost.onnx").write_bytes(b"x")
    (tmp_paths["model_dir"] / "readme.txt").write_bytes(b"x")
    r = client.get("/models", headers=admin_headers)
    assert r.status_code == 200
    models = r.json()["models"]
    assert all(m.endswith((".pt", ".pth")) for m in models)
    assert "ghost.onnx" not in models
    assert "readme.txt" not in models
    assert "Motility_Model.pt" in models


# ── /model-labels auth ────────────────────────────────────────────────────────
def test_model_labels_requires_auth(client):
    assert client.get("/model-labels?model_name=u_net_traced.pt").status_code == 401


def test_model_labels_unet(client, admin_headers):
    r = client.get("/model-labels?model_name=u_net_traced.pt", headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["names"] == {"0": "foreground"}


def test_model_labels_missing_model_404(client, admin_headers):
    r = client.get("/model-labels?model_name=yok_boyle_model.pt", headers=admin_headers)
    assert r.status_code == 404


# ── set_model_dir auth + doğrulama ────────────────────────────────────────────
def test_set_model_dir_requires_auth(client, tmp_paths):
    r = client.post("/api/set_model_dir", json={"model_dir": str(tmp_paths["model_dir"])})
    assert r.status_code == 401


def test_set_model_dir_nonexistent_400(client, admin_headers):
    r = client.post("/api/set_model_dir", json={"model_dir": "/yok/boyle/dizin/xyz"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_set_model_dir_success(client, admin_headers, tmp_paths):
    r = client.post("/api/set_model_dir", json={"model_dir": str(tmp_paths["model_dir"])},
                    headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["count"] >= 4   # conftest 4 sahte model koydu
