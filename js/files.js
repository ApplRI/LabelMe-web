/* ================================================================
   files.js — Dosya Yönetimi & Dışa Aktarma
   Görüntü yükleme, dosya listesi yönetimi, navigasyon,
   JSON/YOLO formatında dışa aktarma ve kaydetme işlemleri.
================================================================ */

// ── DOSYA AÇMA & PROJE ────────────────────────────

/** Yeni proje oluşturur (durumu sıfırlar). */
function newProject() {
  if (S.dirty && !confirm('Kaydedilmemiş değişiklikler var. Yeni proje oluşturulsun mu?')) return;
  cmenus();
  // Eski blob URL'leri temizle
  S.files.forEach(f => { if (f._blobUrl) URL.revokeObjectURL(f._blobUrl); });
  S.files = [];
  S.idx = -1;
  S.img = null;
  S.shapes = [];
  S.allLbls = [];  // yeni projede etiket yok
  resetHist();     // geçmişi temizle (eski projenin şekillerine geri alınamasın)
  S.project = { name: '', dir: '', dirHandle: null, serverDir: '', mode: 'local', saved: false };
  setD(false);
  rFL(); rSL(); rCL(); rInsp(); rFLG();
  if (typeof clearCanvas === 'function') {
    clearCanvas();
  }
  document.getElementById('es').classList.remove('hidden');
  document.getElementById('sb-img').textContent = '-';
  document.getElementById('sb-sz').textContent  = '-';
  document.title = 'LabelMe';
  const badge = document.getElementById('proj-name-badge');
  if (badge) badge.textContent = '(Proje Seçilmedi)';
  toast('Yeni proje oluşturuldu', 'success');
  if (typeof Player !== 'undefined') Player.hideBar();
  if (typeof hideTrajPanel === 'function') hideTrajPanel();
}

/** Tek dosya seçici diyaloğunu açar. */
function _requireProject(action) {
  if (!S.project || !S.project.name) {
    toast('Önce bir proje açın (Proje → Proje Aç…)', 'warn');
    if (typeof Project !== 'undefined') Project.openModal();
    return false;
  }
  return true;
}

function ofi() { cmenus(); if (!_requireProject()) return; document.getElementById('fi-f').click(); }

/** Klasör seçici diyaloğunu açar. */
function odi() { cmenus(); if (!_requireProject()) return; document.getElementById('fi-d').click(); }

/**
 * Seçilen/bırakılan resim dosyalarını uygulamaya yükler.
 * Aynı isim+boyuttaki dosyalar tekrar eklenmez.
 * @param {FileList|File[]} files
 */
// Eşzamanlılık koruması: hFiles hem file-input onchange hem drag-drop ondrop'a
// bağlı. İlk parti (özellikle video kare çıkarımı) bitmeden ikinci parti gelirse
// iki async akış S.files'ı eşzamanlı değiştirip yinelenen/bozuk liste üretebilir.
let _hFilesBusy = false;
async function hFiles(files) {
  if (_hFilesBusy) {
    if (typeof toast === 'function') toast('Önceki dosyalar hâlâ işleniyor, lütfen bekleyin…', 'warn');
    return;
  }
  _hFilesBusy = true;
  try {
    return await _hFilesImpl(files);
  } finally {
    _hFilesBusy = false;
  }
}

