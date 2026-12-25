/* ================================================================
   features.js — Ek Özellikler (Masaüstü Paritesi)
   Excel dışa aktarma, Save All, Save Settings, Load Labels,
   Load Annotation, Box çizim modu, Extract Frames, Recent Files,
   Generate Legend, File List Edit, Global Settings, CASA Overlay
================================================================ */

// ── GLOBAL AYARLAR ───────────────────────────────
function _safeLocalGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (_) { return fallback; }
}
function _safeLocalSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

const AppSettings = {
  saveFormat: 'json',    // 'json' | 'yolo' | 'crop'
  legendData: null,      // {label: index} veya null
  legendText: '',        // raw legend text
  recentFiles: _safeLocalGet('lm-recent', []),
  boxWidth: null,
  boxHeight: null,
  // Kalıcı (localStorage) kullanıcı ayarları (Özellik ⑭)
  darkMode: true,
  autoSave: false,
  saveData: false,
  keepPrev: false,
  keepZoom: false,
};

// ── KALICI AYARLAR (localStorage) ────────────────
/**
 * Kaydedilmiş ayarları yükler ve hem AppSettings hem S üzerine uygular.
 * Sayfa açılışında (main.js) bir kez çağrılır.
 */
function loadSettings() {
  try {
    const raw = localStorage.getItem('lm-settings');
    if (raw) Object.assign(AppSettings, JSON.parse(raw));
  } catch (_) {}

  S.darkMode = AppSettings.darkMode ?? true;
  S.autoSave = AppSettings.autoSave ?? false;
  S.saveData = AppSettings.saveData ?? false;
  S.keepPrev = AppSettings.keepPrev ?? false;
  S.keepZoom = AppSettings.keepZoom ?? false;

  // UI senkronu
  document.body.classList.toggle('light', !S.darkMode);
  const setIc = (id, on) => { const el = document.getElementById(id); if (el) el.style.opacity = on ? 1 : 0; };
  setIc('ic-autosave', S.autoSave);
  setIc('ic-savedata', S.saveData);
  setIc('ic-keepprev', S.keepPrev);
  setIc('ic-keepzoom', S.keepZoom);
}

/** Mevcut ayar durumunu localStorage'a yazar. Her ayar değişiminde çağrılır. */
function saveSettings() {
  AppSettings.darkMode = S.darkMode;
  AppSettings.autoSave = S.autoSave;
  AppSettings.saveData = S.saveData;
  AppSettings.keepPrev = S.keepPrev;
  AppSettings.keepZoom = S.keepZoom;
  _safeLocalSet('lm-settings', AppSettings);
}

// ── 1. EXCEL (XLSX) — çoklu video + kaynak atıflı CASA raporu ──────
// Her video kendi sayfasında, başında bir "Özet" sayfası, ve gevşek
// görüntülerin sonuçları ayrı bir sayfada — her satır kaynağıyla birlikte.
function exportExcel() {
  if (!S.files.length) { toast('Dosya yüklenmedi', 'warn'); return; }
  if (typeof XLSX === 'undefined') { toast('Excel kütüphanesi yüklenemedi. Sayfayı yenileyin.', 'error'); return; }

  const bases = (typeof AI !== 'undefined' && AI.listVideoBases) ? AI.listVideoBases() : [];

  // Takip yapılmış her video için per-hücre CASA satırları
  const videoBlocks = [];
  for (const base of bases) {
    const td = AI.trackingDataForBase(base);
    if (!Object.keys(td).length) continue;
    const sm = AI.getMetricsForBase ? AI.getMetricsForBase(base) : {};
    const rows = _casaRows(td, sm, base);
    if (rows.length) videoBlocks.push({ base, rows });
  }

  // Gevşek görüntülerin (video olmayan) şekil sonuçları — her satır Dosya ile
  const looseRows = [];
  S.files.forEach(f => {
    if (f._vidBase != null) return;
    (f.shapes || []).forEach(sh => looseRows.push(_shapeRow(f, sh)));
  });

  // Hiç CASA sonucu yoksa → tüm şekilleri kaynağıyla tek sayfada (geri uyum)
  if (!videoBlocks.length) {
    const rows = [];
    S.files.forEach(f => (f.shapes || []).forEach(sh => rows.push(_shapeRow(f, sh))));
    if (!rows.length) { toast('Dışa aktarılacak sonuç yok', 'warn'); return; }
    _downloadXLSX(rows, 'annotations.xlsx');
    return;
  }

  const wb = XLSX.utils.book_new();

  // (a) ÖZET sayfası: hangi video → kaç hücre + ağırlıklı ortalama + WHO dağılımı
  const summary = videoBlocks.map(({ base, rows }) => {
    const cells = rows.filter(r => r.ID !== 'ORTALAMA');
    const avg = rows.find(r => r.ID === 'ORTALAMA') || {};
    const g = grade => cells.filter(c => c.Grade === grade).length;
    return {
      Video: base, 'Hücre Sayısı': cells.length,
      'VCL (µm/s)': avg['VCL (µm/s)'] ?? '', 'VSL (µm/s)': avg['VSL (µm/s)'] ?? '',
      'VAP (µm/s)': avg['VAP (µm/s)'] ?? '', 'STR (%)': avg['STR (%)'] ?? '', 'LIN (%)': avg['LIN (%)'] ?? '',
      'A (hızlı)': g('A'), 'B (yavaş)': g('B'), 'C (yerinde)': g('C'), 'D (hareketsiz)': g('D'),
    };
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Özet');

  // (b) Her video kendi sayfasında (sayfa adı = video adı)
  const used = new Set();
  videoBlocks.forEach(({ base, rows }) => {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), _sheetName(base, used));
  });

  // (c) Gevşek görüntü sonuçları (varsa) ayrı sayfa
  if (looseRows.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(looseRows), 'Görüntü Sonuçları');
  }

  XLSX.writeFile(wb, 'casa_rapor.xlsx');
  toast(`Excel indirildi — ${videoBlocks.length} video${looseRows.length ? ' + görüntü sonuçları' : ''}`, 'success');
}

