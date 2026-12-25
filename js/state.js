/* ================================================================
   state.js — Uygulama Durumu & Renk Yönetimi
   Tüm modüllerin paylaştığı global durum nesnesi (S) burada tanımlanır.
================================================================ */

// ── RENK PALETİ ──────────────────────────────────
const PAL = [
  '#0a84ff','#30d158','#ff9f0a','#ff453a','#bf5af2',
  '#ff6961','#5e5ce6','#32ade6','#34c759','#ffd60a'
];

// Benzersiz şekil id üretici
let _sid = 0;
const uid = () => `s${++_sid}`;

// İptal Butonu Mantığı
window._abortOp = false;
// Devam eden ağ isteğini (fetch) anında durdurmak için ortak iptal denetleyicisi.
// İşlem başında showCancelBtn() ile yenilenir, cancelCurrentOp() ile tetiklenir.
window._opAbortController = null;
window.cancelCurrentOp = function() {
  window._abortOp = true;
  // Sürmekte olan fetch isteğini anında kes (yalnız döngü adımları arasında değil).
  if (window._opAbortController) {
    try { window._opAbortController.abort(); } catch (_) {}
  }
  if (typeof toast === 'function') toast('İşlem iptal ediliyor…', 'warn');
  const btn = document.getElementById('btn-cancel-op');
  if (btn) btn.disabled = true; // çift tıklamayı engelle
};
window.showCancelBtn = function() {
  window._abortOp = false;
  window._opAbortController = new AbortController();
  const btn = document.getElementById('btn-cancel-op');
  if (btn) { btn.style.display = 'inline-block'; btn.disabled = false; }
  window.setOpProgress(0, 0);
};
window.hideCancelBtn = function() {
  window._opAbortController = null;
  const btn = document.getElementById('btn-cancel-op');
  if (btn) btn.style.display = 'none';
  const pe = document.getElementById('op-progress');
  if (pe) pe.style.display = 'none';
};

// Alt durum çubuğunda toplu işlem ilerlemesini yüzde olarak göster.
// done/total verilirse "%P (done/total)" yazar; total=0 ise yalnız etiket gösterilir.
window.setOpProgress = function(done, total, label) {
  const el = document.getElementById('op-progress');
  if (!el) return;
  let txt;
  if (total > 0) {
    const pct = Math.min(100, Math.max(0, Math.round(done / total * 100)));
    txt = `${label ? label + ' — ' : ''}%${pct} (${done}/${total})`;
  } else {
    txt = label || '%0';
  }
  el.textContent = txt;
  el.style.display = 'inline-block';
};

// Etiket rengi: önceden atanmış rengi koru, yoksa paletten al
const lColors = {};
const lc = lbl => {
  if (!lColors[lbl]) lColors[lbl] = PAL[Object.keys(lColors).length % PAL.length];
  return lColors[lbl];
};
// Proje yüklerken kaydedilmiş etiket renklerini geri yükle (round-trip).
window.seedLabelColors = (map) => {
  if (!map) return;
  for (const [lbl, col] of Object.entries(map)) if (col) lColors[lbl] = col;
};

// ── UYGULAMA DURUMU ───────────────────────────────
const S = {
  files:   [],   // { name, url, shapes, bright, cnt, flags }
  idx:     -1,   // aktif dosya indeksi

  img:     null, // Image nesnesi
  iw:      0,    // görüntü genişliği (piksel)
  ih:      0,    // görüntü yüksekliği (piksel)

  // Kamera: pan offseti görüntü koordinatındadır
  zoom:    1,
  ox:      0,    // canvas sol kenarına göre görüntünün x ofseti (piksel)
  oy:      0,    // canvas sol kenarına göre görüntünün y ofseti (piksel)

  shapes:  [],   // aktif görüntüye ait şekiller
  sel:     [],   // seçili şekil id listesi
  focusGid: null, // hareket sonuçları tablosundan tıklanan iz (vurgulu çizim)
  // Video üstü görselleştirme (Görüntü Ayarları paneli; tarayıcıda hatırlanır)
  showBoxLabels:   (() => { try { return localStorage.getItem('labelme_show_labels') !== '0'; } catch (_) { return true; } })(),
  showCasaOverlay: (() => { try { return localStorage.getItem('labelme_show_casa') !== '0'; } catch (_) { return true; } })(),
  // Hareket sonuçları / rapor: en az bu kadar karede takip edilen izler gösterilir
  minTrackFrames:  (() => { try { return +localStorage.getItem('labelme_min_track_frames') || 0; } catch (_) { return 0; } })(),
  selPtIdx: -1,  // doğrudan seçimde seçili nokta indeksi

  tool:    'polygon',
  fill:    false,

  // Çizim öncesi işlenmekte olan şekil (henüz shapes listesine eklenmedi)
  drawing: null, // { type, pts: [{x,y},...] }

  bright:  0,
  cnt:     0,
  dirty:   false,
  hist:    [],   // geçmiş yığını (undo) — aktif görüntüye özel
  redo:    [],   // ileri al yığını (redo) — aktif görüntüye özel
  clip:    null,

  baseLbls: [],  // Sabit etiket yok — etiketler modelden veya kullanıcıdan gelir
  allLbls:  [],  // Proje yüklenince dolar
  allFlags: ['Bulanık','Kapanmış','Kötü Işık','Kısmi Görünüm'],
  flags:   {},
  pendCb:  null,

  darkMode:  true,
  autoSave:  false,
  saveData:  false,
  keepPrev:  false,
  keepZoom:  false,
  showTrajGid: null,   // geriye dönük uyumluluk (togTraj için)
  traj: {
    mode:      'off',   // 'off' | 'all' | 'selected'
    colorMode: 'id',    // 'id' | 'speed'
    opacity:   0.85,
    fadeLen:   30,      // kaç kare geriye solma
    showArrows: true,
    showDots:   true,
  },

  // Proje meta bilgisi
  project: {
    name:      '',          // proje adı
    dir:       '',          // lokal klasör yolu (FileSystemDirectoryHandle veya server yolu)
    dirHandle: null,        // FileSystem Access API handle (lokal proje için)
    serverDir: '',          // sunucu proje klasörü yolu
    mode:      'local',     // 'local' | 'server'
    saved:     false,
  },

  // AI durumu
  yoloReady: false, clsReady: false, segReady: false, casaReady: false,

  // Global ölçüm ayarları (Feature 14)
  globalPixelSize: 0.37,    // piksel→mikron dönüşüm
  globalVideoFPS:  25,      // video kare hızı
};