async function _hFilesImpl(files) {
  if (!_requireProject()) return;
  const arr = Array.from(files);
  const imgs = arr.filter(f => f.type.startsWith('image/'));
  const vids = arr.filter(f => f.type.startsWith('video/'));
  const jsons = arr.filter(f => f.name.endsWith('.json'));
  const txts  = arr.filter(f => f.name.endsWith('.txt'));

  if (!imgs.length && !vids.length && !jsons.length && !txts.length) return;

  // Yükleme öncesi dosyalar — sonradan eklenen YENİ içeriği (sıralamadan bağımsız,
  // referansla) tespit edip aktif kareyi ona taşımak için (bkz. aşağıdaki aktifleştirme).
  const _prevFiles = new Set(S.files);

  // KARIŞIK İŞLEME serbest: aynı projede birden çok video + gevşek görüntü bir arada
  // olabilir. Her video kendi grubudur; analiz/takip aktif dosyanın kapsamına göre
  // çalışır (bkz. ai.js _scopeIndices / dxRefreshPanel).

  // UYARI (yalnız bilgilendirme): Bir yerel KLASÖR projesinde çalışırken dışarıdan
  // görüntü/video (ör. başka bir klasör) eklenirse, kaydederken etiketler/JSON proje
  // klasörüne (dirHandle) yazılır ama bu görüntüler oradan gelmediği için JSON ile
  // görüntüler FARKLI klasörlerde kalabilir. Davranışı değiştirmiyoruz, sadece uyarıyoruz.
  if (S.project && S.project.mode === 'local' && S.project.dirHandle && (imgs.length || vids.length)) {
    toast(
      `⚠ Bu dosyalar "${S.project.name}" proje klasörünün DIŞINDAN ekleniyor. ` +
      `Kaydedince etiketler (JSON) proje klasörüne yazılır; görüntüler farklı klasörde kalır.`,
      'warn', 'ext-folder-warn'
    );
  }

  toast('Dosyalar işleniyor...', 'info');

  let loadedImgs = 0;
  // 1. Resimleri yükle
  if (imgs.length) {
    await Promise.all(imgs.map(f => new Promise(resolve => {
      if (S.files.find(x => x.name === f.name && x._size === f.size)) {
        loadedImgs++; resolve(); return;
      }
      const r = new FileReader();
      r.onload = ev => {
        const url = ev.target.result;
        const img = new Image();
        img.onload = () => {
          S.files.push({ name: f.name, url: url, shapes: [], bright: 0, cnt: 0, flags: {}, _size: f.size, _w: img.naturalWidth, _h: img.naturalHeight });
          loadedImgs++; resolve();
        };
        img.onerror = resolve;
        img.src = url;
      };
      r.onerror = resolve;
      r.readAsDataURL(f);
    })));
  }

  // 2. Videoları işle (kare çıkart)
  if (vids.length) {
    for (const f of vids) {
      // Video dosyasının kendisini sakla: takip/tespit, kare kare base64 yerine dosyayı tek
      // seferde sunucuya yükleyip kareleri orada çıkarabilir (/api/track_video, /api/detect_video).
      // Kareler zaten yüklü olsa da (proje geri yükleme, yeniden ekleme) dosya referansı güncellenir.
      (S.videoFiles = S.videoFiles || {})[f.name.replace(/\.[^/.]+$/, "")] = f;
      if (S.files.find(x => x._vidBase === f.name.replace(/\.[^/.]+$/, ""))) {
        toast(`${f.name}: kareler zaten yüklü — video dosyası hızlı takip/tespit için kaydedildi`, 'info');
        continue;
      }
      toast(`Video işleniyor: ${f.name} (Bu işlem biraz sürebilir)`, 'info', 'video_extract');
      if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
      await new Promise(resolve => {
        const url = URL.createObjectURL(f);
        const vid = document.createElement('video');
        vid.src = url;
        vid.muted = true;
        vid.onloadedmetadata = () => {
          const duration = vid.duration;
          const fpsEl = document.getElementById('track-fps');
          const extractFps = (fpsEl && +fpsEl.value > 0) ? +fpsEl.value : (window.TRACK_FPS || 10);
          // Bellek koruması: kareler base64 data URL olarak S.files'te tutulur
          // (eviction yok). Çok uzun videolar sekmeyi çökertebileceğinden toplam
          // çıkarılan kare sayısı sınırlanır. Aşılırsa kullanıcı uyarılır.
          const MAX_EXTRACT_FRAMES = window.MAX_EXTRACT_FRAMES || 3000;
          const totalFrames = Math.min(Math.ceil(duration * extractFps), MAX_EXTRACT_FRAMES);
          const interval = 1 / extractFps;
          let currentTime = 0;
          let frameIndex = 1;
          let _cappedWarned = false;
          const nextFrame = () => {
            if (window._abortOp) { URL.revokeObjectURL(url); resolve(); return; }
            if (frameIndex > MAX_EXTRACT_FRAMES) {
              URL.revokeObjectURL(url);
              if (!_cappedWarned && typeof toast === 'function') {
                _cappedWarned = true;
                toast(`Video uzun: bellek için ilk ${MAX_EXTRACT_FRAMES} kare alındı.`, 'warn');
              }
              resolve(); return;
            }
            if (currentTime > duration) { URL.revokeObjectURL(url); resolve(); return; }
            vid.currentTime = currentTime;
          };
          vid.onseeked = () => {
            const canvas = document.createElement('canvas');
            canvas.width = vid.videoWidth; canvas.height = vid.videoHeight;
            canvas.getContext('2d').drawImage(vid, 0, 0);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            const baseName = f.name.replace(/\.[^/.]+$/, "");
            const frameName = `${baseName}_frame_${frameIndex}.jpg`;
            if (!S.files.find(x => x.name === frameName)) {
              S.files.push({ name: frameName, url: dataUrl, shapes: [], bright: 0, cnt: 0, flags: {}, _size: dataUrl.length, _vidFrame: frameIndex, _vidTime: currentTime, _vidBase: baseName, _w: canvas.width, _h: canvas.height });
            }
            // İlerlemeyi yalnız durum çubuğunda güncelle. Dosya listesini (rFL) her
            // karede yeniden kurmak uzun videolarda O(n²) DOM maliyeti → "10'ar 10'ar"
            // takılma hissi. Kareler işlem bitince tek seferde gösterilir.
            if (typeof window.setOpProgress === 'function')
              window.setOpProgress(frameIndex, totalFrames, `${f.name} — kare çıkarılıyor`);
            currentTime += interval; frameIndex++;
            setTimeout(nextFrame, 0);
          };
          vid.onerror = resolve;
          nextFrame();
        };
        vid.onerror = resolve;
      });
    }
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    // Tüm kareler çıkarıldıktan sonra listeyi tek seferde göster ("tekte açılma").
    rFL();
    const vidFrames = S.files.filter(x => x._vidBase != null).length;
    if (vidFrames) toast(`Video kareleri hazır — ${vidFrames} kare`, 'success', 'video_extract');
  }

  // 3. JSON dosyalarını işle (LabelMe, LabelMe Web Projesi veya Label Studio Video formatı)
  if (jsons.length) {
    const jsonMissing = [];

    for (const f of jsons) {
      // FileReader'ı async Promise'e çevir
      const text = await new Promise(res => {
        const r = new FileReader();
        r.onload  = ev => res(ev.target.result);
        r.onerror = ()  => res(null);
        r.readAsText(f);
      });
      if (!text) continue;

      let data;
      try { data = JSON.parse(text); }
      catch (e) {
        console.error('JSON parse hatası:', f.name, e);
        toast(`JSON parse hatası: ${f.name}`, 'error');
        continue;
      }

      // ── (a) LabelMe Web Projesi (v2.0 + v3.0) ───────────────────────────
      if (data.type === 'LabelMeWebProject') {
        // Etiketler (+ renkler), bayraklar, ad, CASA ayarları
        const names = (data.labels && data.labels.names) || data.customLabels || [];
        S.allLbls = [...names];
        const colors = data.labels && data.labels.colors;
        if (colors && typeof window.seedLabelColors === 'function') window.seedLabelColors(colors);
        if (data.flags)      S.allFlags = data.flags;
        else if (data.allFlags) S.allFlags = data.allFlags;
        if (data.name) S.project.name = data.name;
        if (data.casa) {
          const fpsEl = document.getElementById('track-fps');
          const pxEl  = document.getElementById('track-px');
          if (fpsEl && data.casa.fps)       fpsEl.value = data.casa.fps;
          if (pxEl  && data.casa.pixelSize) pxEl.value  = data.casa.pixelSize;
        }
        (data.files || []).forEach(pf => {
          // Gömülü görüntü verisi (saveData açıkken yazılmış) → data-URL
          let url = pf.url || '';
          if (!url && pf.imageData) url = 'data:image/jpeg;base64,' + pf.imageData;
          const existing = S.files.find(x => x.name === pf.name);
          if (existing) {
            existing.shapes = _normShapes(pf.shapes);
            existing.flags  = pf.flags  || {};
            existing.bright = pf.bright || 0;
            existing.cnt    = pf.cnt    || 0;
            if (url) existing.url = url;
            if (pf._w) existing._w = pf._w;
            if (pf._h) existing._h = pf._h;
            if (pf._vidBase  != null) existing._vidBase  = pf._vidBase;
            if (pf._vidFrame != null) existing._vidFrame = pf._vidFrame;
            if (pf._vidTime  != null) existing._vidTime  = pf._vidTime;
          } else {
            S.files.push({
              name: pf.name, url,
              shapes: _normShapes(pf.shapes), flags: pf.flags || {},
              bright: pf.bright || 0, cnt: pf.cnt || 0,
              _w: pf._w, _h: pf._h,
              _vidBase: pf._vidBase, _vidFrame: pf._vidFrame, _vidTime: pf._vidTime,
              _size: 0,
            });
          }
        });
        const n = (data.files || []).length;
        toast(`Proje yüklendi: ${data.name || 'proje'} — ${n} dosya`, 'success');
        // Takip/CASA: shapes geri geldi → kuyruktaki processImportedTracking yeniden kurar.
        continue;
      }

      // ── (b) Standart LabelMe JSON (resim veya video karesi) ─────────────
      if (data.version && data.shapes && Array.isArray(data.shapes)) {
        // 1. Tam path'ten basename al  →  "C:\Users\...\img.jpg"  →  "img.jpg"
        const rawPath  = data.imagePath || '';
        const basename = rawPath
          ? rawPath.split(/[\\/]/).pop()
          : f.name.replace(/\.json$/i, '.jpg');

        // 2. Eşleşen dosyayı bul (büyük/küçük harf toleranslı)
        let fileObj = S.files.find(x => x.name === basename)
                   || S.files.find(x => x.name === rawPath)
                   || S.files.find(x => x.name.toLowerCase() === basename.toLowerCase());

        // 3. Bulunamadıysa → JSON içindeki imageData'dan yeni dosya oluştur
        if (!fileObj && data.imageData) {
          const ext     = basename.match(/\.(png|gif|bmp|webp)$/i)?.[1]?.toLowerCase();
          const mime    = ext === 'png'  ? 'image/png'
                        : ext === 'gif'  ? 'image/gif'
                        : ext === 'webp' ? 'image/webp'
                        : 'image/jpeg';
          const dataUrl = `data:${mime};base64,${data.imageData}`;
          const imgEl   = await new Promise(res => {
            const i = new Image();
            i.onload  = () => res(i);
            i.onerror = () => res(null);
            i.src = dataUrl;
          });
          if (imgEl) {
            const entry = {
              name:   basename,
              url:    dataUrl,
              shapes: [],
              bright: 0, cnt: 0, flags: {},
              _size:  data.imageData.length,
              _w:     imgEl.naturalWidth,
              _h:     imgEl.naturalHeight
            };
            S.files.push(entry);
            fileObj = entry;
            loadedImgs++;
          }
        }

        // 4. Hâlâ bulunamadıysa uyar ve geç
        if (!fileObj) {
          jsonMissing.push(basename);
          continue;
        }

        // 5. Shapes'i dönüştür ve uygula
        fileObj.shapes = _parseShapesFromJSON(data.shapes);
        fileObj.flags  = data.flags || {};
        fileObj.shapes.forEach(s => {
          if (s.label && !S.allLbls.includes(s.label)) S.allLbls.push(s.label);
        });
        continue;
      }

      // ── (c) Label Studio Video JSON ──────────────────────────────────────
      if (Array.isArray(data) && data[0]?.annotations) {
        // JSON dosya adından video base adını türet: 'Vid0201.json' → 'Vid0201'
        const jsonBase = f.name.replace(/\.json$/i, '');
        _applyLabelStudioJSON(data, jsonBase);
        continue;
      }

      toast(`Tanınamayan JSON formatı: ${f.name}`, 'warn');
    }

    // Eksik resim uyarısı
    if (jsonMissing.length) {
      const names = jsonMissing.slice(0, 3).join(', ');
      const more  = jsonMissing.length > 3 ? ` ve ${jsonMissing.length - 3} tane daha` : '';
      toast(
        `${jsonMissing.length} JSON için eşleşen resim bulunamadı — önce resmi yükleyin: ${names}${more}`,
        'warn'
      );
    }
  }

  // 4. TXT dosyalarını işle (YOLO Formatı / legend)
  //    Legend dosyası: hem labelme-web `classes.txt` hem labelme-ytu `labelme-ytu-classes.txt`.
  const isLegendFile = n => n === 'classes.txt' || n === 'labelme-ytu-classes.txt';
  if (txts.length) {
    const clsFile = txts.find(f => isLegendFile(f.name));
    if (clsFile) {
      await new Promise(resolve => {
        const r = new FileReader();
        r.onload = ev => {
          const lines = ev.target.result.split('\n').map(l => l.trim()).filter(Boolean);
          lines.forEach(l => { if (!S.allLbls.includes(l)) S.allLbls.push(l); });
          resolve();
        };
        r.readAsText(clsFile);
      });
    }

    for (const f of txts) {
      if (isLegendFile(f.name)) continue;
      await new Promise(resolve => {
        const r = new FileReader();
        r.onload = ev => {
          const lines = ev.target.result.split('\n').map(l => l.trim()).filter(Boolean);
          const baseName = f.name.replace('.txt', '');
          const fileObj = S.files.find(x => x.name.startsWith(baseName + '.'));
          
          if (fileObj && fileObj._w && fileObj._h) {
            lines.forEach(line => {
              const parts = line.split(' ').filter(Boolean).map(Number);
              if (parts.length >= 5) {
                const cId = parts[0];
                const cx = parts[1] * fileObj._w, cy = parts[2] * fileObj._h;
                const w = parts[3] * fileObj._w, h = parts[4] * fileObj._h;
                const x1 = cx - w/2, y1 = cy - h/2, x2 = cx + w/2, y2 = cy + h/2;
                
                const labelName = S.allLbls[cId] || `class_${cId}`;
                fileObj.shapes.push({
                  id: uid(), type: 'rectangle', label: labelName,
                  pts: [{x:x1, y:y1}, {x:x2, y:y1}, {x:x2, y:y2}, {x:x1, y:y2}],
                  color: lc(labelName)
                });
              }
            });
          }
          resolve();
        };
        r.readAsText(f);
      });
    }
  }

  // Dosyaları DOĞAL (sayısal) sırala: kare adlarındaki sayılar ASCII değil sayısal
  // sıralanır → "frame_2" < "frame_10" (eskiden ASCII'de frame_10, frame_2'den önce
  // geliyordu). İşletim sisteminin klasör/çoklu-seçim sırası ASCII olabildiğinden ve
  // resim yüklemesi async (tamamlanma sırası belirsiz) olduğundan, en sonda tek
  // seferde sıralamak en sağlamı. (project.js klasör yüklemesiyle tutarlı.)
  const _activeFile = (S.idx >= 0) ? S.files[S.idx] : null;
  S.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  // S.idx konumsal → sıralamadan sonra aktif dosyanın yeni konumuna güncelle
  if (_activeFile) { const ni = S.files.indexOf(_activeFile); if (ni >= 0) S.idx = ni; }

  rFL();
  // Yeni yüklenen içeriği AKTİF yap. Önceden bir dosya açıkken (ör. gevşek bir
  // görüntü) yeni bir video yüklenince eskiden aktif kare değişmiyordu; bu yüzden
  // analiz paneli eski dosyanın modunda (Morfoloji) takılı kalıp yeni videonun
  // Motility araçları erişilemez oluyordu. Artık yüklemeden sonra ilk YENİ dosyaya
  // (bir video varsa onun ilk karesine) geçilir → panel doğru moda döner.
  // (Yeni dosyalar referansla bulunur; sıralama indeksleri kaydırdığı için şart.)
  const _newFiles = S.files.filter(f => !_prevFiles.has(f));
  if (_newFiles.length) {
    const target = _newFiles.find(f => f._vidBase != null) || _newFiles[0]; // video karesini tercih et
    if (target._vidBase) _collapsedVideos.delete(target._vidBase);  // hedef video grubunu aç
    const ti = S.files.indexOf(target);
    if (ti >= 0) loadI(ti);
  } else if (S.idx < 0 && S.files.length > 0) {
    loadI(0);
  }

  if (imgs.length) toast(`${loadedImgs} görüntü yüklendi`, 'success');
  if (vids.length || jsons.length) toast('Dosyalar başarıyla işlendi', 'success');

  // Video karesi yüklendiyse player bar'ı göster
  if (typeof Player !== 'undefined') Player.syncVisibility();

  // İçe aktarılan JSON'da takip ID'si varsa → yörünge + CASA olarak işle
  if (jsons.length && window.AI && AI.processImportedTracking) {
    AI.processImportedTracking();
  }
}

