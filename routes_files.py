"""
routes_files.py — Sunucu proje/veri dosya-sistemi uç noktaları (SANDBOX'lı)
=========================================================================
İki kök dizin (settings.py):
  • DATA_ROOT     (LABELME_DATA_ROOT)     — ham veri (görsel/video). YALNIZ OKUNUR: hiçbir uç
                                             nokta buraya yazmaz; Docker'da ayrıca :ro bağlanır.
  • PROJECTS_ROOT (LABELME_PROJECTS_ROOT) — kullanıcı projeleri. Her proje bir klasör + project.json;
                                             project.json `data_dir` ile DATA_ROOT altındaki veri
                                             klasörünü gösterir. Etiketler buraya kaydedilir.
LABELME_DATA_ROOT verilmezse DATA_ROOT = PROJECTS_ROOT (eski tek-kök davranışı: görseller proje
klasöründe). Okuma uç noktaları (browse/image/video) her iki kök altında çalışır; yazma (save/create)
yalnız PROJECTS_ROOT altında. Kök dışına çıkış → 403 (`..`/symlink `.resolve()` ile nötralize).
"""

import json
import logging
import mimetypes
import re
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse

import auth
import settings
from schemas import ProjectCreateRequest, ProjectOpenRequest, ProjectSaveRequest

log = logging.getLogger("labelme")
router = APIRouter()

PROJECT_FILE = "project.json"
_projects_root = settings.projects_root   # alias (testler monkeypatch edebilir)
_data_root = settings.data_root

_VIDEO_EXT = {".mp4", ".webm", ".ogg", ".ogv", ".avi", ".mov", ".mkv", ".m4v"}
_NAME_RE = re.compile(r"^[\w\-. ()\[\]çğıöşüÇĞİÖŞÜ]{1,80}$")


def _is_image(p: Path) -> bool:
    mt, _ = mimetypes.guess_type(str(p))
    return mt is not None and mt.startswith("image/")


def _is_video(p: Path) -> bool:
    return p.suffix.lower() in _VIDEO_EXT


def _under(p: Path, root: Path) -> bool:
    try:
        p.relative_to(root)
        return True
    except ValueError:
        return False


def _safe_path(path: str) -> Path:
    """YAZMA/PROJE yolu: PROJECTS_ROOT içine hapseder; dışına çıkarsa 403."""
    root = _projects_root()
    raw = str(path or "").strip()
    p = root if not raw else Path(raw).resolve()
    if not _under(p, root):
        raise HTTPException(403, "Erişim reddedildi: yol izinli proje klasörü dışında.")
    return p


def _safe_data_path(path: str) -> Path:
    """VERİ yolu: DATA_ROOT içine hapseder (boş → kök)."""
    root = _data_root()
    raw = str(path or "").strip()
    p = root if not raw else Path(raw).resolve()
    if not _under(p, root):
        raise HTTPException(403, "Erişim reddedildi: yol izinli veri klasörü dışında.")
    return p


def _safe_read_path(path: str) -> Path:
    """OKUMA yolu: DATA_ROOT ya da PROJECTS_ROOT altında olmalı (dosya akıtma, video kaynağı)."""
    raw = str(path or "").strip()
    if not raw:
        raise HTTPException(400, "path boş.")
    p = Path(raw).resolve()
    if _under(p, _data_root()) or _under(p, _projects_root()):
        return p
    raise HTTPException(403, "Erişim reddedildi: yol izinli veri/proje klasörü dışında.")


def _media_lists(d: Path):
    """Klasördeki görsel ve video dosyalarını (sıralı) döndürür."""
    images, videos = [], []
    try:
        for f in sorted(d.iterdir()):
            if not f.is_file() or f.name.startswith("."):
                continue
            if _is_image(f):
                images.append({"name": f.name, "path": str(f), "size": f.stat().st_size})
            elif _is_video(f):
                videos.append({"name": f.name, "path": str(f), "size": f.stat().st_size})
    except (PermissionError, OSError):
        log.warning("Klasör okunamadı (izin/IO): %s", d, exc_info=True)
    return images, videos


