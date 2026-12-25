/* ================================================================
   ui.js — Arayüz Güncellemeleri & Yardımcılar
   Sağ panel (denetçi), şekil listesi, etiket listesi, bayrak paneli,
   tema değiştirme, menü kontrolü, toast bildirimleri ve kısayol ekranı.
================================================================ */

// ── PANEL GÜNCELLEMELERİ ─────────────────────────

/**
 * Sağ paneldeki şekil listesini yeniden oluşturur.
 */
function rSL() {
  const el = document.getElementById('shlist');
  document.getElementById('shcnt').textContent = S.shapes.length;
  document.getElementById('sb-sh').textContent = S.shapes.length;

  if (!S.shapes.length) {
    el.innerHTML = '<div class="empty">Henüz şekil yok.<br>Araç seçip çizmeye başlayın.</div>';
    return;
  }

  // Gruplama (Tür bazlı toplama)
  const groups = {};
  S.shapes.forEach(sh => {
    const l = sh.label || '(etiketsiz)';
    if (!groups[l]) groups[l] = [];
    groups[l].push(sh);
  });

  let html = '';
  for (const lbl in groups) {
    const shapes = groups[lbl];
    html += `
      <div class="sl-group">
        <div class="sl-group-hdr" onclick="this.nextElementSibling.style.display = this.nextElementSibling.style.display === 'none' ? '' : 'none'" style="padding:6px 12px; border-bottom:1px solid var(--bdr); background:var(--bg2); cursor:pointer; font-weight:600; font-size:12px; display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center;">
            <div class="slsw" style="background:${lc(lbl)}; margin-right:8px; opacity:1"></div>
            <span>${escH(lbl)}</span>
          </div>
          <span style="background:var(--fill3); color:var(--lbl2); padding:2px 8px; border-radius:10px; font-size:11px;">${shapes.length}</span>
        </div>
        <div class="sl-group-items">
    `;
    html += shapes.map(sh => `
      <div class="sli ${S.sel.includes(sh.id) ? 'sel' : ''}" onclick="selSh('${sh.id}',event)" style="padding-left:24px;">
        <span class="sllbl" style="font-family:var(--mono)">ID: ${sh.id}</span>
        ${sh.gid != null ? `<span class="slgid">#${sh.gid}</span>` : ''}
        <span class="sltype">${sh.type}</span>
        <div class="slact">
          <button class="ibtn" onclick="togV('${sh.id}',event)" title="Görünürlük"
            style="font-size:10px">${sh.vis === false ? '&#9675;' : '&#9679;'}</button>
          <button class="ibtn" onclick="editShLbl('${sh.id}',event)" title="Etiketi düzenle"
            style="font-size:10px">E</button>
          <button class="ibtn danger" onclick="dsh('${sh.id}',event)">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" stroke-width="2.5">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </div>`).join('');
    html += `</div></div>`;
  }
  el.innerHTML = html;
}


/**
 * Sağ paneldeki etiket sınıfları listesini yeniden oluşturur.
 */
function rCL() {
  const el = document.getElementById('cllist');
  if (!el) return;

  const cnt = {};
  for (const f of S.files) for (const s of (f.shapes || [])) if (s.label) cnt[s.label] = (cnt[s.label] || 0) + 1;
  for (const s of S.shapes) if (s.label) cnt[s.label] = (cnt[s.label] || 0) + 1;

  const all = [...new Set([...S.allLbls, ...Object.keys(cnt)])];
  if (!all.length) {
    el.innerHTML = '<div class="empty">Henüz etiket yok.<br>+ butonuyla ekleyin.</div>';
    return;
  }

  el.innerHTML = all.map(lbl => {
    const c = cnt[lbl] || 0;
    const lblE = escH(lbl);              // HTML metin/öznitelik için
    const lblJs = escH(_escJs(lbl));     // onclick JS-string argümanı için (XSS güvenli)
    return `<div class="cli" data-lbl="${lblE}">
      <div class="cldot" style="background:${lc(lbl)}"></div>
      <span class="clname" onclick="filtByLbl('${lblJs}')" title="${lblE}">${lblE}</span>
      <span class="clcnt">${c}</span>
      <div class="cli-actions">
        <button class="ibtn" onclick="openRenameLabelDialog('${lblJs}')" title="Yeniden Adlandır">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button class="ibtn danger" onclick="deleteLabelConfirm('${lblJs}')" title="Sil">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6m4-6v6"/></svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

// NOT: openAddLabelDialog / closeAddLabelDialog / confirmAddLabel /
// openRenameLabelDialog / deleteLabelConfirm fonksiyonları "ETİKET YÖNETİMİ UI"
// bölümünde (tek kaynak) tanımlı. Buradaki eski kopyalar hoisting nedeniyle zaten
// geçersizdi (sonraki tanım kazanıyordu) — kaldırıldı.


/**
 * Bayrak listesini yeniden oluşturur.
 */
function rFLG() {
  const el = document.getElementById('flaglist');
  if (!S.files.length || S.idx < 0) {
    el.innerHTML = '<div class="empty">Görüntü yok.</div>'; return;
  }
  el.innerHTML = S.allFlags.map(flg => `
    <div class="cli" onclick="togFlag('${escH(_escJs(flg))}')">
      <input type="checkbox" ${S.flags[flg] ? 'checked' : ''}
        style="pointer-events:none;margin-right:8px" readonly>
      <span class="clname">${escH(flg)}</span>
    </div>`).join('');
}

/** Bayrağı açıp kapatır. */
function togFlag(flg) {
  S.flags[flg] = !S.flags[flg];
  setD(); rFLG();
}

// ── DENETÇİ (Inspector) ───────────────────────────

/**
 * Sağ paneldeki denetçi bölümünü seçili şekle göre günceller.
 */
function rInsp() {
  const empty = document.getElementById('inspempty');
  const body  = document.getElementById('inspbody');
  if (S.sel.length !== 1) {
    empty.style.display = ''; body.style.display = 'none'; return;
  }
  const sh = S.shapes.find(s => s.id === S.sel[0]);
  if (!sh) { empty.style.display = ''; body.style.display = 'none'; return; }
  empty.style.display = 'none'; body.style.display = '';

  document.getElementById('if-label').value = sh.label || '';
  document.getElementById('if-desc').value  = sh.desc || '';
  document.getElementById('if-type').value  = sh.type;
  document.getElementById('if-pts').value   = sh.pts?.length || 0;

  const gidRow = document.getElementById('gid-row');
  if (sh.gid != null) {
    gidRow.style.display = '';
    document.getElementById('if-gid').value = sh.gid;
  } else {
    gidRow.style.display = 'none';
  }

  const col = sh.color || lc(sh.label || '?');
  document.getElementById('if-color').value    = col;
  document.getElementById('if-colorhex').value = col;

  if (sh.pts && sh.pts.length) {
    const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
    document.getElementById('if-bbox').value =
      `${Math.round(Math.min(...xs))},${Math.round(Math.min(...ys))}` +
      ` - ${Math.round(Math.max(...xs))},${Math.round(Math.max(...ys))}`;
  }
}

// ── YAN PANEL YARDIMCILARI ────────────────────────

/** Şekli seçer ve denetçi sekmesine geçer. */
function selSh(id, e) {
  if (e) e.stopPropagation();
  S.sel = [id]; rSL(); rInsp(); stab('inspector'); render();
}

/** Şeklin görünürlüğünü açıp kapatır. */
function togV(id, e) {
  if (e) e.stopPropagation();
  const s = S.shapes.find(x => x.id === id);
  if (s) { s.vis = (s.vis === false) ? true : false; rSL(); render(); }
}

/** Belirtilen şekli doğrudan siler. */
function dsh(id, e) {
  if (e) e.stopPropagation();
  S.shapes = S.shapes.filter(s => s.id !== id);
  S.sel    = S.sel.filter(x => x !== id);
  setD(); pH(); rSL(); rCL(); rInsp(); render();
}

/** Şekli seçer ve etiket düzenleme modunu açar. */
function editShLbl(id, e) {
  if (e) e.stopPropagation();
  S.sel = [id]; rSL(); rInsp(); editSelLbl();
}

/** Belirtilen etikete sahip tüm şekilleri seçer. */
function filtByLbl(lbl) {
  S.sel = S.shapes.filter(s => s.label === lbl).map(s => s.id);
  rSL(); render();
}

// ── DENETÇİ GİRİŞ BAĞLANTILARI ───────────────────

/** Seçili şeklin etiketini denetçiden günceller. */
function updLbl(v) {
  const s = sS(); if (!s) return;
  s.label = v; s.color = lc(v);
  setD(); rSL(); rCL(); render();
}

/** Seçili şeklin açıklamasını günceller. */
function updDesc(v) { const s = sS(); if (s) { s.desc = v; setD(); } }

/** Seçili şeklin rengini günceller. */
function updColor(v) {
  const s = sS(); if (!s) return;
  s.color = v;
  document.getElementById('if-color').value    = v;
  document.getElementById('if-colorhex').value = v;
  setD(); render();
}

/** Seçili tek şekli döndürür. */
const sS = () => S.shapes.find(s => s.id === S.sel[0]);

// ── PARLAKLK / KONTRAST ───────────────────────────

function onBr() {
  S.bright = +document.getElementById('sl-b').value;
  document.getElementById('vl-b').textContent = S.bright;
  render();
}

function onCn() {
  S.cnt = +document.getElementById('sl-c').value;
  document.getElementById('vl-c').textContent = S.cnt;
  render();
}

// ── SEKME KONTROLÜ ────────────────────────────────

/**
 * Sağ paneldeki aktif sekmeyi değiştirir.
 * @param {string} t - Sekme adı (shapes, flags, classes, inspector, ai)
 */
function stab(t) {
  // AI sekmesi yalnız admin hesaplarına açık (buton gizli olsa da çağrıyı engelle)
  if (t === 'ai' && !document.body.classList.contains('admin')) t = 'analiz';
  const tabs = ['analiz','shapes','flags','classes','inspector','ai'];
  document.querySelectorAll('.segb').forEach((b, i) => {
    const on = tabs[i] === t;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.tabc').forEach(c => c.classList.remove('active'));
  document.getElementById(`tab-${t}`).classList.add('active');
}

// ── DURUM YARDIMCILARI ────────────────────────────

/**
 * Kaydedildi / Kaydedilmedi rozetini günceller.
 * @param {boolean} v - true: kaydedilmedi, false: kaydedildi
 */
function setD(v = true) {
  S.dirty = v;
  const b  = document.getElementById('sbadge');
  const tx = document.getElementById('savetxt');
  b.className    = 'sbadge ' + (v ? 'dirty' : 'saved');
  tx.textContent = v ? 'Kaydedilmedi' : 'Kaydedildi';
  if (v) _scheduleAutosave();
}

// ── OTOMATİK KAYDETME ─────────────────────────────
let _autosaveTimer = null;

/**
 * Projenin sessizce (kullanıcı etkileşimi olmadan) kaydedilebileceği bir hedef
 * var mı? Yalnızca sunucu, bağlı lokal klasör veya bulut modunda true döner.
 * Hedef yoksa otomatik kayıt dosya indirme tetiklemez (indirme spam'ini önler).
 */
function _canAutosave() {
  if (!S.autoSave || !S.project) return false;
  if (S.project.mode === 'cloud') return true;
  if (S.project.mode === 'server' && S.project.serverDir) return true;
  if (S.project.mode === 'local'  && S.project.dirHandle) return true;
  return false;
}

/** Düzenleme sonrası otomatik kaydı borçlandırarak (debounce) planlar. */
function _scheduleAutosave() {
  if (!_canAutosave()) return;
  if (_autosaveTimer) clearTimeout(_autosaveTimer);
  _autosaveTimer = setTimeout(async () => {
    _autosaveTimer = null;
    if (S.dirty && _canAutosave() && typeof Project !== 'undefined' && Project.saveProject) {
      try { await Project.saveProject(); }
      catch (e) { console.error('Otomatik kayıt hatası:', e); }
    }
  }, 1500);
}

/** Alt durum çubuğu mesajını günceller. */
function setMsg(m) { document.getElementById('sbmsg').textContent = m; }

// ── TEMA ──────────────────────────────────────────

/** Koyu/açık tema arasında geçiş yapar. */
function toggleTheme() {
  S.darkMode = !S.darkMode;
  document.body.classList.toggle('light', !S.darkMode);
  document.getElementById('theme-btn').textContent = 'Tema';
  if (typeof saveSettings === 'function') saveSettings();
}

// ── MENÜ KONTROLÜ ─────────────────────────────────

/** Belirtilen menüyü açar (diğerlerini kapatır). */
function tmenu(id) {
  const btn = document.getElementById(id);
  const isOpen = btn.classList.contains('open');
  cmenus();
  if (!isOpen) {
    btn.classList.add('open');
    btn.querySelector('.dd').classList.add('open');
  }
}

/** Tüm açık menüleri kapatır. */
function cmenus() {
  document.querySelectorAll('.mnu.open').forEach(b => {
    b.classList.remove('open');
    b.querySelector('.dd')?.classList.remove('open');
  });
}

// ── BAĞLAM MENÜSÜ ─────────────────────────────────

/** Canvas sağ tık bağlam menüsünü konumlandırır ve gösterir. */
function sctx(e, hit = null) {
  const m = document.getElementById('ctx');
  document.getElementById('ctx-rmpt').style.display =
    (S.selPtIdx >= 0)               ? 'flex'  : 'none';
  document.getElementById('ctx-traj').style.display =
    (hit && hit.gid != null)        ? 'flex'  : 'none';
  document.getElementById('ctx-casa').style.display =
    (hit && hit.gid != null)        ? 'flex'  : 'none';
  document.getElementById('ctx-sep').style.display  =
    (S.selPtIdx >= 0 || (hit && hit.gid != null)) ? 'block' : 'none';
  m.style.left = Math.min(e.clientX, window.innerWidth  - 215) + 'px';
  m.style.top  = Math.min(e.clientY, window.innerHeight - 185) + 'px';
  m.classList.add('open');
}

/** CASA Detay Grafiği — sağ tık menüsünden */
function ctxCASA() {
  cctx();
  const sh = S.shapes.find(s => S.sel.includes(s.id));
  if (!sh || sh.gid == null) { toast('Takip ID gerekli', 'warn'); return; }
  if (typeof AI !== 'undefined' && AI.openSingleCASA) AI.openSingleCASA(sh.gid);
}

/** Bağlam menüsünü kapatır. */
function cctx() { document.getElementById('ctx').classList.remove('open'); }

// ── TOAST BİLDİRİMLERİ ───────────────────────────

/**
 * Geçici bildirim gösterir.
 * @param {string} msg  - Mesaj metni
 * @param {string} type - 'info' | 'success' | 'warn' | 'error'
 * @param {string} toastId - Benzersiz kimlik (aynı ID ile gelirse yenisini açmaz, metni günceller)
 */
function toast(msg, type = 'info', toastId = null) {
  const c  = document.getElementById('toasts');
  // Tipe göre ikon, görünür süre ve erişilebilirlik rolü
  const ICONS = { success: '✓', error: '✕', warn: '⚠', info: 'ℹ' };
  const DUR   = { success: 2600, info: 2600, warn: 4500, error: 6000 };
  const icon  = ICONS[type] || ICONS.info;
  const body  = `<span class="tdot" aria-hidden="true">${icon}</span><span class="tmsg">${escH(msg)}</span>`;

  let el;
  if (toastId && document.getElementById('toast-' + toastId)) {
    el = document.getElementById('toast-' + toastId);
    // Eski timeout'u iptal et
    if (el._timer1) clearTimeout(el._timer1);
    if (el._timer2) clearTimeout(el._timer2);
  } else {
    el = document.createElement('div');
    if (toastId) el.id = 'toast-' + toastId;
    c.appendChild(el);
  }
  el.className = `toast ${type}`;
  // Hatalar anında okunmalı (assertive), diğerleri kibar duyurulur
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = body;

  el.style.opacity = '1';
  el.style.transform = 'scale(1)';

  el._timer1 = setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity    = '0';
    el.style.transform  = 'scale(.94)';
    el._timer2 = setTimeout(() => el.remove(), 260);
  }, DUR[type] || 2600);
}

/** Klavye kısayolları ekranını açar. */
function showKS() { cmenus(); document.getElementById('shortcuts').classList.add('open'); }

// ── AYARLAR ───────────────────────────────────────

function togAutoSave() {
  S.autoSave = !S.autoSave;
  document.getElementById('ic-autosave').style.opacity = S.autoSave ? 1 : 0;
  cmenus();
  if (typeof saveSettings === 'function') saveSettings();
  if (S.autoSave) {
    if (_canAutosave()) {
      toast('Otomatik kaydetme açık — değişiklikler kendiliğinden kaydedilir', 'success');
      if (S.dirty) _scheduleAutosave();
    } else {
      toast('Otomatik kaydetme açık, ancak sessiz kayıt için sunucu veya lokal klasör bağlı bir proje gerekir.', 'warn');
    }
  } else {
    toast('Otomatik kaydetme kapalı', 'info');
  }
}
function togSaveData() {
  S.saveData = !S.saveData;
  document.getElementById('ic-savedata').style.opacity = S.saveData ? 1 : 0;
  cmenus();
  if (typeof saveSettings === 'function') saveSettings();
}
function togKeepPrev() {
  S.keepPrev = !S.keepPrev;
  document.getElementById('ic-keepprev').style.opacity = S.keepPrev ? 1 : 0;
  cmenus();
  toast(S.keepPrev ? 'Önceki etiketleri koru: AÇIK' : 'Önceki etiketleri koru: KAPALI', 'info');
  if (typeof saveSettings === 'function') saveSettings();
}
function togKeepZoom() {
  S.keepZoom = !S.keepZoom;
  document.getElementById('ic-keepzoom').style.opacity = S.keepZoom ? 1 : 0;
  cmenus();
  if (typeof saveSettings === 'function') saveSettings();
}

/** Seçili şeklin boyutunu girdi alanlarına göre sabitler. */
function setBoxSizeFromInput() {
  const w = +document.getElementById('box-w').value;
  const h = +document.getElementById('box-h').value;
  if (!w || !h) { toast('Geçerli Genişlik ve Yükseklik girin.', 'warn'); return; }
  
  const s = sS();
  if (!s || s.type !== 'rectangle') { toast('Sadece dikdörtgenler için boyut sabitlenebilir.', 'warn'); return; }

  const xs = s.pts.map(p => p.x), ys = s.pts.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;

  s.pts = [
    { x: cx - w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy + h / 2 },
    { x: cx - w / 2, y: cy + h / 2 }
  ];

  setD(); render(); rInsp();
  toast(`Boyut ${w}x${h} olarak ayarlandı.`, 'success');
}

/** Legend (Etiket/Renk listesi) dışa aktar (.txt) */
function exportLegend() {
  const lines = S.allLbls.map(l => `${l},${lc(l)}`);
  const a = document.createElement('a');
  a.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(lines.join('\n'));
  a.download = 'labelme_legend.txt';
  a.click();
  toast('Legend (.txt) indirildi', 'success');
}

/** Legend (Etiket/Renk listesi) içe aktar (.txt) */
function importLegend() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.txt';
  inp.onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const lines = reader.result.split('\n').filter(l => l.trim());
      let count = 0;
      lines.forEach(line => {
        const [lbl, color] = line.split(',').map(s => s.trim());
        if (lbl && !S.allLbls.includes(lbl)) S.allLbls.push(lbl);
        if (lbl && color) {
          // Eğer renk varsa lColors'u (veya lc önbelleğini) güncellemek isterseniz:
          // lColors[lbl] = color; // lc içindeki lColors'a erişimimiz yoksa Project üzerinden gitmeli
          if (typeof Project !== 'undefined') Project.addCustomLabel(lbl);
        }
        count++;
      });
      rCL();
      toast(`${count} adet etiket legend'dan yüklendi.`, 'success');
    };
    reader.readAsText(file);
  };
  inp.click();
}

// ── ETİKET YÖNETİMİ UI ───────────────────────────────────────

function openAddLabelDialog() {
  const row = document.getElementById('add-label-row');
  const inp = document.getElementById('new-label-input');
  if (!row) return;
  row.style.display = 'flex';
  if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 50); }
}

