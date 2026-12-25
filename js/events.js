/* ================================================================
   events.js — Fare & Klavye Olay İşleyicileri
   Canvas üzerindeki tüm mouse olayları, tekerlek zoom,
   klavye kısayolları ve sürükle-bırak burada tanımlanır.
================================================================ */

// ── FARE OLAYLARI ─────────────────────────────────

cw.addEventListener('mousedown',   onMouseDown);
cw.addEventListener('mousemove',   onMouseMove);
cw.addEventListener('mouseup',     onMouseUp);
cw.addEventListener('dblclick',    mDbl);
// NOT: contextmenu dinleyicisi aşağıda (tam özellikli) tek yerde tanımlı —
// burada ayrıca preventDefault eklemek gereksiz çift kayıttı, kaldırıldı.

function onMouseDown(e) {
  // Orta tuş veya Alt+Sol: kaydırma (pan)
  if (e.button === 1 || (e.button === 0 && e.altKey)) {
    _pan = true;
    _panStartX  = e.clientX;
    _panStartY  = e.clientY;
    _panStartOx = S.ox;
    _panStartOy = S.oy;
    cw.classList.add('cur-grabbing');
    e.preventDefault();
    return;
  }

  // Sağ tuş: poligon/çizgiyi sonlandır veya iptal et
  if (e.button === 2) {
    if (S.tool === 'polygon'  && S.drawing && S.drawing.pts.length >= 3) finalizeSh();
    else if (S.tool === 'linestrip' && S.drawing && S.drawing.pts.length >= 2) finalizeSh();
    else if (S.drawing) { S.drawing = null; updHint(); render(); }
    return;
  }

  if (e.button !== 0) return;

  cmenus(); cctx();
  const cp = evPos(e);
  const ip = scrToImg(cp.x, cp.y);

  // Etiket popover açıksa ve dışına tıklandıysa kapat
  if (document.getElementById('lpop').classList.contains('open')) {
    if (!e.target.closest('#lpop')) cancelLbl();
    return;
  }

  if      (S.tool === 'select') handleSelectDown(e, cp, ip);
  else if (S.tool === 'direct') handleDirectDown(e, cp, ip);
  else                          handleDrawDown(e, cp, ip);
}

function onMouseMove(e) {
  const cp = evPos(e);
  const ip = scrToImg(cp.x, cp.y);
  // Fare pozisyonunu görüntü sınırına clamp et (çizim önizlemesi sınır dışına taşmasın)
  const cip = S.img ? clampToImg(ip) : ip;
  mouseImgX = cip.x;
  mouseImgY = cip.y;

  if (_pan) {
    S.ox = _panStartOx + (e.clientX - _panStartX);
    S.oy = _panStartOy + (e.clientY - _panStartY);
    render();
    return;
  }

  // Resize sürükle
  if (S._rh && S._rhId) {
    const sh = S.shapes.find(s => s.id === S._rhId);
    if (sh) {
      const dx   = cp.x - S._rhCp0.x;
      const dy   = cp.y - S._rhCp0.y;
      const bb   = S._rhBB;
      const bw   = bb.x1 - bb.x0 || 1;
      const bh   = bb.y1 - bb.y0 || 1;
      const hid  = S._rh;
      sh.pts = S._rhOrig.map(pt => {
        const sp = imgToScr(pt.x, pt.y);
        let sx = sp.x, sy = sp.y;
        const tx = (sp.x - bb.x0) / bw;  // 0..1
        const ty = (sp.y - bb.y0) / bh;
        // Yatay
        if      (hid === 'tl' || hid === 'ml' || hid === 'bl') sx = bb.x0 + dx + tx * (bw - dx);
        else if (hid === 'tr' || hid === 'mr' || hid === 'br') sx = bb.x0      + tx * (bw + dx);
        // Dikey
        if      (hid === 'tl' || hid === 'tm' || hid === 'tr') sy = bb.y0 + dy + ty * (bh - dy);
        else if (hid === 'bl' || hid === 'bm' || hid === 'br') sy = bb.y0      + ty * (bh + dy);
        return scrToImg(sx, sy);
      });
      setD(); render();
    }
    return;
  }

  if (_drag && _dragGroup) {
    let dx = (cp.x - _dragStartX) / S.zoom;
    let dy = (cp.y - _dragStartY) / S.zoom;
    // Görüntü sınırı dışına taşımayı engelle (Özellik ④ — boundedMoveShapes):
    // grubun ortak sınır kutusu görüntü içinde kalacak şekilde ofseti kısıtla.
    if (S.img) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const g of _dragGroup) for (const p of g.orig) {
        if (p.x < minX) minX = p.x;  if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;  if (p.y > maxY) maxY = p.y;
      }
      dx = Math.max(-minX, Math.min(S.iw - maxX, dx));
      dy = Math.max(-minY, Math.min(S.ih - maxY, dy));
    }
    // Tüm seçili şekilleri aynı ofsetle taşı
    for (const g of _dragGroup) {
      g.sh.pts = g.orig.map(p => ({ x: p.x + dx, y: p.y + dy }));
    }
    setD(); render();
    return;
  }

  if (_ptDrag && _ptDragSh) {
    // Nokta sürüklerken görüntü sınırları dışına çıkmayı engelle
    _ptDragSh.pts[_ptDragIdx] = S.img ? clampToImg(ip) : ip;
    setD(); render();
    return;
  }

  // Resize handle üzerindeyken imleci değiştir
  if (S.tool === 'select' && !_drag && !_ptDrag && !S._rh) {
    const rh = _hitResizeHandle(cp);
    cw.style.cursor = rh ? _rCursor[rh.hid] : '';
  }

  render();
}

