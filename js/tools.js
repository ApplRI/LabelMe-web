/* ================================================================
   tools.js — Araç Yönetimi & Çizim Mantığı
   Aktif aracı değiştirme, çizim başlatma/bitirme ve
   şekil tamamlama (finalize) akışı burada yönetilir.
================================================================ */

// ── ARAÇ SEÇİMİ ──────────────────────────────────

/**
 * Aktif çizim aracını değiştirir; UI güncellemelerini de tetikler.
 * @param {string} t - Araç adı (polygon, rectangle, circle, line, vb.)
 */
function setTool(t) {
  S.tool    = t;
  S.drawing = null; // araç değişince yarım çizimi iptal et
  updHint();

  // Fare imleci
  const drawCursors = ['polygon','rectangle','circle','line','linestrip','point','box'];
  cw.className = drawCursors.includes(t) ? '' : 'cur-default';

  // Sol araç çubuğu
  document.querySelectorAll('.tl').forEach(b => b.classList.remove('active'));
  const tb = document.getElementById(`tl-${t}`);
  if (tb) tb.classList.add('active');

  // Durum çubuğu
  const names = {
    select:'Seç', direct:'Nokta Seç',
    polygon:'Poligon', rectangle:'Dikdörtgen', circle:'Daire',
    line:'Çizgi', point:'Nokta', linestrip:'Sürekli Çizgi',
    box:'Sabit Kutu'
  };
  document.getElementById('sb-tl').textContent = names[t] || t;
  cmenus();
  render();
}

/**
 * Dolgu modunu açıp kapatır.
 */
function togFill() {
  S.fill = !S.fill;
  document.getElementById('tl-fill')?.classList.toggle('active', S.fill);
  // Dolgu global bir görüntü modu → tüm şekiller anında yeniden çizilmeli.
  render();
  toast(S.fill ? 'Dolgu açık' : 'Dolgu kapalı', 'info');
}

/**
 * Aktif çizime göre ekranın altındaki ipucu metnini günceller.
 */
function updHint() {
  const el = document.getElementById('dhint');
  if (!S.drawing) { el.classList.add('hidden'); return; }

  const hints = {
    polygon: S.drawing.pts.length < 3
      ? `${S.drawing.pts.length} nokta - en az 3 gerekli`
      : `${S.drawing.pts.length} nokta - çift tıkla veya ilk noktaya tıkla`,
    rectangle: 'Karşı köşeye tıkla',
    circle:    'Yarıçap için tıkla',
    line:      'Bitiş noktasına tıkla',
    linestrip: `${S.drawing.pts.length} nokta — sağ tuş veya çift tıkla ile bitir`,
  };
  const msg = hints[S.drawing.type || S.tool] || '';
  if (!msg) { el.classList.add('hidden'); return; }
  el.textContent = msg;
  el.classList.remove('hidden');
}

// ── ŞEKİL FİNALİZASYONU ──────────────────────────

/**
 * Çizimi tamamlar ve etiket popover'ını açar.
 * Minimum nokta sayısı kontrolü burada yapılır.
 */
function finalizeSh() {
  if (!S.drawing || !S.drawing.pts.length) return;
  const sh = S.drawing;

  // Çizim durumunu hemen sıfırla
  S.drawing = null;
  updHint();
  render();

  if (sh.type === 'polygon'  && sh.pts.length < 3) {
    toast('Poligon en az 3 nokta gerektirir', 'warn'); return;
  }
  if (sh.type === 'linestrip' && sh.pts.length < 2) {
    toast('Çizgi en az 2 nokta gerektirir', 'warn'); return;
  }
  if (sh.type === 'line' && sh.pts.length < 2) return;

  showPop(sh, false);
}

// ── ETİKET POPOVER ────────────────────────────────

/**
 * Etiket girişi için popover açar.
 * @param {object}  psh      - Şekil nesnesi (yeni veya mevcut)
 * @param {boolean} editMode - true: mevcut etiketi düzenleme
 */
