"""
tests/conftest.py — Test altyapısı (fixtures)
=============================================
ÖNEMLİ: Uygulama modülleri (db/auth/settings/routes) ortam değişkenlerini IMPORT
anında okur. Bu yüzden env'i HER ŞEYDEN ÖNCE, app import edilmeden ayarlıyoruz.
"""

import base64
import io
import os
import tempfile
from pathlib import Path

import pytest

# ── 1) App import'undan ÖNCE ortamı izole et ──────────────────────────────────
_TMP = tempfile.mkdtemp(prefix="labelme_test_")
_PROJECTS_ROOT = Path(_TMP) / "projects"
_DATA_ROOT = Path(_TMP) / "data"          # salt okunur veri kökü (sunucu projeleri)
_MODEL_DIR = Path(_TMP) / "models"
_PROJECTS_ROOT.mkdir(parents=True, exist_ok=True)
_DATA_ROOT.mkdir(parents=True, exist_ok=True)
_MODEL_DIR.mkdir(parents=True, exist_ok=True)

os.environ["LABELME_ENV"] = "development"
os.environ["LABELME_JWT_SECRET"] = "test-secret-deterministic-0123456789abcdef"
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP) / 'test.db'}"
os.environ["LABELME_PROJECTS_ROOT"] = str(_PROJECTS_ROOT)
os.environ["LABELME_DATA_ROOT"] = str(_DATA_ROOT)
os.environ["LABELME_MODEL_DIR"] = str(_MODEL_DIR)
os.environ["LABELME_ADMIN_PASSWORD"] = "dev-admin-pass"
os.environ["LABELME_USER_PASSWORD"] = "dev-user-pass"
# Çoğu test rate-limit'e takılmasın diye yüksek; özel test fixture ile düşürür.
os.environ["LABELME_LOGIN_MAX_FAILS"] = "100000"
os.environ["LABELME_LOGIN_WINDOW_SEC"] = "300"

# Sahte model dosyaları (yükleme yapılmaz — yalnız listeleme/yol çözümü için).
for _name in ("Motility_Model.pt", "ClassificationModel.pth", "u_net_traced.pt", "yolov8n.pt"):
    (_MODEL_DIR / _name).write_bytes(b"not-a-real-model")

# ── 2) Artık app'i güvenle import edebiliriz ──────────────────────────────────
from fastapi.testclient import TestClient   # noqa: E402
import server                               # noqa: E402
import db                                   # noqa: E402
import auth                                 # noqa: E402
import model_registry                       # noqa: E402


# ── Yardımcılar ───────────────────────────────────────────────────────────────
def make_jpeg_b64(w=64, h=64, color=(200, 120, 80)) -> str:
    """Geçerli küçük bir JPEG'in base64'ünü üretir."""
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "JPEG")
    return base64.b64encode(buf.getvalue()).decode()


def write_jpeg(path: Path, w=32, h=32):
    from PIL import Image
    Image.new("RGB", (w, h), (10, 20, 30)).save(str(path), "JPEG")


# ── Fixtures ──────────────────────────────────────────────────────────────────
@pytest.fixture()
def tmp_paths():
    """Test başına temiz proje-kökü + model-dizini yolları."""
    return {"projects_root": _PROJECTS_ROOT, "data_root": _DATA_ROOT, "model_dir": _MODEL_DIR, "tmp": Path(_TMP)}


@pytest.fixture()
def sample_data(tmp_paths):
    """DATA_ROOT altında veri klasörü: data/deney1 (2 görsel + 1 küçük mp4) ve data/bos. Yolu döndürür."""
    ddir = tmp_paths["data_root"] / "deney1"
    ddir.mkdir(parents=True, exist_ok=True)
    write_jpeg(ddir / "a.png")
    write_jpeg(ddir / "b.png")
    import cv2, numpy as np
    vw = cv2.VideoWriter(str(ddir / "v1.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), 10.0, (64, 48))
    for i in range(10):
        fr = np.zeros((48, 64, 3), dtype=np.uint8); fr[:, :, 1] = (i * 20) % 255
        vw.write(fr)
    vw.release()
    (tmp_paths["data_root"] / "bos").mkdir(exist_ok=True)
    return ddir


# Varsayılan kullanıcı bcrypt hash'lerini TEK SEFER hesapla (her test reset'inde
# yeniden hash'lemek paketi çok yavaşlatıyordu). Test başına yalnız satır ekleriz.
_ADMIN_HASH = auth.get_password_hash("dev-admin-pass")
_USER_HASH = auth.get_password_hash("dev-user-pass")


@pytest.fixture(autouse=True)
def _reset_state():
    """Her testten ÖNCE: DB tablolarını sıfırla + varsayılan kullanıcıları (önceden
    hesaplanmış hash'lerle) tohumla, rate-limit sayaçlarını ve model cache'lerini
    temizle. Testler birbirini etkilemez."""
    db.Base.metadata.drop_all(bind=db.engine)
    db.Base.metadata.create_all(bind=db.engine)
    s = db.SessionLocal()
    try:
        s.add(db.User(username="admin", password_hash=_ADMIN_HASH, role="admin"))
        s.add(db.User(username="demo", password_hash=_USER_HASH, role="user"))
        s.commit()
    finally:
        s.close()
    auth._login_fails.clear()
    model_registry._model_type_cache.clear()
    model_registry.set_custom_model_dir(str(_MODEL_DIR))  # özel dizini test model dir'ine sabitle
    yield


@pytest.fixture()
def client():
    """FastAPI TestClient — lifespan ile (startup/shutdown çalışır)."""
    with TestClient(server.app) as c:
        yield c


def _login(client, username, password):
    r = client.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


@pytest.fixture()
def admin_token(client):
    return _login(client, "admin", "dev-admin-pass")


@pytest.fixture()
def user_token(client):
    return _login(client, "demo", "dev-user-pass")


@pytest.fixture()
def admin_headers(admin_token):
    return {"Authorization": f"Bearer {admin_token}"}


@pytest.fixture()
def user_headers(user_token):
    return {"Authorization": f"Bearer {user_token}"}


@pytest.fixture()
def jpeg_b64():
    """Geçerli küçük JPEG (base64)."""
    return make_jpeg_b64()


@pytest.fixture()
def make_jpeg():
    """İhtiyaca göre boyut/renk veren JPEG-base64 üretici fonksiyon."""
    return make_jpeg_b64


@pytest.fixture()
def sample_project(tmp_paths):
    """projects_root altında geçerli bir proje klasörü kurar:
    project.json + 2 görsel. (path, dir) döndürür."""
    import json
    pdir = tmp_paths["projects_root"] / "proje_A"
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "project.json").write_text(json.dumps({"name": "A", "labels": ["sperm"]}), encoding="utf-8")
    write_jpeg(pdir / "img1.png")
    write_jpeg(pdir / "img2.png")
    return pdir