function closeAddLabelDialog() {
  const row = document.getElementById('add-label-row');
  if (row) row.style.display = 'none';
}

function confirmAddLabel() {
  const inp = document.getElementById('new-label-input');
  if (!inp) return;
  const lbl = inp.value.trim();
  if (!lbl) { toast('Etiket adı boş olamaz', 'warn'); return; }
  if (S.allLbls.includes(lbl)) { toast(`"${lbl}" zaten mevcut`, 'warn'); return; }
  if (typeof Project !== 'undefined') {
    Project.addCustomLabel(lbl);
  } else {
    S.allLbls.push(lbl);
    rCL();
  }
  toast(`Etiket eklendi: ${lbl}`, 'success');
  closeAddLabelDialog();
}

// Yeniden adlandırma — inline inline düzenleme
function openRenameLabelDialog(lbl) {
  // Etiket satırını inline input'a çevir
  const row = document.querySelector(`.lbl-row[data-lbl="${CSS.escape(lbl)}"]`);
  if (!row) return;
  const nameEl = row.querySelector('.clname');
  if (!nameEl) return;
  const inp = document.createElement('input');
  inp.className = 'sf';
  inp.value = lbl;
  inp.style.cssText = 'flex:1;padding:3px 6px;font-size:12px;min-width:0';
  inp.onkeydown = e => {
    if (e.key === 'Enter')  { doRename(lbl, inp.value); }
    if (e.key === 'Escape') { rCL(); }
    e.stopPropagation();
  };
  inp.onblur = () => { doRename(lbl, inp.value); };
  nameEl.replaceWith(inp);
  inp.select();
}

