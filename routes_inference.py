"""
routes_inference.py — AI çıkarım (inference) uç noktaları
=========================================================
server.py'den ayrıştırıldı (modülerleştirme). detect/track/metrics/classify/
segment + görüntü çözme (_decode_image). Tümü senkron `def` →
FastAPI thread havuzunda çalışır (event loop bloke olmaz). Tüm uç noktalar
JWT auth gerektirir (Depends auth.get_current_user).
"""

import base64
import io
import logging
from contextlib import contextmanager
from typing import Any, Dict, List, Optional
import os

from PIL import Image

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

import ai_models
import auth
import casa
import settings
from ai_models import run_track
from model_registry import (
    _resolve_model_path, _model_type, _infer_arch_from_name,
    _load_yolo_detect, _load_yolo_track, _load_yolo_classify, _load_unet, _load_torch,
    _yolo_classify_cache, get_model_classes,
)
from schemas import (
    DetectRequest, TrackRequest, MetricsRequest,
    ClassifyRequest, ClassifyBatchRequest, SegmentRequest,
)

log = logging.getLogger("labelme")
router = APIRouter()

# Limitler settings.py'de.
_MAX_TRACK_FRAMES = settings.MAX_TRACK_FRAMES
# Decompression-bomb koruması: PIL, 2×MAX_IMAGE_PIXELS aşılınca DecompressionBombError.
Image.MAX_IMAGE_PIXELS = settings.MAX_IMAGE_PIXELS


@contextmanager
def _inference_errors(op_label: str, error_detail: str):
    """Tüm inference uç noktalarının ortak hata zarfı:
      FileNotFoundError → 404, HTTPException olduğu gibi geçer (404/400/413 korunur),
      beklenmeyen hata → 500 (tam iz loglanır, istemciye sızdırılmaz).
    """
    try:
        yield
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except HTTPException:
        raise
    except Exception:
        log.exception("%s başarısız", op_label)
        raise HTTPException(500, error_detail)


def _decode_image(b64: str) -> Image.Image:
    try:
        return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
    except Image.DecompressionBombError:
        raise HTTPException(413, "Görüntü çok büyük (olası decompression bomb).")
    except HTTPException:
        raise
    except Exception:
        # Bozuk/eksik base64, kesik JPEG, tanınmayan format → net 400 (jenerik 500 değil).
        raise HTTPException(400, "Geçersiz görüntü verisi (base64 çözülemedi).")


@router.post("/api/detect")
def detect(req: DetectRequest, _user=Depends(auth.get_current_user)):
    """
    YOLO detect tespiti.
    Masaüstü runYolo() → YoloModel.runModel(imagePath) ile aynı.
    Döndürür: {detections:[{x1,y1,x2,y2,label,conf}], count}
    """
    with _inference_errors("detect", "Tespit sırasında sunucu hatası."):
        log.info("detect · model=%s · conf=%s", req.model_name, req.confidence)
        resolved = _resolve_model_path(req.model_path)
        pil_img  = _decode_image(req.image_b64)
        log.debug("detect · görüntü boyutu=%s", pil_img.size)

        mtype = _model_type(req.model_name)
        if mtype == "unet":
            raise HTTPException(400, "U-Net modelleri /api/segment kullanmalıdır.")
        if mtype == "torch":
            raise HTTPException(400, "Torch sınıflandırıcıları /api/classify kullanmalıdır.")

        try:
            model = _load_yolo_detect(resolved)
        except ValueError as e:
            raise HTTPException(400, str(e))

        dets  = model.run(pil_img, req.confidence, iou=req.iou, imgsz=req.imgsz)
        return {"detections": dets, "count": len(dets)}


