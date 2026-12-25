/* ================================================================
   geometry.js — Geometrik Hesaplama & Hit-Test
   Nokta-şekil çarpışma testleri ve geometrik yardımcı fonksiyonlar.
================================================================ */

// ── ŞEKİL TESPİTİ (Hit Test) ─────────────────────

/**
 * Görüntü koordinatındaki (ix, iy) noktasına hangi şeklin tıklandığını bulur.
 * Üstten alta doğru tarar; ilk eşleşmeyi döndürür.
 * @param {number} ix
 * @param {number} iy
 * @returns {object|null}
 */
function hitTest(ix, iy) {
  for (let i = S.shapes.length - 1; i >= 0; i--) {
    const sh = S.shapes[i];
    if (sh.vis === false) continue;
    if (shapeContains(sh, ix, iy)) return sh;
  }
  return null;
}

/**
 * Görüntü koordinatında verilen şeklin hangi noktasına tıklandığını bulur.
 * @param {object} sh - Şekil nesnesi
 * @param {number} ix
 * @param {number} iy
 * @returns {number} Nokta indeksi, bulunamazsa -1
 */
function hitPtTest(sh, ix, iy) {
  const radius = 8 / S.zoom;
  for (let i = 0; i < sh.pts.length; i++) {
    if (Math.hypot(sh.pts[i].x - ix, sh.pts[i].y - iy) < radius) return i;
  }
  return -1;
}

/**
 * Verilen koordinatın şekil içinde veya kenarına yakın olup olmadığını test eder.
 * @param {object} sh - Şekil nesnesi
 * @param {number} ix
 * @param {number} iy
 * @returns {boolean}
 */
function shapeContains(sh, ix, iy) {
  const tol = 6 / S.zoom;

  if (sh.type === 'point') {
    return Math.hypot(sh.pts[0].x - ix, sh.pts[0].y - iy) < 8 / S.zoom;
  }

  if (sh.type === 'circle' && sh.pts.length >= 2) {
    const r = Math.hypot(sh.pts[1].x - sh.pts[0].x, sh.pts[1].y - sh.pts[0].y);
    const d = Math.hypot(ix - sh.pts[0].x, iy - sh.pts[0].y);
    return Math.abs(d - r) < tol || d < r;
  }

  if (sh.type === 'line' && sh.pts.length >= 2) {
    return ptSegDist(ix, iy, sh.pts[0], sh.pts[sh.pts.length - 1]) < tol;
  }

  if (sh.type === 'linestrip') {
    for (let i = 0; i + 1 < sh.pts.length; i++) {
      if (ptSegDist(ix, iy, sh.pts[i], sh.pts[i + 1]) < tol) return true;
    }
    return false;
  }

  if (sh.type === 'polygon' || sh.type === 'rectangle') {
    for (let i = 0; i < sh.pts.length; i++) {
      const a = sh.pts[i];
      const b = sh.pts[(i + 1) % sh.pts.length];
      if (ptSegDist(ix, iy, a, b) < tol) return true;
    }
    return ptInPoly(ix, iy, sh.pts);
  }

  return false;
}

// ── GEOMETRİK YARDIMCILAR ────────────────────────

/**
 * Nokta ile doğru parçası arasındaki mesafeyi hesaplar (görüntü koordinatında).
 */
function ptSegDist(px, py, a, b) {
  const dx   = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

/**
 * Işın izleme algoritması ile noktanın poligon içinde olup olmadığını test eder.
 */
function ptInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    if (((yi > py) !== (yj > py)) && px < (xj - xi) * (py - yi) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}
