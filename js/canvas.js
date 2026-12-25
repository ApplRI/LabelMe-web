/* ================================================================
   canvas.js — Canvas Kurulumu & Koordinat Dönüşümleri
   Canvas elementine erişim, boyutlandırma ve
   ekran ↔ görüntü koordinat dönüşüm yardımcıları burada tanımlanır.
================================================================ */

// ── CANVAS ELEMENTLERİ ───────────────────────────
const cw    = document.getElementById('cw');
const ci    = document.getElementById('ci');
const ctx2d = ci.getContext('2d');

// Fare pozisyonu (görüntü koordinatında, render döngüsünde kullanılır)
let mouseImgX = 0, mouseImgY = 0;

// ── PAN/DRAG GEÇİCİ DURUMLARI ────────────────────

// Kaydırma (pan)
let _pan = false;
let _panStartX = 0, _panStartY = 0;
let _panStartOx = 0, _panStartOy = 0;

// Tüm şekil sürükleme
let _drag = false;
let _dragSh = null;
let _dragOrigPts = null;
let _dragStartX = 0, _dragStartY = 0;
// Çoklu seçim grubu sürükleme: [{ sh, orig:[{x,y}...] }, ...]
let _dragGroup = null;

// Tekil nokta sürükleme
let _ptDrag = false;
let _ptDragSh = null;
let _ptDragIdx = -1;

// ── CANVAS BOYUTU ─────────────────────────────────
/**
 * Canvas'ın çizim tamponunu (backing store) sarıcı elemanın CSS boyutuna ve
 * cihaz piksel oranına (devicePixelRatio) göre senkronize eder.
 * Retina/HiDPI ekranlarda görüntü ve şekillerin keskin görünmesini sağlar.
 * Her render döngüsü başında çağrılır.
 */
function rszC() {
  const dpr = window.devicePixelRatio || 1;
  const W = cw.clientWidth;
  const H = cw.clientHeight;
  const dw = Math.round(W * dpr);
  const dh = Math.round(H * dpr);
  if (ci.width !== dw || ci.height !== dh) {
    ci.width  = dw;
    ci.height = dh;
    // CSS (#ci{width:100%;height:100%}) ekrandaki boyutu W×H CSS piksele sabitler;
    // daha büyük backing store tarayıcı tarafından keskinleştirerek küçültülür.
  }
  S._dpr = dpr;
}

/** Görüntü alanının CSS piksel cinsinden genişliği (mantıksal koordinat). */
function viewW() { return cw.clientWidth; }
/** Görüntü alanının CSS piksel cinsinden yüksekliği (mantıksal koordinat). */
function viewH() { return cw.clientHeight; }

/** Canvas'ı tamamen temizler (dönüşümü sıfırlayarak tüm backing store'u kapsar). */
function clearCanvas() {
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  ctx2d.clearRect(0, 0, ci.width, ci.height);
}

// ── KOORDİNAT DÖNÜŞÜMÜ ───────────────────────────

/**
 * Ekran (canvas) koordinatından görüntü koordinatına dönüştürür.
 * @param {number} sx - Canvas x koordinatı
 * @param {number} sy - Canvas y koordinatı
 * @returns {{ x: number, y: number }}
 */
function scrToImg(sx, sy) {
  return {
    x: (sx - S.ox) / S.zoom,
    y: (sy - S.oy) / S.zoom
  };
}

/**
 * Görüntü koordinatından ekran (canvas) koordinatına dönüştürür.
 * @param {number} ix - Görüntü x koordinatı
 * @param {number} iy - Görüntü y koordinatı
 * @returns {{ x: number, y: number }}
 */
function imgToScr(ix, iy) {
  return {
    x: ix * S.zoom + S.ox,
    y: iy * S.zoom + S.oy
  };
}

/**
 * Fare olayından canvas içi koordinatı döndürür.
 * @param {MouseEvent} e
 * @returns {{ x: number, y: number }}
 */
function evPos(e) {
  const r = cw.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