function onMouseUp(e) {
  cw.classList.remove('cur-grabbing');
  if (_pan) { _pan = false; return; }

  // Daire sürükle-bırak ile tamamlama
  if (S.drawing && S.drawing.type === 'circle' && S.drawing._c0) {
    const cp = evPos(e);
    const ip = scrToImg(cp.x, cp.y);
    const c0 = S.drawing._c0;
    const cx = (c0.x + ip.x) / 2;
    const cy = (c0.y + ip.y) / 2;
    const r  = Math.hypot(ip.x - c0.x, ip.y - c0.y) / 2;
    if (r > 1 / S.zoom) {
      S.drawing.pts = [{ x: cx, y: cy }, { x: cx + r, y: cy }];
      finalizeSh();
    } else {
      S.drawing = null; updHint(); render();
    }
    return;
  }

  // Resize tamamlandı
  if (S._rh) {
    S._rh = null; S._rhId = null; S._rhOrig = null; S._rhBB = null;
    cw.style.cursor = '';
    pH(); return;
  }

  if (_drag) {
    const moved = _dragGroup && _dragGroup.some(g => {
      const o = g.orig[0], n = g.sh.pts[0];
      return o && n && (o.x !== n.x || o.y !== n.y);
    });
    _drag = false; _dragSh = null; _dragOrigPts = null; _dragGroup = null;
    if (moved) pH();   // yalnızca gerçek hareket olduysa geçmişe yaz
    return;
  }

  if (_ptDrag) {
    _ptDrag = false; _ptDragSh = null; _ptDragIdx = -1;
    pH(); return;
  }
}

// ── ÇİFT TIKLAMA ─────────────────────────────────

function mDbl(e) {
  if (S.tool === 'polygon'  && S.drawing && S.drawing.pts.length >= 3) finalizeSh();
  if (S.tool === 'linestrip' && S.drawing && S.drawing.pts.length >= 2) finalizeSh();
}

// ── TEKERLEK: ZOOM ────────────────────────────────

cw.addEventListener('wheel', function(e) {
  e.preventDefault();
  const cp     = evPos(e);
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  const newZoom = Math.max(0.05, Math.min(60, S.zoom * factor));
  S.ox   = cp.x - (cp.x - S.ox) * (newZoom / S.zoom);
  S.oy   = cp.y - (cp.y - S.oy) * (newZoom / S.zoom);
  S.zoom = newZoom;
  render();
}, { passive: false });

// ── SEÇİM ARACI ──────────────────────────────────

/** Bounding box köşe/kenar handle'larını döndürür (ekran koordinatı) */
function _resizeHandles(sh) {
  const toS = p => imgToScr(p.x, p.y);
  const xs  = sh.pts.map(p => toS(p).x);
  const ys  = sh.pts.map(p => toS(p).y);
  const x0  = Math.min(...xs), y0 = Math.min(...ys);
  const x1  = Math.max(...xs), y1 = Math.max(...ys);
  const mx  = (x0 + x1) / 2,  my = (y0 + y1) / 2;
  return [
    { id:'tl', x: x0, y: y0 }, { id:'tm', x: mx, y: y0 }, { id:'tr', x: x1, y: y0 },
    { id:'ml', x: x0, y: my },                              { id:'mr', x: x1, y: my },
    { id:'bl', x: x0, y: y1 }, { id:'bm', x: mx, y: y1 }, { id:'br', x: x1, y: y1 },
  ];
}