// Bir videonun trackingData'sından per-hücre CASA satırları (+ ORTALAMA). Her satırda "Video".
function _casaRows(trackData, sm, videoLabel) {
  const dt = 1 / (+document.getElementById('track-fps')?.value || 25);
  const px = +document.getElementById('track-px')?.value || 0.37;
  const smooth = (pts, k=5) => pts.length<=2 ? pts.slice() : pts.map((_,i)=>{const s=Math.max(0,i-k),e=Math.min(pts.length,i+k+1),sl=pts.slice(s,e);return{x:sl.reduce((a,b)=>a+b.x,0)/sl.length,y:sl.reduce((a,b)=>a+b.y,0)/sl.length};});
  const VCL=pts=>{let d=0;for(let i=1;i<pts.length;i++)d+=Math.hypot(pts[i].x-pts[i-1].x,pts[i].y-pts[i-1].y);return(d/((pts.length-1)*dt))*px;};
  const VSL=pts=>(Math.hypot(pts[pts.length-1].x-pts[0].x,pts[pts.length-1].y-pts[0].y)/((pts.length-1)*dt))*px;
  const VAP=pts=>VCL(smooth(pts));
  const ALH=pts=>{const sp=smooth(pts);return(pts.map((p,i)=>Math.hypot(p.x-sp[i].x,p.y-sp[i].y)).reduce((a,b)=>a+b,0)/pts.length)*px;};
  const STR=(vsl,vap)=>vap>0?(vsl/vap)*100:0, LIN=(vsl,vcl)=>vcl>0?(vsl/vcl)*100:0;
  const GRADE=(vcl,vsl,vap)=>{if(vcl<5)return'D';const s=STR(vsl,vap);if(vsl>25&&s>75)return'A';if(vsl<=25&&s>75)return'B';return'C';};

  const rows = [];
  for (const [gid, frames] of Object.entries(trackData)) {
    const sorted = Object.entries(frames).sort((a,b)=>+a[0]-+b[0]);
    if (sorted.length < 2) continue;
    const pts = sorted.map(([,p])=>p);
    const m = sm[gid] || sm[+gid];
    const vcl=m?+m.VCL:VCL(pts), vsl=m?+m.VSL:VSL(pts), vap=m?+m.VAP:VAP(pts), alh=m?+m.ALH_mean:ALH(pts);
    rows.push({
      Video: videoLabel, ID:+gid,
      'İlk Kare':+sorted[0][0]+1, 'Son Kare':+sorted[sorted.length-1][0]+1, 'Görülen Kare':sorted.length,
      'VCL (µm/s)':+vcl.toFixed(2),'VSL (µm/s)':+vsl.toFixed(2),'VAP (µm/s)':+vap.toFixed(2),
      'STR (%)':+(m?+m.STR:STR(vsl,vap)).toFixed(1),'LIN (%)':+(m?+m.LIN:LIN(vsl,vcl)).toFixed(1),
      'ALH (µm)':+alh.toFixed(2),'ALH_max (µm)':+(m?+m.ALH_max:alh).toFixed(2),'BCF (Hz)':+(m?+m.BCF:0).toFixed(2),
      Grade: m ? (m.grade||'').replace('Grade ','') : GRADE(vcl,vsl,vap)
    });
  }
  if (!rows.length) return rows;
  const tot = rows.reduce((a,r)=>a+r['Görülen Kare'],0);
  const wavg = key => +(rows.reduce((a,r)=>a+r[key]*r['Görülen Kare'],0)/tot).toFixed(2);
  rows.push({
    Video: videoLabel, ID:'ORTALAMA','İlk Kare':'','Son Kare':'','Görülen Kare':tot,
    'VCL (µm/s)':wavg('VCL (µm/s)'),'VSL (µm/s)':wavg('VSL (µm/s)'),'VAP (µm/s)':wavg('VAP (µm/s)'),
    'STR (%)':wavg('STR (%)'),'LIN (%)':wavg('LIN (%)'),'ALH (µm)':wavg('ALH (µm)'),
    'ALH_max (µm)':wavg('ALH_max (µm)'),'BCF (Hz)':wavg('BCF (Hz)'),Grade:''
  });
  return rows;
}

// Tek bir şekil için satır — kaynağı (Dosya) ile birlikte (gevşek görüntü / etiketleme çıktısı)
function _shapeRow(f, sh) {
  const xs = sh.pts.map(p=>p.x), ys = sh.pts.map(p=>p.y);
  return {
    Dosya: f.name, Etiket: sh.label||'', Tip: sh.type||'',
    'X Min':Math.round(Math.min(...xs)),'Y Min':Math.round(Math.min(...ys)),
    'X Max':Math.round(Math.max(...xs)),'Y Max':Math.round(Math.max(...ys)),
    'Genişlik':Math.round(Math.max(...xs)-Math.min(...xs)),'Yükseklik':Math.round(Math.max(...ys)-Math.min(...ys)),
    'Grup ID': sh.gid ?? ''
  };
}