# ── Parçalı takip oturumları ───────────────────────────────────
# session_id → {"cells": {cell_id: {"cell_id", "frames": [...]}}, "frames": int, "ts": float}
# Tek tracker örneği (model başına) olduğundan oturumlar KİLİT ile sıralanır; yarım kalan
# oturumlar 30 dk sonra düşer.
import threading as _threading
import time as _time
_TRACK_SESSIONS: Dict[str, Dict[str, Any]] = {}
_TRACK_LOCK = _threading.Lock()
_TRACK_SESSION_TTL = 30 * 60


def _track_sessions_gc(now: float) -> None:
    for sid in [k for k, v in _TRACK_SESSIONS.items() if now - v["ts"] > _TRACK_SESSION_TTL]:
        _TRACK_SESSIONS.pop(sid, None)


def _merge_cells(store: Dict[int, Dict[str, Any]], cells) -> None:
    for c in cells:
        gid = int(c["cell_id"])
        slot = store.setdefault(gid, {"cell_id": gid, "frames": []})
        slot["frames"].extend(c["frames"])


@router.post("/api/track")
def track(req: TrackRequest, _user=Depends(auth.get_current_user)):
    """
    Çok-nesne takibi — YOLO + ultralytics .track() (BoT-SORT).
    Masaüstü runYoloTrack() ile birebir: kimlik-korumalı yörüngeler üretir.
    """
    with _inference_errors("track", "Takip sırasında sunucu hatası."):
        n = len(req.frames_b64)
        log.info("track · model=%s · kare=%d · fps %s→%s",
                 req.model_name, n, req.src_fps, req.target_fps)
        if n == 0:
            raise HTTPException(400, "frames_b64 boş — en az 1 kare gerekir.")
        if n > _MAX_TRACK_FRAMES:
            raise HTTPException(
                413,
                f"Çok fazla kare ({n} > {_MAX_TRACK_FRAMES}). Videoyu kısaltın, "
                f"kaynak FPS'i düşürün ya da sunucuda LABELME_MAX_TRACK_FRAMES'i artırın.",
            )

        resolved = _resolve_model_path(req.model_path)
        # AYRI track örneği: .track(persist=True) detect modelini kirletmesin diye
        # (aksi halde track sonrası /api/detect 53 → 1'e düşüyordu).
        model = _load_yolo_track(resolved)

        # FPS normalizasyonu: 30 FPS video → 10 FPS işleme
        keep = casa.downsample_indices(n, req.src_fps, req.target_fps)
        # Bellek güvenliği: kareleri tek tek (lazy) çöz — tüm kareleri aynı anda
        # belleğe açmak yerine run_track akış halinde işler (peak RAM ≈ 1 kare).
        frames_iter = (_decode_image(req.frames_b64[i]) for i in keep)

        # Tespit conf'u (slider) takibe de uygulanır → iz sayısı ≈ tespit sayısı.
        # Düşük-eşikli ByteTrack (bytetrack_sperm.yaml) sayesinde her tespit edilen
        # sperm iz açabilir; "kaç sperm" kararını bu conf belirler (ör. 0.30→~60 iz).
        if (req.tracker or "bytetrack_sperm") not in ai_models.TRACKER_METHODS:
            raise HTTPException(400, f"Bilinmeyen takip yöntemi: {req.tracker}")
        log.info("track · tracker=%s · params=%s · iou=%s · imgsz=%s · session=%s chunk=%s final=%s",
                 req.tracker, req.tracker_params, req.iou, req.imgsz,
                 req.session_id, req.chunk_index, req.final)

        # ── Parçalı gönderim ──
        if req.session_id:
            if req.src_fps != req.target_fps:
                raise HTTPException(400, "Parçalı takipte src_fps ve target_fps eşit olmalı (istemci seyreltir).")
            with _TRACK_LOCK:
                now = _time.time()
                _track_sessions_gc(now)
                first = (req.chunk_index == 0)
                sess = _TRACK_SESSIONS.get(req.session_id)
                if first or sess is None:
                    if not first:
                        raise HTTPException(409, "Takip oturumu bulunamadı (zaman aşımı?) — takibi yeniden başlatın.")
                    sess = _TRACK_SESSIONS[req.session_id] = {"cells": {}, "frames": 0, "ts": now}
                cells = run_track(model, frames_iter, conf=req.confidence,
                                  frame_rate=int(round(req.target_fps)),
                                  tracker=req.tracker, tracker_params=req.tracker_params,
                                  iou=req.iou, imgsz=req.imgsz,
                                  reset=first, frame_offset=req.frame_offset)
                _merge_cells(sess["cells"], cells)
                sess["frames"] += n
                sess["ts"] = _time.time()
                if not req.final:
                    return {"ok": True, "session_id": req.session_id, "chunk_index": req.chunk_index,
                            "frames_done": sess["frames"], "tracks_so_far": len(sess["cells"])}
                merged = _TRACK_SESSIONS.pop(req.session_id)
            cells = [merged["cells"][k] for k in sorted(merged["cells"])]
            for c in cells:
                c["frames"].sort(key=lambda f: f["frame"])
            total_frames = merged["frames"]
        else:
            cells = run_track(model, frames_iter, conf=req.confidence,
                              frame_rate=int(round(req.target_fps)),
                              tracker=req.tracker, tracker_params=req.tracker_params,
                              iou=req.iou, imgsz=req.imgsz)
            total_frames = len(keep)
        log.info("track · takip edilen hücre sayısı: %d (kare %d)", len(cells), total_frames)

        resp: Dict[str, Any] = {
            "fps": req.target_fps,
            "frame_count": total_frames,
            "cells": cells,
            "count": len(cells),
        }
        if req.calibration_factor and req.calibration_factor > 0:
            metrics_out = casa.compute_metrics_for_cells(
                cells, req.target_fps, req.calibration_factor, req.grade_params)
            resp["metrics"] = metrics_out
            # Hangi kalibrasyonun kullanıldığını ve kaç yörüngenin (tek-kareli)
            # metrik dışı bırakıldığını bildir — sessiz veri kaybını önler.
            resp["calibration_factor"] = req.calibration_factor
            resp["metrics_skipped"] = len(cells) - len(metrics_out)
        return resp