function doRename(oldLbl, newLbl) {
  newLbl = newLbl.trim();
  if (!newLbl || newLbl === oldLbl) { rCL(); return; }
  if (typeof Project !== 'undefined') {
    const ok = Project.renameCustomLabel(oldLbl, newLbl);
    if (!ok) { toast('Yeniden adlandırılamadı (bu ad zaten var)', 'warn'); rCL(); return; }
    toast(`"${oldLbl}" → "${newLbl}"`, 'success');
  }
}

function deleteLabelConfirm(lbl) {
  if (!confirm(`"${lbl}" etiketi ve bu etikete sahip tüm şekiller silinsin mi?`)) return;
  if (typeof Project !== 'undefined') {
    // Şekilleri sil
    S.files.forEach(f => { f.shapes = (f.shapes||[]).filter(s => s.label !== lbl); });
    S.shapes = S.shapes.filter(s => s.label !== lbl);
    Project.removeCustomLabel(lbl);
    render();
    toast(`"${lbl}" silindi`, 'success');
  }
}

// NOT: switchProjTab() ve openServerDirDirect() main.js'te tanımlı (tek kaynak).

// ── TRAJEKTÖR KONTROL PANELİ ──────────────────────

/** Trajektör modunu ayarlar ve UI'ı senkronize eder */
function setTrajMode(mode) {
  S.traj.mode = mode;
  if (mode !== 'selected') S.showTrajGid = null;
  _syncTrajUI();
  if (typeof render === 'function') render();
}