// Excel sayfa adı: 31 karakter sınırı + geçersiz karakter temizliği + benzersizlik
function _sheetName(base, used) {
  let n = String(base).replace(/[\\/?*\[\]:]/g, '_').slice(0, 28) || 'Video';
  let name = n, i = 2;
  while (used.has(name)) { name = n.slice(0, 26) + '_' + i; i++; }
  used.add(name);
  return name;
}

function _downloadXLSX(rows, filename) {
  if (typeof XLSX === 'undefined') { toast('Excel dışa aktarma kütüphanesi yüklenemedi. Sayfayı yenileyip tekrar deneyin.', 'error'); return; }
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Veri');
  XLSX.writeFile(wb, filename);
  toast(`Excel indirildi: ${filename}`, 'success');
}

// ── 2. SAVE ALL ───────────────────────────────────
async function saveAllFiles() {
  if (!S.files.length) { toast('Kaydedilecek dosya yok', 'warn'); return; }
  // Aktif karede çizilmiş ama dosya objesine yazılmamış değişiklikleri senkronla
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
    S.files[S.idx].flags  = JSON.parse(JSON.stringify(S.flags || {}));
  }
  let saved = 0;
  for (let i = 0; i < S.files.length; i++) {
    const f = S.files[i];
    if (f.shapes && f.shapes.length) {
      await _saveSingleFile(f, i);
      saved++;
    }
  }
  toast(`${saved} dosya kaydedildi`, 'success');
}

async function _saveSingleFile(fileObj, idx) {
  const fmt = AppSettings.saveFormat;
  const baseName = fileObj.name.replace(/\.[^.]+$/, '');

  if (fmt === 'json') {
    // Save Data açıkken görüntüyü base64 olarak JSON'a göm (Özellik ⑧)
    let imageData = null;
    if (S.saveData && fileObj.url) {
      try {
        if (fileObj.url.startsWith('data:')) {
          imageData = fileObj.url.split(',')[1];          // dataURL → base64 kısmı
        } else {
          const resp = await fetch(fileObj.url);          // blob:/http: URL → indir
          const blob = await resp.blob();
          imageData = await new Promise(res => {
            const reader = new FileReader();
            reader.onload  = () => res(String(reader.result).split(',')[1]);
            reader.onerror = () => res(null);
            reader.readAsDataURL(blob);
          });
        }
      } catch (_) { imageData = null; }
    }
    const data = {
      version: '1.0.0', flags: fileObj.flags || {},
      shapes: (fileObj.shapes||[]).map(s => ({
        label: s.label||'', points: s.pts.map(p=>[p.x,p.y]),
        group_id: s.gid??null, description: s.desc||'',
        shape_type: s.type||'polygon', flags: s.flags||{},
      })),
      imagePath: fileObj.name,
      imageData: imageData,
      imageHeight: (fileObj._h || S.ih) || 0, imageWidth: (fileObj._w || S.iw) || 0,
    };
    _downloadFile(JSON.stringify(data,null,2), baseName+'.json', 'application/json');
  } else if (fmt === 'yolo') {
    const lines = (fileObj.shapes||[]).filter(s=>s.type==='rectangle').map(s => {
      const xs=s.pts.map(p=>p.x), ys=s.pts.map(p=>p.y);
      const cx = ((Math.min(...xs)+Math.max(...xs))/2) / (S.iw||1);
      const cy = ((Math.min(...ys)+Math.max(...ys))/2) / (S.ih||1);
      const w  = (Math.max(...xs)-Math.min(...xs)) / (S.iw||1);
      const h  = (Math.max(...ys)-Math.min(...ys)) / (S.ih||1);
      let classIdx = 0;
      if (AppSettings.legendData) {
        const keys = Object.keys(AppSettings.legendData);
        classIdx = keys.indexOf(s.label);
        if (classIdx < 0) classIdx = 0;
      }
      return `${classIdx} ${cx.toFixed(6)} ${cy.toFixed(6)} ${w.toFixed(6)} ${h.toFixed(6)}`;
    });
    _downloadFile(lines.join('\n'), baseName+'.txt', 'text/plain');
  }
}

function _downloadFile(content, name, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], {type: mime}));
  a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}

// ── 3. SAVE SETTINGS DIALOG ──────────────────────
function openSaveSettingsDialog() {
  const m = document.getElementById('save-settings-modal');
  m.style.display = 'flex';
  document.getElementById('ss-format').value = AppSettings.saveFormat;
  document.getElementById('ss-autosave').checked = S.autoSave;
  document.getElementById('ss-format').onchange = () => {
    document.getElementById('ss-legend-row').style.display =
      document.getElementById('ss-format').value === 'yolo' ? '' : 'none';
  };
  document.getElementById('ss-format').onchange();
}
function closeSaveSettings() { document.getElementById('save-settings-modal').style.display = 'none'; }
function applySaveSettings() {
  AppSettings.saveFormat = document.getElementById('ss-format').value;
  S.autoSave = document.getElementById('ss-autosave').checked;
  document.getElementById('ic-autosave').style.opacity = S.autoSave ? '1' : '0';
  if (typeof saveSettings === 'function') saveSettings();
  closeSaveSettings();
  toast(`Kayıt ayarları güncellendi: ${AppSettings.saveFormat.toUpperCase()}`, 'success');
}
function handleLegendFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    AppSettings.legendText = reader.result;
    const lines = reader.result.split('\n').map(l=>l.trim()).filter(Boolean);
    AppSettings.legendData = {};
    lines.forEach((l,i)=> AppSettings.legendData[l] = i);
    document.getElementById('ss-legend-path').value = file.name;
    lines.forEach(l => { if (!S.allLbls.includes(l)) S.allLbls.push(l); });
    if (typeof rCL === 'function') rCL();
    toast(`Legend yüklendi: ${lines.length} etiket`, 'success');
  };
  reader.readAsText(file);
}

