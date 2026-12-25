"""
ai_models.py — AI model sarmalayıcı sınıfları + BoT-SORT takip
=============================================================
server.py'den ayrıştırıldı (modülerleştirme). YOLO detect/classify, U-Net segment,
Torch sınıflandırıcı (CapsNet vb.) ve ultralytics .track() (BoT-SORT) tabanlı
çok-nesne takip sarmalayıcıları. Ağır bağımlılıklar (ultralytics/torch/cv2) metot
içinde lazy import edilir; torch yoksa _HAS_TORCH bayrağı False olur.
"""

import logging
import os
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

import numpy as np
from PIL import Image

log = logging.getLogger("labelme")

# Sperm takibi için düşük-eşikli ByteTrack config'i (bkz. bytetrack_sperm.yaml).
# Varsayılan tracker eşikleri düşük güvenli spermlerin iz açmasını engelliyordu.
_TRACKER_CFG = str(Path(__file__).parent / "bytetrack_sperm.yaml")

# ── Hesaplama aygıtı (GPU/CPU) ────────────────────────────────
# LABELME_DEVICE = auto (varsayılan: CUDA varsa GPU, yoksa CPU) | cuda | cpu
# Tek yerden çözülür ve önbelleğe alınır; tüm torch/ultralytics çağrıları bunu kullanır.
_DEVICE: Optional[str] = None


def get_device() -> str:
    """'cuda' ya da 'cpu' döndürür (ilk çağrıda çözer ve loglar)."""
    global _DEVICE
    if _DEVICE is not None:
        return _DEVICE
    want = os.environ.get("LABELME_DEVICE", "auto").strip().lower()
    dev = "cpu"
    detail = ""
    if want in ("auto", "cuda", "gpu"):
        try:
            import torch
            if torch.cuda.is_available():
                dev = "cuda"
                detail = f" ({torch.cuda.get_device_name(0)}, torch {torch.__version__})"
            else:
                detail = f" (CUDA yok — torch {torch.__version__}, build {torch.version.cuda or 'cpu'})"
                if want != "auto":
                    log.warning("LABELME_DEVICE=%s istendi ama CUDA kullanılamıyor; CPU'ya düşülüyor", want)
        except Exception as e:  # torch import hatası vb.
            detail = f" (torch yüklenemedi: {e})"
    _DEVICE = dev
    log.info("Hesaplama aygıtı: %s%s", dev, detail)
    return dev


def _ul_device():
    """ultralytics `device=` parametresi: CUDA için 0 (ilk GPU), aksi halde 'cpu'.
    ('cuda' string'i ultralytics.select_device tarafından yanlış yorumlanabilir.)"""
    return 0 if get_device() == "cuda" else "cpu"



# ══════════════════════════════════════════════════════════════
#  MODEL SINIFLARI  (masaüstü uygulamasından birebir uyarlandı)
# ══════════════════════════════════════════════════════════════

def _override_coco_names(names: dict, model_name: str) -> dict:
    if not names:
        return names
    val_set = {str(v).lower() for v in names.values()}
    if "person" in val_set and "bicycle" in val_set and "car" in val_set:
        n = model_name.lower()
        is_motility = "motility" in n or "track" in n
        new_names = {}
        for k in names.keys():
            k_int = int(k) if str(k).isdigit() else k
            if is_motility:
                val = "s" if k_int == 0 else "ns"
            else:
                val = "sperm" if k_int == 0 else "ns"
            new_names[k] = val
        return new_names
    return names


# ── 1. YOLO Detect ────────────────────────────────────────────
class YoloModel:
    """
    Masaüstü: labelme-ytu/ai/yolo_model.py → YoloModel
    imgsz=640, conf kullanıcıdan gelir.
    run() → [{x1,y1,x2,y2,label,conf}]
    """
    def __init__(self):
        self.model = None
        self.model_path: Optional[str] = None

    def load(self, path: str) -> None:
        from ultralytics import YOLO
        self.model_path = path
        m = YOLO(path)
        if m.task == "classify":
            raise ValueError(
                f"'{Path(path).name}' bir YOLO classify modelidir. "
                "Bu modeller /api/classify ile çalışmalıdır."
            )
        self.model = m

    def run(self, pil_img: Image.Image, conf: float = 0.5,
            iou: Optional[float] = None, imgsz: Optional[int] = None) -> List[Dict]:
        """Masaüstü runModel() ile aynı mantık. iou/imgsz verilmezse ultralytics/model varsayılanı."""
        if self.model is None:
            raise RuntimeError("Model yüklü değil")

        imgsz = int(imgsz) if imgsz else self.model.overrides.get('imgsz', 640)
        img_np = np.array(pil_img)
        kw: Dict[str, Any] = {"imgsz": imgsz, "conf": conf, "verbose": False, "device": _ul_device()}
        if iou is not None:
            kw["iou"] = float(iou)
        pred = self.model.predict(img_np, **kw)[0]
        names = _override_coco_names(pred.names, self.model_path or "")

        shapes = []
        if pred.boxes is None or len(pred.boxes) == 0:
            log.debug("YOLO: kutu bulunamadı (conf=%.2f)", conf)
            return shapes

        log.debug("YOLO: %d ham tespit (conf=%.2f)", len(pred.boxes), conf)
        for box in pred.boxes:
            c = float(box.conf[0])
            if c < conf:
                continue
            label = names.get(int(box.cls[0]), str(int(box.cls[0])))
            x1, y1, x2, y2 = [float(v) for v in box.xyxy[0].tolist()]
            shapes.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2,
                           "label": label, "conf": round(c, 4)})

        log.debug("YOLO: %d tespit (eşik sonrası)", len(shapes))
        return shapes