/** Renk modunu ayarlar */
function setTrajColor(colorMode) {
  S.traj.colorMode = colorMode;
  _syncTrajUI();
  if (typeof render === 'function') render();
}

/** "Yörüngeleri Göster" toggle butonunun görünümünü günceller */
function _syncTrajDrawButton() {
  const btn = document.getElementById('btn-draw-traj');
  if (!btn) return;
  const on = S.traj.mode === 'all';
  btn.textContent = on ? 'Yörüngeleri Gizle' : 'Yörüngeleri Göster (Aç/Kapa)';
  btn.style.background = on ? 'var(--orange)' : 'var(--fill3)';
  btn.style.color = on ? '#fff' : 'var(--lbl2)';
}

/** Buton aktiflik durumlarını ve hız efsanesini günceller */
function _syncTrajUI() {
  const mode  = S.traj.mode;
  const cmode = S.traj.colorMode;

  const btns = {
    off:      document.getElementById('traj-btn-off'),
    all:      document.getElementById('traj-btn-all'),
    selected: document.getElementById('traj-btn-selected'),
  };
  const cbtns = {
    id:    document.getElementById('traj-color-id'),
    speed: document.getElementById('traj-color-speed'),
  };

  const activeStyle   = 'background:var(--orange);color:#fff';
  const inactiveStyle = '';

  Object.entries(btns).forEach(([k, el]) => {
    if (el) el.style.cssText = (k === mode) ? activeStyle : inactiveStyle;
  });
  Object.entries(cbtns).forEach(([k, el]) => {
    if (el) el.style.cssText = (k === cmode) ? activeStyle : inactiveStyle;
  });

  const legend = document.getElementById('traj-speed-legend');
  if (legend) legend.style.display = cmode === 'speed' ? '' : 'none';

  _syncTrajDrawButton();
}