// ── JSON YARDIMCI FONKSİYONLARI ───────────────────

/**
 * LabelMe JSON shapes dizisini web iç formatına dönüştürür.
 * Masaüstü formatı (points: [[x,y],...]) ve web formatı (pts: [{x,y},...])
 * her ikisini de destekler. Rectangle 2 nokta → 4 köşeye genişletilir.
 */
function _parseShapesFromJSON(shapes) {
  return shapes.map(s => {
    let shapeType = s.shape_type || s.type || 'polygon';
    let pts;

    if (s.points && Array.isArray(s.points) && s.points.length > 0 && Array.isArray(s.points[0])) {
      // Masaüstü formatı: points: [[x,y], ...]
      pts = s.points.map(p => ({ x: p[0], y: p[1] }));
    } else if (s.pts && Array.isArray(s.pts)) {
      // Web formatı: pts: [{x,y}, ...]
      pts = s.pts.map(p => ({ x: p.x, y: p.y }));
    } else {
      pts = [];
    }

    // Rectangle masaüstü uyumluluğu: 2 köşe noktası → 4 köşeye genişlet
    if (shapeType === 'rectangle' && pts.length === 2) {
      const [p0, p1] = pts;
      pts = [
        { x: Math.min(p0.x, p1.x), y: Math.min(p0.y, p1.y) },
        { x: Math.max(p0.x, p1.x), y: Math.min(p0.y, p1.y) },
        { x: Math.max(p0.x, p1.x), y: Math.max(p0.y, p1.y) },
        { x: Math.min(p0.x, p1.x), y: Math.max(p0.y, p1.y) }
      ];
    }

    const lbl = s.label || 'unlabeled';
    return {
      id:          s.id  || uid(),
      type:        shapeType,
      label:       lbl,
      desc:        s.description || s.desc || '',
      color:       s.color || lc(lbl),
      vis:         s.vis !== false && s.visible !== false,
      pts,
      gid:         s.gid ?? s.group_id ?? null
    };
  });
}

