"""
routes_settings.py — Sunucuda saklanan analiz varsayılanları
============================================================
Analiz sekmesi (normal mod) model seçtirmez; hangi tespit / sınıflandırma /
segmentasyon modelinin ve parametrelerin kullanılacağı uzman modundaki AI
sekmesinden bir kez ayarlanır ve BURADA (veritabanı, `app_settings` tablosu)
saklanır. Böylece her oturumda yeniden seçim gerekmez ve tüm kullanıcılar aynı
laboratuvar varsayılanlarını kullanır.

    GET /api/analysis-settings   → kayıtlı ayarlar (yoksa varsayılanlar) + model uyarıları
    PUT /api/analysis-settings   → ayarları kaydet (kimlik doğrulama gerekli)
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import auth
import db
import model_registry

log = logging.getLogger("labelme.settings")
router = APIRouter(tags=["settings"])

SETTINGS_KEY = "analysis"

# Varsayılanlar — model adları boş: kullanıcı uzman modundan seçene kadar Analiz
# sekmesi ilgili düğmeyi "ayar gerekli" uyarısıyla gösterir.
DEFAULTS: Dict[str, Any] = {
    "detect_model": "",        # YOLO detect (.pt) — video takip + görüntü tespiti
    "detect_conf": 0.30,       # tespit güven eşiği (0-1)
    "track_fps": 10.0,         # işleme FPS (video kareleri bu hızda çıkarılır; CASA dt)
    "px_um": 0.37,             # kalibrasyon µm/piksel
    "cls_model": "",           # sınıflandırıcı (.pth CapsNet/ResNet… veya Boya YOLO-classify .pt)
    "cls_arch": "auto",        # torch sınıflandırıcı mimarisi (auto = ada göre)
    "cls_batch": True,         # görüntü başına tek istek (toplu gönderim)
    "seg_model": "",           # U-Net segmentasyon (.pt)
    # Takip yöntemi ve parametreleri (video / hareket analizi)
    "track_method": "bytetrack_sperm",   # none | bytetrack_sperm | bytetrack | botsort | ocsort | deepocsort | fasttrack | tracktrack
    "track_new_thresh": None,  # yeni iz açma eşiği (None → yöntemin varsayılanı)
    "track_match_thresh": None,# IoU eşleştirme eşiği
    "track_buffer": None,      # kayıp iz kaç kare tutulur
    # Tespit ince ayarı
    "detect_iou": None,        # NMS IoU (None → 0.7)
    "detect_imgsz": 0,         # 0 → modelin kendi imgsz'i
    # Segmentasyon ince ayarı
    "seg_threshold": 0.5,
    "seg_min_area": 50.0,
    "seg_simplify": 0.005,
    # WHO hareketlilik sınıfı (A/B/C/D) eşikleri — casa.classify_grade
    "grade_vcl_min": 5.0,      # VCL bunun altındaysa D (hareketsiz)
    "grade_vsl_a": 25.0,       # VSL bunun üstünde ve STR > str_min → A, altında → B
    "grade_str_min": 75.0,     # STR (%) ilerleyenlik eşiği
}
TRACK_METHODS = ("none", "bytetrack_sperm", "bytetrack", "botsort", "ocsort", "deepocsort", "fasttrack", "tracktrack")


class AnalysisSettingsIn(BaseModel):
    detect_model: Optional[str] = None
    detect_conf:  Optional[float] = Field(None, ge=0.01, le=0.99)
    track_fps:    Optional[float] = Field(None, gt=0)
    px_um:        Optional[float] = Field(None, gt=0)
    cls_model:    Optional[str] = None
    cls_arch:     Optional[str] = None
    cls_batch:    Optional[bool] = None
    seg_model:    Optional[str] = None
    track_method: Optional[str] = None
    track_new_thresh:   Optional[float] = Field(None, ge=0.0, le=1.0)
    track_match_thresh: Optional[float] = Field(None, ge=0.0, le=1.0)
    track_buffer:       Optional[int]   = Field(None, ge=1, le=1000)
    detect_iou:   Optional[float] = Field(None, ge=0.05, le=0.99)
    detect_imgsz: Optional[int]   = Field(None, ge=0, le=4096)
    seg_threshold: Optional[float] = Field(None, ge=0.01, le=0.99)
    seg_min_area:  Optional[float] = Field(None, ge=0)
    seg_simplify:  Optional[float] = Field(None, ge=0, le=0.2)
    grade_vcl_min: Optional[float] = Field(None, ge=0, le=1000)
    grade_vsl_a:   Optional[float] = Field(None, ge=0, le=1000)
    grade_str_min: Optional[float] = Field(None, ge=0, le=100)


def _available_models() -> List[str]:
    try:
        d = model_registry._get_model_dir()
        if d.exists():
            return [f.name for f in sorted(d.iterdir()) if f.suffix in (".pt", ".pth")]
    except Exception:  # noqa: BLE001
        log.debug("model dizini okunamadı", exc_info=True)
    return []


def _warnings(cfg: Dict[str, Any]) -> List[str]:
    """Kayıtlı modellerden Models/ klasöründe artık bulunmayanları bildirir."""
    avail = set(_available_models())
    out: List[str] = []
    for key, label in (("detect_model", "Tespit"), ("cls_model", "Sınıflandırma"), ("seg_model", "Segmentasyon")):
        name = (cfg.get(key) or "").strip()
        if name and avail and name not in avail:
            out.append(f"{label} modeli '{name}' model klasöründe bulunamadı.")
    return out


def _load(session: Session) -> Dict[str, Any]:
    row = session.get(db.AppSetting, SETTINGS_KEY)
    cfg = dict(DEFAULTS)
    meta: Dict[str, Any] = {"updated_by": None, "updated_at": None}
    if row and isinstance(row.value, dict):
        for k in DEFAULTS:
            if k in row.value:
                cfg[k] = row.value[k]
        meta["updated_by"] = row.updated_by
        meta["updated_at"] = row.updated_at.isoformat() if row.updated_at else None
    cfg.update(meta)
    return cfg


@router.get("/api/analysis-settings")
def get_analysis_settings(_user=Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    cfg = _load(session)
    return {"settings": cfg, "warnings": _warnings(cfg), "models": _available_models()}


@router.put("/api/analysis-settings")
def put_analysis_settings(body: AnalysisSettingsIn, user=Depends(auth.get_current_user),
                          session: Session = Depends(db.get_db)):
    """Kısmi güncelleme: yalnız gönderilen alanlar değişir. Model adları yalnız
    dosya adı olarak saklanır (dizin bileşeni atılır — model dizini dışına çıkılmaz)."""
    current = _load(session)
    # exclude_unset: gönderilmeyen alanlar korunur; açıkça null gönderilen isteğe bağlı
    # sayısal alanlar (IoU, takip eşikleri) "yöntem varsayılanına dön" anlamına gelir.
    incoming = body.model_dump(exclude_unset=True)
    for k in ("detect_model", "cls_model", "seg_model"):
        if k in incoming:
            incoming[k] = (incoming[k] or "").replace("\\", "/").split("/")[-1].strip()
    if "cls_arch" in incoming and not incoming["cls_arch"]:
        incoming["cls_arch"] = "auto"
    if "track_method" in incoming:
        tm = (incoming["track_method"] or "none").lower()
        if tm not in TRACK_METHODS:
            raise HTTPException(422, f"Geçersiz takip yöntemi: {tm} (geçerli: {', '.join(TRACK_METHODS)})")
        incoming["track_method"] = tm
    merged = {k: incoming.get(k, current.get(k, DEFAULTS[k])) for k in DEFAULTS}

    row = session.get(db.AppSetting, SETTINGS_KEY)
    if row is None:
        row = db.AppSetting(key=SETTINGS_KEY)
        session.add(row)
    row.value = merged
    row.updated_by = getattr(user, "username", None)
    row.updated_at = datetime.now(timezone.utc)
    session.commit()
    log.info("analiz ayarları güncellendi (%s): %s", row.updated_by,
             {k: merged[k] for k in ("detect_model", "cls_model", "seg_model")})
    cfg = _load(session)
    return {"settings": cfg, "warnings": _warnings(cfg), "models": _available_models()}
