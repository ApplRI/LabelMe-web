"""
schemas.py — FastAPI istek (request) gövde modelleri
====================================================
server.py'den ayrıştırıldı (modülerleştirme — saf taşıma, davranış değişmedi).
Tüm endpoint Pydantic modelleri tek yerde toplanır.
"""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel


# ── AI / inference istekleri ──────────────────────────────────

class DetectRequest(BaseModel):
    image_b64:  str
    model_path: str
    model_name: str
    confidence: float = 0.5
    task:       str   = "detect"
    iou:        Optional[float] = None           # NMS IoU eşiği (None → ultralytics varsayılanı 0.7)
    imgsz:      Optional[int]   = None           # çıkarım görüntü boyutu (None → modelin kendi imgsz'i)


class TrackRequest(BaseModel):
    model_path: str
    model_name: str
    frames_b64: List[str]                       # sıralı kare listesi (b64)
    confidence: float = 0.25
    src_fps:    float = 30.0                     # kaynak video FPS
    target_fps: float = 10.0                     # işleme FPS (30→10 downsample)
    calibration_factor: Optional[float] = None   # µm/piksel — verilirse metrikler de döner
    # Parçalı gönderim: aynı session_id ile ardışık parçalar; tracker durumu parçalar
    # arasında korunur, sonuç yalnız final=True olan parçada döner.
    session_id:   Optional[str] = None
    chunk_index:  int  = 0
    frame_offset: int  = 0                       # bu parçanın ilk karesinin dizideki konumu
    final:        bool = True
    tracker:    str = "bytetrack_sperm"          # bytetrack_sperm | bytetrack | botsort
    tracker_params: Optional[Dict[str, Any]] = None  # {new_track_thresh, match_thresh, track_buffer, track_high_thresh, track_low_thresh}
    iou:        Optional[float] = None
    imgsz:      Optional[int]   = None
    grade_params: Optional[Dict[str, Any]] = None  # {vcl_min, vsl_a, str_min} — WHO sınıf eşikleri


class MetricsRequest(BaseModel):
    cells: List[Dict[str, Any]]                  # [{cell_id, frames:[{frame,x,y,...}]}]
    calibration_factor: float = 0.37             # µm/piksel
    fps: float = 10.0                            # işleme FPS (dt = 1/fps)
    grade_params: Optional[Dict[str, Any]] = None


class ClassifyRequest(BaseModel):
    image_b64:  str
    model_path: str
    model_name: str
    task:       str            = "classify"
    confidence: float          = 0.5          # morph/motility detect fallback için
    arch:       Optional[str]  = None          # CapsNet / alexnet / resnet18 …
    crop:       Optional[Dict[str, float]] = None   # {x1,y1,x2,y2}


class ClassifyBatchRequest(BaseModel):
    """Toplu sınıflandırma: TEK görüntü + birden çok kırpma (şekil) tek istekte.
    Görüntü bir kez çözülür, model bir kez yüklenir; sonuçlar crops sırasıyla döner."""
    image_b64:  str
    model_path: str
    model_name: str
    arch:       Optional[str]  = None
    crops:      List[Dict[str, Any]] = []          # [{id?, x1, y1, x2, y2}, ...]


class SegmentRequest(BaseModel):
    image_b64:  str
    model_path: str
    model_name: str
    threshold:  float = 0.5       # maske olasılık eşiği (0-1)
    min_area:   float = 50.0      # px² — bundan küçük bölgeler atılır
    simplify:   float = 0.005     # poligon sadeleştirme (approxPolyDP epsilon = simplify × çevre)


class SetModelDirRequest(BaseModel):
    model_dir: str


# ── Proje (dosya-sistemi) istekleri ───────────────────────────

class ProjectSaveRequest(BaseModel):
    project_dir: str        # Kaydedilecek klasör yolu
    project:     dict       # Tüm proje verisi (JSON-serializable)


class ProjectOpenRequest(BaseModel):
    project_dir: str        # Açılacak klasör yolu


class ProjectCreateRequest(BaseModel):
    name:     str           # PROJECTS_ROOT/<name> (klasör adı)
    data_dir: str           # DATA_ROOT altındaki veri klasörü