function showPop(psh, editMode) {
  // Halihazırda bekleyen bir popover varsa (S.pendCb) onu YUTMA — önce ÇÖZ.
  // Aksi halde kullanıcı yeni bir şekil çizip etiketlemeden başka bir popover
  // açarsa (ör. kısayol) önceki yeni şekil S.shapes'e hiç eklenmeden kaybolurdu.
  // confirmLbl(): girilmiş etiket varsa işler, boşsa temiz iptal eder.
  if (typeof S.pendCb === 'function') {
    try { confirmLbl(); } catch (_) {}
  }

  const pop = document.getElementById('lpop');
  document.getElementById('pshtype').textContent = editMode ? 'düzenle' : psh.type;

  // Önceden kullanılan etiket kısayolları
  const pre = document.getElementById('ppresets');
  pre.innerHTML = '';
  const used = [...new Set([...S.shapes.map(s => s.label).filter(Boolean), ...S.allLbls])].slice(0, 14);
  for (const lbl of used) {
    const btn = document.createElement('button');
    btn.className = 'pp';
    const dot = document.createElement('span');
    dot.className = 'ppdot';
    dot.style.background = lc(lbl);
    btn.appendChild(dot);
    btn.appendChild(document.createTextNode(lbl));
    btn.onclick = () => {
      document.getElementById('pinp').value = lbl;
      confirmLbl();
    };
    pre.appendChild(btn);
  }

  const inp = document.getElementById('pinp');
  inp.value = editMode && psh.label ? psh.label : '';

  // Autocomplete datalist'ini güncel etiketlerle doldur (Özellik ⑩)
  const dl = document.getElementById('pop-lbl-list');
  if (dl) {
    dl.innerHTML = '';
    [...new Set([...S.allLbls, ...S.shapes.map(s => s.label).filter(Boolean)])].forEach(lbl => {
      const opt = document.createElement('option');
      opt.value = lbl;
      dl.appendChild(opt);
    });
  }

  // Group ID + Açıklama alanları (Özellik ②)
  const gidEl  = document.getElementById('pop-gid');
  const descEl = document.getElementById('pop-desc');
  if (gidEl) {
    gidEl.value = (editMode && psh.gid != null) ? psh.gid : '';
    const ng = (typeof nextAvailableGid === 'function') ? nextAvailableGid() : '';
    gidEl.placeholder = ng ? `${ng} (opsiyonel)` : '(opsiyonel)';
  }
  if (descEl) descEl.value = (editMode && psh.desc) ? psh.desc : '';

  // Popover konumunu şeklin ilk noktasına göre ayarla
  const cRect = cw.getBoundingClientRect();
  let cx = cRect.width / 2, cy = cRect.height / 2;
  if (psh.pts && psh.pts.length) {
    const sp = imgToScr(psh.pts[0].x, psh.pts[0].y);
    cx = sp.x; cy = sp.y;
  }
  const pw = 272, ph = 320;
  let l = cx + 14, t = cy - 20;
  if (l + pw > cRect.width  - 8) l = cx - pw - 14;
  if (t + ph > cRect.height - 8) t = cRect.height - ph - 8;
  if (t < 8) t = 8;
  if (l < 8) l = 8;

  pop.style.left = l + 'px';
  pop.style.top  = t + 'px';
  pop.classList.add('open');
  setTimeout(() => inp.focus(), 40);

  // Onay geri çağırması
  S.pendCb = (lbl, gidVal, descVal) => {
    if (!lbl) return;
    if (!S.allLbls.includes(lbl)) S.allLbls.push(lbl);

    // Group ID çözümle (Özellik ②)
    let gid = null;
    if (gidVal != null && gidVal !== '') {
      const n = parseInt(gidVal);
      gid = isNaN(n) ? null : n;
    }
    // Group ID çakışma uyarısı (Özellik ⑮)
    if (gid != null) {
      const conflict = S.shapes.find(s => s.gid === gid && s.id !== psh.id);
      if (conflict) toast(`Uyarı: Group ID ${gid} zaten "${conflict.label || '?'}" şeklinde kullanılıyor`, 'warn');
    }

    if (!editMode) {
      psh.id    = uid();
      psh.label = lbl;
      psh.color = lc(lbl);
      psh.vis   = true;
      psh.gid   = gid;
      psh.desc  = descVal || '';
      S.shapes.push(psh);
      S.sel = [psh.id];
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      toast(`"${lbl}" eklendi`, 'success');
    } else {
      psh.label = lbl;
      psh.color = lc(lbl);
      psh.gid   = gid;
      psh.desc  = descVal || '';
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      toast(`Etiket: "${lbl}"`, 'info');
    }
  };

  const popKey = ev => {
    if (ev.key === 'Enter')  { ev.preventDefault(); confirmLbl(); }
    if (ev.key === 'Escape') cancelLbl();
  };
  inp.onkeydown = popKey;
  if (gidEl)  gidEl.onkeydown  = popKey;
  if (descEl) descEl.onkeydown = popKey;
}