/** Verilen ekran noktasına yakın bir resize handle var mı? */
function _hitResizeHandle(cp) {
  if (S.sel.length !== 1) return null;
  const sh = S.shapes.find(s => s.id === S.sel[0]);
  if (!sh || sh.type === 'point' || sh.type === 'line' || sh.type === 'linestrip') return null;
  const R = 7;
  for (const h of _resizeHandles(sh)) {
    if (Math.abs(cp.x - h.x) <= R && Math.abs(cp.y - h.y) <= R)
      return { sh, hid: h.id };
  }
  return null;
}

/** Resize imleci adı */
const _rCursor = { tl:'nw-resize', tm:'n-resize', tr:'ne-resize',
                   ml:'w-resize',              mr:'e-resize',
                   bl:'sw-resize', bm:'s-resize', br:'se-resize' };

function handleSelectDown(e, cp, ip) {
  // Önce resize handle kontrolü
  const rh = _hitResizeHandle(cp);
  if (rh) {
    const sh = rh.sh;
    S._rh     = rh.hid;
    S._rhId   = sh.id;
    S._rhOrig = JSON.parse(JSON.stringify(sh.pts));
    const toS = p => imgToScr(p.x, p.y);
    const xs  = sh.pts.map(p => toS(p).x);
    const ys  = sh.pts.map(p => toS(p).y);
    S._rhBB   = { x0: Math.min(...xs), y0: Math.min(...ys),
                  x1: Math.max(...xs), y1: Math.max(...ys) };
    S._rhCp0  = { x: cp.x, y: cp.y };
    return;
  }
  const hit = hitTest(ip.x, ip.y);
  if (hit) {
    if (e.shiftKey) {
      const idx = S.sel.indexOf(hit.id);
      if (idx >= 0) S.sel.splice(idx, 1);
      else          S.sel.push(hit.id);
    } else {
      if (!S.sel.includes(hit.id)) S.sel = [hit.id];
    }
    // Shift ile seçimden çıkarıldıysa sürükleme başlatma
    if (S.sel.includes(hit.id)) {
      _drag = true;
      _dragSh      = hit;
      _dragOrigPts = JSON.parse(JSON.stringify(hit.pts));
      _dragStartX  = cp.x;
      _dragStartY  = cp.y;
      // Tüm seçili şekilleri birlikte taşı (çoklu seçim grubu)
      _dragGroup = S.sel
        .map(id => S.shapes.find(s => s.id === id))
        .filter(Boolean)
        .map(sh => ({ sh, orig: JSON.parse(JSON.stringify(sh.pts)) }));
    }
  } else {
    S.sel = [];
  }
  S.selPtIdx = -1;
  rSL(); rInsp(); render();
}

// ── DOĞRUDAN NOKTA SEÇİMİ ARACI ──────────────────

