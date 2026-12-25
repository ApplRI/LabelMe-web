"""
model_registry.py — Model yükleyiciler, cache ve model-dizin çözümü
===================================================================
server.py'den ayrıştırıldı (modülerleştirme — saf taşıma, davranış değişmedi).
Her model türü için lazy yükleyici + tek-sefer cache (thread-safe), model
dizini tespiti (_get_model_dir) ve ad→tür/mimari çıkarımı.
"""

import logging
import os
import threading
from pathlib import Path
from typing import Any, Dict, Optional

from ai_models import (
    YoloModel, YoloClassifierModel, UnetSegmenter, TorchClassifierModel,
)

log = logging.getLogger("labelme")


# ══════════════════════════════════════════════════════════════
#  MODEL CACHE  —  her model yalnızca bir kez yüklenir
# ══════════════════════════════════════════════════════════════

_yolo_detect_cache: Dict[str, YoloModel] = {}
# AYRI track cache: ultralytics `.track(persist=True)` paylaşılan model nesnesine
# kalıcı bir tracker bağlar; sonradan aynı nesneyle `.predict()` (detect) çağrılınca
# yalnız onaylı izler döner (ör. 53 tespit → 1'e düşer). Bu yüzden track, detect'ten
# BAĞIMSIZ bir model örneği kullanır → detect modeli asla kirlenmez.
_yolo_track_cache: Dict[str, YoloModel] = {}
_yolo_classify_cache: Dict[str, YoloClassifierModel] = {}
_unet_cache: Dict[str, UnetSegmenter] = {}
_torch_cache: Dict[str, TorchClassifierModel] = {}
_model_type_cache: Dict[str, str] = {}   # ad → tür ("yolo_detect"/"unet"/...) — tekrar YOLO yüklemesini önler
_custom_model_dir: Optional[str] = None

# Inference uç noktaları `def` (FastAPI thread havuzu) olduğu için model
# yükleme cache'leri eşzamanlı çağrılara açık. Bu kilit, aynı modelin iki
# isteğin aynı anda yüklemesini (double-load) ve cache yazma yarışını önler.
_load_lock = threading.Lock()


def _get_model_dir() -> Path:
    """Model dizinini çöz. Öncelik: çalışma-zamanı override > env > yerel Models/.

    NOT: Eskiden burada `~/Desktop` altında recursive `rglob("Models")` taraması
    + geliştirici-makinesine özel Türkçe yollar vardı; bu her inference çağrısında
    çalışıp event loop'u bloke edebiliyor ve geliştiricinin Desktop'ını sızdırıyordu.
    Üretimde dizin LABELME_MODEL_DIR ya da gömülü Models/ ile gelir — pahalı tarama
    kaldırıldı (geriye yalnız ucuz stat çağrıları kaldı)."""
    if _custom_model_dir:
        return Path(_custom_model_dir)
    env_path = os.environ.get("LABELME_MODEL_DIR", "")
    if env_path:
        return Path(env_path)
    local = Path(__file__).parent / "Models"
    if local.exists():
        return local
    cwd = Path.cwd() / "Models"
    if cwd.exists():
        return cwd
    # Son çare: paket-yanı Models/ (yoksa da bu yolu döndür — anlamlı hata mesajı için).
    return local


def _resolve_model_path(name_or_path: str) -> str:
    """İstemciden gelen model adını/yolunu model dizinine HAPSEDER.

    GÜVENLİK: İstemci `model_path` alanına keyfi mutlak yol (ör. /etc/passwd) ya
    da `../` geçişi gönderebilir; eskiden `p.exists()` bu yolu doğrudan dönüyor,
    `torch.load(weights_only=False)` ile keyfi pickle → RCE riski doğuruyordu.
    Artık YALNIZ dosya adı (basename) güvenilir kabul edilir ve model dizini
    altında çözülür; dizin dışına çıkan her şey reddedilir."""
    model_dir = _get_model_dir().resolve()
    name = Path(name_or_path).name           # dizin bileşenlerini at — sadece dosya adı
    candidate = (model_dir / name).resolve()
    try:
        candidate.relative_to(model_dir)     # model dizini altında mı?
    except ValueError:
        raise FileNotFoundError(
            f"Geçersiz model yolu (izin verilen dizin dışında): '{name_or_path}'"
        )
    if candidate.exists():
        return str(candidate)
    raise FileNotFoundError(
        f"Model bulunamadı : '{name}'\n"
        f"Aranan dizin     : {model_dir}\n"
        f"İpucu            : /api/set_model_dir ile dizini ayarlayın\n"
        f"                   veya LABELME_MODEL_DIR env değişkeni kullanın."
    )