// ── 4. LOAD LABELS DIALOG ────────────────────────
let _llLegend = null, _llFiles = [];

function openLoadLabelsDialog() {
  if (!S.files.length) { toast('Önce dosya yükleyin', 'warn'); return; }
  _llFiles = []; _llLegend = null;
  document.getElementById('ll-file-count').textContent = '';
  document.getElementById('ll-legend-path').value = '';
  document.getElementById('load-labels-modal').style.display = 'flex';
}
function closeLoadLabels() { document.getElementById('load-labels-modal').style.display = 'none'; }
function toggleLLLegend() {
  document.getElementById('ll-legend-row').style.display =
    document.getElementById('ll-format').value === 'yolo' ? '' : 'none';
}
function handleLLLegend(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    const lines = r.result.split('\n').map(l=>l.trim()).filter(Boolean);
    _llLegend = lines;
    document.getElementById('ll-legend-path').value = file.name;
  };
  r.readAsText(file);
}
function handleLLFiles(files) {
  _llFiles = Array.from(files);
  document.getElementById('ll-file-count').textContent = `${_llFiles.length} dosya seçildi`;
}
function applyLoadLabels() {
  if (!_llFiles.length) { toast('Dosya seçilmedi', 'warn'); return; }
  const fmt = document.getElementById('ll-format').value;
  let loaded = 0;

  _llFiles.forEach(file => {
    const r = new FileReader();
    r.onload = () => {
      const baseName = file.name.replace(/\.[^.]+$/, '');
      const target = S.files.find(f => f.name.replace(/\.[^.]+$/, '') === baseName);
      if (!target) return;

      if (fmt === 'json') {
        try {
          const data = JSON.parse(r.result);
          const shapes = (data.shapes||[]).map(s => ({
            id: uid(), type: s.shape_type||'polygon',
            pts: (s.points||[]).map(p => ({x:p[0], y:p[1]})),
            label: s.label||'', color: lc(s.label||''),
            vis: true, gid: s.group_id??null, desc: s.description||'',
            flags: s.flags||{},
          }));
          target.shapes = shapes;
          shapes.forEach(s => { if (s.label && !S.allLbls.includes(s.label)) S.allLbls.push(s.label); });
          loaded++;
        } catch(e) { console.error('JSON parse error:', e); }
      } else if (fmt === 'yolo' && _llLegend) {
        const lines = r.result.split('\n').map(l=>l.trim()).filter(Boolean);
        const iw = target._iw || S.iw || 640;
        const ih = target._ih || S.ih || 480;
        const shapes = lines.map(line => {
          const parts = line.split(/\s+/);
          if (parts.length < 5) return null;
          const classIdx = parseInt(parts[0]);
          const cx = parseFloat(parts[1]) * iw;
          const cy = parseFloat(parts[2]) * ih;
          const w  = parseFloat(parts[3]) * iw;
          const h  = parseFloat(parts[4]) * ih;
          const label = _llLegend[classIdx] || `class_${classIdx}`;
          return {
            id: uid(), type: 'rectangle',
            pts: [{x:cx-w/2, y:cy-h/2}, {x:cx+w/2, y:cy+h/2}],
            label, color: lc(label), vis: true,
          };
        }).filter(Boolean);
        target.shapes = shapes;
        shapes.forEach(s => { if (s.label && !S.allLbls.includes(s.label)) S.allLbls.push(s.label); });
        loaded++;
      }

      // Eğer aktif dosya ise güncelle
      if (S.files.indexOf(target) === S.idx) {
        S.shapes = JSON.parse(JSON.stringify(target.shapes || []));
        setD(); pH(); rSL(); rCL(); rInsp(); render();
      }

      // JSON/Label yükleme sonrası tracking verisini yenile
      if (typeof AI !== 'undefined' && typeof AI.rebuildTrackingData === 'function') {
        AI.rebuildTrackingData();
        S.traj.mode = 'off';
        if (typeof showTrajPanel === 'function') showTrajPanel();
        if (typeof _syncTrajUI === 'function') _syncTrajUI();
      }
    };
    r.readAsText(file);
  });

  setTimeout(() => {
    rFL();
    toast(`${loaded} etiket dosyası yüklendi`, 'success');
    if (typeof AI !== 'undefined' && typeof AI.rebuildTrackingData === 'function') {
      AI.rebuildTrackingData();
      S.traj.mode = 'off';
      if (typeof showTrajPanel === 'function') showTrajPanel();
      if (typeof _syncTrajUI === 'function') _syncTrajUI();
      if (typeof render === 'function') render();
    }
    closeLoadLabels();
  }, 500);
}