function handleDirectDown(e, cp, ip) {
  // ── Kenar orta noktasına tıklama → yeni vertex ekle (Özellik ③) ──
  // Yalnız tek bir polygon/linestrip seçiliyken ve Shift basılı DEĞİLken.
  if (!e.shiftKey && S.sel.length === 1) {
    const ssh = S.shapes.find(s => s.id === S.sel[0]);
    if (ssh && (ssh.type === 'polygon' || ssh.type === 'linestrip') && ssh.pts.length >= 2
        && hitPtTest(ssh, ip.x, ip.y) < 0) {
      const EDGE_THRESH = 8 / S.zoom;
      const pts = ssh.pts;
      const len = ssh.type === 'polygon' ? pts.length : pts.length - 1;
      for (let i = 0; i < len; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (Math.hypot(ip.x - mx, ip.y - my) < EDGE_THRESH) {
          pH();
          pts.splice(i + 1, 0, { x: mx, y: my });
          S.selPtIdx = i + 1;
          setD(); rInsp(); render();
          e.stopPropagation();
          return;
        }
      }
    }
  }

  const hit = hitTest(ip.x, ip.y);
  if (hit) {
    if (!S.sel.includes(hit.id)) S.sel = [hit.id];
    const ptIdx = hitPtTest(hit, ip.x, ip.y);

    // ── Shift+click ile vertex silme (Özellik ⑦) ──
    if (e.shiftKey && ptIdx >= 0) {
      const minPts = hit.type === 'linestrip' ? 2 : 3;
      if (hit.pts.length > minPts) {
        pH();
        hit.pts.splice(ptIdx, 1);
        S.selPtIdx = -1;
        setD(); rSL(); rInsp(); render();
      } else {
        toast('Şekil minimum nokta sayısında — nokta silinemez', 'warn');
      }
      return;
    }

    if (ptIdx >= 0) {
      S.selPtIdx  = ptIdx;
      _ptDrag     = true;
      _ptDragSh   = hit;
      _ptDragIdx  = ptIdx;
    } else {
      S.selPtIdx = -1;
      _drag       = true;
      _dragSh     = hit;
      _dragOrigPts = JSON.parse(JSON.stringify(hit.pts));
      _dragStartX  = cp.x;
      _dragStartY  = cp.y;
      _dragGroup   = [{ sh: hit, orig: JSON.parse(JSON.stringify(hit.pts)) }];
    }
  } else {
    S.sel = []; S.selPtIdx = -1;
  }
  rSL(); rInsp(); render();
}

// ── ÇİZİM ARAÇLARI ───────────────────────────────

/**
 * Görüntü koordinatının yüklenmiş görüntü sınırları içinde olup olmadığını kontrol eder.
 * @param {{ x: number, y: number }} ip
 * @returns {boolean}
 */
function isInsideImg(ip) {
  if (!S.img) return false;
  return ip.x >= 0 && ip.y >= 0 && ip.x <= S.iw && ip.y <= S.ih;
}

/**
 * Görüntü koordinatını görüntü sınırlarına sıkıştırır.
 * @param {{ x: number, y: number }} ip
 * @returns {{ x: number, y: number }}
 */
function clampToImg(ip) {
  return {
    x: Math.max(0, Math.min(S.iw, ip.x)),
    y: Math.max(0, Math.min(S.ih, ip.y))
  };
}

function handleDrawDown(e, cp, ip) {
  // Görüntü yüklü değilse çizimi engelle
  if (!S.img) { toast('Önce bir görüntü yükleyin', 'warn'); return; }
  // Tıklanan nokta görüntü sınırları dışındaysa yoksay
  if (!isInsideImg(ip)) return;

  const t = S.tool;

  if (t === 'polygon' || t === 'linestrip') {
    if (!S.drawing) S.drawing = { type: t, pts: [], fill: S.fill };
    const pts = S.drawing.pts;

    // Alt basılıyken ilk noktaya snap-to-close devre dışı (Özellik ⑫)
    if (t === 'polygon' && pts.length >= 3 && !e.altKey) {
      const d = Math.hypot(ip.x - pts[0].x, ip.y - pts[0].y);
      if (d < 12 / S.zoom) { finalizeSh(); return; }
    }
    pts.push({ x: ip.x, y: ip.y });
    updHint(); render();

  } else if (t === 'rectangle') {
    if (!S.drawing) {
      S.drawing = { type: t, pts: [{ x: ip.x, y: ip.y }], fill: S.fill };
    } else if (S.drawing.pts.length === 1) {
      const p1 = S.drawing.pts[0];
      S.drawing.pts = [
        { x: p1.x, y: p1.y }, { x: ip.x, y: p1.y },
        { x: ip.x, y: ip.y }, { x: p1.x, y: ip.y }
      ];
      finalizeSh();
    }

  } else if (t === 'circle') {
    S.drawing = { type: 'circle', pts: [{ x: ip.x, y: ip.y }], fill: S.fill,
                  _c0: { x: ip.x, y: ip.y } };

  } else if (t === 'line') {
    if (!S.drawing) {
      S.drawing = { type: 'line', pts: [{ x: ip.x, y: ip.y }], fill: false };
    } else if (S.drawing.pts.length === 1) {
      S.drawing.pts.push({ x: ip.x, y: ip.y });
      finalizeSh();
    }

  } else if (t === 'point') {
    S.drawing = { type: t, pts: [{ x: ip.x, y: ip.y }], fill: false };
    finalizeSh();

  } else if (t === 'box') {
    // Sabit boyutlu kutu — tek tıkla yerleştir
    if (typeof handleBoxClick === 'function') handleBoxClick(ip.x, ip.y);
  }
}