def _read_meta(pf: Path):
    meta, err = {}, None
    if pf.exists():
        try:
            meta = json.loads(pf.read_text(encoding="utf-8"))
            if not isinstance(meta, dict):
                meta, err = {}, "project.json beklenen biçimde değil."
        except Exception:
            # Bozuk project.json'ı sessizce boş dict ile değiştirme — istemciye bildir.
            log.warning("project.json okunamadı (%s)", pf, exc_info=True)
            err = "project.json okunamadı (bozuk olabilir) — üzerine kaydetmeden önce kontrol edin."
    return meta, err


def _resolve_data_dir(project_dir: Path, meta: dict):
    """Projenin veri klasörü: meta.data_dir (DATA_ROOT altında, mevcut) yoksa proje klasörünün kendisi."""
    dd = meta.get("data_dir") if isinstance(meta, dict) else None
    if dd:
        p = _safe_data_path(dd)
        if not p.exists() or not p.is_dir():
            raise HTTPException(404, f"Projenin veri klasörü bulunamadı: {dd}")
        return p
    return project_dir


def _open_payload(d: Path):
    meta, meta_error = _read_meta(d / PROJECT_FILE)
    data_dir = _resolve_data_dir(d, meta)
    images, videos = _media_lists(data_dir)
    return {
        "project_dir": str(d),
        "data_dir":    str(data_dir),
        "meta":        meta,
        "meta_error":  meta_error,
        "images":      images,
        "videos":      videos,
        "image_count": len(images),
        "video_count": len(videos),
    }


log.info("Proje kök dizini (yazılabilir): %s", _projects_root())
log.info("Veri kök dizini (salt okunur): %s", _data_root())


# ── Projeler (PROJECTS_ROOT) ──────────────────────────────────

@router.get("/projects/list")
def list_projects(base_dir: Optional[str] = Query(None), _user=Depends(auth.get_current_user)):
    """Proje klasörlerini listele (varsayılan: PROJECTS_ROOT). Her satır: ad, yol, veri klasörü,
    görsel/video sayısı, son kayıt zamanı."""
    base = _safe_path(base_dir or "")
    if not base.exists():
        raise HTTPException(404, f"Klasör bulunamadı: {base_dir or str(base)}")
    result = []
    for p in sorted(base.iterdir()):
        if not p.is_dir() or p.name.startswith("."):
            continue
        pf = p / PROJECT_FILE
        meta, _ = _read_meta(pf)
        data_dir = None
        try:
            data_dir = _resolve_data_dir(p, meta)
        except HTTPException:
            data_dir = None     # veri klasörü taşınmış/silinmiş → sayımlar 0, yine listelenir
        images, videos = _media_lists(data_dir) if data_dir else ([], [])
        result.append({
            "name":        meta.get("name") or p.name,
            "path":        str(p),
            "has_project": pf.exists(),
            "data_dir":    str(data_dir) if data_dir else (meta.get("data_dir") or None),
            "data_missing": data_dir is None,
            "img_count":   len(images),
            "video_count": len(videos),
            "saved_at":    pf.stat().st_mtime if pf.exists() else None,
        })
    return {"projects": result, "base_dir": str(base)}


@router.post("/projects/create")
def create_project(req: ProjectCreateRequest, _user=Depends(auth.get_current_user)):
    """DATA_ROOT altındaki bir veri klasöründen PROJECTS_ROOT/<name> projesi oluşturur
    (project.json: name + data_dir). Aynı adda proje varsa 409."""
    name = (req.name or "").strip()
    if not name or not _NAME_RE.match(name) or name in (".", ".."):
        raise HTTPException(400, "Geçersiz proje adı (harf, rakam, boşluk, - _ . kullanın; en fazla 80 karakter).")
    data_dir = _safe_data_path(req.data_dir)
    if not data_dir.exists() or not data_dir.is_dir():
        raise HTTPException(404, f"Veri klasörü bulunamadı: {req.data_dir}")
    d = _safe_path(str(_projects_root() / name))
    pf = d / PROJECT_FILE
    if pf.exists():
        raise HTTPException(409, f"Bu adda bir proje zaten var: {name}")
    try:
        d.mkdir(parents=True, exist_ok=True)
        meta = {"name": name, "data_dir": str(data_dir), "created_at": time.time(),
                "created_by": getattr(_user, "username", None)}
        pf.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError as e:
        raise HTTPException(500, f"Proje klasörü oluşturulamadı: {e}")
    log.info("Proje oluşturuldu: %s → veri %s (%s)", d, data_dir, getattr(_user, "username", "?"))
    return _open_payload(d)


