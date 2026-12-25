"""
routes_meta.py — Meta / model-dizin uç noktaları
================================================
server.py'den ayrıştırıldı (modülerleştirme). Sağlık, yapılandırma, model
dizini ve model-label uç noktaları. APIRouter olarak export edilir;
server.py `app.include_router(router)` ile bağlar.
"""

import logging
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException

import ai_models      # torch-gated yardımcılar (defensive: runtime'da çözülür)
import auth
import model_registry
from ai_models import _override_coco_names
from model_registry import (
    _get_model_dir, _resolve_model_path, _model_type, _infer_arch_from_name,
)
from schemas import SetModelDirRequest

log = logging.getLogger("labelme")
router = APIRouter()


@router.get("/health")
async def health():
    # Sade sağlık kontrolü — ortam modu ve mutlak model yolu sızdırılmaz
    # (bunlar kimlik gerektiren /config'te kalır). Docker healthcheck yalnız 200 bakar.
    return {
        "status": "ok",
        "version": "12.6.0",
        "device": ai_models.get_device(),  # cuda | cpu
        "timestamp": time.time(),
    }


@router.get("/config")
async def get_config(_user=Depends(auth.get_current_user)):
    d = _get_model_dir()
    return {"model_dir": str(d), "model_dir_exists": d.exists()}


@router.post("/api/set_model_dir")
async def set_model_dir(req: SetModelDirRequest, _user=Depends(auth.get_current_user)):
    p = Path(req.model_dir)
    if not p.exists():
        raise HTTPException(400, f"Dizin bulunamadı: {req.model_dir}")
    model_registry.set_custom_model_dir(str(p))   # _custom_model_dir + env (registry)
    files = [f.name for f in sorted(p.iterdir())
             if f.suffix in (".pt", ".pth")]
    return {"model_dir": str(p), "models": files, "count": len(files)}


@router.get("/models")
async def list_models(_user=Depends(auth.get_current_user)):
    d = _get_model_dir()
    files = []
    if d.exists():
        files = [f.name for f in sorted(d.iterdir())
                 if f.suffix in (".pt", ".pth")]
    return {"models": files, "model_dir": str(d)}


@router.get("/model-labels")
async def get_model_labels(model_name: str, _user=Depends(auth.get_current_user)):
    """Bir modelin label/sınıf isimlerini döndürür.
    Döndürür: { model: str, names: {0: 'label0', 1: 'label1', ...} }
    """
    try:
        resolved = _resolve_model_path(model_name)
        mtype = _model_type(model_name)

        if mtype == "unet":
            # U-Net'in label'ı yok (binary segmentation)
            return {"model": model_name, "names": {0: "foreground"}}

        if mtype == "torch":
            try:
                import torch
                ai_models._register_pickle_classes()
                ckpt = torch.load(resolved, map_location="cpu", weights_only=False)
                if isinstance(ckpt, dict):
                    sd = ai_models._clean_state_dict(ckpt)
                    arch = _infer_arch_from_name(model_name) or ai_models._guess_arch(sd)
                    nc = ai_models._infer_num_classes(sd, arch)
                else:
                    nc = 2
                names = {str(i): str(i) for i in range(nc)}
                return {"model": model_name, "names": names}
            except Exception:
                log.warning("model-labels: Torch checkpoint okunamadı (model=%s)",
                            model_name, exc_info=True)
                return {"model": model_name, "names": {"0": "0", "1": "1"}}

        from ultralytics import YOLO
        m = YOLO(str(resolved))
        names = m.names  # {0: 'sperm', 1: 'dead', ...}
        names = _override_coco_names(names, model_name)
        # int key'leri string'e çevir (JSON uyumluluğu için)
        names_str = {str(k): v for k, v in names.items()}
        return {"model": model_name, "names": names_str}

    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(404, f"Model bulunamadı: {model_name}")
    except Exception:
        # İç hata detayını (dosya yolu, exception mesajı) istemciye sızdırma —
        # yalnız sunucu loguna yaz. Frontend zaten 4xx/5xx'i boş etiketle ele alır.
        log.exception("model-labels beklenmeyen hata (model=%s)", model_name)
        raise HTTPException(500, "Model etiketleri okunamadı.")
