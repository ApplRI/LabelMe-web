"""model_registry birim testleri: tür çıkarımı, mimari, yol-hapsi, cache."""
import pytest

import model_registry as mr


# ── _model_type isim-tabanlı dallar (model yüklemeden) ────────────────────────
def test_model_type_unet():
    assert mr._model_type("u_net_traced.pt") == "unet"
    assert mr._model_type("something_unet.pt") == "unet"


def test_model_type_torch_keyword():
    assert mr._model_type("best_FixCapsNet_x.pth") == "torch"
    assert mr._model_type("resnet18_model.pt") == "torch"


def test_model_type_pth_is_torch():
    # SAM olmayan .pth → torch sınıflandırıcı
    assert mr._model_type("ClassificationModel.pth") == "torch"


def test_model_type_pt_fallback_when_yolo_unavailable(monkeypatch):
    # ultralytics yoksa/patlarsa isim-tabanlı tahmine düşer.
    ultralytics = pytest.importorskip("ultralytics")
    monkeypatch.setattr(ultralytics, "YOLO", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    mr._model_type_cache.clear()
    assert mr._model_type("Motility_Model.pt") == "yolo_classify"   # 'motility' adı
    mr._model_type_cache.clear()
    assert mr._model_type("rastgele.pt") == "yolo_detect"           # varsayılan


def test_model_type_is_cached(monkeypatch):
    calls = {"n": 0}

    def _fake_compute(name):
        calls["n"] += 1
        return "yolo_detect"

    monkeypatch.setattr(mr, "_compute_model_type", _fake_compute)
    mr._model_type_cache.clear()
    mr._model_type("ayni.pt")
    mr._model_type("ayni.pt")
    assert calls["n"] == 1   # ikinci çağrı cache'ten


# ── _infer_arch_from_name ─────────────────────────────────────────────────────
@pytest.mark.parametrize("name,arch", [
    ("best_FixCapsNet.pth", "CapsNet"),
    ("evl_model.pt", "CapsNet"),
    ("resnet34_x.pt", "resnet34"),
    ("resnet18.pt", "resnet18"),
    ("alexnet.pt", "alexnet"),
    ("vgg16.pt", "vgg16"),
    ("mobilenet.pt", "mobilenet_v2"),
    ("rastgele.pt", None),
])
def test_infer_arch_from_name(name, arch):
    assert mr._infer_arch_from_name(name) == arch


# ── _resolve_model_path — yalnız model dizini (traversal hapsi) ───────────────
def test_resolve_model_path_basename_within_dir():
    # conftest model dir'inde var
    p = mr._resolve_model_path("yolov8n.pt")
    assert p.endswith("yolov8n.pt")


def test_resolve_model_path_strips_client_directory(monkeypatch):
    # İstemci tam yol gönderse de yalnız dosya adı model dizininde aranır
    p = mr._resolve_model_path("/her/yerde/olabilir/yolov8n.pt")
    assert p.endswith("yolov8n.pt")
    assert "/her/yerde" not in p


def test_resolve_model_path_traversal_raises():
    with pytest.raises(FileNotFoundError):
        mr._resolve_model_path("/etc/passwd")        # basename 'passwd' yok
    with pytest.raises(FileNotFoundError):
        mr._resolve_model_path("../../../etc/shadow")


def test_resolve_model_path_unknown_name_raises():
    with pytest.raises(FileNotFoundError):
        mr._resolve_model_path("olmayan_model.pt")


# ── set_custom_model_dir cache temizler ───────────────────────────────────────
def test_set_custom_model_dir_clears_type_cache(tmp_paths):
    mr._model_type_cache["x.pt"] = "yolo_detect"
    mr.set_custom_model_dir(str(tmp_paths["model_dir"]))
    assert "x.pt" not in mr._model_type_cache