// ── SAĞ TIK BAĞLAM MENÜSÜ ────────────────────────

cw.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (S.tool === 'select' || S.tool === 'direct') {
    const cp  = evPos(e);
    const ip  = scrToImg(cp.x, cp.y);
    const hit = hitTest(ip.x, ip.y);
    if (hit) {
      if (!S.sel.includes(hit.id)) S.sel = [hit.id];
      S.selPtIdx = -1;
      if (S.tool === 'direct') {
        const pi = hitPtTest(hit, ip.x, ip.y);
        if (pi >= 0) S.selPtIdx = pi;
      }
      rSL(); render();
      sctx(e, hit);
    }
  }
});

// ── SÜRÜKLE BIRAK ─────────────────────────────────

function _isAcceptedFile(f) {
  return f.type.startsWith('image/') || f.type.startsWith('video/') ||
         f.name.endsWith('.json') || f.name.endsWith('.txt');
}

/** Bir dizin/dosya entry'sini özyinelemeli gezip File nesnelerini toplar. */
function _walkEntry(entry, out) {
  return new Promise(resolve => {
    if (!entry) { resolve(); return; }
    if (entry.isFile) {
      entry.file(f => { out.push(f); resolve(); }, () => resolve());
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const readBatch = () => reader.readEntries(async batch => {
        if (!batch.length) { resolve(); return; }     // dizin bitti
        await Promise.all(batch.map(en => _walkEntry(en, out)));
        readBatch();                                   // dizin parça parça okunur
      }, () => resolve());
      readBatch();
    } else resolve();
  });
}

async function mDrop(e) {
  e.preventDefault();
  if (typeof _requireProject === 'function' && !_requireProject()) return;

  // Klasör bırakma desteği: entry'leri SENKRON yakala (await sonrası liste temizlenir)
  const items = e.dataTransfer.items;
  const entries = [];
  if (items && items.length && items[0].webkitGetAsEntry) {
    for (const it of items) {
      const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (en) entries.push(en);
    }
  }

  let files;
  if (entries.length) {
    const collected = [];
    await Promise.all(entries.map(en => _walkEntry(en, collected)));
    files = collected;
  } else {
    files = Array.from(e.dataTransfer.files);
  }

  const accepted = files.filter(_isAcceptedFile);
  if (accepted.length) hFiles(accepted);
  else if (typeof toast === 'function') toast('Klasörde yüklenebilir görsel/video/JSON bulunamadı.', 'warn');
}

// ── KLAVYE KISAYOLLARI ────────────────────────────

