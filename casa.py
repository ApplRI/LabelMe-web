"""
casa.py — CASA kinematik metrik hesaplama + FPS normalizasyonu
================================================================
Masaüstü referans uygulaması (labelme-ytu/app.py) ve görev tanımındaki
matematiksel tanımlarla BİREBİR uyumlu metrikler.

Tüm metrikler piksel→mikrometre kalibrasyon faktörü `s` (µm/piksel) ile
ölçeklenir ve dt = 1/fps (saniye) üzerinden hıza çevrilir.

Metrikler (her hücre yörüngesi için):
  VCL      : eğrisel hız   = toplam yay uzunluğu / gözlem süresi
  VSL      : düz çizgi hızı = |P0→PN| / gözlem süresi
  VAP      : ortalama yol hızı = smooth yol uzunluğu / gözlem süresi
  ALH_mean : ham yolun smooth yoldan ortalama sapması
  ALH_max  : ham yolun smooth yoldan maksimum sapması
  BCF      : beat-cross frekansı = ham yolun smooth yolu kesme sayısı / süre (Hz)
  STR, LIN : doğrusallık oranları
  grade    : WHO motilite sınıfı (Grade A/B/C/D)
"""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple


# ── Yörünge yumuşatma (moving-average low-pass), masaüstü k=15 ──
def smooth_path(points: List[Tuple[float, float]], k: int = 15) -> List[Tuple[float, float]]:
    """Hareketli ortalama düşük-geçiren filtre. Uç noktalar korunur (masaüstü ile aynı)."""
    n = len(points)
    if n <= 2:
        return list(points)
    sm = [points[0]]
    for i in range(1, n - 1):
        s = max(0, i - k)
        e = min(n, i + k + 1)
        seg = points[s:e]
        sx = sum(p[0] for p in seg) / len(seg)
        sy = sum(p[1] for p in seg) / len(seg)
        sm.append((sx, sy))
    sm.append(points[-1])
    return sm


def _path_length(points: List[Tuple[float, float]]) -> float:
    d = 0.0
    for i in range(1, len(points)):
        d += math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
    return d


def _vcl(points, dt, s):
    if len(points) < 2:
        return 0.0
    return (_path_length(points) / ((len(points) - 1) * dt)) * s


def _vsl(points, dt, s):
    if len(points) < 2:
        return 0.0
    disp = math.hypot(points[-1][0] - points[0][0], points[-1][1] - points[0][1])
    return (disp / ((len(points) - 1) * dt)) * s


def _vap(points, dt, s):
    if len(points) < 2:
        return 0.0
    return _vcl(smooth_path(points), dt, s)


def _alh(points, s):
    """ALH ortalama ve maksimum (µm)."""
    if len(points) < 2:
        return 0.0, 0.0
    sp = smooth_path(points)
    devs = [math.hypot(p[0] - q[0], p[1] - q[1]) * s for p, q in zip(points, sp)]
    return (sum(devs) / len(devs)), max(devs)


def _signed_distance(sm_curr, sm_next, raw):
    """Ham noktanın smooth yola göre işaretli sapması (2D cross product).
    Masaüstü get_signed_distance() ile aynı: (vx*dy) - (vy*dx)."""
    vx, vy = sm_next[0] - sm_curr[0], sm_next[1] - sm_curr[1]
    dx, dy = raw[0] - sm_curr[0], raw[1] - sm_curr[1]
    return (vx * dy) - (vy * dx)


def _bcf(points, dt):
    """Beat Cross Frequency (Hz): ham yörüngenin smooth yolu kestiği frekans.
    İşaretli sapmanın işaret değiştirme sayısı / gözlem süresi."""
    if len(points) < 3:
        return 0.0
    sp = smooth_path(points)
    crossings = 0
    prev_sign = 0
    for i in range(len(points) - 1):
        sd = _signed_distance(sp[i], sp[i + 1], points[i])
        sign = 1 if sd > 0 else (-1 if sd < 0 else 0)
        if sign != 0 and prev_sign != 0 and sign != prev_sign:
            crossings += 1
        if sign != 0:
            prev_sign = sign
    obs_time = (len(points) - 1) * dt
    return (crossings / obs_time) if obs_time > 0 else 0.0


def _str(vsl, vap):
    return (vsl / vap) * 100 if vap > 0 else 0.0


def _lin(vsl, vcl):
    return (vsl / vcl) * 100 if vcl > 0 else 0.0


def _wob(vap, vcl):
    """WOB (Wobble) = VAP/VCL × 100 — WHO 2010 zorunlu kinematik metriği."""
    return (vap / vcl) * 100 if vcl > 0 else 0.0