# ── Takip yöntemi (tracker) yapılandırması ─────────────────────
# bytetrack_sperm : bu depodaki düşük eşikli ByteTrack (sperm için ayarlı) — varsayılan
# bytetrack       : ultralytics standart ByteTrack
# botsort         : ultralytics BoT-SORT (hareket dengeleme, isteğe bağlı ReID)
# ocsort / deepocsort / fasttrack / tracktrack : ultralytics'in diğer tracker'ları
#   (ultralytics/cfg/trackers/*.yaml; ortak anahtarlar üstyazılır, özel anahtarlar varsayılan kalır)
TRACKER_METHODS = ("bytetrack_sperm", "bytetrack", "botsort", "ocsort", "deepocsort", "fasttrack", "tracktrack")
_TRACKER_TUNABLE = ("track_high_thresh", "track_low_thresh", "new_track_thresh",
                    "track_buffer", "match_thresh", "fuse_score")


def _ultralytics_tracker_cfg(name: str) -> str:
    import ultralytics
    return str(Path(ultralytics.__file__).parent / "cfg" / "trackers" / f"{name}.yaml")


def resolve_tracker_cfg(method: Optional[str], params: Optional[Dict[str, Any]] = None) -> str:
    """Yöntem + isteğe bağlı parametre üstyazımlarından ultralytics'e verilecek tracker
    yaml yolunu üretir. Parametre yoksa temel dosya; varsa temel yaml okunup üstyazılır ve
    içeriğe göre adlandırılmış geçici bir dosyaya yazılır (aynı ayar → aynı dosya)."""
    method = (method or "bytetrack_sperm").lower()
    if method not in TRACKER_METHODS:
        raise ValueError(f"Bilinmeyen takip yöntemi: {method} (geçerli: {', '.join(TRACKER_METHODS)})")
    base = _TRACKER_CFG if method == "bytetrack_sperm" else _ultralytics_tracker_cfg(method)
    clean = {k: params[k] for k in _TRACKER_TUNABLE if params and params.get(k) is not None}
    if not clean:
        return base
    import hashlib, json, tempfile, yaml
    with open(base, "r", encoding="utf-8") as fh:
        cfg = yaml.safe_load(fh) or {}
    for k, v in clean.items():
        cfg[k] = int(v) if k == "track_buffer" else (bool(v) if k == "fuse_score" else float(v))
    key = hashlib.md5(json.dumps({"m": method, **clean}, sort_keys=True).encode()).hexdigest()[:10]
    out_dir = Path(tempfile.gettempdir()) / "labelme_trackers"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{method}-{key}.yaml"
    if not out.exists():
        with open(out, "w", encoding="utf-8") as fh:
            yaml.safe_dump(cfg, fh, sort_keys=False)
    return str(out)