/**
 * Bir şekil dizisinin GEOMETRİSİNİ iç web formatına normalize eder; diğer TÜM
 * alanları (gid, conf, src, fill, mask…) korur. İki düzeltme yapar:
 *   1) labelme `points:[[x,y],…]` → web `pts:[{x,y},…]`
 *   2) rectangle 2-köşe `[{x1,y1},{x2,y2}]` → 4-köşe (aksi halde renderer kutuyu
 *      diagonal ÇİZGİ olarak çizer; hit-test/resize/export de bozulur).
 * Standart labelme JSON `_parseShapesFromJSON` ile zaten genişler; bu yardımcı,
 * shapes'i HAM atan yollar (LabelMeWebProject project.json restore) içindir.
 */
function _normShapeGeom(sh) {
  let pts = sh.pts;
  if ((!pts || !pts.length) && Array.isArray(sh.points) && Array.isArray(sh.points[0])) {
    pts = sh.points.map(p => ({ x: p[0], y: p[1] }));
  }
  pts = (pts || []).map(p => ({ x: p.x, y: p.y }));
  const type = sh.type || sh.shape_type || 'polygon';
  if (type === 'rectangle' && pts.length === 2) {
    const [a, b] = pts;
    pts = [
      { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
      { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
      { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
      { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) }
    ];
  }
  return { ...sh, type, pts };
}
function _normShapes(shapes) { return (shapes || []).map(_normShapeGeom); }

/**
 * Label Studio Video JSON'u yüklü kare listesine (S.files) uygular.
 *
 * Eşleştirme stratejisi (öncelik sırasıyla):
 *   1. Zaman bazlı (seq.time + _vidTime) — FPS farkından bağımsız, en doğru yöntem
 *   2. Frame-index bazlı (seq.frame ile _vidFrame doğrudan karşılaştırma)
 *   3. İsim pattern eşleşmesi (_frame_N.jpg)
 *   4. Sıralı index fallback
 *
 * @param {Array}  data         - Label Studio JSON dizisi
 * @param {string} [jsonBase]   - JSON dosyasının uzantısız adı (örn. 'Vid0201').
 *                                Verilirse yalnızca o video'nun kareleri taranır.
 */
function _applyLabelStudioJSON(data, jsonBase) {
  // ── İçe aktarılan etiketin FPS'ini türet ve "İşleme FPS" alanına yaz ──
  //    JSON sequence'i framesCount + duration taşır (örn. 527/52.7 = 10 FPS).
  //    CASA hız hesabı (dt = 1/FPS) bu değeri okur; doğru olmazsa VCL/VSL ~kat kat kayar.
  (() => {
    let fps = 0;
    for (const task of data) {
      for (const ann of (task.annotations || [])) {
        for (const res of (ann.result || [])) {
          const fc = res.value?.framesCount, du = res.value?.duration;
          if (fc > 0 && du > 0) { fps = fc / du; break; }
        }
        if (fps) break;
      }
      if (fps) break;
    }
    if (fps > 0) {
      const fpsEl = document.getElementById('track-fps');
      const rounded = Math.round(fps * 100) / 100;
      if (fpsEl && Math.abs((+fpsEl.value || 0) - rounded) > 0.01) {
        fpsEl.value = rounded;
        if (typeof toast === 'function')
          toast(`İşleme FPS etikete göre ${rounded} olarak ayarlandı`, 'info');
      }
    }
  })();

  data.forEach(task => {
    // task.data.video → Label Studio dahili URL'den video base adını türet (yedek)
    let videoBase = jsonBase || '';
    if (!videoBase && task.data?.video) {
      const raw = decodeURIComponent(task.data.video.split('/').pop() || '');
      let base  = raw.replace(/\.[^.]+$/, '');
      // Label Studio UID önekini at: "09691598-Vid0201" → "Vid0201"
      const dash = base.indexOf('-');
      if (dash > 0 && /^[0-9a-f]+$/i.test(base.slice(0, dash))) base = base.slice(dash + 1);
      videoBase = base;
    }

    // Bu video'ya ait kareleri filtrele; yoksa tüm video karelerini kullan
    const videoFrames = videoBase
      ? S.files.filter(x => x._vidBase === videoBase)
      : S.files.filter(x => x._vidFrame != null);
    const allVidFrames = S.files.filter(x => x._vidFrame != null);

    task.annotations?.forEach(ann => {
      ann.result?.forEach(res => {
        if (!res.value?.sequence) return;
        const labelName = res.value.labels?.[0] || 'object';
        const type      = res.type === 'videorectangle' ? 'rectangle' : 'polygon';
        const trackId   = res.id || Math.random().toString(36).substr(2, 5);

        const totalVideoFrames = res.value.framesCount
                               || res.value.sequence.reduce((m, s) => Math.max(m, s.frame || 0), 0);
        const pool = videoFrames.length ? videoFrames : allVidFrames;

        res.value.sequence.forEach(seq => {
          if (!seq.enabled) return;

          let fileObj = null;

          // ── 1. Zaman bazlı eşleştirme (seq.time + _vidTime) ─────────────
          //    JSON FPS ≠ çıkarma FPS olsa bile doğru frame'i bulur.
          if (seq.time !== undefined && pool.length > 0) {
            fileObj = pool.reduce((best, f) => {
              if (f._vidTime === undefined) return best;
              if (!best) return f;
              return Math.abs(f._vidTime - seq.time) < Math.abs(best._vidTime - seq.time)
                ? f : best;
            }, null);
          }

          // ── 2. Frame-index bazlı eşleştirme ─────────────────────────────
          if (!fileObj) {
            const seqFrame       = seq.frame;
            const loadedCount    = pool.length || 1;
            // Oran: kaç yüklü kare başına 1 JSON karesi düşüyor?
            const frameRatio     = totalVideoFrames > 0
                                 ? loadedCount / totalVideoFrames   // örn. 1581/527 ≈ 3 (30fps/10fps)
                                 : 1;
            const targetFrame    = Math.round(seqFrame * frameRatio);  // JSON frame → yüklü frame no

            fileObj = pool.find(x => x._vidFrame === targetFrame)
                   || pool.find(x => x._vidFrame === seqFrame)
                   || pool.find(x => {
                        const m = x.name.match(/_(\d+)\.(jpg|png|jpeg)$/i);
                        return m && (parseInt(m[1]) === targetFrame || parseInt(m[1]) === seqFrame);
                      });

            // ── 3. Sıralı index fallback ─────────────────────────────────
            if (!fileObj) {
              const idx = Math.round((seqFrame - 1) * frameRatio);
              if (idx >= 0 && idx < pool.length) fileObj = pool[idx];
            }
          }

          if (!fileObj) return;

          const origW = fileObj._w || S.iw || 1920;
          const origH = fileObj._h || S.ih || 1080;
          let pts = [];

          if (type === 'rectangle' && seq.x !== undefined) {
            const px = (seq.x      / 100) * origW, py = (seq.y      / 100) * origH;
            const pw = (seq.width  / 100) * origW, ph = (seq.height / 100) * origH;
            pts = [
              { x: px,      y: py      },
              { x: px + pw, y: py      },
              { x: px + pw, y: py + ph },
              { x: px,      y: py + ph }
            ];
          } else if (seq.points) {
            pts = seq.points.map(p => ({ x: (p[0] / 100) * origW, y: (p[1] / 100) * origH }));
          }

          if (pts.length) {
            if (!fileObj.shapes) fileObj.shapes = [];
            fileObj.shapes.push({
              id:      uid(),
              type,
              label:   labelName,
              pts,
              gid:     trackId,
              color:   lc(labelName),
              visible: true
            });
            if (!S.allLbls.includes(labelName)) S.allLbls.push(labelName);
          }
        });
      });
    });
  });
}

// ── DOSYA LİSTESİ ─────────────────────────────────

/**
 * Sol paneldeki dosya listesini yeniden oluşturur.
 */
// ── Dosya listesi ağaç durumu (video grupları) ──
const _collapsedVideos = new Set();   // kapalı (collapsed) video base'leri
const _knownVideoBases = new Set();   // ilk görülünce varsayılan kapalı yapılır
function _escJs(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

/** Video grubunu aç/kapat (ağaç düğümü). */
function toggleVideoGroup(base) {
  if (_collapsedVideos.has(base)) _collapsedVideos.delete(base);
  else _collapsedVideos.add(base);
  rFL();
}

function rFL() {
  const el = document.getElementById('flist');
  if (!S.files.length) {
    el.innerHTML = '<div class="empty">Dosya yüklenmedi.<br>+ ile görüntü ekleyin.</div>';
    return;
  }

  const editMode = typeof _fileListEditMode !== 'undefined' && _fileListEditMode;

  // Dosyaları bloklara grupla: aynı videonun kareleri tek ağaç düğümü altında.
  const blocks = [];
  const baseToBlock = {};
  S.files.forEach((f, i) => {
    if (f._vidBase) {
      if (!_knownVideoBases.has(f._vidBase)) { _knownVideoBases.add(f._vidBase); _collapsedVideos.add(f._vidBase); } // yeni video → varsayılan kapalı
      if (baseToBlock[f._vidBase] == null) { baseToBlock[f._vidBase] = blocks.length; blocks.push({ type: 'video', base: f._vidBase, indices: [i] }); }
      else blocks[baseToBlock[f._vidBase]].indices.push(i);
    } else {
      blocks.push({ type: 'image', idx: i });
    }
  });

  // Tek bir dosya satırı (kare/görüntü). child=true ise ağaçta girintili.
  const rowHTML = (i, child) => {
    const f = S.files[i];
    const sel = editMode && typeof _fileListSelected !== 'undefined' && _fileListSelected.has(i);
    const hasSh = f.shapes && f.shapes.length;
    return `<div class="fi ${child ? 'fi-child' : ''} ${i === S.idx ? 'active' : ''} ${sel ? 'fi-checked' : ''}"
      data-idx="${i}" data-name="${escH(f.name)}"
      onclick="${editMode ? `toggleFileSelect(${i})` : `loadI(${i})`}" title="${escH(f.name)}">
      ${editMode ? `<input type="checkbox" ${sel ? 'checked' : ''} style="margin-right:4px" onclick="event.stopPropagation();toggleFileSelect(${i})">` : ''}
      <span class="fiic">${hasSh ? '&#9873;' : '&#9671;'}</span>
      <span class="finame">${escH(f.name)}</span>
      ${hasSh ? `<span class="fibadge">${f.shapes.length}</span>` : ''}
      ${!editMode ? `<button class="ibtn danger" onclick="delFile(${i},event)"
        style="font-size:11px;padding:0;width:18px;height:18px;margin-left:auto">x</button>` : ''}
    </div>`;
  };

  let html = '';
  if (editMode) {
    const _selN  = typeof _fileListSelected !== 'undefined' ? _fileListSelected.size : 0;
    const _total = S.files.length;
    const _allSel = _total > 0 && _selN >= _total;
    html += `<div style="padding:4px 8px;display:flex;flex-direction:column;gap:4px">
      <div style="display:flex;gap:4px">
        <button class="ai-btn sec" style="flex:1;font-size:10px" onclick="toggleSelectAllFiles()">${_allSel ? 'Seçimi Kaldır' : 'Hepsini Seç'} (${_selN}/${_total})</button>
        <button class="ai-btn sec" style="font-size:10px" onclick="toggleFileListEdit()">İptal</button>
      </div>
      <button class="ai-btn sec" style="font-size:10px;background:var(--red-dim);color:var(--red)" onclick="deleteSelectedFiles()">Seçilileri Sil (${_selN})</button>
    </div>`;
  }

  for (const b of blocks) {
    if (b.type === 'image') { html += rowHTML(b.idx, false); continue; }
    // Video düğümü (ağaç başlığı)
    const collapsed = _collapsedVideos.has(b.base);
    const hasActive = b.indices.includes(S.idx);
    const labeled = b.indices.filter(i => S.files[i].shapes && S.files[i].shapes.length).length;
    html += `<div class="fi vid-group ${hasActive ? 'active-parent' : ''}"
      onclick="toggleVideoGroup('${escH(_escJs(b.base))}')" title="${escH(b.base)}">
      <span class="fitree">${collapsed ? '▸' : '▾'}</span>
      <span class="fiic"></span>
      <span class="finame">${escH(b.base)}</span>
      <span class="fibadge">${b.indices.length} kare${labeled ? ' · ' + labeled + ' etiketli' : ''}</span>
      ${!editMode ? `<button class="ibtn danger" onclick="delVideoGroup('${escH(_escJs(b.base))}',event)"
        title="Videoyu sil (tüm kareler)" style="font-size:13px;padding:1px 5px;min-width:24px;height:22px;margin-left:4px;background:var(--red-dim,#3a1a1a);color:var(--red,#ff453a);border-radius:4px;border:1px solid var(--red,#ff453a);cursor:pointer">🗑</button>` : ''}
    </div>`;
    if (!collapsed) for (const i of b.indices) html += rowHTML(i, true);
  }

  el.innerHTML = html;

  document.getElementById('imgcnt').textContent =
    S.idx >= 0 ? `${S.idx + 1} / ${S.files.length}` : `0 / ${S.files.length}`;

  // Doktor Analiz sekmesi: dosya durumu özetini güncelle
  const dxFs = document.getElementById('dx-files-status');
  if (dxFs) {
    const labeled = S.files.filter(f => f.shapes && f.shapes.length).length;
    dxFs.textContent = `${S.files.length} dosya yüklü · ${labeled} dosyada sonuç var`;
  }
  // Analiz panelini dosya türüne (görüntü/video) göre güncelle
  if (window.AI && AI.dxRefreshPanel) AI.dxRefreshPanel();

  // Batch edit butonu stilini güncelle
  const editBtn = document.getElementById('btn-fileedit');
  if (editBtn) editBtn.style.background = editMode ? 'var(--green-dim)' : '';
}

/** HTML özel karakterlerini kaçırır (XSS koruması). */
function escH(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/**
 * Arama sorgusuna göre dosya listesini filtreler.
 * @param {string} q - Arama metni
 */
function filtF(q) {
  const query = (q || '').toLowerCase();
  // Yalnızca dosya (kare/görüntü) satırlarını filtrele; video başlıkları kalır.
  document.querySelectorAll('#flist .fi[data-idx]').forEach(el => {
    const name = (el.getAttribute('data-name') || '').toLowerCase();
    el.style.display = name.includes(query) ? 'flex' : 'none';
  });
}

// ── GÖRÜNTÜ YÜKLEME ───────────────────────────────

// loadI yükleme nesli (yarış koruması — bkz. img.onload içindeki kontrol).
let _loadGen = 0;

/**
 * Belirtilen indeksteki görüntüyü aktif hale getirir.
 * Önceki görüntünün şekillerini state'e kaydeder.
 * @param {number} idx
 */
function loadI(idx) {
  let prevShapes = null;
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
    S.files[S.idx].bright = S.bright;
    S.files[S.idx].cnt    = S.cnt;
    S.files[S.idx].flags  = JSON.parse(JSON.stringify(S.flags));
    prevShapes = S.shapes;
  }

  S.idx = idx;
  const f = S.files[idx];
  if (!f) return;

  // Yarış koruması: hızlı navigasyonda (A/D basılı tutma, liste tıklama) bir
  // önceki görüntünün img.onload'ı sonradan tamamlanıp yanlış kareyi/şekilleri
  // yazabiliyordu. Her yükleme bir nesil (generation) alır; onload tamamlandığında
  // hâlâ en güncel yükleme miyiz diye bakar, değilse sessizce vazgeçer.
  const myGen = (++_loadGen);

  const img = new Image();
  img.onload = () => {
    if (myGen !== _loadGen) return;   // daha yeni bir loadI() çağrısı bunu geçersiz kıldı
    S.img = img;
    S.iw  = img.naturalWidth;
    S.ih  = img.naturalHeight;
    S.shapes = JSON.parse(JSON.stringify(f.shapes || []));

    // Önceki annotasyonları yeni (boş) kareye kopyala — "Önceki Etiketleri Koru" (Özellik ⑤)
    let copiedPrev = false;
    if (S.keepPrev && S.shapes.length === 0 && prevShapes && prevShapes.length > 0) {
      S.shapes = JSON.parse(JSON.stringify(prevShapes)).map(s => ({ ...s, id: uid() }));
      f.shapes = JSON.parse(JSON.stringify(S.shapes));   // dosya objesinde kalıcı kıl
      copiedPrev = true;
    }

    S.sel      = [];
    S.drawing  = null;
    S.selPtIdx = -1;
    // Geçmiş yığınını bu görüntü için sıfırla — görüntüler arası undo bozulmasını önler
    resetHist();
    S.bright   = f.bright || 0;
    S.cnt      = f.cnt    || 0;
    S.flags    = JSON.parse(JSON.stringify(f.flags || {}));

    document.getElementById('sl-b').value   = S.bright;
    document.getElementById('sl-c').value   = S.cnt;
    document.getElementById('vl-b').textContent = S.bright;
    document.getElementById('vl-c').textContent = S.cnt;

    // Önceki etiketler kopyalandıysa kare "kaydedilmedi" işaretlenir, aksi halde temiz
    setD(copiedPrev);
    document.getElementById('es').classList.add('hidden');
    document.getElementById('sb-img').textContent = f.name;
    document.getElementById('sb-sz').textContent  = `${S.iw}x${S.ih}`;
    setMsg(`"${f.name}" yüklendi`);

    if (window.AI) AI.refreshButtons();
    // Aktif dosya başka bir videoya/gevşek görüntüye geçtiyse yörünge+CASA'yı
    // o kapsama göre yeniden kur (çoklu video: her videonun kendi yörüngesi).
    if (window.AI && AI.syncTrackingForActive) AI.syncTrackingForActive();
    rFL(); rSL(); rCL(); rInsp(); rFLG();
    requestAnimationFrame(() => {
      rszC();
      // Oynatma sırasında zoom/pan korunur (hücreyi yakından izleyebilmek için).
      const playing = (typeof Player !== 'undefined' && Player.isPlaying && Player.isPlaying());
      if (!S.keepZoom && !playing) fitW();
      else render();
    });
    if (typeof Player !== 'undefined') Player.onFrameChange();
    if (typeof Project !== 'undefined') Project._updateTitle();
  };
  img.onerror = () => toast(`Yüklenemedi: ${f.name}`, 'error');
  img.src = f.url;
}

/**
 * Dosyayı listeden kaldırır.
 */
function delFile(i, e) {
  e.stopPropagation();
  if (!confirm(`"${S.files[i].name}" silinsin mi?`)) return;
  S.files.splice(i, 1);

  if (S.files.length === 0) {
    S.idx = -1; S.img = null; S.shapes = [];
    resetHist();
    rszC();
    clearCanvas();
    document.getElementById('es').classList.remove('hidden');
    document.getElementById('sb-img').textContent = '-';
    document.getElementById('sb-sz').textContent  = '-';
    rFL(); setD(false); rSL(); rCL(); rInsp(); rFLG();
    if (typeof Player !== 'undefined') Player.hideBar();
  } else {
    if (i <= S.idx) {
      S.idx = Math.max(0, S.idx - 1);
      loadI(S.idx);
    } else {
      rFL();
    }
    if (typeof Player !== 'undefined') Player.syncVisibility();
  }
}

/** Bir videonun TÜM karelerini (yani videonun kendisini) siler. */
function delVideoGroup(base, e) {
  if (e) e.stopPropagation();
  const count = S.files.filter(f => f._vidBase === base).length;
  if (!count) return;
  if (!confirm(`"${base}" videosu ve ${count} karesinin tümü silinsin mi?`)) return;

  // Aktif (silinmeyen) dosyanın çizilmiş değişikliklerini kaybetmemek için önce senkronla
  if (S.idx >= 0 && S.files[S.idx]) S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
  const activeName = S.files[S.idx]?.name;

  S.files = S.files.filter(f => f._vidBase !== base);
  _collapsedVideos.delete(base);
  _knownVideoBases.delete(base);

  if (S.files.length === 0) {
    S.idx = -1; S.img = null; S.shapes = [];
    resetHist(); rszC(); clearCanvas();
    document.getElementById('es').classList.remove('hidden');
    document.getElementById('sb-img').textContent = '-';
    document.getElementById('sb-sz').textContent  = '-';
    rFL(); setD(); rSL(); rCL(); rInsp(); rFLG();
    if (typeof Player !== 'undefined') Player.hideBar();
  } else {
    // Aktif dosya silinmediyse ona (yeni indeksiyle), silindiyse ilk dosyaya dön
    let newIdx = activeName ? S.files.findIndex(f => f.name === activeName) : -1;
    if (newIdx < 0) newIdx = 0;
    S.idx = -1;                 // loadI'nin "önceki kareyi kaydet" adımını atla (indeks artık geçersiz)
    loadI(newIdx);
    setD();
    if (typeof Player !== 'undefined') Player.syncVisibility();
  }
  if (typeof toast === 'function') toast(`Video silindi: ${base} (${count} kare)`, 'success');
}

/** Önceki görüntüye gider. */
function prevImg() { if (S.idx > 0) loadI(S.idx - 1); }

/** Sonraki görüntüye gider. */
function nextImg() { if (S.idx < S.files.length - 1) loadI(S.idx + 1); }

// ── DIŞA AKTARMA VE KAYDETME ──────────────────────

/**
 * Projeyi (tüm dosyalar, şekiller ve özel etiketlerle) kaydeder.
 */
function saveLbls() {
  cmenus();
  if (typeof Project !== 'undefined') {
    Project.saveProject();
  }
}

/**
 * Tek dosya için masaüstü-uyumlu LabelMe JSON üretir.
 * @param {number} fileIdx - Dosya indeksi (varsayılan: mevcut)
 * @param {Array} shapesOverride - Şekil listesi (varsayılan: S.shapes)
 * @returns {object} LabelMe JSON objesi
 */
function _buildLabelMeJSON(fileIdx, shapesOverride) {
  const idx = fileIdx ?? S.idx;
  const f = S.files[idx];
  if (!f) return null;
  const shapes = shapesOverride || (idx === S.idx ? S.shapes : f.shapes) || [];
  const w = f._w || S.iw;
  const h = f._h || S.ih;

  // Frame bazlı AI tracking snapshot'ı (varsa)
  const tData = (typeof AI !== 'undefined' && AI.getTrackingData) ? AI.getTrackingData() : null;
  const trackingThisFrame = {};
  if (tData && Object.keys(tData).length) {
    for (const [gid, frames] of Object.entries(tData)) {
      if (frames && frames[idx] != null) trackingThisFrame[String(gid)] = frames[idx];
    }
  }

  // Şekilleri labelme-ytu uyumlu yapıya dönüştür
  const builtShapes = shapes.map(sh => {
    // Rectangle: masaüstü uyumlu 2 nokta [[x1,y1],[x2,y2]]
    let points;
    if (sh.type === 'rectangle' && sh.pts && sh.pts.length >= 2) {
      const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
      points = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
    } else {
      points = sh.pts ? sh.pts.map(p => [p.x, p.y]) : [];
    }
    return {
      label:       sh.label || 'unlabeled',
      points:      points,
      group_id:    sh.gid ?? null,
      shape_type:  sh.type || 'polygon',
      flags:       sh.flags || {},
      description: sh.desc || null,
      mask:        null,
      // Modelden gelen ekstra alanlar (conf/src vb.) — labelme-ytu bunları
      // other_data olarak korur, standart şekil alanlarını bozmaz.
      lmw: {
        gid: sh.gid ?? null,
        conf: (sh.conf != null ? sh.conf : null),
        src: (sh.src != null ? sh.src : null),
      }
    };
  });

  // Alan sırası labelme-ytu 5.6.0 (label_file.py) ile birebir uyumlu:
  // version, flags, shapes, imagePath, imageData, imageHeight, imageWidth
  return {
    version:     '5.6.0',
    flags:       (idx === S.idx ? S.flags : f.flags) || {},
    shapes:      builtShapes,
    imagePath:   f.name,
    imageData:   (S.saveData && f.url) ? f.url.split(',')[1] : null,
    imageHeight: h,
    imageWidth:  w,
    // Uygulama-özel kare verisi (labelme-ytu otherData olarak tolere eder)
    lmw: {
      frameIndex: idx,
      fileName: f.name,
      tracking: trackingThisFrame,
    },
  };
}

/**
 * Annotasyonları LabelMe JSON formatında indirir (mevcut dosya).
 */
function expJSON() {
  cmenus();
  if (S.idx < 0) { toast('Önce bir görüntü yükleyin', 'warn'); return; }
  const data = _buildLabelMeJSON();
  if (!data) return;
  const a = document.createElement('a');
  a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(data, null, 2));
  a.download = (S.files[S.idx]?.name || 'annotation').replace(/\.\w+$/, '') + '.json';
  a.click();
  toast('JSON dışa aktarıldı', 'success');
}

/**
 * Tüm dosyaları ayrı ayrı LabelMe JSON olarak ZIP'e paketler.
 * Masaüstü uyumlu: her dosyanın yanına .json koyar.
 */
async function expJSONPerFile() {
  cmenus();
  if (!S.files.length) { toast('Dışa aktarılacak dosya yok', 'warn'); return; }

  // Aktif dosyanın shapes'ini kaydet
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
    S.files[S.idx].flags = JSON.parse(JSON.stringify(S.flags));
  }

  toast('Per-file JSON hazırlanıyor…', 'info');
  const zip = new JSZip();
  let count = 0;

  for (let i = 0; i < S.files.length; i++) {
    const data = _buildLabelMeJSON(i);
    if (!data) continue;
    const jsonName = S.files[i].name.replace(/\.[^/.]+$/, '') + '.json';
    zip.file(jsonName, JSON.stringify(data, null, 2));
    count++;
  }

  if (count === 0) { toast('Dışa aktarılacak dosya yok', 'warn'); return; }

  const content = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(content);
  a.download = `LabelMe_JSON_${(S.project.name || 'proje').replace(/[^a-zA-Z0-9]/g,'_')}.zip`;
  a.click();
  toast(`${count} dosya için JSON ZIP olarak indirildi`, 'success');
}

/**
 * Kırpmaları (Crops) ZIP olarak dışa aktarır.
 */
async function exportCrops() {
  cmenus();
  if (!S.files.length) { toast('Dışa aktarılacak dosya yok.', 'warn'); return; }
  
  // Aktif dosyada çizilmiş ama henüz fileObj.shapes'e yazılmamış değişiklikleri senkronla
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
    S.files[S.idx].flags  = JSON.parse(JSON.stringify(S.flags || {}));
    S.files[S.idx].bright = S.bright;
    S.files[S.idx].cnt    = S.cnt;
  }

  toast('Kırpmalar hazırlanıyor, lütfen bekleyin...', 'info');
  const zip = new JSZip();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  let count = 0;
  for (const f of S.files) {
    if (!f.shapes || !f.shapes.length) continue;

    // Resmi yükle
    const img = await new Promise((resolve) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => resolve(null);
      i.src = f.url;
    });
    if (!img) continue;

    for (const [sIdx, s] of f.shapes.entries()) {
      if (s.type !== 'rectangle' && s.type !== 'polygon') continue; // Sadece kapalı şekiller
      
      // Sınırları bul
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      s.pts.forEach(p => {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      });

      const w = Math.round(Math.max(1, maxX - minX));
      const h = Math.round(Math.max(1, maxY - minY));
      
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      
      // Kırp ve çiz
      ctx.drawImage(img, minX, minY, w, h, 0, 0, w, h);
      
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9));
      if (blob) {
        const labelName = (s.label || 'unlabeled').replace(/[<>:"/\\|?*]/g, '_');
        const folder = zip.folder(labelName);
        const fileName = `${f.name.split('.')[0]}_crop_${sIdx}.jpg`;
        folder.file(fileName, blob);
        count++;
      }
    }
  }

  if (count === 0) {
    toast('Kırpılacak şekil bulunamadı.', 'warn');
    return;
  }

  const content = await zip.generateAsync({ type: "blob" });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(content);
  a.download = `LabelMe_Crops_${new Date().getTime()}.zip`;
  a.click();
  toast(`${count} adet kırpma ZIP olarak indirildi.`, 'success');
}