# PyTorch (torchvision) sınıflandırıcı mimarileri — model adından tanınır.
_TORCH_ARCH_KEYWORDS = (
    "capsnet", "caps", "alexnet", "resnet", "vgg",
    "mobilenet", "efficientnet", "evl",
)

def _model_type(name: str) -> str:
    """Model türünü döndür (cache'li). İlk çağrıda hesaplar, sonra ad→tür önbelleğinden
    döner — .pt için her seferinde YOLO modelini sırf görev (task) okumak için
    yüklemeyi (300MB+ I/O) önler. Önbellek set_custom_model_dir'de temizlenir."""
    cached = _model_type_cache.get(name)
    if cached is not None:
        return cached
    result = _compute_model_type(name)
    _model_type_cache[name] = result
    return result


def _compute_model_type(name: str) -> str:
    """Model adından tür tahmini — masaüstü selectClassifierModel() mantığı."""
    n = name.lower()
    if "u_net" in n or "unet" in n:
        return "unet"
    if any(k in n for k in _TORCH_ARCH_KEYWORDS):
        return "torch"

    # .pth = PyTorch checkpoint (CapsNet/ResNet/AlexNet… sınıflandırıcı). SAM checkpoint'i
    # hariç torch sınıflandırıcı kabul edilir. Adında torch-mimari anahtarı geçmeyen
    # sınıflandırıcılar (ör. ClassificationModel.pth) yanlışlıkla YOLO'ya düşmesin diye
    # uzantı bazlı bu kural .pt YOLO yüklemesinden ÖNCE çalışır.
    if n.endswith(".pth") and "sam" not in n:
        return "torch"

    # YOLO modeliyse (.pt) dosya yolunu çözüp gerçek görev türüne (classify/segment/detect) bak.
    if n.endswith(".pt"):
        try:
            resolved = _resolve_model_path(name)
            from ultralytics import YOLO
            m = YOLO(str(resolved))
            if m.task == "classify":
                return "yolo_classify"
            elif m.task == "segment":
                return "yolo_segment"
            else:
                return "yolo_detect"
        except Exception:
            log.warning("Model tipi belirlenemedi (model=%s) — isme göre tahmin edilecek",
                        name, exc_info=True)

    # Dosya yoksa veya yüklenemediyse isme dayalı tahmine geri dön:
    if "boya" in n or "morpholog" in n or "motility" in n:
        return "yolo_classify"
    return "yolo_detect"   # varsayılan: YOLO detect


def _infer_arch_from_name(name: str) -> Optional[str]:
    """Model adından torchvision mimari adını çıkarır (yoksa None → state dict tahmini)."""
    n = name.lower()
    if "evl" in n: return "CapsNet"
    if "capsnet" in n or "caps" in n: return "CapsNet"
    if "resnet34" in n: return "resnet34"
    if "resnet18" in n or "resnet" in n: return "resnet18"
    if "alexnet" in n: return "alexnet"
    if "vgg19" in n: return "vgg19"
    if "vgg16" in n or "vgg" in n: return "vgg16"
    if "mobilenet" in n: return "mobilenet_v2"
    if "efficientnet" in n: return "efficientnet_b0"
    return None


def _instantiate(cls, *load_args):
    """Model sarmalayıcıyı oluştur + yükle (tüm yükleyiciler bu kalıbı paylaşır)."""
    m = cls()
    m.load(*load_args)
    return m


def _get_or_load(cache: Dict[str, Any], key: str, build, label: str, describe=None):
    """Cache'li, thread-güvenli (double-checked locking) model yükleyici.

    Inference uç noktaları `def` (thread havuzu) olduğundan aynı modeli iki istek
    aynı anda yüklemeye kalkabilir; bu yardımcı double-load'ı ve cache yazma yarışını
    önler. `build()` yalnız gerçekten yüklenirken (cache-miss + kilit) çağrılır;
    `describe(model)` log satırındaki model adını üretir (verilmezse key'in dosya adı).
    """
    m = cache.get(key)
    if m is not None:
        return m
    with _load_lock:
        m = cache.get(key)
        if m is not None:
            return m
        m = build()
        cache[key] = m
        name = describe(m) if describe else Path(key).name
        log.info("Model yüklendi · %s · %s", label, name)
        return m