def run_track(model: "YoloModel", frames: Iterable[Image.Image],
              conf: Optional[float] = None, frame_rate: int = 10,
              tracker: Optional[str] = None, tracker_params: Optional[Dict[str, Any]] = None,
              iou: Optional[float] = None, imgsz: Optional[int] = None,
              reset: bool = True, frame_offset: int = 0) -> List[Dict]:
    """
    Ultralytics .track() (BoT-SORT) ile kimlik-korumalı çok-nesne takibi.

    Masaüstü referans uygulaması (labelme-ytu/ai/yolo_model.py → runModelWithTrack)
    ile BİREBİR: her kareye `model.track(frame, persist=True)` uygulanır, ultralytics'in
    varsayılan tracker'ı (BoT-SORT) ve varsayılan tespit eşiği (conf≈0.1) kullanılır.
    Profesör onaylı masaüstü çıktısıyla aynı ID/yörünge davranışını verir.

    NOT (eski sürümden değişiklik): Önceden standalone `supervision.ByteTrack`
    kullanılıyordu — farklı tracker, farklı ID'ler ve dolayısıyla farklı CASA
    sonuçları üretiyordu. Masaüstü paritesi için BoT-SORT'a dönüldü.

    conf: Verilirse ultralytics track'e iletilir; verilmezse (None) masaüstü gibi
    varsayılan kullanılır — track akışında düşük güvenli kutular tracker'ın ikinci
    eşleştirme aşamasını besler, conf'u yüksek tutmak (ör. 0.7) yörüngeleri parçalar.

    Döndürür: [{cell_id, frames:[{frame, x, y, w, h, conf, label}]}]
    """
    if model.model is None:
        raise RuntimeError("Model yüklü değil")

    yolo = model.model

    # Önbelleğe alınmış model örneğinde önceki çağrının tracker durumu kalabilir
    # (ID'ler bir sonraki videoya taşar). Yeni dizi başında sıfırla.
    # Parçalı gönderimde (reset=False) tracker durumu korunur: ID'ler parçalar arasında sürer.
    if reset:
        try:
            predictor = getattr(yolo, "predictor", None)
            for tr in (getattr(predictor, "trackers", None) or []):
                if hasattr(tr, "reset"):
                    tr.reset()
        except Exception:
            pass

    imgsz = int(imgsz) if imgsz else yolo.overrides.get('imgsz', 640)
    tracker_cfg = resolve_tracker_cfg(tracker, tracker_params)
    # ultralytics persist=True ile tracker'ı predictor'a bir kez bağlar ve sonraki
    # çağrılarda yeni tracker yapılandırmasını YOK SAYAR. Yöntem/parametre değiştiyse
    # predictor'ı sıfırla ki yeni yapılandırma etkili olsun.
    if getattr(yolo, "_labelme_tracker_cfg", None) != tracker_cfg:
        yolo.predictor = None
        yolo._labelme_tracker_cfg = tracker_cfg
    track_kwargs: Dict[str, Any] = {
        "imgsz": imgsz, "persist": True, "verbose": False,
        # Varsayılan bytetrack_sperm: düşük-eşikli ByteTrack (iz sayısı ≈ tespit sayısı);
        # tespit eşiği conf ile, takip yöntemi/parametreleri tracker_cfg ile kontrol edilir.
        "tracker": tracker_cfg,
        "device": _ul_device(),
    }
    if conf is not None:
        track_kwargs["conf"] = conf
    if iou is not None:
        track_kwargs["iou"] = float(iou)

    # cell_id → {frame_idx: {x,y,w,h,conf,label}}
    tracks: Dict[int, Dict[int, Dict]] = {}

    for fi, pil_img in enumerate(frames, start=int(frame_offset)):
        img_np = np.array(pil_img)
        res = yolo.track(img_np, **track_kwargs)[0]
        names = _override_coco_names(res.names, model.model_path or "")

        boxes = res.boxes
        if boxes is None or len(boxes) == 0 or boxes.id is None:
            continue  # tespit yok ya da bu karede henüz ID atanmamış

        ids = boxes.id.int().tolist()
        for j, box in enumerate(boxes):
            tid = int(ids[j])
            x1, y1, x2, y2 = [float(v) for v in box.xyxy[0].tolist()]
            cls_id = int(box.cls[0])
            label = names.get(cls_id, str(cls_id)) if isinstance(names, dict) else str(cls_id)
            c = float(box.conf[0])
            tracks.setdefault(tid, {})[fi] = {
                "frame": fi,
                "x": round((x1 + x2) / 2, 2),
                "y": round((y1 + y2) / 2, 2),
                "w": round(x2 - x1, 2),
                "h": round(y2 - y1, 2),
                "conf": round(c, 4),
                "label": label,
            }

    cells = []
    for tid in sorted(tracks.keys()):
        frame_list = [tracks[tid][k] for k in sorted(tracks[tid].keys())]
        cells.append({"cell_id": tid, "frames": frame_list})
    return cells


# Geriye dönük uyumluluk: eski isim hâlâ import edilebilsin (artık BoT-SORT).
run_bytetrack = run_track


