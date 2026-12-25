"""/api/models — listeleme, yükleme (admin), silme (admin)."""
import io
import zipfile

import routes_models as rm


def _fake_pt(size=4096):
    """PK başlıklı sahte 'model' (torch zip biçimi gibi)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("data.pkl", b"x" * size)
    return buf.getvalue()


def test_models_detail_requires_auth(client):
    assert client.get("/api/models/detail").status_code == 401


def test_upload_list_delete(client, admin_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    r = client.post("/api/models/upload", headers=admin_headers,
                    files={"file": ("my_model.pt", _fake_pt(), "application/octet-stream")})
    assert r.status_code == 200, r.text
    assert (tmp_path / "my_model.pt").exists()
    assert [m["name"] for m in r.json()["models"]] == ["my_model.pt"]

    # aynı ad, overwrite yok → 409
    r = client.post("/api/models/upload", headers=admin_headers,
                    files={"file": ("my_model.pt", _fake_pt(), "application/octet-stream")})
    assert r.status_code == 409
    # overwrite=true → 200
    r = client.post("/api/models/upload", headers=admin_headers, data={"overwrite": "true"},
                    files={"file": ("my_model.pt", _fake_pt(8192), "application/octet-stream")})
    assert r.status_code == 200

    # listeleme (normal kullanıcı da görebilir)
    r = client.get("/api/models/detail", headers=admin_headers)
    assert r.status_code == 200 and r.json()["models"][0]["size"] > 4096

    # silme
    r = client.delete("/api/models/my_model.pt", headers=admin_headers)
    assert r.status_code == 200 and not (tmp_path / "my_model.pt").exists()
    assert client.delete("/api/models/my_model.pt", headers=admin_headers).status_code == 404


def test_upload_rejects_bad_files(client, admin_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    # yanlış uzantı
    r = client.post("/api/models/upload", headers=admin_headers,
                    files={"file": ("evil.py", _fake_pt(), "text/plain")})
    assert r.status_code == 400
    # dizin geçişi denemesi → ad bileşeni alınır, uzantı yanlış → 400
    r = client.post("/api/models/upload", headers=admin_headers,
                    files={"file": ("../../etc/passwd", b"x" * 5000, "text/plain")})
    assert r.status_code == 400
    # başlık uyumsuz (.pt ama zip/pickle değil)
    r = client.post("/api/models/upload", headers=admin_headers,
                    files={"file": ("junk.pt", b"A" * 5000, "application/octet-stream")})
    assert r.status_code == 400 and not (tmp_path / "junk.pt").exists()
    assert not list(tmp_path.glob(".*uploading*"))


def test_upload_requires_admin(client, user_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    r = client.post("/api/models/upload", headers=user_headers,
                    files={"file": ("m.pt", _fake_pt(), "application/octet-stream")})
    assert r.status_code == 403
    assert client.delete("/api/models/m.pt", headers=user_headers).status_code == 403
