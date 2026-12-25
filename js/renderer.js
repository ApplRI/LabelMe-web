/* ================================================================
   renderer.js — Çizim & Render
   Canvas2D ile şekil, overlay ve yörünge çizim fonksiyonları.
   Render döngüsü de burada başlatılır.
================================================================ */

// ── ANA RENDER DÖNGÜSÜ ───────────────────────────
/**
 * Tüm sahneyi yeniden çizer: arka plan, şekiller, overlay ve UI bilgileri.
 */
function render() {
  rszC();
  const dpr = S._dpr || 1;
  // Tüm backing store'u temizle (dönüşüm sıfırlanmış halde)
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  ctx2d.clearRect(0, 0, ci.width, ci.height);

  if (!S.img || !S.img.complete) return;

  // Bundan sonra tüm çizim CSS piksel uzayında; DPR ölçeği ile keskinleşir
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Arka plan görseli — parlaklık/kontrast YALNIZCA görüntüye uygulanır
  // (şekiller ve etiketler etkilenmez; masaüstü/Label Studio davranışı).
  ctx2d.save();
  ctx2d.filter = (S.bright !== 0 || S.cnt !== 0)
    ? `brightness(${100 + S.bright}%) contrast(${100 + S.cnt}%)`
    : 'none';
  ctx2d.drawImage(S.img, S.ox, S.oy, S.iw * S.zoom, S.ih * S.zoom);
  ctx2d.restore();

  // Bitirilmiş şekiller
  for (const sh of S.shapes) {
    if (sh.vis === false) continue;
    drawShape(sh, S.sel.includes(sh.id));
  }

  // Çizilmekte olan şekil
  if (S.drawing) drawOverlay();

  // AI takip yörüngesi (yeni sistem)
  drawTrajectories();
  // Geriye dönük: eski togTraj sadece 'off' modunda çalışır (drawTrajectory içinde handle edilir)
  if (S.traj.mode === 'off' && S.showTrajGid != null && window.AI) {
    drawTrajectory(AI.getTrackingData(), S.showTrajGid);
  }

  // Durum çubuğu bilgileri
  document.getElementById('cpill').textContent =
    `${Math.round(mouseImgX)}, ${Math.round(mouseImgY)}`;
  document.getElementById('zpct').textContent =
    Math.round(S.zoom * 100) + '%';
}

// ── TEK ŞEKİL ÇİZİMİ ─────────────────────────────
/**
 * Tek bir şekli canvas üzerine çizer.
 * @param {object} sh   - Şekil nesnesi
 * @param {boolean} sel - Seçili mi?
 */