def _load_yolo_detect(path: str) -> YoloModel:
    return _get_or_load(_yolo_detect_cache, path,
                        lambda: _instantiate(YoloModel, path), "YOLO detect")


def _load_yolo_track(path: str) -> YoloModel:
    """Track için AYRI model örneği — detect cache'inden bağımsız. `.track(persist=True)`
    bu nesneye kalıcı tracker bağlar; ayrı tutulduğu için detect modeli (`.predict()`)
    asla kirlenmez (bkz. _yolo_track_cache açıklaması)."""
    return _get_or_load(_yolo_track_cache, path,
                        lambda: _instantiate(YoloModel, path), "YOLO track")


def _load_yolo_classify(path: str) -> YoloClassifierModel:
    return _get_or_load(_yolo_classify_cache, path,
                        lambda: _instantiate(YoloClassifierModel, path), "YOLO classify")


def _load_unet(path: str) -> UnetSegmenter:
    return _get_or_load(_unet_cache, path,
                        lambda: _instantiate(UnetSegmenter, path), "U-Net segment")


def _load_torch(path: str, arch: Optional[str] = None) -> TorchClassifierModel:
    # Cache anahtarı path+arch — aynı dosya farklı arch ile farklı model verir.
    return _get_or_load(
        _torch_cache, f"{path}::{arch}",
        lambda: _instantiate(TorchClassifierModel, path, arch),
        "Torch classify",
        describe=lambda m: f"{Path(path).name} (arch={m.arch})",
    )


# ── Modele özel sınıf adları (legend) ────────────────────────────────────────
# Sınıflandırıcılar yalnız indeks üretir; indeks → ad eşlemesi eğitimdeki klasör
# sırasına bağlıdır ve modelden modele değişir. Her model için ad listesi model
# dosyasının YANINDA `<model dosyası>.classes.txt` olarak saklanır (satır no = indeks).
CLASSES_SUFFIX = ".classes.txt"
_classes_cache: Dict[str, tuple] = {}   # sidecar yolu → (mtime_ns, [adlar])


def classes_file_for(model_path: str) -> Path:
    """Model dosyası yolundan sınıf dosyası (sidecar) yolunu üretir."""
    p = Path(model_path)
    return p.with_name(p.name + CLASSES_SUFFIX)


def get_model_classes(model_path: str) -> Optional[list]:
    """Modele özel sınıf adları listesi; dosya yoksa/boşsa None. mtime ile önbelleklenir
    (her sınıflandırma isteğinde yalnız bir stat çağrısı)."""
    try:
        f = classes_file_for(model_path)
        key = str(f)
        try:
            mt = f.stat().st_mtime_ns
        except OSError:
            _classes_cache.pop(key, None)
            return None
        hit = _classes_cache.get(key)
        if hit and hit[0] == mt:
            return hit[1]
        names = [ln.strip() for ln in f.read_text(encoding="utf-8-sig").splitlines()]
        while names and not names[-1]:
            names.pop()
        names = names or None
        _classes_cache[key] = (mt, names)
        return names
    except Exception:  # noqa: BLE001 — legend okunamadıysa sınıflandırma yine de çalışsın
        log.warning("sınıf dosyası okunamadı (model=%s)", model_path, exc_info=True)
        return None


def set_custom_model_dir(path: str) -> None:
    """/api/set_model_dir için: özel model dizinini ayarlar (+LABELME_MODEL_DIR env).
    Kilit altında: eşzamanlı inference thread'leri _get_model_dir() okurken global +
    env'in yarım (torn) güncellenmesini önler. Dizin değiştiği için ad→tür önbelleği
    de temizlenir (aynı ad farklı dosyaya çözülebilir)."""
    global _custom_model_dir
    with _load_lock:
        _custom_model_dir = path
        os.environ["LABELME_MODEL_DIR"] = path
        _model_type_cache.clear()