function confirmLbl() {
  const lbl    = document.getElementById('pinp').value.trim();
  const gidEl  = document.getElementById('pop-gid');
  const descEl = document.getElementById('pop-desc');
  const gidVal  = gidEl  ? gidEl.value.trim()  : '';
  const descVal = descEl ? descEl.value.trim() : '';
  document.getElementById('lpop').classList.remove('open');
  if (lbl && S.pendCb) S.pendCb(lbl, gidVal, descVal);
  S.pendCb = null;
}

function cancelLbl() {
  document.getElementById('lpop').classList.remove('open');
  S.pendCb = null;
}

/**
 * Seçili şeklin etiketini düzenleme modunda açar.
 */
function editSelLbl() {
  cctx(); cmenus();
  const sh = S.shapes.find(s => s.id === S.sel[0]);
  if (!sh) { toast('Önce bir şekil seçin', 'warn'); return; }
  // showPop(editMode=true) etiket + Group ID + açıklama düzenlemesini birlikte yönetir
  showPop(sh, true);
}

// ── ZOOM / PAN ────────────────────────────────────

function zIn() {
  const c = { x: viewW() / 2, y: viewH() / 2 };
  const nz = Math.min(60, S.zoom * 1.2);
  S.ox = c.x - (c.x - S.ox) * (nz / S.zoom);
  S.oy = c.y - (c.y - S.oy) * (nz / S.zoom);
  S.zoom = nz;
  render(); cmenus();
}

function zOut() {
  const c = { x: viewW() / 2, y: viewH() / 2 };
  const nz = Math.max(0.05, S.zoom * 0.8);
  S.ox = c.x - (c.x - S.ox) * (nz / S.zoom);
  S.oy = c.y - (c.y - S.oy) * (nz / S.zoom);
  S.zoom = nz;
  render(); cmenus();
}

/**
 * Görüntüyü canvas'a sığdır (fit to window).
 */
function fitW() {
  if (!S.img) return;
  rszC();
  const W = viewW(), H = viewH();
  S.zoom = Math.min(W / S.iw, H / S.ih) * 0.94;
  S.ox   = (W - S.iw * S.zoom) / 2;
  S.oy   = (H - S.ih * S.zoom) / 2;
  render(); cmenus();
}

/**
 * Görüntüyü orijinal boyutunda (%100 zoom) ortalar.
 */
function zoomOrg() {
  if (!S.img) return;
  rszC();
  S.zoom = 1;
  S.ox   = (viewW() - S.iw) / 2;
  S.oy   = (viewH() - S.ih) / 2;
  render(); cmenus();
}

/**
 * Görüntüyü canvas genişliğine sığdırır (dikey ortalı).
 */
function fitWidth() {
  if (!S.img) return;
  rszC();
  S.zoom = viewW() / S.iw;
  S.ox   = 0;
  S.oy   = (viewH() - S.ih * S.zoom) / 2;
  render(); cmenus();
}