def _sample_video_frames(path: str, target_fps: float, max_frames: int):
    """Videoyu açar; hedef FPS'e göre kare indekslerini seçer (idx = round(k·src/target)).
    Döndürür: (src_fps, n_frames, width, height, seçilen indeksler listesi)."""
    import cv2
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise HTTPException(400, "Video açılamadı (desteklenmeyen biçim veya bozuk dosya).")
    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0) or float(target_fps)
    n_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    cap.release()
    step = src_fps / float(target_fps) if target_fps and target_fps > 0 else 1.0
    if step < 1.0:
        step = 1.0
    idxs: List[int] = []
    k = 0
    while len(idxs) < max_frames:
        idx = int(round(k * step))
        if n_frames and idx >= n_frames:
            break
        if not n_frames and k > 100000:
            break
        idxs.append(idx)
        k += 1
    return src_fps, n_frames, w, h, idxs


def _iter_video_frames(path: str, wanted: List[int]):
    """Videoyu sırayla okur, yalnız istenen indeksleri PIL RGB olarak üretir (bellek ≈ 1 kare)."""
    import cv2
    want = set(wanted)
    last = max(wanted) if wanted else -1
    cap = cv2.VideoCapture(path)
    i = 0
    try:
        while i <= last:
            ok = cap.grab()
            if not ok:
                break
            if i in want:
                ok, fr = cap.retrieve()
                if not ok:
                    break
                yield Image.fromarray(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
            i += 1
    finally:
        cap.release()


async def _video_source(file, server_path: Optional[str]):
    """Video kaynağı: yüklenen dosya (geçici dosyaya yazılır) YA DA sunucudaki yol
    (`server_path`; DATA_ROOT/PROJECTS_ROOT altında olmalı — sunucu projelerinde video
    yeniden yüklenmez). Döndürür: (yol, geçici_mi, görünen_ad, boyut)."""
    import tempfile
    if server_path:
        import routes_files
        p = routes_files._safe_read_path(server_path)
        if not p.exists() or not p.is_file():
            raise HTTPException(404, f"Video bulunamadı: {server_path}")
        if not routes_files._is_video(p):
            raise HTTPException(400, "server_path bir video dosyası değil.")
        return str(p), False, p.name, p.stat().st_size
    if file is None:
        raise HTTPException(400, "file (video) ya da server_path gerekli.")
    suffix = os.path.splitext(file.filename or "")[1].lower() or ".mp4"
    tmp = tempfile.NamedTemporaryFile(prefix="labelme_vid_", suffix=suffix, delete=False)
    size = 0
    try:
        while True:
            chunk = await file.read(4 * 1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            tmp.write(chunk)
    finally:
        tmp.close()
        await file.close()
    return tmp.name, True, file.filename, size


@router.post("/api/track_video")
async def track_video(
    file: Optional[UploadFile] = File(None),
    server_path: Optional[str] = Form(None),         # sunucudaki video (yükleme yerine)
    model_path: str = Form(...),
    model_name: str = Form(...),
    confidence: float = Form(0.25),
    target_fps: float = Form(10.0),
    calibration_factor: Optional[float] = Form(None),
    tracker: str = Form("bytetrack_sperm"),
    tracker_params: Optional[str] = Form(None),      # JSON metni
    iou: Optional[float] = Form(None),
    imgsz: Optional[int] = Form(None),
    max_frames: int = Form(3000),
    grade_params: Optional[str] = Form(None),        # JSON metni {vcl_min, vsl_a, str_min}
    _user=Depends(auth.get_current_user),
):
    """Video dosyasıyla takip: dosya bir kez yüklenir, kareler sunucuda hedef FPS'te
    çıkarılır (idx = round(k·src_fps/target_fps)) ve takip çalışır. Yanıt, /api/track ile
    aynı biçimde cells/metrics + her örneklenen karenin zamanı (frame_times, sn) içerir;
    istemci kendi çıkardığı kareleri bu zamanlara göre eşler."""
    import json as _json
    from starlette.concurrency import run_in_threadpool

    if (tracker or "bytetrack_sperm") not in ai_models.TRACKER_METHODS:
        raise HTTPException(400, f"Bilinmeyen takip yöntemi: {tracker}")
    try:
        tp = _json.loads(tracker_params) if tracker_params else None
        gp = _json.loads(grade_params) if grade_params else None
    except ValueError:
        raise HTTPException(400, "tracker_params / grade_params geçerli JSON değil.")
    max_frames = max(1, min(int(max_frames), _MAX_TRACK_FRAMES))

    src, is_tmp, fname, size = await _video_source(file, server_path)
    try:
        log.info("track_video · model=%s · dosya=%s (%.1f MB)%s · fps=%s · tracker=%s",
                 model_name, fname, size / 1e6, "" if is_tmp else " [sunucu yolu]", target_fps, tracker)

        def _work():
            with _inference_errors("track_video", "Video takibi sırasında sunucu hatası."):
                resolved = _resolve_model_path(model_path)
                model = _load_yolo_track(resolved)
                src_fps, n_frames, w, h, idxs = _sample_video_frames(src, target_fps, max_frames)
                if not idxs:
                    raise HTTPException(400, "Videodan kare okunamadı.")
                log.info("track_video · src_fps=%.3f · toplam kare=%d · örneklenen=%d · %dx%d",
                         src_fps, n_frames, len(idxs), w, h)
                with _TRACK_LOCK:
                    cells = run_track(model, _iter_video_frames(src, idxs), conf=confidence,
                                      frame_rate=int(round(target_fps)), tracker=tracker,
                                      tracker_params=tp, iou=iou, imgsz=imgsz, reset=True)
                log.info("track_video · takip edilen hücre sayısı: %d (kare %d)", len(cells), len(idxs))
                resp: Dict[str, Any] = {
                    "fps": target_fps, "src_fps": src_fps, "frame_count": len(idxs),
                    "video_frames": n_frames, "width": w, "height": h,
                    "frame_times": [round(i / src_fps, 4) for i in idxs],
                    "cells": cells, "count": len(cells),
                }
                if calibration_factor and calibration_factor > 0:
                    metrics_out = casa.compute_metrics_for_cells(cells, target_fps, calibration_factor, gp)
                    resp["metrics"] = metrics_out
                    resp["calibration_factor"] = calibration_factor
                    resp["metrics_skipped"] = len(cells) - len(metrics_out)
                return resp

        return await run_in_threadpool(_work)
    finally:
        if is_tmp:
            try:
                os.unlink(src)
            except OSError:
                pass


@router.post("/api/detect_video")
async def detect_video(
    file: Optional[UploadFile] = File(None),
    server_path: Optional[str] = Form(None),
    model_path: str = Form(...),
    model_name: str = Form(...),
    confidence: float = Form(0.25),
    target_fps: float = Form(10.0),
    iou: Optional[float] = Form(None),
    imgsz: Optional[int] = Form(None),
    max_frames: int = Form(3000),
    _user=Depends(auth.get_current_user),
):
    """Video dosyasıyla KARE KARE TESPİT (takipsiz): dosya bir kez yüklenir, kareler sunucuda
    hedef FPS'te çıkarılır, her kare GPU'da tespit edilir. Yanıt: frame_times (sn) + her kare
    için tespit listesi; istemci kendi karelerini zamana göre eşler."""
    from starlette.concurrency import run_in_threadpool

    max_frames = max(1, min(int(max_frames), _MAX_TRACK_FRAMES))
    src, is_tmp, fname, size = await _video_source(file, server_path)
    try:
        log.info("detect_video · model=%s · dosya=%s (%.1f MB)%s · fps=%s · conf=%s",
                 model_name, fname, size / 1e6, "" if is_tmp else " [sunucu yolu]", target_fps, confidence)

        def _work():
            with _inference_errors("detect_video", "Video tespiti sırasında sunucu hatası."):
                resolved = _resolve_model_path(model_path)
                mtype = _model_type(model_name)
                if mtype in ("unet", "torch"):
                    raise HTTPException(400, "Bu model bir tespit modeli değil.")
                try:
                    model = _load_yolo_detect(resolved)
                except ValueError as e:
                    raise HTTPException(400, str(e))
                src_fps, n_frames, w, h, idxs = _sample_video_frames(src, target_fps, max_frames)
                if not idxs:
                    raise HTTPException(400, "Videodan kare okunamadı.")
                per_frame = []
                total = 0
                for pil in _iter_video_frames(src, idxs):
                    dets = model.run(pil, confidence, iou=iou, imgsz=imgsz)
                    per_frame.append(dets)
                    total += len(dets)
                log.info("detect_video · src_fps=%.3f · örneklenen=%d · toplam tespit=%d", src_fps, len(idxs), total)
                return {
                    "fps": target_fps, "src_fps": src_fps, "frame_count": len(per_frame),
                    "video_frames": n_frames, "width": w, "height": h,
                    "frame_times": [round(i / src_fps, 4) for i in idxs],
                    "frames": per_frame, "count": total,
                }

        return await run_in_threadpool(_work)
    finally:
        if is_tmp:
            try:
                os.unlink(src)
            except OSError:
                pass


@router.post("/api/metrics")
def metrics(req: MetricsRequest, _user=Depends(auth.get_current_user)):
    """CASA kinematik metrikleri — yörünge verisi + kalibrasyon faktöründen."""
    with _inference_errors("metrik hesaplama", "Metrik hesaplama sırasında sunucu hatası."):
        s = req.calibration_factor or 0.37
        results = casa.compute_metrics_for_cells(req.cells, req.fps, s, req.grade_params)
        # Kullanılan kalibrasyon + atlanan (tek-kareli) yörünge sayısını bildir.
        return {
            "metrics": results,
            "count": len(results),
            "calibration_factor": s,
            "skipped": len(req.cells) - len(results),
        }


def _name_classes(resolved: str, result):
    """Modele özel sınıf dosyası (`<model>.classes.txt`) varsa class_idx → ad çevirir:
    `class_name` eklenir, `label` da bu adla değişir. Dosya yoksa sonuç aynen döner."""
    if not isinstance(result, dict):
        return result
    idx = result.get("class_idx")
    if not isinstance(idx, int):
        return result
    names = get_model_classes(resolved)
    if names and 0 <= idx < len(names) and names[idx]:
        return {**result, "label": names[idx], "class_name": names[idx]}
    return result


@router.post("/api/classify")
def classify(req: ClassifyRequest, _user=Depends(auth.get_current_user)):
    """Sınıflandırma — YOLO classify / YOLO detect (yedek) / Torch classifier."""
    with _inference_errors("classify", "Sınıflandırma sırasında sunucu hatası."):
        log.info("classify · model=%s · arch=%s", req.model_name, req.arch)
        resolved = _resolve_model_path(req.model_path)
        pil_img  = _decode_image(req.image_b64)

        # Crop — masaüstü ile aynı mantık
        if req.crop:
            x1 = int(req.crop.get("x1", 0))
            y1 = int(req.crop.get("y1", 0))
            x2 = int(req.crop.get("x2", pil_img.width))
            y2 = int(req.crop.get("y2", pil_img.height))
            if x2 > x1 and y2 > y1:
                pil_img = pil_img.crop((x1, y1, x2, y2))

        mtype = _model_type(req.model_name)
        log.debug("classify · model tipi=%s", mtype)
        confidence = getattr(req, 'confidence', 0.5) or 0.5

        if mtype == "yolo_detect":
            detect_model = _load_yolo_detect(resolved)
            dets = detect_model.run(pil_img, confidence)
            log.debug("classify · detect (doğrudan) sonuç: %d tespit", len(dets))
            return {"detections": dets, "count": len(dets)}
        elif mtype == "yolo_classify":
            # Boya/Motility — önce classify dene, başarısız olursa detect dene
            try:
                model  = _load_yolo_classify(resolved)
                result = model.run(pil_img)
                log.debug("classify · sonuç: %s", result)
                return _name_classes(resolved, result)
            except ValueError as ve:
                # Model 'classify' görevi değil — detect olarak yeniden dene
                log.warning("classify · YoloClassifier uygun değil (%s), detect'e düşülüyor", ve)
                # Cache'den eski yanlış girişi temizle
                _yolo_classify_cache.pop(resolved, None)
                detect_model = _load_yolo_detect(resolved)
                dets = detect_model.run(pil_img, confidence)
                log.debug("classify · detect (yedek) sonuç: %d tespit", len(dets))
                return {"detections": dets, "count": len(dets)}
        elif mtype == "torch" or req.arch:
            arch   = req.arch or _infer_arch_from_name(req.model_name)
            model  = _load_torch(resolved, arch)
            result = model.run(pil_img)
        else:
            # Bilinmiyor — masaüstü selectClassifierModel() sırasıyla dener.
            # YALNIZ "classify görevi değil" (ValueError) durumunda Torch'a düş;
            # MemoryError/bozuk-model gibi gerçek hatalar yutulmadan yükselsin
            # (aksi halde yanlış model sessizce yüklenip yanlış sonuç üretirdi).
            try:
                model  = _load_yolo_classify(resolved)
                result = model.run(pil_img)
            except ValueError as ve:
                log.warning("classify · YoloClassifier uygun değil (%s), Torch'a düşülüyor", ve)
                _yolo_classify_cache.pop(resolved, None)
                model  = _load_torch(resolved, req.arch)
                result = model.run(pil_img)

        return _name_classes(resolved, result)


@router.post("/api/classify_batch")
def classify_batch(req: ClassifyBatchRequest, _user=Depends(auth.get_current_user)):
    """Toplu sınıflandırma — tek görüntü, birden çok kırpma, tek istek.

    Görüntü bir kez çözülür, model bir kez alınır ve kırpmalar parti halinde
    (GPU'da tek forward) sınıflandırılır. Sonuç sırası `crops` sırasıyla aynıdır;
    her kayıtta istemcinin verdiği `id` geri döner. Geçersiz kırpma (alanı sıfır)
    için `error` alanı dolu döner, diğerleri etkilenmez.
    """
    with _inference_errors("classify_batch", "Toplu sınıflandırma sırasında sunucu hatası."):
        n = len(req.crops or [])
        log.info("classify_batch · model=%s · arch=%s · crops=%d", req.model_name, req.arch, n)
        if n == 0:
            raise HTTPException(400, "crops boş: en az bir kırpma gerekli.")
        if n > 2000:
            raise HTTPException(413, f"Çok fazla kırpma ({n}); tek istekte en fazla 2000.")
        resolved = _resolve_model_path(req.model_path)
        pil_img  = _decode_image(req.image_b64)
        W, H = pil_img.width, pil_img.height

        crops_img, order, results = [], [], [None] * n
        for i, c in enumerate(req.crops):
            cid = c.get("id", i)
            x1 = max(0, int(c.get("x1", 0)));      y1 = max(0, int(c.get("y1", 0)))
            x2 = min(W, int(c.get("x2", W)));      y2 = min(H, int(c.get("y2", H)))
            if x2 <= x1 or y2 <= y1:
                results[i] = {"id": cid, "error": "geçersiz kırpma (alan sıfır)"}
                continue
            crops_img.append(pil_img.crop((x1, y1, x2, y2)))
            order.append((i, cid))

        mtype = _model_type(req.model_name)
        if mtype == "yolo_detect":
            raise HTTPException(400, "Bu model bir tespit (detect) modeli; toplu sınıflandırma "
                                     "yalnız sınıflandırıcı modellerle çalışır.")
        preds: list = []
        if crops_img:
            if mtype == "torch" or req.arch:
                model = _load_torch(resolved, req.arch or _infer_arch_from_name(req.model_name))
                preds = model.run_batch(crops_img)
            else:
                try:
                    model = _load_yolo_classify(resolved)
                    preds = model.run_batch(crops_img)
                except ValueError as ve:
                    log.warning("classify_batch · YoloClassifier uygun değil (%s), Torch'a düşülüyor", ve)
                    _yolo_classify_cache.pop(resolved, None)
                    model = _load_torch(resolved, req.arch)
                    preds = model.run_batch(crops_img)
        for (i, cid), pr in zip(order, preds):
            results[i] = {"id": cid, **_name_classes(resolved, pr)}
        return {"results": results, "count": len(preds), "skipped": n - len(preds)}


@router.post("/api/segment")
def segment(req: SegmentRequest, _user=Depends(auth.get_current_user)):
    """U-Net segmentasyon (masaüstü segmentAndAddPolygon() ile birebir)."""
    with _inference_errors("segment", "Segmentasyon sırasında sunucu hatası."):
        log.info("segment · model=%s", req.model_name)
        resolved = _resolve_model_path(req.model_path)
        pil_img  = _decode_image(req.image_b64)

        model    = _load_unet(resolved)
        segments = model.predict_to_polygons(pil_img, threshold=req.threshold,
                                             min_area=req.min_area, simplify=req.simplify)

        log.debug("segment · %d segment üretildi", len(segments))
        return {"segments": segments, "count": len(segments)}