// ── 5. MEVCUT GÖRÜNTÜYE ANOTASYON YÜKLEME ───────
function loadAnnotationFromFile() {
  if (S.idx < 0 && !S.files.length) { toast('Önce bir görüntü veya video karesi açın', 'warn'); return; }
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.json,.txt';
  input.onchange = () => {
    const file = input.files[0]; if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        if (file.name.endsWith('.json')) {
          const data = JSON.parse(r.result);

          // ── Label Studio Video JSON ──────────────────────────────────────
          if (Array.isArray(data) && data[0]?.annotations) {
            // Tüm karelere uygula (_applyLabelStudioJSON paylaşımlı yardımcısını kullan)
            const beforeCount = S.files.reduce((n, f) => n + (f.shapes?.length || 0), 0);
            const jsonBase = file.name.replace(/\.json$/i, '');
            _applyLabelStudioJSON(data, jsonBase);
            const afterCount  = S.files.reduce((n, f) => n + (f.shapes?.length || 0), 0);
            const loaded = afterCount - beforeCount;

            // Aktif dosyanın shapes'ini güncelle
            if (S.idx >= 0 && S.files[S.idx]) {
              S.shapes = JSON.parse(JSON.stringify(S.files[S.idx].shapes || []));
            }
            _afterAnnotLoad();
            toast(`Label Studio JSON yüklendi: ${loaded} anotasyon`, 'success');
            return;
          }

          // ── Standart LabelMe JSON (masaüstü + web formatı) ──────────────
          if (data.shapes && Array.isArray(data.shapes)) {
            const shapes = _parseShapesFromJSON(data.shapes);
            S.shapes.push(...shapes);
            shapes.forEach(s => { if (s.label && !S.allLbls.includes(s.label)) S.allLbls.push(s.label); });
            // Aktif dosyaya da yaz (navigasyon sonrası kaybolmasın)
            if (S.idx >= 0 && S.files[S.idx]) {
              S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
            }
            _afterAnnotLoad();
            toast(`LabelMe JSON yüklendi: ${shapes.length} şekil`, 'success');
            return;
          }

          toast('Tanınamayan JSON formatı', 'warn');

        } else {
          // ── YOLO TXT ────────────────────────────────────────────────────
          const lines = r.result.split('\n').map(l => l.trim()).filter(Boolean);
          lines.forEach(line => {
            const p = line.split(/\s+/);
            if (p.length < 5) return;
            const cx = parseFloat(p[1]) * S.iw, cy = parseFloat(p[2]) * S.ih;
            const w  = parseFloat(p[3]) * S.iw, h  = parseFloat(p[4]) * S.ih;
            const lbl = AppSettings.legendData
              ? Object.keys(AppSettings.legendData)[parseInt(p[0])] || 'object'
              : 'object';
            S.shapes.push({
              id: uid(), type: 'rectangle',
              pts: [
                { x: cx - w/2, y: cy - h/2 }, { x: cx + w/2, y: cy - h/2 },
                { x: cx + w/2, y: cy + h/2 }, { x: cx - w/2, y: cy + h/2 }
              ],
              label: lbl, color: lc(lbl), visible: true
            });
            if (!S.allLbls.includes(lbl)) S.allLbls.push(lbl);
          });
          if (S.idx >= 0 && S.files[S.idx]) {
            S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
          }
          _afterAnnotLoad();
          toast(`YOLO TXT yüklendi: ${lines.length} şekil`, 'success');
        }
      } catch(e) {
        console.error('Anotasyon yükleme hatası:', e);
        toast('Anotasyon yükleme hatası: ' + e.message, 'error');
      }
    };
    r.readAsText(file);
  };
  input.click();
}

/**
 * Anotasyon yüklemesinden sonra ortak UI güncellemelerini çalıştırır.
 */
function _afterAnnotLoad() {
  setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
  if (typeof AI !== 'undefined') {
    if (typeof AI.rebuildTrackingData === 'function') AI.rebuildTrackingData();
    S.traj.mode = 'off';
    if (typeof showTrajPanel === 'function') showTrajPanel();
    if (typeof _syncTrajUI  === 'function') _syncTrajUI();
    if (typeof render       === 'function') render();
  }
}

// ── 7. SABİT KUTU ÇİZİM MODU (tek tıkla) ───────────────
// Box modu event handling — events.js'te mDown'a eklenir.
// HER tıklamada kenar uzunlukları sorulur (kullanıcı isteği): tıklanan nokta
// kutunun MERKEZİ olur, girilen genişlik×yükseklik ile dikdörtgen yerleştirilir.
// Prompt son kullanılan ölçülerle önceden doldurulur → tekrar kullanmak için
// Enter, değiştirmek için yeni değer yeterli.
function handleBoxClick(imgX, imgY) {
  const lastW = AppSettings.boxWidth  || 50;
  const lastH = AppSettings.boxHeight || 50;
  const def   = (lastW === lastH) ? String(lastW) : `${lastW}x${lastH}`;
  const ans = prompt(
    'Sabit kutu kenar uzunlukları — Genişlik × Yükseklik (px)\n' +
    'Tek sayı girilirse kare olur (örn. 60 veya 60x40):',
    def
  );
  if (ans == null) return;   // İptal edildi
  // "60x40", "60 40", "60,40" veya tek "60" formatlarını ayrıştır
  const nums = ans.trim().toLowerCase().split(/[\sx×,]+/).filter(Boolean).map(Number);
  const bw = nums[0];
  const bh = nums.length > 1 ? nums[1] : nums[0];
  if (!bw || !bh || bw <= 0 || bh <= 0 || isNaN(bw) || isNaN(bh)) {
    toast('Geçerli kenar uzunlukları girin (örn. 60x40).', 'warn');
    return;
  }
  // Son kullanılan ölçüleri sakla (sonraki tıklamada öneri + oturumlar arası kalıcı)
  AppSettings.boxWidth = bw; AppSettings.boxHeight = bh;
  if (typeof saveSettings === 'function') saveSettings();

  // Tıklanan nokta merkez; 4 köşeli dikdörtgen (2 köşe diyagonal-çizgi bug'ını önler)
  const sh = {
    type: 'rectangle',
    pts: [
      { x: imgX - bw/2, y: imgY - bh/2 },
      { x: imgX + bw/2, y: imgY - bh/2 },
      { x: imgX + bw/2, y: imgY + bh/2 },
      { x: imgX - bw/2, y: imgY + bh/2 }
    ]
  };
  showPop(sh, false);
}

