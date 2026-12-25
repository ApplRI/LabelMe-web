"""
LabelMe-YTU Web — FastAPI Backend Server  v2.0
===============================================
Masaüstü uygulaması (labelme-ytu-main) ile birebir aynı model mantığı.

Bu dosya artık yalnız UYGULAMA MONTAJCISIDIR (modülerleştirme sonrası):
uygulama oluşturma, middleware, lifespan, statik servis ve router include.
İş mantığı modüllere ayrıştırıldı:
    settings.py          → ortam/CORS/limit yapılandırması
    schemas.py           → Pydantic istek modelleri
    ai_models.py         → model sarmalayıcı sınıfları (YOLO/Torch/U-Net)
    model_registry.py    → yükleyiciler + cache + model-dizin çözümü
    casa.py              → CASA kinematik metrikleri
    routes_meta.py       → /health /config /models /model-labels /api/set_model_dir
    routes_inference.py  → /api/detect /track /metrics /classify /segment
    routes_files.py      → /projects/* (sandbox'lı dosya gezgini)
    auth.py projects.py file_routes.py → DB tabanlı kullanıcı/proje API'si

Çalıştırma:
    uvicorn server:app --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import logging
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import settings  # ortam/CORS/limit yapılandırması

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse
from starlette.requests import Request as _Request
from starlette.responses import JSONResponse as _JSONResponse

import model_registry  # lifespan'de model dizinini loglamak için


# ══════════════════════════════════════════════════════════════
#  LOGLAMA  (seviye LABELME_LOG_LEVEL ile; varsayılan INFO)
# ══════════════════════════════════════════════════════════════
_LOG_LEVEL = settings.LOG_LEVEL


def _setup_logging() -> logging.Logger:
    """'labelme' logger'ını kurar ve döndürür."""
    logger = logging.getLogger("labelme")
    logger.setLevel(getattr(logging, _LOG_LEVEL, logging.INFO))
    # uvicorn --reload ile modül yeniden yüklenirse handler'ın kopyalanmasını önle.
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter(
            fmt="%(asctime)s │ %(levelname)-7s │ %(name)s │ %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        ))
        logger.addHandler(handler)
    # uvicorn'un kök logger'ına yeniden yayınlama → satırların ikiye katlanmasını önler.
    logger.propagate = False
    return logger


log = _setup_logging()


# ══════════════════════════════════════════════════════════════
#  FASTAPI APP
# ══════════════════════════════════════════════════════════════
@asynccontextmanager
async def _lifespan(app: FastAPI):
    """Sunucu başlangıç/kapanış logları — uvicorn'la aynı an akışında."""
    log.info("LabelMe-YTU Backend v%s başlatıldı (log seviyesi: %s)",
             app.version, _LOG_LEVEL)
    try:
        log.info("Model dizini: %s", model_registry._get_model_dir())
        import ai_models
        log.info("Hesaplama aygıtı: %s (LABELME_DEVICE=%s)", ai_models.get_device(), os.environ.get("LABELME_DEVICE", "auto"))
    except Exception:
        log.warning("Model dizini çözümlenemedi", exc_info=True)
    # Varsayılan kullanıcıları başlangıçta TEK SEFER tohumla (eskiden her login'de
    # çalışıp eşzamanlı isteklerde çift-insert yarışına yol açıyordu).
    try:
        import auth, db
        _seed_session = db.SessionLocal()
        try:
            auth._ensure_default_users(_seed_session)
        finally:
            _seed_session.close()
    except Exception:
        log.warning("Varsayılan kullanıcı tohumlaması başlangıçta yapılamadı", exc_info=True)
    yield
    log.info("LabelMe-YTU Backend kapatılıyor")


# Üretimde interaktif API dokümanları (/docs, /redoc, /openapi.json) kapatılır —
# kimliksiz keşif yüzeyini (tüm uç noktalar + şemalar) daraltır.
_docs_kwargs = (
    {"docs_url": None, "redoc_url": None, "openapi_url": None}
    if settings.IS_PRODUCTION else {}
)
app = FastAPI(title="LabelMe-YTU Server", version="2.0.0", lifespan=_lifespan, **_docs_kwargs)


# ── Middleware: CORS + GZip ───────────────────────────────────
ALLOWED_ORIGINS = settings.ALLOWED_ORIGINS
log.info("CORS: %d origin izinli", len(ALLOWED_ORIGINS))
log.debug("CORS izinli origin listesi: %s", ALLOWED_ORIGINS)

# Güvenlik: wildcard origin ("*") ile allow_credentials=True kombinasyonu tarayıcı
# spesifikasyonunca geçersiz ve güvensizdir. Origin listesinde "*" varsa kimlik
# bilgisi (cookie/Authorization) paylaşımını kapat.
_allow_credentials = "*" not in ALLOWED_ORIGINS
if not _allow_credentials:
    log.warning("CORS origin listesi '*' içeriyor → allow_credentials kapatıldı.")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Yanıt sıkıştırma — track/metrics gibi büyük JSON yanıtlarını küçültür (>1KB).
app.add_middleware(GZipMiddleware, minimum_size=1000)


# İstek gövdesi boyut sınırı (RAM DoS koruması): Content-Length sınırı aşan istekler
# işlenmeden 413 ile reddedilir (çok-GB'lık base64 gövdeleri belleğe açılmadan durur).
_MAX_BODY = settings.MAX_BODY_BYTES


@app.middleware("http")
async def _limit_body_size(request: _Request, call_next):
    if _MAX_BODY > 0:
        cl = request.headers.get("content-length")
        if cl is not None:
            try:
                if int(cl) > _MAX_BODY:
                    return _JSONResponse(
                        {"detail": f"İstek gövdesi çok büyük (> {_MAX_BODY // (1024*1024)} MB)."},
                        status_code=413,
                    )
            except ValueError:
                pass
    return await call_next(request)


# ── Router'lar ────────────────────────────────────────────────
# AI / dosya / meta uç noktaları (modülerleştirme sonrası ayrı dosyalarda).
import routes_meta
import routes_inference
import routes_files
app.include_router(routes_meta.router)
app.include_router(routes_inference.router)
app.include_router(routes_files.router)

# DB tabanlı kullanıcı/proje API'si.
try:
    import auth
    import projects
    import file_routes
    app.include_router(auth.router)
    app.include_router(projects.router)
    app.include_router(file_routes.router)
    import routes_settings  # analiz varsayılanları (DB tabanlı) — auth gerektirir
    app.include_router(routes_settings.router)
    import routes_models    # model dosyası yükleme/silme (admin) — auth gerektirir
    app.include_router(routes_models.router)
    log.info("Router'lar yüklendi: meta, inference, files, auth, projects, dbfiles")
except ImportError as e:
    # Auth/DB router'ları artık zorunlu: inference + /projects/* uç noktaları bu
    # katmana bağımlı (Depends auth.get_current_user). Yüklenemezse sessiz
    # "degraded/auth'suz" modda devam etmek YERİNE açıkça çök (fail-closed).
    log.critical("DB/auth router'ları yüklenemedi — güvenli başlatma için durduruluyor: %s", e)
    sys.exit(1)


# ══════════════════════════════════════════════════════════════
#  FRONTEND STATIC FILE SERVING
# ══════════════════════════════════════════════════════════════
_STATIC_DIR = Path(__file__).parent

app.mount("/css", StaticFiles(directory=str(_STATIC_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(_STATIC_DIR / "js")), name="js")
app.mount("/brand", StaticFiles(directory=str(_STATIC_DIR / "brand")), name="brand")  # logo/banner/favicon


@app.get("/", response_class=HTMLResponse)
def serve_index():
    """Ana sayfa — index.html'i döndür."""
    index_path = _STATIC_DIR / "index.html"
    return HTMLResponse(content=index_path.read_text(encoding="utf-8"), status_code=200)


# ── Ana çalıştırma ────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn
    # reload yalnız geliştirmede; üretimde (LABELME_ENV=production) kapalı.
    _dev = os.environ.get("LABELME_ENV", "development").lower() != "production"
    log.info("LabelMe-YTU Web — Backend v2.0")
    log.info("Adres   : http://localhost:8000")
    log.info("API Dok.: http://localhost:8000/docs")
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=_dev)