function drawShape(sh, sel) {
  if (!sh.pts || !sh.pts.length) return;
  const col  = sh.color || lc(sh.label || '?');
  const toS  = p => imgToScr(p.x, p.y);
  // Hareket sonuçları tablosundan tıklanan iz (S.focusGid): kalın beyaz kenar + yarı saydam dolgu
  const focus = (S.focusGid != null && sh.gid != null && String(sh.gid) === String(S.focusGid));

  ctx2d.save();

  if (sh.type === 'polygon' || sh.type === 'rectangle') {
    if (sh.pts.length < 2) { ctx2d.restore(); return; }
    // Güvenlik: 2-köşeli rectangle (eski/ham içe aktarılmış şekiller) diagonal ÇİZGİ
    // gibi çizilmesin → 2 köşeden kutu üret. (Import normalizasyonu da bunu yapar;
    // bu, normalize edilmemiş herhangi bir kaynağa karşı son savunmadır.)
    let dpts = sh.pts;
    if (sh.type === 'rectangle' && dpts.length === 2) {
      const a = dpts[0], b = dpts[1];
      dpts = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
    }
    ctx2d.beginPath();
    const p0 = toS(dpts[0]);
    ctx2d.moveTo(p0.x, p0.y);
    for (let i = 1; i < dpts.length; i++) {
      const p = toS(dpts[i]);
      ctx2d.lineTo(p.x, p.y);
    }
    ctx2d.closePath();
    // İç dolgu yalnız "Dolgu" modu açıkken çizilir (S.fill — global aç/kapa).
    // Kapalıyken şekiller yalnız dış çizgi (outline) olarak görünür.
    // Odaklanan iz: dolgu modundan bağımsız, daha yoğun dolgu ve kalın kenar.
    if (S.fill || focus) {
      ctx2d.fillStyle = col + Math.round((focus ? 0.42 : (sel ? 0.32 : 0.2)) * 255).toString(16).padStart(2, '0');
      ctx2d.fill();
    }
    ctx2d.strokeStyle = (sel || focus) ? '#ffffff' : col;
    ctx2d.lineWidth   = focus ? 4 : (sel ? 2.5 : 1.5);
    ctx2d.stroke();
    if (focus) { ctx2d.strokeStyle = col; ctx2d.lineWidth = 1.5; ctx2d.stroke(); }

  } else if (sh.type === 'linestrip') {
    if (sh.pts.length < 2) { ctx2d.restore(); return; }
    ctx2d.beginPath();
    const p0 = toS(sh.pts[0]);
    ctx2d.moveTo(p0.x, p0.y);
    for (let i = 1; i < sh.pts.length; i++) {
      const p = toS(sh.pts[i]);
      ctx2d.lineTo(p.x, p.y);
    }
    ctx2d.strokeStyle = sel ? '#ffffff' : col;
    ctx2d.lineWidth   = sel ? 2.5 : 1.5;
    ctx2d.stroke();

  } else if (sh.type === 'line') {
    if (sh.pts.length < 2) { ctx2d.restore(); return; }
    const a = toS(sh.pts[0]);
    const b = toS(sh.pts[sh.pts.length - 1]);
    ctx2d.beginPath();
    ctx2d.moveTo(a.x, a.y);
    ctx2d.lineTo(b.x, b.y);
    ctx2d.strokeStyle = sel ? '#ffffff' : col;
    ctx2d.lineWidth   = sel ? 2.5 : 1.5;
    ctx2d.stroke();

  } else if (sh.type === 'circle') {
    if (sh.pts.length < 2) { ctx2d.restore(); return; }
    const center = toS(sh.pts[0]);
    const edge   = toS(sh.pts[1]);
    const r = Math.hypot(sh.pts[1].x - sh.pts[0].x, sh.pts[1].y - sh.pts[0].y) * S.zoom;
    ctx2d.beginPath();
    ctx2d.arc(center.x, center.y, r, 0, Math.PI * 2);
    if (S.fill) {
      ctx2d.fillStyle = col + Math.round((sel ? 0.32 : 0.2) * 255).toString(16).padStart(2, '0');
      ctx2d.fill();
    }
    ctx2d.strokeStyle = sel ? '#ffffff' : col;
    ctx2d.lineWidth   = sel ? 2.5 : 1.5;
    ctx2d.stroke();

  } else if (sh.type === 'point') {
    const c = toS(sh.pts[0]);
    ctx2d.beginPath();
    ctx2d.arc(c.x, c.y, 5, 0, Math.PI * 2);
    ctx2d.fillStyle   = col;
    ctx2d.fill();
    ctx2d.strokeStyle = '#fff';
    ctx2d.lineWidth   = 1.5;
    ctx2d.stroke();
  }

  // Seçili şekillerde nokta tutamaçları
  if (sel && sh.type !== 'point' && sh.type !== 'line') {
    for (let i = 0; i < sh.pts.length; i++) {
      const sp       = toS(sh.pts[i]);
      const isActive = (i === S.selPtIdx);
      ctx2d.beginPath();
      ctx2d.arc(sp.x, sp.y, isActive ? 5 : 3.5, 0, Math.PI * 2);
      ctx2d.fillStyle   = isActive ? col : '#ffffff';
      ctx2d.fill();
      ctx2d.strokeStyle = col;
      ctx2d.lineWidth   = 1.5;
      ctx2d.stroke();
    }
  }

  // Direct tool: kenar orta noktası göstergesi — buraya tıklayınca yeni vertex eklenir (Özellik ③)
  if (sel && S.tool === 'direct' && (sh.type === 'polygon' || sh.type === 'linestrip') && sh.pts.length >= 2) {
    const len2 = sh.type === 'polygon' ? sh.pts.length : sh.pts.length - 1;
    ctx2d.fillStyle   = 'rgba(255,255,255,0.55)';
    ctx2d.strokeStyle = col;
    ctx2d.lineWidth   = 1;
    for (let i = 0; i < len2; i++) {
      const sa = toS(sh.pts[i]), sb = toS(sh.pts[(i + 1) % sh.pts.length]);
      const mx = (sa.x + sb.x) / 2, my = (sa.y + sb.y) / 2;
      ctx2d.beginPath();
      ctx2d.moveTo(mx, my - 4); ctx2d.lineTo(mx + 4, my);
      ctx2d.lineTo(mx, my + 4); ctx2d.lineTo(mx - 4, my);
      ctx2d.closePath();
      ctx2d.fill(); ctx2d.stroke();
    }
  }

  // Seçili şekilde resize handle'ları (select aracı)
  if (sel && S.tool === 'select' && sh.type !== 'point' && sh.type !== 'line' && sh.type !== 'linestrip') {
    for (const h of _resizeHandles(sh)) {
      const active = (S._rh === h.id && S._rhId === sh.id);
      ctx2d.beginPath();
      ctx2d.rect(h.x - 5, h.y - 5, 10, 10);
      ctx2d.fillStyle   = active ? col : '#fff';
      ctx2d.fill();
      ctx2d.strokeStyle = col;
      ctx2d.lineWidth   = 1.5;
      ctx2d.stroke();
    }
  }

  // Etiket metni (Görüntü Ayarları → 'Etiketleri göster' kapalıysa çizilmez)
  if (S.showBoxLabels !== false && sh.label && sh.pts.length) {
    const labelPt = toS(sh.pts[0]);
    ctx2d.font = 'bold 12px -apple-system, sans-serif';
    const txt  = sh.label + (sh.gid != null ? ` #${sh.gid}` : '');
    const tw   = ctx2d.measureText(txt).width;
    ctx2d.fillStyle = 'rgba(0,0,0,0.55)';
    ctx2d.beginPath();
    ctx2d.roundRect(labelPt.x + 2, labelPt.y - 17, tw + 8, 16, 3);
    ctx2d.fill();
    ctx2d.fillStyle = col;
    ctx2d.fillText(txt, labelPt.x + 6, labelPt.y - 5);
  }

  ctx2d.restore();
}