// ── 9. EXTRACT FRAMES DIALOG ─────────────────────
let _extractVideoFile = null;
function openExtractFramesDialog() {
  document.getElementById('extract-frames-modal').style.display = 'flex';
  document.getElementById('ef-video-name').textContent = '';
  document.getElementById('ef-status').textContent = '';
  _extractVideoFile = null;
}
function closeExtractFrames() { document.getElementById('extract-frames-modal').style.display = 'none'; }
function handleExtractVideo(file) {
  if (!file) return;
  _extractVideoFile = file;
  document.getElementById('ef-video-name').textContent = file.name;
}
/**
 * Kaynak videonun gerçek FPS'ini requestVideoFrameCallback ile ölçer (ilk ~12 kare).
 * Tarayıcı rVFC desteklemiyorsa (ör. Firefox) null döner → çağıran yedek yola düşer.
 */
function _measureSourceFps(vid) {
  return new Promise(resolve => {
    if (typeof vid.requestVideoFrameCallback !== 'function') { resolve(null); return; }
    const times = [];
    const done = () => {
      vid.pause();
      if (times.length < 3) { resolve(null); return; }
      const deltas = [];
      for (let i = 1; i < times.length; i++) deltas.push(times[i] - times[i - 1]);
      deltas.sort((a, b) => a - b);
      const med = deltas[Math.floor(deltas.length / 2)];
      resolve(med > 0 ? 1 / med : null);
    };
    const cb = (_now, meta) => {
      times.push(meta.mediaTime);
      if (times.length >= 12) { done(); return; }
      vid.requestVideoFrameCallback(cb);
    };
    vid.requestVideoFrameCallback(cb);
    vid.play().catch(done);
    setTimeout(done, 4000); // güvenlik: ölçüm takılırsa
  });
}

// 8×8 küçük imza — ardışık aynı kareyi (seek mükerrerini) yakalamak için ucuz hash.
const _sigCanvas = document.createElement('canvas');
_sigCanvas.width = 8; _sigCanvas.height = 8;
function _frameSignature(vid) {
  const c = _sigCanvas.getContext('2d');
  try {
    c.drawImage(vid, 0, 0, 8, 8);
    return c.getImageData(0, 0, 8, 8).data.join(',');
  } catch { return null; }
}

async function applyExtractFrames() {
  if (!_extractVideoFile) { toast('Video seçilmedi', 'warn'); return; }
  const targetFps = +document.getElementById('ef-fps').value || 8;
  const statusEl = document.getElementById('ef-status');
  statusEl.textContent = 'Video analiz ediliyor…';

  const vid = document.createElement('video');
  vid.muted = true; vid.playsInline = true; vid.preload = 'auto';
  const url = URL.createObjectURL(_extractVideoFile);
  vid.src = url;

  await new Promise((res, rej) => { vid.onloadedmetadata = res; vid.onerror = rej; });
  const duration = vid.duration;
  if (!isFinite(duration) || duration <= 0) {
    URL.revokeObjectURL(url);
    toast('Video süresi okunamadı', 'error'); return;
  }

  // ── Kaynak FPS'i ölç ve masaüstü gibi kare-indeksi bazlı örnekleme planla ──
  const srcFps = await _measureSourceFps(vid);

  // Masaüstü: frame_interval = round(srcFps / targetFps); her interval'inci kare alınır.
  // FPS bilinmiyorsa interval=1 (kaynak ne veriyorsa) ve hedef zaman damgalarına seek.
  let interval, sampleFps;
  if (srcFps && srcFps > 0) {
    if (targetFps > srcFps) {
      toast(`Hedef FPS (${targetFps}) kaynaktan (${srcFps.toFixed(1)}) yüksek — kaynak FPS'e sabitlendi.`, 'warn');
    }
    interval = Math.max(1, Math.round(srcFps / targetFps));
    sampleFps = srcFps / interval;            // gerçekleşen örnekleme FPS'i
  } else {
    interval = 1;
    sampleFps = targetFps;                      // yedek: zaman bazlı, kaynak fps yok
  }

  // track-fps alanını gerçekleşen örnekleme FPS'iyle eşitle → CASA dt = 1/sampleFps doğru olsun
  const trackFpsEl = document.getElementById('track-fps');
  if (trackFpsEl) trackFpsEl.value = (Math.round(sampleFps * 1000) / 1000);

  const dtSample = 1 / sampleFps;               // örnekler arası süre (sn)
  const canvas = document.createElement('canvas');
  canvas.width = vid.videoWidth; canvas.height = vid.videoHeight;
  const ctx = canvas.getContext('2d');
  const baseName = _extractVideoFile.name.replace(/\.[^.]+$/, '');
  let count = 0, lastSig = null, skipped = 0;

  // Kare merkezine seek (t = (i+0.5)*dt) → kare sınırı belirsizliğini önler, masaüstü
  // frame_num % interval == 0 örneklemesiyle aynı zamansal noktalara denk gelir.
  for (let t = dtSample / 2; t < duration; t += dtSample) {
    vid.currentTime = t;
    await new Promise(r => { vid.onseeked = r; });

    // Mükerrer kare koruması: seek aynı kaynak karesine düştüyse atla (CASA'da
    // sıfır-hareket segmenti üretmesin). Masaüstünde interval>0 garantisi bunu önler.
    const sig = _frameSignature(vid);
    if (sig && sig === lastSig) { skipped++; continue; }
    lastSig = sig;

    ctx.drawImage(vid, 0, 0);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
    const frameUrl = URL.createObjectURL(blob);
    S.files.push({
      name: `${baseName}_frame_${count}.jpg`,
      url: frameUrl, shapes: [], flags: {},
      bright: 0, cnt: 0, _vidFrame: count
    });
    count++;
    statusEl.textContent = `${count} kare çıkarıldı…`;
  }

  URL.revokeObjectURL(url);
  if (S.idx < 0 && S.files.length) loadI(0);
  rFL();
  Player.syncVisibility();
  const fpsNote = srcFps ? ` (kaynak ${srcFps.toFixed(1)} → ${sampleFps.toFixed(2)} FPS)` : '';
  const dupNote = skipped ? `, ${skipped} mükerrer atlandı` : '';
  toast(`${count} kare çıkarıldı${fpsNote}${dupNote}`, 'success');
  closeExtractFrames();
}