@router.post("/projects/open")
def open_project(req: ProjectOpenRequest, _user=Depends(auth.get_current_user)):
    """Proje klasörünü aç: project.json + veri klasöründeki görsel/video listesi."""
    d = _safe_path(req.project_dir)
    if not d.exists():
        raise HTTPException(404, f"Klasör bulunamadı: {req.project_dir}")
    return _open_payload(d)


@router.post("/projects/save")
def save_project(req: ProjectSaveRequest, _user=Depends(auth.get_current_user)):
    """Proje verilerini klasördeki project.json dosyasına kaydet (yalnız PROJECTS_ROOT altında).
    Mevcut kayıttaki data_dir/created_* alanları istemci göndermese de korunur."""
    d = _safe_path(req.project_dir)
    if not d.exists():
        d.mkdir(parents=True, exist_ok=True)
    pf = d / PROJECT_FILE
    data = dict(req.project or {})
    old, _ = _read_meta(pf)
    for k in ("data_dir", "created_at", "created_by"):
        if k not in data and old.get(k) is not None:
            data[k] = old[k]
    if data.get("data_dir"):
        _safe_data_path(data["data_dir"])     # kök dışı veri yolu kaydedilemez
    try:
        pf.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"saved": True, "path": str(pf)}
    except Exception as e:
        raise HTTPException(500, f"Kaydetme hatası: {e}")


# ── Veri (DATA_ROOT, salt okunur) ─────────────────────────────

@router.get("/projects/browse")
def browse_dir(path: str = Query(default=""), _user=Depends(auth.get_current_user)):
    """Veri gezgini — YALNIZ DATA_ROOT altında. Boş path → kök. Alt klasörler görsel/video
    sayılarıyla, dosyalar görsel/video olarak listelenir."""
    root = _data_root()
    p = _safe_data_path(path)
    if not p.exists() or not p.is_dir():
        raise HTTPException(404, f"Klasör bulunamadı: {path or str(root)}")

    dirs, files = [], []
    try:
        for item in sorted(p.iterdir()):
            if item.name.startswith("."):
                continue
            if item.is_dir():
                imgs, vids = _media_lists(item)
                dirs.append({"name": item.name, "path": str(item),
                             "img_count": len(imgs), "video_count": len(vids)})
            elif _is_image(item):
                files.append({"name": item.name, "path": str(item), "size": item.stat().st_size, "kind": "image"})
            elif _is_video(item):
                files.append({"name": item.name, "path": str(item), "size": item.stat().st_size, "kind": "video"})
    except PermissionError:
        pass

    parent = str(p.parent) if p != root else None
    return {
        "path":   str(p),
        "parent": parent,
        "dirs":   dirs,
        "files":  files,
        "img_count":   sum(1 for f in files if f["kind"] == "image"),
        "video_count": sum(1 for f in files if f["kind"] == "video"),
        "has_project": (p / PROJECT_FILE).exists(),
        "root":   str(root),
    }


@router.get("/projects/image")
def serve_image(path: str = Query(...), _user=Depends(auth.get_current_user_flexible)):
    """Sunucudaki bir görseli akıt (DATA_ROOT ya da PROJECTS_ROOT altında).
    `<img src>` başlık gönderemediği için token `?access_token=` ile de kabul edilir."""
    p = _safe_read_path(path)
    if not p.exists() or not p.is_file():
        raise HTTPException(404, f"Görsel bulunamadı: {path}")
    if not _is_image(p):
        raise HTTPException(400, "Desteklenmeyen dosya türü")
    return FileResponse(str(p))


@router.get("/projects/video")
def serve_video(path: str = Query(...), _user=Depends(auth.get_current_user_flexible)):
    """Sunucudaki bir videoyu akıt (Range destekli; tarayıcı kare çıkarırken arar)."""
    p = _safe_read_path(path)
    if not p.exists() or not p.is_file():
        raise HTTPException(404, f"Video bulunamadı: {path}")
    if not _is_video(p):
        raise HTTPException(400, "Desteklenmeyen dosya türü")
    mt, _ = mimetypes.guess_type(str(p))
    return FileResponse(str(p), media_type=mt or "video/mp4", filename=p.name,
                        content_disposition_type="inline")