# ── 2. YOLO Classify (Boya / Motility) ───────────────────────
class YoloClassifierModel:
    """
    Masaüstü: labelme-ytu/ai/yolo_classifier.py → YoloClassifierModel
    task="classify" olan YOLO modellerini çalıştırır.
    """
    def __init__(self):
        self.model = None
        self.model_path: Optional[str] = None

    def load(self, path: str) -> None:
        from ultralytics import YOLO
        self.model_path = path
        m = YOLO(path)
        if m.task != "classify":
            raise ValueError(
                f"Model tipi 'classify' değil: {m.task}\n"
                f"Boya/Motility için classify modeli kullanın."
            )
        self.model = m

    def run(self, pil_img: Image.Image) -> Dict:
        """Masaüstü runModel(pil_image) → {label, confidence, class_idx}"""
        if self.model is None:
            raise RuntimeError("Model yüklü değil")

        result = self.model(pil_img, verbose=False, device=_ul_device())[0]
        # NOT: classify modelinin sınıf adları zaten anlamlı etiketlerdir; COCO
        # detect remap'ı (_override_coco_names) burada UYGULANMAZ — yanlışlıkla
        # "person/bicycle/car" eşleşmesi sınıflandırma etiketini bozabilirdi.
        names = result.names
        class_idx = int(result.probs.top1)
        label = names.get(class_idx, str(class_idx))
        conf  = float(result.probs.top1conf)
        return {"label": label, "confidence": round(conf, 4), "class_idx": class_idx}

    def run_batch(self, pil_imgs: List[Image.Image]) -> List[Dict]:
        """Birden çok kırpmayı tek ultralytics çağrısıyla sınıflandırır (toplu gönderim)."""
        if self.model is None:
            raise RuntimeError("Model yüklü değil")
        if not pil_imgs:
            return []
        out: List[Dict] = []
        for i in range(0, len(pil_imgs), 32):
            chunk = pil_imgs[i:i + 32]
            results = self.model(chunk, verbose=False, device=_ul_device())
            for result in results:
                names = result.names
                class_idx = int(result.probs.top1)
                out.append({"label": names.get(class_idx, str(class_idx)),
                            "confidence": round(float(result.probs.top1conf), 4),
                            "class_idx": class_idx})
        return out


# ── 3. U-Net Segmentasyon ────────────────────────────────────
class UnetSegmenter:
    """
    Masaüstü: labelme-ytu/ai/unet_segmenter.py → UnetSegmenter
    BİREBİR AYNI — Resize=(256,256), ToTensor, sigmoid → binary mask
    """
    def __init__(self):
        self.model = None
        self.model_path: Optional[str] = None
        import torchvision.transforms as T
        self.transform = T.Compose([
            T.Resize((256, 256)),
            T.ToTensor(),
        ])

    def load(self, path: str) -> None:
        import torch
        self.model_path = path
        try:
            self.model = torch.jit.load(path, map_location="cpu")
        except RuntimeError:
            ckpt = torch.load(path, map_location="cpu", weights_only=False)
            self.model = ckpt if not isinstance(ckpt, dict) else (ckpt.get("model") or ckpt.get("state_dict") or ckpt)
        # Çözülen nesne gerçek bir nn.Module değilse (ör. checkpoint yalnız ham
        # state_dict / metadata içeriyorsa) `.eval()` kriptik AttributeError verir ya
        # da çağrılamaz nesne inference sırasında patlar. Net hata ver.
        if not isinstance(self.model, torch.nn.Module):
            raise ValueError(
                f"U-Net checkpoint çalıştırılabilir bir model içermiyor: {Path(path).name}. "
                "TorchScript (torch.jit) ya da tam nn.Module kaydı bekleniyor "
                "(ham state_dict desteklenmez)."
            )
        self.model.eval()
        self.model.to(get_device())

    def predict(self, pil_img: Image.Image) -> np.ndarray:
        """Masaüstü predict(image) → raw_mask uint8 (0-255)"""
        import torch
        import cv2
        if not isinstance(pil_img, Image.Image):
            pil_img = Image.fromarray(np.asarray(pil_img))

        orig_size = pil_img.size  # (W, H)
        input_tensor = self.transform(pil_img).unsqueeze(0).to(get_device())

        with torch.no_grad():
            output = self.model(input_tensor)
            prediction = torch.sigmoid(output).squeeze().cpu().numpy()

        mask = (prediction * 255).astype("uint8")
        mask = cv2.resize(mask, orig_size, interpolation=cv2.INTER_NEAREST)
        return mask

    def predict_to_polygons(self, pil_img: Image.Image, threshold: float = 0.5,
                            min_area: float = 50.0, simplify: float = 0.005) -> List[List[Dict]]:
        """
        Masaüstü segmentAndAddPolygon() mantığı:
        mask → threshold → findContours → approxPolyDP → polygon listesi
        threshold: olasılık eşiği (0-1; varsayılan 0.5 = eski 127/255)
        min_area : px² — bundan küçük konturlar atılır (varsayılan 50)
        simplify : approxPolyDP epsilon = simplify × kontur çevresi (varsayılan 0.005)
        """
        import cv2
        raw_mask = self.predict(pil_img)
        thr = int(round(max(0.0, min(1.0, float(threshold))) * 255))
        _, binary = cv2.threshold(raw_mask, thr, 255, cv2.THRESH_BINARY)
        contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        segments = []
        for cnt in contours:
            if cv2.contourArea(cnt) < float(min_area):
                continue
            epsilon = max(0.0, float(simplify)) * cv2.arcLength(cnt, True)
            approx  = cv2.approxPolyDP(cnt, epsilon, True)
            pts = [{"x": float(p[0][0]), "y": float(p[0][1])} for p in approx]
            if len(pts) >= 3:
                segments.append(pts)
        return segments