// ── ÇİZİM OVERLAY ────────────────────────────────
/**
 * Henüz tamamlanmamış şekli ve yardımcı kılavuz çizgilerini çizer.
 */
function drawOverlay() {
  if (!S.drawing) return;
  const sh = S.drawing;
  const pts = sh.pts;
  const ms  = imgToScr(mouseImgX, mouseImgY);

  ctx2d.save();
  ctx2d.strokeStyle = '#0a84ff';
  ctx2d.fillStyle   = 'rgba(10,132,255,0.12)';
  ctx2d.lineWidth   = 1.5;
  ctx2d.setLineDash([5, 3]);

  if (sh.type === 'polygon' || sh.type === 'linestrip') {
    if (pts.length === 0) { ctx2d.restore(); return; }
    ctx2d.beginPath();
    const p0s = imgToScr(pts[0].x, pts[0].y);
    ctx2d.moveTo(p0s.x, p0s.y);
    for (let i = 1; i < pts.length; i++) {
      const p = imgToScr(pts[i].x, pts[i].y);
      ctx2d.lineTo(p.x, p.y);
    }
    ctx2d.lineTo(ms.x, ms.y);
    ctx2d.stroke();

    for (let i = 0; i < pts.length; i++) {
      const sp = imgToScr(pts[i].x, pts[i].y);
      const isFirst  = (i === 0);
      const nearFirst = isFirst && pts.length >= 3 &&
        Math.hypot(mouseImgX - pts[0].x, mouseImgY - pts[0].y) < 12 / S.zoom;

      ctx2d.setLineDash([]);
      ctx2d.beginPath();
      ctx2d.arc(sp.x, sp.y, nearFirst ? 7 : 3.5, 0, Math.PI * 2);
      ctx2d.fillStyle   = nearFirst ? '#ffffff' : '#0a84ff';
      ctx2d.fill();
      ctx2d.strokeStyle = '#0a84ff';
      ctx2d.lineWidth   = 1.5;
      ctx2d.stroke();
      ctx2d.setLineDash([5, 3]);
    }

  } else if (sh.type === 'rectangle' && pts.length === 1) {
    const sp = imgToScr(pts[0].x, pts[0].y);
    const x  = Math.min(sp.x, ms.x);
    const y  = Math.min(sp.y, ms.y);
    const w  = Math.abs(ms.x - sp.x);
    const h  = Math.abs(ms.y - sp.y);
    ctx2d.beginPath();
    ctx2d.rect(x, y, w, h);
    ctx2d.fill();
    ctx2d.stroke();

  } else if (sh.type === 'circle' && pts.length >= 1 && sh._c0) {
    const c0s = imgToScr(sh._c0.x, sh._c0.y);
    const cx  = (c0s.x + ms.x) / 2;
    const cy  = (c0s.y + ms.y) / 2;
    const r   = Math.hypot(ms.x - c0s.x, ms.y - c0s.y) / 2;
    // Bounding box kılavuz çizgisi
    ctx2d.beginPath();
    ctx2d.rect(Math.min(c0s.x, ms.x), Math.min(c0s.y, ms.y),
               Math.abs(ms.x - c0s.x), Math.abs(ms.y - c0s.y));
    ctx2d.stroke();
    // Önizleme dairesi
    if (r > 0) {
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
    }

  } else if (sh.type === 'line' && pts.length === 1) {
    const sp = imgToScr(pts[0].x, pts[0].y);
    ctx2d.beginPath();
    ctx2d.moveTo(sp.x, sp.y);
    ctx2d.lineTo(ms.x, ms.y);
    ctx2d.stroke();
  }

  // Crosshair kılavuzu (CSS piksel uzayında — DPR dönüşümü aktif)
  const W = viewW(), H = viewH();
  ctx2d.setLineDash([]);
  ctx2d.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx2d.lineWidth   = 1;
  ctx2d.beginPath();
  ctx2d.moveTo(0, ms.y); ctx2d.lineTo(W, ms.y);
  ctx2d.moveTo(ms.x, 0); ctx2d.lineTo(ms.x, H);
  ctx2d.stroke();

  ctx2d.restore();
}