// ── 10. RECENT FILES ──────────────────────────────
function addRecent(name) {
  AppSettings.recentFiles = AppSettings.recentFiles.filter(n => n !== name);
  AppSettings.recentFiles.unshift(name);
  if (AppSettings.recentFiles.length > 10) AppSettings.recentFiles.pop();
  _safeLocalSet('lm-recent', AppSettings.recentFiles);
}

// ── 11. GENERATE LEGEND DIALOG ───────────────────
function generateLegendFromLabels() {
  const labels = [...new Set([...S.allLbls, ...S.shapes.map(s=>s.label).filter(Boolean)])];
  if (!labels.length) { toast('Etiket bulunamadı', 'warn'); return; }

  const m = document.getElementById('gen-legend-modal');
  m.style.display = 'flex';
  const container = document.getElementById('gl-labels');
  container.innerHTML = labels.map((l,i) => `<div style="padding:2px 0">${i}: ${l}</div>`).join('');
}
function closeGenLegend() { document.getElementById('gen-legend-modal').style.display = 'none'; }
function downloadGeneratedLegend() {
  const labels = [...new Set([...S.allLbls, ...S.shapes.map(s=>s.label).filter(Boolean)])];
  const content = labels.join('\n');
  _downloadFile(content, 'legend.txt', 'text/plain');

  // Aynı zamanda AppSettings'e de yükle
  AppSettings.legendData = {};
  labels.forEach((l,i) => AppSettings.legendData[l] = i);
  AppSettings.legendText = content;
  document.getElementById('ss-legend-path').value = 'legend.txt (oluşturuldu)';
  toast('Legend dosyası indirildi ve uygulandı', 'success');
  closeGenLegend();
}

// ── 12. FILE LIST EDIT/BATCH MODE ────────────────
let _fileListEditMode = false;
let _fileListSelected = new Set();

function toggleFileListEdit() {
  _fileListEditMode = !_fileListEditMode;
  if (!_fileListEditMode) _fileListSelected.clear();
  rFL(); // dosya listesini yeniden çiz
}

function toggleFileSelect(idx) {
  if (_fileListSelected.has(idx)) _fileListSelected.delete(idx);
  else _fileListSelected.add(idx);
  rFL();
}

/** Toplu düzenlemede tüm dosyaları seç / seçimi kaldır (Hepsini Seç). */
function toggleSelectAllFiles() {
  const total = S.files.length;
  if (total > 0 && _fileListSelected.size >= total) {
    _fileListSelected.clear();                       // hepsi seçiliyse → temizle
  } else {
    _fileListSelected = new Set(S.files.map((_, i) => i)); // değilse → hepsini seç
  }
  rFL();
}

function deleteSelectedFiles() {
  if (!_fileListSelected.size) return;
  if (!confirm(`${_fileListSelected.size} dosya silinsin mi?`)) return;
  const sorted = [..._fileListSelected].sort((a,b) => b-a);
  sorted.forEach(i => S.files.splice(i, 1));
  _fileListSelected.clear();
  if (S.idx >= S.files.length) S.idx = Math.max(0, S.files.length - 1);
  if (S.files.length) loadI(S.idx); else { S.shapes=[]; render(); }
  rFL();
  toast(`${sorted.length} dosya silindi`, 'info');
}

// ── 13. VIDEO BOŞLUK DOLDURMA ─────────────────────
/**
 * İki anotasyonlu kare arasındaki boş karelere, soldaki (önceki) anotasyonlu
 * karenin Group ID'li şekillerini kopyalar (masaüstü fillGapVideo paritesi).
 */
function fillGapVideo() {
  if (!S.files.length) { toast('Önce dosya yükleyin', 'warn'); return; }

  // Aktif karede çizilmiş değişiklikleri dosya objesine senkronla
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
  }

  const gidSet = new Set();
  S.files.forEach(f => (f.shapes || []).forEach(s => { if (s.gid != null) gidSet.add(s.gid); }));
  if (!gidSet.size) { toast('Group ID\'li şekil bulunamadı', 'warn'); return; }

  let filled = 0;
  for (let i = 1; i < S.files.length - 1; i++) {
    const f = S.files[i];
    if (f.shapes && f.shapes.length > 0) continue; // zaten anotasyonlu

    // Sol (önceki) ve sağ (sonraki) anotasyonlu kareyi bul
    let li = i - 1, ri = i + 1;
    while (li >= 0 && (!S.files[li].shapes || !S.files[li].shapes.length)) li--;
    while (ri < S.files.length && (!S.files[ri].shapes || !S.files[ri].shapes.length)) ri++;
    if (li < 0 || ri >= S.files.length) continue; // iki yandan da anotasyon yoksa atla

    const leftShapes = S.files[li].shapes.filter(s => s.gid != null);
    if (!leftShapes.length) continue;

    f.shapes = leftShapes.map(s => ({
      ...JSON.parse(JSON.stringify(s)),
      id: uid(),
    }));
    filled++;
  }

  toast(`${filled} boş kare dolduruldu`, filled ? 'success' : 'info');
  if (S.idx >= 0) {
    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx].shapes || []));
    resetHist();
    rSL(); rCL(); rInsp(); render();
  }
  rFL();
}

