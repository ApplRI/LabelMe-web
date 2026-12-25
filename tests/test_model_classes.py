"""tests/test_model_classes.py — Modele özel sınıf adları (`<model>.classes.txt`):
kaydet / oku / kaldır uçları ve sınıflandırma yanıtlarında ad çözümü."""
import io
import types
import zipfile

import routes_inference as ri
import routes_models as rm

EN = ["AmorfHead", "AsymmetricNeck", "CurlyTail", "Normal"]


def _fake_pt(size=4096):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("data.pkl", b"x" * size)
    return buf.getvalue()


def _model(tmp_path, name="caps_evl.pth"):
    (tmp_path / name).write_bytes(_fake_pt())
    return tmp_path / name


# ── uç noktalar ───────────────────────────────────────────────────────────────
def test_classes_requires_auth(client):
    assert client.get("/api/model-classes?name=m.pt").status_code == 401
    assert client.put("/api/model-classes", json={"name": "m.pt", "classes": ["a"]}).status_code == 401
    assert client.delete("/api/model-classes?name=m.pt").status_code == 401


def test_save_get_delete_roundtrip(client, admin_headers, user_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    m = _model(tmp_path)
    # kayıt yokken
    r = client.get("/api/model-classes?name=caps_evl.pth", headers=user_headers)
    assert r.status_code == 200 and r.json() == {"model": "caps_evl.pth", "classes": [], "count": 0, "source": "none"}
    # normal kullanıcı kaydedemez
    assert client.put("/api/model-classes", headers=user_headers,
                      json={"name": "caps_evl.pth", "classes": EN}).status_code == 403
    # admin kaydeder (baş/son boşluk ve sondaki boş satırlar temizlenir)
    r = client.put("/api/model-classes", headers=admin_headers,
                   json={"name": "caps_evl.pth", "classes": [" AmorfHead ", "AsymmetricNeck", "CurlyTail", "Normal", "", ""]})
    assert r.status_code == 200, r.text
    assert r.json()["classes"] == EN and r.json()["count"] == 4 and r.json()["source"] == "model"
    side = tmp_path / "caps_evl.pth.classes.txt"
    assert side.read_text(encoding="utf-8") == "AmorfHead\nAsymmetricNeck\nCurlyTail\nNormal\n"
    # herkes okuyabilir; model listesinde sınıf sayısı görünür, sidecar model olarak listelenmez
    assert client.get("/api/model-classes?name=caps_evl.pth", headers=user_headers).json()["classes"] == EN
    rows = client.get("/api/models/detail", headers=user_headers).json()["models"]
    assert [(x["name"], x["class_count"]) for x in rows] == [("caps_evl.pth", 4)]
    # üzerine yazma (Türkçe adlar)
    tr = ["Amorf Baş", "İğne Baş", "Çift Kuyruk"]
    r = client.put("/api/model-classes", headers=admin_headers, json={"name": "caps_evl.pth", "classes": tr})
    assert r.status_code == 200 and r.json()["classes"] == tr
    # kaldırma
    assert client.delete("/api/model-classes?name=caps_evl.pth", headers=user_headers).status_code == 403
    r = client.delete("/api/model-classes?name=caps_evl.pth", headers=admin_headers)
    assert r.status_code == 200 and r.json()["source"] == "none" and not side.exists()
    assert client.delete("/api/model-classes?name=caps_evl.pth", headers=admin_headers).status_code == 404
    assert m.exists()   # model dosyasına dokunulmadı


def test_save_validation(client, admin_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    _model(tmp_path)
    put = lambda body: client.put("/api/model-classes", headers=admin_headers, json=body).status_code
    assert put({"name": "yok.pth", "classes": EN}) == 404                 # model yok
    assert put({"name": "classes.txt", "classes": EN}) == 400             # model dosyası değil
    assert put({"name": "../caps_evl.pth", "classes": EN}) == 200         # yalnız dosya adı alınır
    assert put({"name": "caps_evl.pth", "classes": []}) == 400            # boş
    assert put({"name": "caps_evl.pth", "classes": ["", " "]}) == 400     # yalnız boş satır
    assert put({"name": "caps_evl.pth", "classes": ["a", "", "c"]}) == 400  # aradaki boş satır indeksi kaydırır
    assert put({"name": "caps_evl.pth", "classes": ["x" * 81]}) == 400    # çok uzun
    assert put({"name": "caps_evl.pth", "classes": ["a\tb"]}) == 400      # kontrol karakteri
    assert put({"name": "caps_evl.pth", "classes": ["a"] * 1001}) == 400  # çok fazla
    assert client.get("/api/model-classes?name=yok.pth", headers=admin_headers).status_code == 404


def test_deleting_model_removes_its_classes(client, admin_headers, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    _model(tmp_path)
    client.put("/api/model-classes", headers=admin_headers, json={"name": "caps_evl.pth", "classes": EN})
    assert (tmp_path / "caps_evl.pth.classes.txt").exists()
    assert client.delete("/api/models/caps_evl.pth", headers=admin_headers).status_code == 200
    assert not (tmp_path / "caps_evl.pth.classes.txt").exists()


# ── sınıflandırma yanıtlarında ad çözümü ──────────────────────────────────────
def _torch_fake(idx_single=3):
    return types.SimpleNamespace(
        run=lambda img: {"label": str(idx_single), "confidence": 0.9, "class_idx": idx_single, "arch": "CapsNet"},
        run_batch=lambda imgs: [{"label": str(i), "confidence": 0.8, "class_idx": i, "arch": "CapsNet"}
                                for i in range(len(imgs))])


def test_classify_uses_model_classes(client, admin_headers, jpeg_b64, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    m = _model(tmp_path)
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: str(m))
    monkeypatch.setattr(ri, "_model_type", lambda n: "torch")
    monkeypatch.setattr(ri, "_load_torch", lambda path, arch=None: _torch_fake())
    body = {"image_b64": jpeg_b64, "model_path": "caps_evl.pth", "model_name": "caps_evl.pth"}

    # sınıf dosyası yok → eski davranış (label = indeks, class_name yok)
    d = client.post("/api/classify", json=body, headers=admin_headers).json()
    assert d["class_idx"] == 3 and d["label"] == "3" and "class_name" not in d

    client.put("/api/model-classes", headers=admin_headers, json={"name": "caps_evl.pth", "classes": EN})
    d = client.post("/api/classify", json=body, headers=admin_headers).json()
    assert d["class_idx"] == 3 and d["class_name"] == "Normal" and d["label"] == "Normal"

    # liste değişince (farklı sıra) yanıt hemen değişir — önbellek mtime ile yenilenir
    client.put("/api/model-classes", headers=admin_headers,
               json={"name": "caps_evl.pth", "classes": ["Normal", "B", "C", "PinHead", "E"]})
    d = client.post("/api/classify", json=body, headers=admin_headers).json()
    assert d["class_name"] == "PinHead"

    # liste modelin çıktısından kısa → o indeks için ad yok, eski davranış
    client.put("/api/model-classes", headers=admin_headers, json={"name": "caps_evl.pth", "classes": ["a", "b"]})
    d = client.post("/api/classify", json=body, headers=admin_headers).json()
    assert d["label"] == "3" and "class_name" not in d


def test_classify_batch_uses_model_classes(client, admin_headers, jpeg_b64, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    m = _model(tmp_path)
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: str(m))
    monkeypatch.setattr(ri, "_model_type", lambda n: "torch")
    monkeypatch.setattr(ri, "_load_torch", lambda path, arch=None: _torch_fake())
    client.put("/api/model-classes", headers=admin_headers, json={"name": "caps_evl.pth", "classes": EN})
    crops = [{"id": "a", "x1": 0, "y1": 0, "x2": 32, "y2": 32},
             {"id": "b", "x1": 5, "y1": 5, "x2": 5, "y2": 9},
             {"id": "c", "x1": 16, "y1": 16, "x2": 64, "y2": 64}]
    r = client.post("/api/classify_batch", headers=admin_headers,
                    json={"image_b64": jpeg_b64, "model_path": "caps_evl.pth", "model_name": "caps_evl.pth", "crops": crops})
    assert r.status_code == 200, r.text
    res = r.json()["results"]
    assert res[0]["class_name"] == "AmorfHead" and res[2]["class_name"] == "AsymmetricNeck" and "error" in res[1]


def test_yolo_classify_label_overridden_by_model_classes(client, admin_headers, jpeg_b64, tmp_path, monkeypatch):
    monkeypatch.setattr(rm, "_model_dir", lambda: tmp_path)
    m = _model(tmp_path, "Boya1_Morphologic_Model_1.pt")
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: str(m))
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_classify")
    fake = types.SimpleNamespace(run=lambda img: {"label": "gomulu_ad", "confidence": 0.7, "class_idx": 1})
    monkeypatch.setattr(ri, "_load_yolo_classify", lambda path: fake)
    body = {"image_b64": jpeg_b64, "model_path": m.name, "model_name": m.name}
    assert client.post("/api/classify", json=body, headers=admin_headers).json()["label"] == "gomulu_ad"
    client.put("/api/model-classes", headers=admin_headers, json={"name": m.name, "classes": EN})
    d = client.post("/api/classify", json=body, headers=admin_headers).json()
    assert d["label"] == "AsymmetricNeck" and d["class_name"] == "AsymmetricNeck"