/** Takip tamamlandığında trajektör panelini göster */
function showTrajPanel() {
  const panel   = document.getElementById('traj-panel');
  const divider = document.getElementById('traj-divider');
  if (panel)   panel.style.display   = '';
  if (divider) divider.style.display = '';
  _syncTrajUI();
}

/** Trajektör panelini gizle (yeni proje açılınca) */
function hideTrajPanel() {
  const panel   = document.getElementById('traj-panel');
  const divider = document.getElementById('traj-divider');
  if (panel)   panel.style.display   = 'none';
  if (divider) divider.style.display = 'none';
  S.traj.mode = 'off';
  S.showTrajGid = null;
  _syncTrajDrawButton();
}


// ── Görüntü Ayarları: video üstü etiket / CASA metrik kutusu aç-kapa ──
function setOverlayPref(which, on) {
  if (which === 'labels') { S.showBoxLabels = !!on; try { localStorage.setItem('labelme_show_labels', on ? '1' : '0'); } catch (_) {} }
  if (which === 'casa')   { S.showCasaOverlay = !!on; try { localStorage.setItem('labelme_show_casa', on ? '1' : '0'); } catch (_) {} }
  if (typeof render === 'function') render();
}
document.addEventListener('DOMContentLoaded', () => {
  const a = document.getElementById('chk-show-labels'); if (a) a.checked = S.showBoxLabels !== false;
  const b = document.getElementById('chk-show-casa');   if (b) b.checked = S.showCasaOverlay !== false;
});