// ── 14. SINIFLANDIRMA KIRPIMLARI (Mevcut görüntü) ─
/**
 * Mevcut görüntüdeki her şeklin sınır kutusunu kırpıp
 * `etiket/dosyaadi_id.png` yapısında bir ZIP'e ekler.
 */
// labelme-ytu `exportClassificationCrops` ile birebir uyumlu kırpma çıktısı:
//  - tüm görüntüler işlenir
//  - her etiket kendi klasörüne: <label>/<base>_<label>_<idx>.png
//  - PNG; dikdörtgen=bbox, daire=elips maske, poligon/çizgi=poligon maske (maske dışı siyah)
async function exportClassificationCrops() {
  if (!S.files.length) { toast('Dışa aktarılacak dosya yok', 'warn'); return; }
  const JSZipLib = window.JSZip;
  if (!JSZipLib) { toast('JSZip kütüphanesi yüklü değil', 'error'); return; }

  // Aktif dosyanın canlı şekillerini senkronla
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
  }

  toast('Sınıflandırma kırpımları hazırlanıyor…', 'info');
  const zip = new JSZipLib();
  let count = 0;

  for (let fi = 0; fi < S.files.length; fi++) {
    const f = S.files[fi];
    const shapes = (fi === S.idx ? S.shapes : f.shapes) || [];
    if (!shapes.length) continue;

    const img = await new Promise(res => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = f.url;
    });
    if (!img) continue;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const base = f.name.replace(/\.[^/.]+$/, '');

    for (let idx = 0; idx < shapes.length; idx++) {
      const sh = shapes[idx];
      if (!sh.label || !sh.pts || !sh.pts.length) continue;

      let crop;
      if (sh.type === 'rectangle' && sh.pts.length >= 2)      crop = _cropBBox(img, iw, ih, sh.pts);
      else if (sh.type === 'circle' && sh.pts.length >= 2)    crop = _cropMasked(img, iw, ih, sh.pts, 'circle');
      else if (sh.pts.length >= 3)                            crop = _cropMasked(img, iw, ih, sh.pts, 'polygon');
      else                                                    crop = _cropBBox(img, iw, ih, sh.pts);
      if (!crop) continue;

      const blob = await new Promise(res => crop.toBlob(res, 'image/png'));
      if (!blob) continue;
      const label = String(sh.label).replace(/[<>:"/\\|?*]/g, '_');
      zip.file(`${label}/${base}_${label}_${idx}.png`, blob);
      count++;
    }
  }

  if (!count) { toast('Kırpılacak etiketli şekil bulunamadı', 'warn'); return; }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(zipBlob);
  a.download = `Siniflandirma_Kirpimlari_${(S.project.name || 'proje').replace(/[^a-zA-Z0-9]/g, '_')}.zip`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(`${count} kırpım dışa aktarıldı (labelme-ytu formatı)`, 'success');
}

// Dikdörtgen bbox kırpma
function _cropBBox(img, iw, ih, pts) {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x1 = Math.max(0, Math.floor(Math.min(...xs)));
  const y1 = Math.max(0, Math.floor(Math.min(...ys)));
  const x2 = Math.min(iw, Math.ceil(Math.max(...xs)));
  const y2 = Math.min(ih, Math.ceil(Math.max(...ys)));
  const w = x2 - x1, h = y2 - y1;
  if (w < 1 || h < 1) return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, x1, y1, w, h, 0, 0, w, h);
  return c;
}

// Daire/poligon maskeli kırpma — maske dışı siyah, bbox'a kırpılmış (labelme-ytu davranışı)
function _cropMasked(img, iw, ih, pts, kind) {
  let cx, cy, r, x1, y1, x2, y2;
  if (kind === 'circle') {
    cx = pts[0].x; cy = pts[0].y;
    r = Math.hypot(pts[1].x - cx, pts[1].y - cy);
    x1 = cx - r; y1 = cy - r; x2 = cx + r; y2 = cy + r;
  } else {
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    x1 = Math.min(...xs); y1 = Math.min(...ys); x2 = Math.max(...xs); y2 = Math.max(...ys);
  }
  x1 = Math.max(0, Math.floor(x1)); y1 = Math.max(0, Math.floor(y1));
  x2 = Math.min(iw, Math.ceil(x2)); y2 = Math.min(ih, Math.ceil(y2));
  const w = x2 - x1, h = y2 - y1;
  if (w < 1 || h < 1) return null;

  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);   // maske dışı siyah zemin
  ctx.save();
  ctx.beginPath();
  if (kind === 'circle') {
    ctx.ellipse(cx - x1, cy - y1, r, r, 0, 0, Math.PI * 2);
  } else {
    pts.forEach((p, i) => i ? ctx.lineTo(p.x - x1, p.y - y1) : ctx.moveTo(p.x - x1, p.y - y1));
    ctx.closePath();
  }
  ctx.clip();
  ctx.drawImage(img, x1, y1, w, h, 0, 0, w, h);
  ctx.restore();
  return c;
}