# ── 4. Torch Classifier (CapsNet / AlexNet / ResNet …) ───────
#    torch_classifier.py + my_capsnet_model.py sınıfları burada
#    yeniden tanımlanır — pickle (torch.load) yüklemesi için zorunlu.

try:
    import torch
    import torch.nn as nn
    from torchvision import models, transforms as T_cls
    _HAS_TORCH = True
except ImportError:
    _HAS_TORCH = False
    log.warning("torch/torchvision bulunamadı — Torch sınıflandırıcı devre dışı")


if _HAS_TORCH:
    class CBAMBlock(nn.Module):
        def __init__(self, ic, oc, r=16):
            super().__init__()
            self.ca = nn.Sequential(
                nn.AdaptiveAvgPool2d(1), nn.Conv2d(ic, ic // r, 1), nn.ReLU(),
                nn.Conv2d(ic // r, ic, 1), nn.Sigmoid(),
            )
            self.sa = nn.Sequential(
                nn.Conv2d(ic, oc, 1), nn.ReLU(),
                nn.Conv2d(oc, oc, 7, padding=3), nn.Sigmoid(),
            )
            self.up = nn.Upsample(size=(20, 20), mode="bilinear", align_corners=False)

        def forward(self, x):
            return self.up(self.sa(x * self.ca(x)))

    # NOT: attribute isimleri (feature_extractor / units / Cpas) masaüstü referansıyla
    # BİREBİR aynı olmalı — state_dict anahtarları bu isimlerden türer. Kısaltılırsa
    # (fe/u/c) ClassificationModel.pth gibi checkpoint'ler strict=True ile yüklenemez.
    class EfficientNetV2MediumBackbone(nn.Module):
        def __init__(self):
            super().__init__()
            b = models.efficientnet_v2_m(weights=None)
            self.feature_extractor = nn.Sequential(*list(b.children())[:-2], CBAMBlock(1280, 128))

        def forward(self, x):
            return self.feature_extractor(x)

    class ConvUnit(nn.Module):
        def __init__(self, ic):
            super().__init__()
            self.Cpas = nn.Sequential(nn.Conv2d(ic, ic // 8, 9, stride=2, groups=ic // 8))

        def forward(self, x):
            return self.Cpas(x)

    def _squash(s):
        m2 = torch.sum(s ** 2, dim=2, keepdim=True)
        m = torch.sqrt(m2 + 1e-9)
        return (m2 / (1.0 + m2)) * (s / m)

    class PrimaryCaps(nn.Module):
        def __init__(self, ic, cu):
            super().__init__()
            self.units = nn.ModuleList([ConvUnit(ic) for _ in range(cu)])

        def forward(self, x):
            u = [unit(x) for unit in self.units]
            u = torch.stack(u, dim=1)
            return _squash(u.view(x.size(0), len(self.units), -1))

    Primary_Caps = PrimaryCaps

    class DigitCaps(nn.Module):
        def __init__(self, iu, ic, nu, us):
            super().__init__()
            self.in_units = iu
            self.in_channels = ic
            self.num_units = nu
            self.unit_size = us
            self.W = nn.Parameter(torch.randn(1, ic, nu, us, iu))

        def forward(self, x):
            bs = x.size(0)
            x = x.transpose(1, 2).unsqueeze(2).unsqueeze(4)
            W = self.W.repeat(bs, 1, 1, 1, 1)
            uh = torch.matmul(W, x)
            bij = torch.zeros(bs, self.in_channels, self.num_units, 1, device=x.device)
            for _ in range(3):
                cij = bij.softmax(dim=1).unsqueeze(-1)
                sj = torch.sum(cij * uh, dim=1, keepdim=True)
                vj = _squash(sj)
                bij = bij + torch.matmul(uh.transpose(3, 4), vj.repeat(1, self.in_channels, 1, 1, 1)).squeeze(4)
            return vj.squeeze(1).squeeze(-1)

    Digits_Caps = DigitCaps

    class FixCapsNet(nn.Module):
        def __init__(self, ci, co, pu, pus, ous, nc):
            super().__init__()
            self.efficient = EfficientNetV2MediumBackbone()
            self.primary = PrimaryCaps(co, pu)
            self.digits = DigitCaps(pu, pus, nc, ous)

        def forward(self, x):
            return self.digits(self.primary(self.efficient(x)))

    class ChannelAttention_Conv(nn.Module):
        def __init__(self, in_planes=128):
            super().__init__()
            self.avg_pool = nn.AdaptiveAvgPool2d(1)
            self.max_pool = nn.AdaptiveMaxPool2d(1)
            self.fc1 = nn.Conv2d(in_planes, in_planes, 1, bias=False)
            self.relu1 = nn.ReLU()
            self.fc2 = nn.Conv2d(in_planes, in_planes, 1, bias=False)
            self.sigmoid = nn.Sigmoid()
        def forward(self, x):
            avg_out = self.fc2(self.relu1(self.fc1(self.avg_pool(x))))
            max_out = self.fc2(self.relu1(self.fc1(self.max_pool(x))))
            return self.sigmoid(avg_out + max_out)

    class SpatialAttention_Conv(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv1 = nn.Conv2d(2, 1, 3, padding=1, bias=False)
            self.sigmoid = nn.Sigmoid()
        def forward(self, x):
            avg_out = torch.mean(x, dim=1, keepdim=True)
            max_out, _ = torch.max(x, dim=1, keepdim=True)
            x = torch.cat([avg_out, max_out], dim=1)
            return self.sigmoid(self.conv1(x))

    class CBAMBlock_Conv(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv = nn.Conv2d(128, 128, 1, bias=False)
            self.bn = nn.BatchNorm2d(128)
            self.ca = ChannelAttention_Conv()
            self.sa = SpatialAttention_Conv()
            self.upsample = nn.Upsample(size=(20, 20), mode="bilinear", align_corners=False)
        def forward(self, x):
            x = self.conv(x)
            x = self.bn(x)
            x = x * self.ca(x)
            x = self.sa(x) * x
            return self.upsample(x)

    class ConvUnit_Conv(nn.Module):
        def __init__(self, in_channels):
            super().__init__()
            out_channels = in_channels // 8
            self.Cpas = nn.Sequential(
                nn.Conv2d(in_channels, out_channels, 9, stride=2, groups=out_channels)
            )
        def forward(self, x):
            return self.Cpas(x)

    class PrimaryCaps_Conv(nn.Module):
        def __init__(self, in_channels, caps_units):
            super().__init__()
            self.units = nn.ModuleList([ConvUnit_Conv(in_channels) for _ in range(caps_units)])
        def forward(self, x):
            u = [unit(x) for unit in self.units]
            u = torch.stack(u, dim=1)
            return _squash(u.view(x.size(0), len(self.units), -1))

    class DigitCaps_Conv(nn.Module):
        def __init__(self, in_units, in_channels, num_units, unit_size):
            super().__init__()
            self.in_units = in_units
            self.in_channels = in_channels
            self.num_units = num_units
            self.unit_size = unit_size
            self.W = nn.Parameter(torch.randn(1, in_channels, num_units, unit_size, in_units))
        def forward(self, x):
            bs = x.size(0)
            x = x.transpose(1, 2).unsqueeze(2).unsqueeze(4)
            W = self.W.repeat(bs, 1, 1, 1, 1)
            uh = torch.matmul(W, x)
            bij = torch.zeros(bs, self.in_channels, self.num_units, 1, device=x.device)
            for _ in range(3):
                cij = bij.softmax(dim=1).unsqueeze(-1)
                sj = torch.sum(cij*uh, dim=1, keepdim=True)
                vj = _squash(sj)
                bij = bij + torch.matmul(uh.transpose(3, 4), vj.repeat(1, self.in_channels, 1, 1, 1)).squeeze(4)
            return vj.squeeze(1).squeeze(-1)

    class FixCapsNet_Conv(nn.Module):
        def __init__(self, num_classes=18):
            super().__init__()
            self.Convolution = nn.Sequential(
                nn.Conv2d(3, 128, 31)
            )
            self.CBAM = CBAMBlock_Conv()
            self.primary = PrimaryCaps_Conv(128, 8)
            self.digits = DigitCaps_Conv(8, 16*6*6, num_classes, 16)
        def forward(self, x):
            x = self.Convolution(x)
            x = self.CBAM(x)
            return self.digits(self.primary(x))
    def _register_pickle_classes():
        kl = {
            "CBAMBlock": CBAMBlock,
            "EfficientNetV2MediumBackbone": EfficientNetV2MediumBackbone,
            "ConvUnit": ConvUnit,
            "PrimaryCaps": PrimaryCaps,
            "Primary_Caps": Primary_Caps,
            "DigitCaps": DigitCaps,
            "Digits_Caps": Digits_Caps,
            "FixCapsNet": FixCapsNet,
            "ChannelAttention_Conv": ChannelAttention_Conv,
            "SpatialAttention_Conv": SpatialAttention_Conv,
            "CBAMBlock_Conv": CBAMBlock_Conv,
            "ConvUnit_Conv": ConvUnit_Conv,
            "PrimaryCaps_Conv": PrimaryCaps_Conv,
            "DigitCaps_Conv": DigitCaps_Conv,
            "FixCapsNet_Conv": FixCapsNet_Conv,
        }
        for a in ("__mp_main__", "__main__", __name__):
            mod = sys.modules.get(a)
            if mod:
                for k, v in kl.items():
                    if not hasattr(mod, k):
                        setattr(mod, k, v)
    _register_pickle_classes()
else:
    def _register_pickle_classes(): pass

    class TorchClassifierModel:
        """torch yokken yer tutucu — model_registry koşulsuz import eder. Kullanım
        anında net hata verir (import zamanında app çökmez; _HAS_TORCH guard amacı)."""
        def __init__(self):
            self.model = None
            self.arch = "unknown"
            self.model_path = None

        def load(self, *args, **kwargs):
            raise RuntimeError(
                "Torch sınıflandırıcı kullanılamaz — torch/torchvision kurulu değil.")

        def run(self, *args, **kwargs):
            raise RuntimeError(
                "Torch sınıflandırıcı kullanılamaz — torch/torchvision kurulu değil.")


def _clean_state_dict(sd: dict) -> dict:
    return {k.replace("module.", ""): v for k, v in sd.items()}

if _HAS_TORCH:
    def _guess_arch(sd: dict) -> str:
        keys = set(sd.keys())
        if "Convolution.0.weight" in keys:
            return "CapsNet_Conv"
        if any("digits" in k or "primary" in k or "efficient" in k for k in keys):
            return "CapsNet"
        if "fc.weight" in keys:
            return "resnet18"
        if "classifier.6.weight" in keys:
            return "vgg16"
        if "classifier.1.weight" in keys:
            return "mobilenet_v2"
        return "CapsNet"

    def _infer_num_classes(sd, arch):
        if arch in ("CapsNet", "CapsNet_Conv"):
            if "digits.W" in sd:
                return sd["digits.W"].shape[2]
            return 18
        km = {
            "alexnet": "classifier.6.weight",
            "vgg16": "classifier.6.weight",
            "vgg19": "classifier.6.weight",
            "resnet18": "fc.weight",
            "resnet34": "fc.weight",
            "mobilenet_v2": "classifier.1.weight",
            "efficientnet_b0": "classifier.1.weight",
        }
        k = km.get(arch)
        if k and k in sd:
            return sd[k].shape[0]
        raise ValueError(f"Sınıf sayısı bulunamadı (arch={arch})")

    def _build_torch_model(arch, num_classes):
        if arch == "CapsNet_Conv":
            return FixCapsNet_Conv(num_classes)
        if arch == "CapsNet":
            return FixCapsNet(3, 128, 8, 16 * 6 * 6, 16, num_classes)
        fns = {
            "alexnet": models.alexnet,
            "vgg16": models.vgg16,
            "vgg19": models.vgg19,
            "resnet18": models.resnet18,
            "resnet34": models.resnet34,
            "mobilenet_v2": models.mobilenet_v2,
            "efficientnet_b0": models.efficientnet_b0,
        }
        if arch not in fns:
            raise ValueError(f"Desteklenmeyen mimari: {arch}")
        m = fns[arch](weights=None)
        if arch in ("alexnet", "vgg16", "vgg19"):
            m.classifier[-1] = nn.Linear(m.classifier[-1].in_features, num_classes)
        elif arch in ("resnet18", "resnet34"):
            m.fc = nn.Linear(m.fc.in_features, num_classes)
        elif arch in ("mobilenet_v2", "efficientnet_b0"):
            m.classifier[-1] = nn.Linear(m.classifier[-1].in_features, num_classes)
        return m

    class TorchClassifierModel:
        def __init__(self):
            self.model = None
            self.arch = "unknown"
            self.model_path = None

        def load(self, path, arch=None):
            _register_pickle_classes()
            self.model_path = path
            ckpt = torch.load(path, map_location="cpu", weights_only=False)
            if isinstance(ckpt, nn.Module):
                self.model = ckpt
                self.arch = arch or "unknown"
            elif isinstance(ckpt, dict):
                sd = _clean_state_dict(ckpt)
                # arch verilmemişse (veya jenerik "CapsNet" ise) gerçek varyantı
                # state_dict anahtarlarından çöz: CapsNet vs CapsNet_Conv ayrımı
                # yalnız state_dict'ten anlaşılır. Açıkça başka mimari verildiyse ona uy.
                self.arch = _guess_arch(sd) if arch in (None, "CapsNet") else arch
                nc = _infer_num_classes(sd, self.arch)
                self.model = _build_torch_model(self.arch, nc)
                self.model.load_state_dict(sd, strict=True)
            else:
                raise ValueError("Desteklenmeyen model formatı.")
            self.model.eval()
            self.model.to(get_device())

        def run(self, pil_img):
            if not self.model:
                raise RuntimeError("Model yüklü değil")
            is_capsnet_conv = (self.arch == "CapsNet_Conv" or hasattr(self.model, "Convolution"))
            is_capsnet = (self.arch in ("CapsNet", "CapsNet_Conv") or hasattr(self.model, "digits"))

            if is_capsnet_conv:
                tf = T_cls.Compose([T_cls.Resize((131, 131)), T_cls.ToTensor()])
            elif is_capsnet:
                tf = T_cls.Compose([T_cls.Resize((224, 224)), T_cls.ToTensor()])
            else:
                tf = T_cls.Compose([
                    T_cls.Resize(256), T_cls.CenterCrop(224), T_cls.ToTensor(),
                    T_cls.Normalize([.485, .456, .406], [.229, .224, .225]),
                ])

            x = tf(pil_img.convert("RGB")).unsqueeze(0).to(get_device())
            with torch.no_grad():
                output = self.model(x)
                if is_capsnet or is_capsnet_conv:
                    vm = torch.sqrt(torch.sum(output ** 2, dim=2)).squeeze(0)
                    probs = (vm / vm.sum()).cpu().numpy()
                else:
                    probs = torch.softmax(output, dim=1).squeeze(0).cpu().numpy()
            pred = int(probs.argmax())
            conf = float(probs[pred])
            return {"label": str(pred), "confidence": round(conf, 4), "class_idx": pred, "arch": self.arch}

        def _transform(self):
            is_capsnet_conv = (self.arch == "CapsNet_Conv" or hasattr(self.model, "Convolution"))
            is_capsnet = (self.arch in ("CapsNet", "CapsNet_Conv") or hasattr(self.model, "digits"))
            if is_capsnet_conv:
                tf = T_cls.Compose([T_cls.Resize((131, 131)), T_cls.ToTensor()])
            elif is_capsnet:
                tf = T_cls.Compose([T_cls.Resize((224, 224)), T_cls.ToTensor()])
            else:
                tf = T_cls.Compose([
                    T_cls.Resize(256), T_cls.CenterCrop(224), T_cls.ToTensor(),
                    T_cls.Normalize([.485, .456, .406], [.229, .224, .225]),
                ])
            return tf, (is_capsnet or is_capsnet_conv)

        def run_batch(self, pil_imgs, batch_size=32):
            """Birden çok kırpmayı parti halinde (tek forward) sınıflandırır — toplu gönderim.
            run() ile aynı ön işleme ve olasılık hesabı; GPU'da parti başına tek çağrı."""
            if not self.model:
                raise RuntimeError("Model yüklü değil")
            if not pil_imgs:
                return []
            tf, is_caps = self._transform()
            dev = get_device()
            out = []
            with torch.no_grad():
                for i in range(0, len(pil_imgs), batch_size):
                    x = torch.stack([tf(im.convert("RGB")) for im in pil_imgs[i:i + batch_size]]).to(dev)
                    output = self.model(x)
                    if is_caps:
                        vm = torch.sqrt(torch.sum(output ** 2, dim=2))          # (B, C, 1) / (B, C)
                        vm = vm.reshape(vm.shape[0], -1)
                        probs_b = (vm / vm.sum(dim=1, keepdim=True)).cpu().numpy()
                    else:
                        probs_b = torch.softmax(output, dim=1).cpu().numpy()
                    for probs in probs_b:
                        pred = int(probs.argmax())
                        out.append({"label": str(pred), "confidence": round(float(probs[pred]), 4),
                                    "class_idx": pred, "arch": self.arch})
            return out