document.addEventListener('keydown', e => {
  const tag  = document.activeElement.tagName.toLowerCase();
  if (['input', 'textarea'].includes(tag)) return;
  const ctrl = e.ctrlKey || e.metaKey;

  // ── Ok tuşlarıyla seçili şekli hareket ettir (Özellik ⑥) ──
  // Shift ile hassas (1px), normalde 5px. Görüntü sınırı dışına taşımaz.
  if (!ctrl && S.sel.length > 0 &&
      ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) {
    e.preventDefault();
    const STEP = e.shiftKey ? 1 : 5;
    let dx = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
    let dy = e.key === 'ArrowUp'   ? -STEP : e.key === 'ArrowDown'  ? STEP : 0;
    const sels = S.sel.map(id => S.shapes.find(s => s.id === id)).filter(Boolean);
    if (S.img && sels.length) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      sels.forEach(s => s.pts.forEach(p => {
        if (p.x < minX) minX = p.x;  if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;  if (p.y > maxY) maxY = p.y;
      }));
      dx = Math.max(-minX, Math.min(S.iw - maxX, dx));
      dy = Math.max(-minY, Math.min(S.ih - maxY, dy));
    }
    if (dx || dy) {
      pH();
      sels.forEach(s => s.pts.forEach(p => { p.x += dx; p.y += dy; }));
      setD(); render(); rInsp();
    }
    return;
  }

  if (ctrl) {
    if (e.key === 's' && e.shiftKey) { e.preventDefault(); if(typeof saveAllFiles==='function') saveAllFiles(); return; }
    if (e.key === 's') { e.preventDefault(); saveLbls(); return; }
    if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); redo(); return; }
    // Zoom: orijinal boyut (Ctrl+0) / genişliğe sığdır (Ctrl+Shift+F) (Özellik ⑨)
    if (e.key === '0') { e.preventDefault(); zoomOrg(); return; }
    if ((e.key === 'f' || e.key === 'F') && e.shiftKey) { e.preventDefault(); fitWidth(); return; }
    // Önceki etiketleri kopyalayarak gezinme (Özellik ⑪): Ctrl+Shift+D ileri, Ctrl+Shift+A geri
    if ((e.key === 'd' || e.key === 'D') && e.shiftKey) { e.preventDefault(); const t=S.keepPrev; S.keepPrev=true; if(typeof Player!=='undefined')Player.pause(); nextImg(); S.keepPrev=t; return; }
    if ((e.key === 'a' || e.key === 'A') && e.shiftKey) { e.preventDefault(); const t=S.keepPrev; S.keepPrev=true; if(typeof Player!=='undefined')Player.pause(); prevImg(); S.keepPrev=t; return; }
    if (e.key === 'c') { copyS();  return; }
    if (e.key === 'v') { pasteS(); return; }
    if (e.key === 'd') { e.preventDefault(); dupS(); return; }
    if (e.key === '=' || e.key === '+') { e.preventDefault(); zIn();  return; }
    if (e.key === '-') { e.preventDefault(); zOut(); return; }
    if (e.key === 'o') { e.preventDefault(); ofi();  return; }
    if (e.key === 'O') { e.preventDefault(); odi();  return; }
    // Ctrl+Shift+P → Proje Aç; Ctrl+P → "Önceki etiketleri koru" toggle (Özellik ⑪)
    if ((e.key === 'p' || e.key === 'P') && e.shiftKey) { e.preventDefault(); if (typeof Project !== 'undefined') Project.openModal(); return; }
    if (e.key === 'p') { e.preventDefault(); togKeepPrev(); return; }
    if (e.key === 'r' || e.key === 'R') { if (e.shiftKey) { e.preventDefault(); if (typeof Project !== 'undefined') Project.refreshProject(); return; } }
  }

  switch (e.key) {
    case 'v': case 'V': setTool('select');    break;
    case 'p': case 'P': setTool('polygon');   break;
    case 'r': case 'R': setTool('rectangle'); break;
    case 'c': case 'C': if (!ctrl) setTool('circle'); break;
    case 'l': case 'L': setTool('line');      break;
    case '.':           setTool('point');     break;
    case 'b': case 'B': if (!ctrl) setTool('box'); break;
    case 'e': case 'E': editSelLbl();         break;
    case 'f': case 'F': fitW();               break;
    case 't': case 'T':
      // Tüm şekilleri göster/gizle (toggle) — Özellik ⑪
      if (!ctrl) {
        const anyVis = S.shapes.some(s => s.vis !== false);
        anyVis ? hideAll() : showAll();
      }
      break;
    case ' ':
      e.preventDefault();
      if (typeof Player !== 'undefined') Player.toggle();
      break;
    case 'a': case 'A': if (!ctrl) { if (typeof Player !== 'undefined') Player.pause(); prevImg(); } break;
    case 'd': case 'D': if (!ctrl) { if (typeof Player !== 'undefined') Player.pause(); nextImg(); } break;
    case 'Delete': case 'Backspace': delSel(); break;
    case '?': showKS(); break;
    case 'Escape':
      if (S.drawing) {
        S.drawing = null; updHint(); render();
      } else if (document.getElementById('lpop').classList.contains('open')) {
        cancelLbl();
      } else {
        S.sel = []; S.selPtIdx = -1;
        rSL(); rInsp(); render();
      }
      break;
  }
});

// Menü ve bağlam menüsü dışına tıklamada kapat
document.addEventListener('click', e => {
  if (!e.target.closest('.mnu')) cmenus();
  if (!e.target.closest('#ctx'))  cctx();
});

// Canvas boyut değişiminde yeniden render
new ResizeObserver(() => {
  rszC();
  if (S.img && S.img.complete) render();
}).observe(cw);

// Kaydedilmemiş değişiklik varken sekme/pencere kapanışında uyar (veri kaybını önler)
window.addEventListener('beforeunload', e => {
  if (S.dirty) {
    e.preventDefault();
    e.returnValue = '';   // tarayıcı standart "kaydedilmemiş değişiklik" uyarısını gösterir
    return '';
  }
});
