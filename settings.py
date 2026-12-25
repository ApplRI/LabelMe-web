"""
settings.py — Ortam (env) tabanlı yapılandırma
==============================================
server.py'den ayrıştırıldı (modülerleştirme — saf taşıma, davranış değişmedi).
Tüm LABELME_* env değişkenleri ve CORS/origin mantığı tek yerde toplanır.
"""

import os
from pathlib import Path
from typing import List
from urllib.parse import urlparse


# ── Ortam ─────────────────────────────────────────────────────
ENV = os.environ.get("LABELME_ENV", "development").lower()
IS_PRODUCTION = ENV == "production"

# ── Loglama ───────────────────────────────────────────────────
LOG_LEVEL = os.environ.get("LABELME_LOG_LEVEL", "INFO").upper()

# ── Bellek / güvenlik sınırları ───────────────────────────────
# /api/track tek istekte taşınabilecek azami ham kare sayısı.
MAX_TRACK_FRAMES = int(os.environ.get("LABELME_MAX_TRACK_FRAMES", "6000"))
# Decompression-bomb koruması (PIL Image.MAX_IMAGE_PIXELS'e atanır).
MAX_IMAGE_PIXELS = int(os.environ.get("LABELME_MAX_IMAGE_PIXELS", str(64_000_000)))
# Azami istek gövdesi (RAM DoS koruması). base64 görüntü/kare gövdeleri büyük
# olabildiği için cömert varsayılan (2048 MB — 4K video dosyası yüklemeleri için); çok-GB'lık saldırı gövdelerini engeller.
# /api/track ayrıca MAX_TRACK_FRAMES ile sınırlı. 0 → kapalı.
MAX_BODY_BYTES = int(os.environ.get("LABELME_MAX_BODY_MB", "2048")) * 1024 * 1024


# ── Dosya sandbox kök dizini ──────────────────────────────────
def projects_root() -> Path:
    """Kullanıcı projelerinin (project.json, yazılabilir) kökü. Set edilmezse home."""
    return Path(os.environ.get("LABELME_PROJECTS_ROOT", str(Path.home()))).resolve()


def data_root() -> Path:
    """Ham veri (görsel/video) kökü — uygulama buraya asla yazmaz. Set edilmezse projects_root
    (eski tek-kök davranışı: görseller proje klasöründe)."""
    v = os.environ.get("LABELME_DATA_ROOT")
    return Path(v).resolve() if v else projects_root()


# ── CORS ──────────────────────────────────────────────────────
def _normalize_origin(origin: str) -> str:
    """CORS için origin değerini normalize eder."""
    o = (origin or "").strip().rstrip("/")
    if not o:
        return ""
    if o.startswith("http://") or o.startswith("https://"):
        parsed = urlparse(o)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
    return o


def cors_origins_from_env() -> List[str]:
    """
    LABELME_ALLOWED_ORIGINS:
      Virgülle ayrılmış origin listesi.
      Örnek: https://site.com,https://www.site.com,http://localhost:3000
      '*' kullanırsanız tüm originlere izin verilir (geliştirme için).
    """
    raw = os.environ.get("LABELME_ALLOWED_ORIGINS", "")
    if raw.strip() == "*":
        return ["*"]
    if raw.strip():
        origins = [_normalize_origin(x) for x in raw.split(",")]
        origins = [x for x in origins if x]
        if origins:
            return sorted(set(origins))

    # Varsayılan: lokal geliştirme + production hilab domainleri.
    # Eski ngrok/loca.lt URL'leri kaldırıldı — yanlışlıkla izin verilmesini önler.
    # LABELME_ALLOWED_ORIGINS env değişkeni varsa bu liste yerine o kullanılır.
    return [
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://www.hilab.yildiz.edu.tr",
        "http://www.hilab.yildiz.edu.tr",
        "https://hilab.yildiz.edu.tr",
        "http://hilab.yildiz.edu.tr",
    ]


ALLOWED_ORIGINS = cors_origins_from_env()
