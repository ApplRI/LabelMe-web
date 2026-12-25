"""
routes_models.py — Model dosyası yönetimi (listeleme / yükleme / silme)
========================================================================
Modeller sunucudaki model dizininde (LABELME_MODEL_DIR → docker'da /app/Models,
host'ta Models/ bind mount) tutulur. Bu uçlar tarayıcıdan (uzman modu → AI →
Analiz Varsayılanları) yeni .pt/.pth dosyası yüklemeyi ve silmeyi sağlar.

    GET    /api/models/detail          → [{name, size, mtime}]           (giriş gerekli)
    POST   /api/models/upload          → multipart 'file' (+ 'overwrite') (yalnız admin)
    DELETE /api/models/{name}          → dosyayı siler                   (yalnız admin)
    GET    /api/model-classes?name=    → modele özel sınıf adları         (giriş gerekli)
    PUT    /api/model-classes         → {name, classes:[...]} kaydeder   (yalnız admin)
    DELETE /api/model-classes?name=   → sınıf dosyasını kaldırır         (yalnız admin)

Sınıf adları (legend) model dosyasının yanında `<model>.classes.txt` olarak durur
(satır sırası = sınıf indeksi). Sınıflandırma uçları bu dosya varsa adı ondan çözer.

Güvenlik: yalnız dosya adı (dizin bileşeni yok), yalnız .pt/.pth uzantısı, admin rolü.
Yükleme geçici dosyaya akıtılır (RAM'e alınmaz), sonra atomik olarak adlandırılır.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import time
from pathlib import Path
from typing import List

from pydantic import BaseModel

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

import auth
import model_registry

log = logging.getLogger("labelme.models")
router = APIRouter(tags=["models"])

_ALLOWED_EXT = (".pt", ".pth")
_NAME_RE = re.compile(r"^[A-Za-z0-9._ ()\-]{1,120}$")
_CHUNK = 4 * 1024 * 1024
_MAX_CLASSES = 1000
_MAX_CLASS_LEN = 80


class ModelClassesIn(BaseModel):
    name: str
    classes: List[str]


def _model_dir() -> Path:
    return model_registry._get_model_dir()


def _safe_name(name: str) -> str:
    base = (name or "").replace("\\", "/").split("/")[-1].strip()
    if not base or base.startswith("."):
        raise HTTPException(400, "Geçersiz dosya adı.")
    if not base.lower().endswith(_ALLOWED_EXT):
        raise HTTPException(400, "Yalnız .pt veya .pth model dosyaları kabul edilir.")
    if not _NAME_RE.match(base):
        raise HTTPException(400, "Dosya adında yalnız harf, rakam, boşluk, nokta, tire, alt çizgi ve parantez kullanılabilir.")
    return base


def _require_admin(user):
    if getattr(user, "role", None) != "admin":
        raise HTTPException(403, "Bu işlem için admin yetkisi gerekir.")


def _listing() -> List[dict]:
    d = _model_dir()
    out = []
    if d.exists():
        for f in sorted(d.iterdir()):
            if f.is_file() and f.suffix.lower() in _ALLOWED_EXT:
                st = f.stat()
                names = model_registry.get_model_classes(str(f))
                out.append({"name": f.name, "size": st.st_size, "mtime": st.st_mtime,
                            "class_count": len(names) if names else 0})
    return out


def _forget_cached(name: str) -> None:
    """Silinen/üzerine yazılan modelin bellekteki kopyalarını düşür."""
    try:
        resolved = str((_model_dir() / name).resolve())
    except Exception:  # noqa: BLE001
        resolved = name
    for cache in (model_registry._yolo_detect_cache, model_registry._yolo_track_cache,
                  model_registry._yolo_classify_cache, model_registry._unet_cache,
                  model_registry._torch_cache):
        cache.pop(resolved, None)
    model_registry._model_type_cache.pop(name, None)


@router.get("/api/models/detail")
def models_detail(_user=Depends(auth.get_current_user)):
    d = _model_dir()
    return {"model_dir": str(d), "writable": os.access(d, os.W_OK) if d.exists() else False,
            "models": _listing()}


@router.post("/api/models/upload")
async def upload_model(file: UploadFile = File(...), overwrite: bool = Form(False),
                       user=Depends(auth.get_current_user)):
    _require_admin(user)
    name = _safe_name(file.filename or "")
    d = _model_dir()
    if not d.exists():
        raise HTTPException(500, f"Model dizini yok: {d}")
    if not os.access(d, os.W_OK):
        raise HTTPException(500, f"Model dizini yazılabilir değil: {d} (container'da /app/Models salt okunur bağlı olabilir)")
    target = d / name
    if target.exists() and not overwrite:
        raise HTTPException(409, f"'{name}' zaten var. Üzerine yazmak için onay verin.")

    tmp = d / f".{name}.uploading-{int(time.time())}"
    size = 0
    try:
        with open(tmp, "wb") as out:
            while True:
                chunk = await file.read(_CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                out.write(chunk)
        if size < 1024:
            raise HTTPException(400, "Dosya çok küçük — geçerli bir model dosyası görünmüyor.")
        # Hızlı biçim kontrolü: torch .pt/.pth ya zip (PK) ya da eski pickle (0x80) ile başlar
        with open(tmp, "rb") as fh:
            head = fh.read(2)
        if head[:2] not in (b"PK", b"\x80\x02", b"\x80\x03", b"\x80\x04", b"\x80\x05"):
            raise HTTPException(400, "Dosya bir PyTorch/YOLO model dosyasına benzemiyor (zip/pickle başlığı yok).")
        _forget_cached(name)
        os.replace(tmp, target)
    except HTTPException:
        tmp.unlink(missing_ok=True)
        raise
    except Exception as e:  # noqa: BLE001
        tmp.unlink(missing_ok=True)
        log.exception("model yükleme hatası")
        raise HTTPException(500, f"Yükleme başarısız: {e}")
    finally:
        await file.close()
    log.info("model yüklendi: %s (%.1f MB) by %s", name, size / 1e6, getattr(user, "username", "?"))
    return {"ok": True, "name": name, "size": size, "models": _listing()}


@router.delete("/api/models/{name}")
def delete_model(name: str, user=Depends(auth.get_current_user)):
    _require_admin(user)
    safe = _safe_name(name)
    target = _model_dir() / safe
    if not target.exists():
        raise HTTPException(404, f"'{safe}' bulunamadı.")
    try:
        _forget_cached(safe)
        target.unlink()
        model_registry.classes_file_for(str(target)).unlink(missing_ok=True)   # legend de gider
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"Silinemedi: {e}")
    log.info("model silindi: %s by %s", safe, getattr(user, "username", "?"))
    return {"ok": True, "name": safe, "models": _listing()}


# ── Modele özel sınıf adları (classes.txt) ────────────────────────────────────
def _clean_classes(raw: List[str]) -> List[str]:
    names = [str(x).replace(chr(0xFEFF), "").strip() for x in (raw or [])]   # BOM temizliği
    while names and not names[-1]:
        names.pop()
    if not names:
        raise HTTPException(400, "Sınıf listesi boş.")
    if len(names) > _MAX_CLASSES:
        raise HTTPException(400, f"Çok fazla sınıf ({len(names)}); en fazla {_MAX_CLASSES}.")
    for i, n in enumerate(names):
        if not n:
            raise HTTPException(400, f"{i + 1}. satır boş — her satırda bir sınıf adı olmalı (satır sırası = sınıf indeksi).")
        if len(n) > _MAX_CLASS_LEN:
            raise HTTPException(400, f"{i + 1}. satır çok uzun (en fazla {_MAX_CLASS_LEN} karakter).")
        if any(ord(ch) < 32 for ch in n):
            raise HTTPException(400, f"{i + 1}. satırda geçersiz karakter var.")
    return names


def _existing_model(name: str) -> Path:
    safe = _safe_name(name)
    target = _model_dir() / safe
    if not target.is_file():
        raise HTTPException(404, f"'{safe}' bulunamadı.")
    return target


def _classes_payload(target: Path) -> dict:
    names = model_registry.get_model_classes(str(target))
    return {"model": target.name, "classes": names or [], "count": len(names) if names else 0,
            "source": "model" if names else "none"}


@router.get("/api/model-classes")
def get_model_classes(name: str, _user=Depends(auth.get_current_user)):
    return _classes_payload(_existing_model(name))


@router.put("/api/model-classes")
def save_model_classes(req: ModelClassesIn, user=Depends(auth.get_current_user)):
    _require_admin(user)
    target = _existing_model(req.name)
    names = _clean_classes(req.classes)
    side = model_registry.classes_file_for(str(target))
    tmp = side.with_name(f".{side.name}.tmp-{int(time.time())}")
    try:
        tmp.write_text("\n".join(names) + "\n", encoding="utf-8")
        os.replace(tmp, side)
    except Exception as e:  # noqa: BLE001
        tmp.unlink(missing_ok=True)
        log.exception("sınıf dosyası yazılamadı")
        raise HTTPException(500, f"Sınıf dosyası kaydedilemedi: {e}")
    log.info("sınıf dosyası kaydedildi: %s (%d sınıf) by %s", side.name, len(names), getattr(user, "username", "?"))
    return {"ok": True, **_classes_payload(target)}


@router.delete("/api/model-classes")
def delete_model_classes(name: str, user=Depends(auth.get_current_user)):
    _require_admin(user)
    target = _existing_model(name)
    side = model_registry.classes_file_for(str(target))
    if not side.exists():
        raise HTTPException(404, "Bu model için kayıtlı sınıf dosyası yok.")
    try:
        side.unlink()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"Silinemedi: {e}")
    log.info("sınıf dosyası kaldırıldı: %s by %s", side.name, getattr(user, "username", "?"))
    return {"ok": True, **_classes_payload(target)}
