"""/api/analysis-settings — sunucuda saklanan analiz varsayılanları."""
import routes_settings as rs


def test_settings_requires_auth(client):
    assert client.get("/api/analysis-settings").status_code == 401
    assert client.put("/api/analysis-settings", json={"detect_model": "x.pt"}).status_code == 401


def test_settings_defaults_and_roundtrip(client, admin_headers, monkeypatch):
    monkeypatch.setattr(rs, "_available_models", lambda: ["yolov8n.pt", "best_evl.pth", "u_net_traced.pt"])
    r = client.get("/api/analysis-settings", headers=admin_headers)
    assert r.status_code == 200
    s = r.json()["settings"]
    assert s["detect_model"] == "" and s["cls_batch"] is True and s["cls_arch"] == "auto"
    assert r.json()["models"] == ["yolov8n.pt", "best_evl.pth", "u_net_traced.pt"]

    # kısmi güncelleme: yalnız gönderilenler değişir; dizin bileşeni atılır
    r = client.put("/api/analysis-settings", headers=admin_headers,
                   json={"detect_model": "/app/Models/yolov8n.pt", "detect_conf": 0.45, "cls_model": "best_evl.pth"})
    assert r.status_code == 200, r.text
    s = r.json()["settings"]
    assert s["detect_model"] == "yolov8n.pt" and s["detect_conf"] == 0.45 and s["cls_model"] == "best_evl.pth"
    assert s["seg_model"] == "" and s["track_fps"] == 10.0
    assert s["updated_by"] and s["updated_at"]
    assert r.json()["warnings"] == []

    # ikinci okuma kalıcı
    r = client.get("/api/analysis-settings", headers=admin_headers)
    assert r.json()["settings"]["detect_model"] == "yolov8n.pt"

    # olmayan model → uyarı (kayıt yine yapılır)
    r = client.put("/api/analysis-settings", headers=admin_headers, json={"seg_model": "yok.pt"})
    assert r.status_code == 200
    assert any("Segmentasyon" in w for w in r.json()["warnings"])


def test_settings_validation(client, admin_headers):
    assert client.put("/api/analysis-settings", headers=admin_headers, json={"detect_conf": 1.5}).status_code == 422
    assert client.put("/api/analysis-settings", headers=admin_headers, json={"track_fps": 0}).status_code == 422


def test_settings_track_fields(client, admin_headers):
    r = client.put("/api/analysis-settings", headers=admin_headers,
                   json={"track_method": "botsort", "track_buffer": 45, "detect_imgsz": 1280, "seg_threshold": 0.4})
    assert r.status_code == 200, r.text
    s = r.json()["settings"]
    assert s["track_method"] == "botsort" and s["track_buffer"] == 45 and s["detect_imgsz"] == 1280 and s["seg_threshold"] == 0.4
    assert client.put("/api/analysis-settings", headers=admin_headers, json={"track_method": "deepsort"}).status_code == 422
    r = client.put("/api/analysis-settings", headers=admin_headers, json={"track_method": "none"})
    assert r.json()["settings"]["track_method"] == "none"
