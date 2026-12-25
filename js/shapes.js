/* ================================================================
   shapes.js — Şekil İşlemleri
   Şekillerin oluşturulması, silinmesi, kopyalanması, yapıştırılması,
   görünürlük kontrolü, geçmiş (undo) yönetimi ve nokta düzenleme.
================================================================ */

// ── GEÇMİŞ (Undo) ────────────────────────────────

/**
 * Mevcut shapes dizisinin bir anlık görüntüsünü geçmişe ekler.
 * Yeni bir işlem yapıldığında "ileri al" (redo) yığını geçersiz kılınır.
 * Maksimum 50 adım saklanır.
 */
function pH() {
  S.hist.push(JSON.parse(JSON.stringify(S.shapes)));
  if (S.hist.length > 50) S.hist.shift();
  S.redo = [];   // yeni işlem → redo geçmişi temizlenir
}

/**
 * Geçmiş yığınını aktif görüntü için sıfırlar (görüntü değişiminde çağrılır).
 * Böylece bir görüntüde yapılan geri alma başka bir görüntünün şekillerini bozmaz.
 */
function resetHist() {
  S.hist = [JSON.parse(JSON.stringify(S.shapes || []))];
  S.redo = [];
}

/**
 * Son işlemi geri alır.
 */
function undo() {
  if (S.hist.length < 2) { toast('Geri alınacak işlem yok', 'info'); return; }
  S.redo.push(S.hist.pop());                 // mevcut durumu redo yığınına taşı
  if (S.redo.length > 50) S.redo.shift();
  S.shapes = JSON.parse(JSON.stringify(S.hist[S.hist.length - 1]));
  S.sel = []; S.selPtIdx = -1;
  setD(); rSL(); rCL(); rInsp(); render(); cmenus();
}

/**
 * Geri alınan işlemi yeniden uygular (redo).
 */
function redo() {
  if (!S.redo.length) { toast('İleri alınacak işlem yok', 'info'); return; }
  const next = S.redo.pop();
  S.hist.push(next);
  if (S.hist.length > 50) S.hist.shift();
  S.shapes = JSON.parse(JSON.stringify(next));
  S.sel = []; S.selPtIdx = -1;
  setD(); rSL(); rCL(); rInsp(); render(); cmenus();
}

// ── ŞEKİL SİLME ──────────────────────────────────

/**
 * Seçili şekilleri siler.
 */
function delSel() {
  if (!S.sel.length) return;
  S.shapes = S.shapes.filter(s => !S.sel.includes(s.id));
  S.sel = [];
  setD(); pH(); rSL(); rCL(); rInsp(); render(); cctx();
}

/**
 * Tüm şekilleri siler (onay ister).
 */
function delAll() {
  if (S.shapes.length && !confirm('Tüm şekiller silinsin mi?')) return;
  S.shapes = []; S.sel = [];
  setD(); pH(); rSL(); rCL(); rInsp(); render(); cmenus();
}

// ── KOPYALA / YAPISTIR / ÇOĞALT ──────────────────

/**
 * Seçili şekilleri panoya kopyalar.
 */
function copyS() {
  if (!S.sel.length) return;
  S.clip = S.shapes
    .filter(s => S.sel.includes(s.id))
    .map(s => JSON.parse(JSON.stringify(s)));
  toast(`${S.clip.length} şekil kopyalandı`, 'info');
  cmenus(); cctx();
}

/**
 * Panodan şekilleri 15px ofsetle yapıştırır.
 */
function pasteS() {
  if (!S.clip) return;
  const pasted = S.clip.map(s => ({
    ...JSON.parse(JSON.stringify(s)),
    id:  uid(),
    pts: s.pts.map(p => ({ x: p.x + 15, y: p.y + 15 }))
  }));
  S.shapes.push(...pasted);
  S.sel = pasted.map(s => s.id);
  setD(); pH(); rSL(); rCL(); render(); cmenus();
}

/**
 * Seçili şekli kopyalayıp hemen yapıştırır (çoğalt).
 */
function dupS() { copyS(); pasteS(); }

// ── GÖRÜNÜRLÜK ────────────────────────────────────

/** Tüm şekilleri görünür yapar. */
function showAll() { S.shapes.forEach(s => s.vis = true);  rSL(); render(); cmenus(); }

/** Tüm şekilleri gizler. */
function hideAll() { S.shapes.forEach(s => s.vis = false); rSL(); render(); cmenus(); }

/**
 * Seçili şekillerin görünürlüğünü tersine çevirir.
 */
function togSelVis() {
  S.sel.forEach(id => {
    const s = S.shapes.find(x => x.id === id);
    if (s) s.vis = (s.vis === false) ? true : false;
  });
  rSL(); render(); cctx();
}

/**
 * Aktif görüntüde henüz kullanılmayan en küçük pozitif Group ID'yi döndürür.
 * Etiket popover'ında öneri (placeholder) olarak gösterilir.
 */
function nextAvailableGid() {
  const used = new Set(S.shapes.filter(s => s.gid != null).map(s => +s.gid));
  let i = 1;
  while (used.has(i)) i++;
  return i;
}

// ── NOKTA DÜZENLEME ───────────────────────────────

/**
 * Doğrudan seçim aracıyla seçili noktayı şekilden siler.
 * Şeklin en az 3 noktası kalacak şekilde korunur.
 */
function rmSelPt() {
  cctx();
  const sh = S.shapes.find(s => s.id === S.sel[0]);
  if (sh && S.selPtIdx >= 0 && sh.pts.length > 3) {
    sh.pts.splice(S.selPtIdx, 1);
    S.selPtIdx = -1;
    setD(); pH(); render(); rInsp();
  }
}

// ── YÖRÜNGE GÖRÜNÜMÜ ──────────────────────────────

/**
 * Seçili şeklin AI takip yörüngesini göster/gizle (toggle).
 */
function togTraj() {
  cctx();
  const sh = S.shapes.find(s => s.id === S.sel[0]);
  if (!sh || sh.gid == null) return;
  // 'selected' moduna geç ve bu GID'i ekle/çıkar
  if (S.traj.mode === 'off') {
    S.traj.mode = 'selected';
    S.showTrajGid = sh.gid;
    _syncTrajUI();
  } else if (S.traj.mode === 'selected' && S.showTrajGid === sh.gid) {
    S.showTrajGid = null;
    if (!S.sel.some(id => { const s = S.shapes.find(x=>x.id===id); return s&&s.gid!=null&&s.gid!==sh.gid; })) {
      S.traj.mode = 'off';
      _syncTrajUI();
    }
  } else {
    S.showTrajGid = sh.gid;
    S.traj.mode = 'selected';
    _syncTrajUI();
  }
  render();
}