// ── YÖRÜNGE ÇİZİMİ ───────────────────────────────
/**
 * AI takip sonucundaki nesne yörüngesini canvas üzerine çizer.
 * @param {object} tData - { gid: { frameIdx: {x,y} } }
 * @param {number} gid   - Gösterilecek nesne ID'si
 */
// ── TRAJEKTÖR SİSTEMİ ─────────────────────────────

/** hex rengi rgba stringe çevirir */
function _hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1,3),16);
  const g = parseInt(hex.slice(3,5),16);
  const b = parseInt(hex.slice(5,7),16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** İki nokta arasındaki hızı piksel/kare cinsinden döndürür */
function _ptSpeed(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Hıza göre renk: yavaş=mavi, orta=yeşil, hızlı=kırmızı */
function _speedColor(speed, maxSpeed, alpha) {
  const t = Math.min(speed / (maxSpeed || 1), 1);
  const r = Math.round(t * 220 + (1-t) * 30);
  const g = Math.round((1 - Math.abs(t - 0.5) * 2) * 200 + 20);
  const b = Math.round((1-t) * 220 + t * 30);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Ok başı çizer */
function _drawArrow(ctx, from, to, size, color) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx/len, uy = dy/len;
  const ax = to.x - ux*size, ay = to.y - uy*size;
  const px = -uy*size*0.45, py = ux*size*0.45;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(ax + px, ay + py);
  ctx.lineTo(ax - px, ay - py);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * Tek bir GID'in trajektörünü çizer.
 * @param {object} tData      - trackingData objesi
 * @param {number|string} gid - Takip kimliği
 * @param {string} baseColor  - Baz renk (hex)
 * @param {number} curFrame   - Şu anki kare indeksi
 * @param {object} settings   - S.traj ayarları
 * @param {number} maxSpeed   - Hız renklendirmesi için max hız
 */
// Masaüstü uyumu: k=15 moving-average smoothing. Modül kapsamında (her yörünge/
// karede yeniden oluşturulmaz → GC baskısı azalır). Saf fonksiyon, kapanış bağımlılığı yok.
function _smoothTraj(pts, k = 15) {
  if (!pts || pts.length <= 2) return (pts || []).slice();
  const sm = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const s = Math.max(0, i - k), e = Math.min(pts.length, i + k + 1);
    const sl = pts.slice(s, e);
    sm.push({
      x: sl.reduce((a, b) => a + b.x, 0) / sl.length,
      y: sl.reduce((a, b) => a + b.y, 0) / sl.length,
    });
  }
  sm.push(pts[pts.length - 1]);
  return sm;
}

function drawOneTraj(tData, gid, baseColor, curFrame, settings, maxSpeed) {
  if (!tData || !tData[gid]) return;

  const fadeLen = settings.fadeLen || 30;
  const allFrames = Object.entries(tData[gid])
    .map(([fi, pt]) => ({ fi: +fi, pt }))
    .sort((a, b) => a.fi - b.fi);

  if (allFrames.length < 2) return;

  // Mevcut kareye kadar olan noktalar (geçmiş yol)
  const past   = allFrames.filter(f => f.fi <= curFrame);
  // Mevcut kareden sonraki noktalar (ilerideki yol — soluk göster)
  const future = allFrames.filter(f => f.fi > curFrame);

  const alpha = settings.opacity ?? 0.85;

  // CASA metrikleri için smoothing; çizgi ham koordinatlarla (masaüstü uyumu)
  const pastPtsRaw = past.map(p => p.pt);
  const pastPtsSm  = _smoothTraj(pastPtsRaw, 15);

  ctx2d.save();
  ctx2d.lineCap  = 'round';
  ctx2d.lineJoin = 'round';

  // ── Geçmiş yol (fade) ──
  // Masaüstü mantığı: sadece ardışık kareler arasında çizgi çiz
  if (past.length >= 2) {
    for (let i = 1; i < past.length; i++) {
      const from = past[i-1], to = past[i];

      // Masaüstü uyumu: ardışık kare kontrolü — gap varsa çizgi çizme
      const isConsecutive = (to.fi === from.fi + 1);
      if (!isConsecutive) continue;

      // Fade: son fadeLen kare içinde tam görünür, önce soluk
      const age    = curFrame - to.fi;
      const fadeT  = Math.max(0, 1 - age / fadeLen);
      const segAlpha = alpha * fadeT;
      if (segAlpha < 0.02) continue;

      const pFrom = from.pt;
      const pTo   = to.pt;
      const spFrom = imgToScr(pFrom.x, pFrom.y);
      const spTo   = imgToScr(pTo.x,   pTo.y);

      let segColor;
      if (settings.colorMode === 'speed') {
        const spd = _ptSpeed(pFrom, pTo);
        segColor = _speedColor(spd, maxSpeed, segAlpha);
      } else {
        segColor = _hexToRgba(baseColor, segAlpha);
      }

      ctx2d.beginPath();
      ctx2d.strokeStyle = segColor;
      ctx2d.lineWidth   = Math.max(1, 2.5 * fadeT);
      ctx2d.moveTo(spFrom.x, spFrom.y);
      ctx2d.lineTo(spTo.x, spTo.y);
      ctx2d.stroke();

      // Ok başı: her ~8 kare bir ok, son segmentte kesinlikle
      if (settings.showArrows && (i === past.length - 1 || i % 8 === 0)) {
        const arrowAlpha = alpha * fadeT * 0.9;
        const arrowColor = settings.colorMode === 'speed'
          ? _speedColor(_ptSpeed(pFrom, pTo), maxSpeed, arrowAlpha)
          : _hexToRgba(baseColor, arrowAlpha);
        _drawArrow(ctx2d, spFrom, spTo, 6 * Math.max(0.5, S.zoom), arrowColor);
      }
    }
  }

  // ── İlerideki yol (kesikli, çok soluk) ──
  if (future.length >= 1) {
    const anchor = past.length > 0 ? past[past.length-1] : allFrames[0];
    const futChain = [anchor, ...future];
    ctx2d.setLineDash([4, 6]);
    ctx2d.strokeStyle = _hexToRgba(baseColor, alpha * 0.2);
    ctx2d.lineWidth = 1.2;
    ctx2d.beginPath();
    futChain.forEach((f, i) => {
      const sp = imgToScr(f.pt.x, f.pt.y);
      if (i === 0) ctx2d.moveTo(sp.x, sp.y);
      else         ctx2d.lineTo(sp.x, sp.y);
    });
    ctx2d.stroke();
    ctx2d.setLineDash([]);
  }

  // ── Nokta işaretleri ──
  if (settings.showDots) {
    for (let i = 0; i < past.length; i++) {
      const { fi } = past[i];
      const pt = pastPtsSm[i] || past[i].pt;
      const age    = curFrame - fi;
      const fadeT  = Math.max(0, 1 - age / fadeLen);
      if (fadeT < 0.08) continue;
      const sp = imgToScr(pt.x, pt.y);
      const isCurrentFrame = fi === curFrame;
      const r  = isCurrentFrame ? 5 : 2.5 * Math.max(0.4, fadeT);
      ctx2d.beginPath();
      ctx2d.arc(sp.x, sp.y, r, 0, Math.PI * 2);
      if (isCurrentFrame) {
        // Mevcut kare: parlak halka
        ctx2d.fillStyle   = _hexToRgba(baseColor, alpha);
        ctx2d.fill();
        ctx2d.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx2d.lineWidth   = 1.5;
        ctx2d.stroke();
      } else {
        ctx2d.fillStyle = _hexToRgba(baseColor, alpha * fadeT * 0.8);
        ctx2d.fill();
      }
    }
  }

  ctx2d.restore();
}

/** Mevcut karede group_id'si olan şekillerin GID kümesini döndürür (masaüstü uyumu). */
function _currentFrameGids() {
  return new Set(
    (S.shapes || [])
      .filter(s => s.gid != null)
      .map(s => String(s.gid))
  );
}

/**
 * Masaüstü drawTrajectory ile aynı mantık: mevcut karedeki nesnelerin
 * başlangıçtan bu kareye kadar aldığı yolu ham koordinatlarla çizer.
 */
function _drawAnnotationTrajectories(tData, curFrame) {
  const curGids = _currentFrameGids();
  if (!curGids.size) return;

  ctx2d.save();
  ctx2d.lineCap = 'round';
  ctx2d.lineJoin = 'round';
  ctx2d.lineWidth = Math.max(2, 4 * S.zoom);

  for (const gid of curGids) {
    const frames = tData[gid];
    if (!frames) continue;

    const sorted = Object.entries(frames)
      .filter(([fi]) => +fi <= curFrame)
      .sort((a, b) => +a[0] - +b[0]);
    if (sorted.length < 2) continue;

    // Grade rengi varsa onu kullan (WHO motilite: A=yeşil B=sarı C=turuncu D=kırmızı),
    // yoksa GID rengine düş.
    ctx2d.strokeStyle = (AI.getGidGrade && AI.getGradeColor(AI.getGidGrade(gid)))
                        || AI.getGidColor(+gid);
    let prevPt = null;

    // Tespit edildiği ilk kareden bu kareye kadar tüm konumları kesintisiz
    // çizgiyle bağla (kuyruk). Kare arası boşluk olsa da çizgi koparılmaz.
    for (const [, pt] of sorted) {
      if (prevPt != null) {
        const spFrom = imgToScr(prevPt.x, prevPt.y);
        const spTo = imgToScr(pt.x, pt.y);
        ctx2d.beginPath();
        ctx2d.moveTo(spFrom.x, spFrom.y);
        ctx2d.lineTo(spTo.x, spTo.y);
        ctx2d.stroke();
      }
      prevPt = pt;
    }
  }

  ctx2d.restore();
}

/**
 * Tüm trajektörleri çizer — S.traj.mode'a göre.
 * render() tarafından çağrılır.
 */
function drawTrajectories() {
  const ts = S.traj;
  if (ts.mode === 'off' || !window.AI) return;

  const tData = AI.getTrackingData();
  if (!tData || !Object.keys(tData).length) return;

  const curFrame = S.idx;  // mevcut kare indeksi

  // Etiket yörüngeleri: masaüstü ile birebir (toggle buton / mode=all)
  if (ts.mode === 'all') {
    _drawAnnotationTrajectories(tData, curFrame);
    _drawCASAOverlay(tData, curFrame);
    return;
  }

  // Hız modu için global max hız hesapla
  let maxSpeed = 1;
  if (ts.colorMode === 'speed') {
    for (const frames of Object.values(tData)) {
      const sorted = Object.entries(frames).sort((a,b)=>+a[0]-+b[0]);
      for (let i = 1; i < sorted.length; i++) {
        const spd = _ptSpeed(sorted[i-1][1], sorted[i][1]);
        if (spd > maxSpeed) maxSpeed = spd;
      }
    }
  }

  const getColor = AI.getGidColor;

  if (ts.mode === 'selected') {
    // Sadece seçili şekillerin GID'lerini çiz
    const selGids = new Set(
      S.shapes.filter(s => S.sel.includes(s.id) && s.gid != null).map(s => String(s.gid))
    );
    // showTrajGid de ekle (sağ tık ile toggle)
    if (S.showTrajGid != null) selGids.add(String(S.showTrajGid));
    for (const gid of selGids) {
      const gradeCol = AI.getGidGrade && AI.getGradeColor(AI.getGidGrade(gid));
      drawOneTraj(tData, gid, gradeCol || getColor(+gid), curFrame, ts, maxSpeed);
    }
  }

  // ── CASA OVERLAY METRİKLERİ ──
  // Her nesnenin kutusu yanında VCL/VSL/VAP/ALH göster
  _drawCASAOverlay(tData, curFrame);
}

function _drawCASAOverlay(tData, curFrame) {
  if (!tData || S.showCasaOverlay === false) return;
  const dt = 1 / (+document.getElementById('track-fps')?.value || 25);
  const px = +document.getElementById('track-px')?.value || 0.37;
  const smooth = _smoothTraj;   // modül-kapsamı saf fonksiyon (her karede closure üretme)
  const VCL=pts=>{let d=0;for(let i=1;i<pts.length;i++)d+=Math.hypot(pts[i].x-pts[i-1].x,pts[i].y-pts[i-1].y);return(d/((pts.length-1)*dt))*px;};
  const VSL=pts=>(Math.hypot(pts[pts.length-1].x-pts[0].x,pts[pts.length-1].y-pts[0].y)/((pts.length-1)*dt))*px;
  const VAP=pts=>VCL(smooth(pts));
  const ALH=pts=>{const sp=smooth(pts);return(pts.map((p,i)=>Math.hypot(p.x-sp[i].x,p.y-sp[i].y)).reduce((a,b)=>a+b,0)/pts.length)*px;};

  ctx2d.save();
  ctx2d.font = 'bold 10px -apple-system, monospace';

  const curGids = _currentFrameGids();

  for (const [gid, frames] of Object.entries(tData)) {
    // Mevcut karede bu gid var mı?
    if (!curGids.has(String(gid)) || !frames[curFrame]) continue;
    if (S.minTrackFrames > 0 && Object.keys(frames).length < S.minTrackFrames) continue;
    const sorted = Object.entries(frames).filter(([fi])=>+fi<=curFrame)
      .sort((a,b)=>+a[0]-+b[0]);
    if (sorted.length < 2) continue;
    const pts = sorted.map(([,p])=>p);
    const vcl=VCL(pts), vsl=VSL(pts), vap=VAP(pts), alh=ALH(pts);
    const cur = frames[curFrame];
    const bx2 = cur.x + (cur.w||0)/2;
    const by1 = cur.y - (cur.h||0)/2;
    const sp = imgToScr(bx2+4, by1);
    // Masaüstü ile aynı: kutunun yanında ID + CASA metrikleri
    const lines = [
      `ID:${gid}`,
      `VCL:${vcl.toFixed(1)}`,
      `VSL:${vsl.toFixed(1)}`,
      `VAP:${vap.toFixed(1)}`,
      `ALH:${alh.toFixed(2)}`
    ];
    const lh = 12;
    // Background
    const maxW = Math.max(...lines.map(l=>ctx2d.measureText(l).width));
    ctx2d.fillStyle = 'rgba(0,0,0,0.65)';
    ctx2d.beginPath();
    ctx2d.roundRect(sp.x, sp.y, maxW+8, lines.length*lh+6, 3);
    ctx2d.fill();
    // Text
    ctx2d.fillStyle = '#30d158';
    lines.forEach((txt,i) => ctx2d.fillText(txt, sp.x+4, sp.y+lh*(i+1)));
  }
  ctx2d.restore();
}

// Geriye dönük uyumluluk: togTraj ile tek GID toggle
function drawTrajectory(tData, gid) {
  if (S.traj.mode !== 'off') return; // yeni sistem aktifse eski çağrıyı yoksay
  const color = window.AI ? AI.getGidColor(+gid) : '#ff9f0a';
  drawOneTraj(tData, gid, color, S.idx, S.traj, 1);
}