/**
 * Annotasyonları YOLO bbox formatında (.txt) indirir.
 * Yalnızca polygon, rectangle ve linestrip desteklenir.
 */
async function expYOLO() {
  cmenus();
  if (!S.files.length) { toast('Dışa aktarılacak dosya yok', 'warn'); return; }

  // Aktif dosyanın canlı şekillerini senkronla
  if (S.idx >= 0 && S.files[S.idx]) {
    S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes || []));
  }

  const supported = ['polygon', 'rectangle', 'linestrip'];
  const zip = new JSZip();
  let count = 0;

  // labelme-ytu çıktısını birebir yansıt: her görüntü için <ad>.txt,
  // sınıf id = legend sırası; bbox merkezi + en/boy normalize.
  for (let i = 0; i < S.files.length; i++) {
    const f = S.files[i];
    const shapes = (i === S.idx ? S.shapes : f.shapes) || [];
    if (!shapes.length) continue;
    const w = f._w || (i === S.idx ? S.iw : 0);
    const h = f._h || (i === S.idx ? S.ih : 0);
    if (!w || !h) continue;

    const lines = shapes
      .filter(sh => supported.includes(sh.type) && sh.pts && sh.pts.length >= 2)
      .map(sh => {
        const ci = S.allLbls.indexOf(sh.label);
        if (ci < 0) return null;
        const xs = sh.pts.map(p => p.x / w);
        const ys = sh.pts.map(p => p.y / h);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const bw = Math.max(...xs) - Math.min(...xs);
        const bh = Math.max(...ys) - Math.min(...ys);
        return `${ci} ${cx.toFixed(6)} ${cy.toFixed(6)} ${bw.toFixed(6)} ${bh.toFixed(6)}`;
      })
      .filter(Boolean);
    if (!lines.length) continue;

    zip.file(f.name.replace(/\.[^/.]+$/, '') + '.txt', lines.join('\n') + '\n');
    count++;
  }

  if (!count) { toast('YOLO formatında dışa aktarılacak etiketli şekil yok', 'warn'); return; }

  // labelme-ytu legend dosyası: sınıf adları id (satır) sırasına göre
  zip.file('labelme-ytu-classes.txt', S.allLbls.length ? S.allLbls.join('\n') + '\n' : '');

  const content = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(content);
  a.download = `YOLO_${(S.project.name || 'proje').replace(/[^a-zA-Z0-9]/g, '_')}.zip`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(`${count} dosya YOLO formatında indirildi (.txt + labelme-ytu-classes.txt)`, 'success');
}