def _mad(points: List[Tuple[float, float]]) -> float:
    """MAD (Mean Angular Displacement) — ardışık yer değiştirme vektörleri arasındaki
    yön değişimlerinin mutlak ortalaması (derece). Düz yüzen sperm ≈ 0, zigzag → büyük."""
    import math
    angles = []
    for i in range(1, len(points)):
        dx = points[i][0] - points[i - 1][0]
        dy = points[i][1] - points[i - 1][1]
        if dx == 0 and dy == 0:
            continue
        angles.append(math.atan2(dy, dx))
    if len(angles) < 2:
        return 0.0
    total = 0.0
    for i in range(1, len(angles)):
        d = angles[i] - angles[i - 1]
        d = (d + math.pi) % (2 * math.pi) - math.pi      # [-π, π]
        total += abs(d)
    return math.degrees(total / (len(angles) - 1))


# WHO sınıflandırma eşikleri (varsayılan = masaüstü/önceki sürümle birebir).
# Uzman modundan değiştirilebilir (Analiz Varsayılanları → grade_* / istekte grade_params).
DEFAULT_GRADE_PARAMS = {"vcl_min": 5.0, "vsl_a": 25.0, "str_min": 75.0}


def normalize_grade_params(params) -> dict:
    out = dict(DEFAULT_GRADE_PARAMS)
    if isinstance(params, dict):
        for k in DEFAULT_GRADE_PARAMS:
            v = params.get(k)
            if v is not None:
                try:
                    out[k] = float(v)
                except (TypeError, ValueError):
                    pass
    return out


def classify_grade(vcl, vsl, vap, params=None):
    """WHO motilite sınıfı — masaüstü classify_grade() ile birebir (eşikler ayarlanabilir):
        VCL < vcl_min                → D (hareketsiz)
        VSL > vsl_a  ve STR > str_min → A (hızlı ilerleyen)
        VSL <= vsl_a ve STR > str_min → B (yavaş ilerleyen)
        aksi halde                   → C (yerinde hareketli)"""
    p = normalize_grade_params(params)
    if vcl < p["vcl_min"]:
        return "Grade D"
    str_val = _str(vsl, vap)
    if vsl > p["vsl_a"] and str_val > p["str_min"]:
        return "Grade A"
    elif vsl <= p["vsl_a"] and str_val > p["str_min"]:
        return "Grade B"
    return "Grade C"


def compute_cell_metrics(points: List[Tuple[float, float]], fps: float, s: float, grade=None) -> Dict:
    """Tek hücrenin yörünge noktalarından tüm CASA metriklerini hesaplar.
    points: kare sırasına göre [(x, y), ...] (piksel koordinatları)."""
    dt = 1.0 / fps if fps > 0 else 1.0
    vcl = _vcl(points, dt, s)
    vsl = _vsl(points, dt, s)
    vap = _vap(points, dt, s)
    alh_mean, alh_max = _alh(points, s)
    bcf = _bcf(points, dt)
    return {
        "VCL": round(vcl, 3),
        "VSL": round(vsl, 3),
        "VAP": round(vap, 3),
        "ALH_mean": round(alh_mean, 3),
        "ALH_max": round(alh_max, 3),
        "BCF": round(bcf, 3),
        "STR": round(_str(vsl, vap), 2),
        "LIN": round(_lin(vsl, vcl), 2),
        "WOB": round(_wob(vap, vcl), 2),
        "MAD": round(_mad(points), 2),
        "grade": classify_grade(vcl, vsl, vap, grade),
    }


def compute_metrics_for_cells(cells: List[Dict], fps: float, s: float, grade=None) -> List[Dict]:
    """cells: [{cell_id, frames:[{frame,x,y,...}]}] → [{cell_id, ...metrics, frame_count}]."""
    out = []
    for cell in cells:
        frames = sorted(cell.get("frames", []), key=lambda f: f.get("frame", 0))
        pts = [(float(f["x"]), float(f["y"])) for f in frames]
        if len(pts) < 2:
            continue
        m = compute_cell_metrics(pts, fps, s, grade)
        m["cell_id"] = cell.get("cell_id")
        m["frame_count"] = len(pts)
        out.append(m)
    return out


# ── FPS normalizasyon yardımcısı ──────────────────────────────
def downsample_indices(n_frames: int, src_fps: float, target_fps: float) -> List[int]:
    """Kaynak FPS'ten hedef FPS'e indirgeme için seçilecek kare indekslerini döndürür.
    Örn: 30→10 FPS ⇒ her 3 kareden biri (stride=3)."""
    if src_fps <= 0 or target_fps <= 0 or target_fps >= src_fps:
        return list(range(n_frames))
    stride = max(1, round(src_fps / target_fps))
    return list(range(0, n_frames, stride))
