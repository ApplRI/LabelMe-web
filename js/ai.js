/* ================================================================
   YAPAY ZEKA MODÜLÜ — YOLO, Takip, Sınıflandırıcı, U-Net, CASA
   Tüm çıkarsama Python backend (labelme-ytu-web-py) üzerinden
   yapılır. Server URL: AI sekmesindeki "Sunucu" bölümünden ayarlanır.
================================================================ */

const AI = (() => {

  let yoloFile = null;
  let clsFile = null;
  let segFile = null;

  // Server modu için seçili model isimleri
  let yoloServerModel = null;
  let clsServerModel = null;
  let segServerModel = null;
  let morphServerModel = null;
  let clsArch = 'auto';            // CapsNet / alexnet / resnet18 … ('auto' = backend tahmin etsin)
  // Seçili sınıflandırıcının sınıf adları (indeks → ad). source: 'server' = sunucuda kayıtlı
  // (<model>.classes.txt), 'local' = dosyadan yüklendi ama henüz kaydedilmedi, 'none' = kayıt yok.
  let clsClasses = { model: null, list: null, source: 'none' };
  const _clsPending = {};          // model adı → kaydedilmemiş liste (model değiştirince kaybolmasın)
  // Sınıflandırma gönderim modu: 'single' = şekil başına istek (eski davranış),
  // 'batch' = görüntü başına TEK istek (/api/classify_batch; görüntü bir kez yüklenir,
  // kırpmalar GPU'da parti halinde işlenir). Tarayıcıda hatırlanır.
  let clsSendMode = (() => { try { return localStorage.getItem('labelme_cls_send_mode') || 'single'; } catch (_) { return 'single'; } })();
  let trackingData = {};
  let cellMetrics = {};   // gid → {VCL,VSL,VAP,ALH_mean,ALH_max,BCF,STR,LIN,grade}
  let videoFPS = 25;
  let pixelSize = 0.37;
  let _casaReady = false;

  const elA = id => document.getElementById(id);
  const setStatus = (id, msg) => { const e = elA(id); if (e) e.textContent = msg; };
  const setProgress = (id, pct) => { const e = elA(id); if (e) e.style.width = pct + '%'; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Uzman panelindeki ince ayar parametreleri (ayar uygulanınca da bunlara yazılır) ──
  const _numOrNull = (id) => { const el = elA(id); if (!el) return null; const v = parseFloat(el.value); return Number.isFinite(v) ? v : null; };
  function _detectOpts() {
    const iou = _numOrNull('yolo-iou'); const imgsz = _numOrNull('yolo-imgsz');
    return { iou: iou != null ? iou / 100 : null, imgsz: imgsz ? Math.round(imgsz) : null };
  }
  function _trackOpts() {
    const m = elA('track-method');
    const p = {};
    const nt = _numOrNull('track-new');    if (nt != null) p.new_track_thresh = nt;
    const mt = _numOrNull('track-match');  if (mt != null) p.match_thresh = mt;
    const tb = _numOrNull('track-buffer'); if (tb != null) p.track_buffer = Math.round(tb);
    return { tracker: (m && m.value) || 'bytetrack_sperm', trackerParams: Object.keys(p).length ? p : null, gradeParams: _gradeParams(), ..._detectOpts() };
  }
  function _segOpts() {
    const th = _numOrNull('seg-thresh'); const ma = _numOrNull('seg-minarea'); const sp = _numOrNull('seg-simplify');
    return { threshold: th != null ? th / 100 : null, minArea: ma, simplify: sp };
  }

  // Toplu işlem sırasında, işlenen kare o an görüntülenen kare ise sonucu anında
  // ekrana yansıt — kullanıcı "o ana kadar yapılanları" canlı görsün (#10).
  function _liveRenderIfActive(i) {
    if (i !== S.idx || !S.files[i]) return;
    S.shapes = JSON.parse(JSON.stringify(S.files[i].shapes || []));
    if (typeof rSL === 'function') rSL();
    if (typeof rCL === 'function') rCL();
    if (typeof render === 'function') render();
  }

  // Model adını kısalt
  const shortName = file => {
    if (!file) return 'Model seçilmedi';
    const n = file.name || 'model.pt';
    return n.length > 28 ? '...' + n.slice(-26) : n;
  };

  // Bbox'tan dikdörtgen şekil oluştur
  // Her GID için sabit, ayırt edici renk
  const GID_PAL = [
    '#0a84ff', '#30d158', '#ff453a', '#bf5af2', '#ff9f0a',
    '#ff6961', '#5ac8fa', '#34c759', '#ffd60a', '#ff2d55',
    '#00c7be', '#ff6b35', '#a2845e', '#64d2ff', '#6ac4dc',
    '#b4d455', '#e84393', '#ac8c00', '#5e5ce6', '#32ade6',
  ];
  const gidColors = {};
  const gidColor = gid => {
    if (gidColors[gid] == null) gidColors[gid] = GID_PAL[Object.keys(gidColors).length % GID_PAL.length];
    return gidColors[gid];
  };

  /**
   * S.files içindeki tüm şekilleri tarayıp gid'si olanları trackingData'ya işler.
   * JSON yükleme veya manuel GID atama sonrası yörüngeleri güncellemek için kullanılır.
   * Format: { gid: { frameIndex: {x, y, w?, h?} } }
   */
  function rebuildTrackingData() {
    // Aktif karenin güncel şekillerini dosya listesine yaz (henüz kare değiştirilmediyse)
    if (S?.idx >= 0 && S.files?.[S.idx]) {
      const cur = S.shapes || [];
      // Yükleme yarışı koruması: proje/JSON yüklenirken loadI() görüntüyü async
      // yükler, S.shapes henüz dolmamış (boş) olabilir. Bu sırada boş S.shapes'i
      // yeni restore edilmiş dolu dosya şekillerinin üzerine yazıp silme.
      if (cur.length || !(S.files[S.idx].shapes || []).length) {
        S.files[S.idx].shapes = JSON.parse(JSON.stringify(cur));
      }
    }

    trackingData = {};
    if (!S?.files?.length) return;
    // Yalnız AKTİF kapsamın (video) karelerinden yörünge kur — başka videoların
    // veya gevşek görüntülerin şekilleri karışmasın (çoklu video desteği).
    _displayScopeIndices().forEach(fi => {
      const file = S.files[fi];
      (file.shapes || []).forEach(sh => {
        if (sh?.gid == null || !sh?.pts?.length) return;
        const gid = String(sh.gid);
        if (!trackingData[gid]) trackingData[gid] = {};
        // Merkeze göre konum al (rectangle/polygon vb. için genelleştirilmiş)
        const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        trackingData[gid][fi] = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY };
      });
    });
    _displayBase = _scopeKey();   // trackingData artık bu kapsama ait
  }

  /** Takip/analiz sonrası trajektör panelini (switch'i) göster ve yörüngeleri otomatik aç.
      Kullanıcı istemezse panelden kapatabilir. */
  function _afterTrackingUpdate() {
    try {
      S.traj.mode = 'all';
      if (typeof showTrajPanel === 'function') showTrajPanel();
      if (typeof _syncTrajUI === 'function') _syncTrajUI();
    } catch (_) { }
  }

  const bboxToShape = (x1, y1, x2, y2, label, gid = null, meta = null) => ({
    id: uid(), type: 'rectangle',
    pts: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }],
    label,
    color: gid != null ? gidColor(gid) : lc(label),
    vis: true, fill: false,
    ...(gid != null ? { gid } : {}),
    ...(meta && typeof meta === 'object' ? meta : {})
  });

  // ── ÇOKLU VİDEO / KARIŞIK PROJE KAPSAM YARDIMCILARI ──────────────
  // Bir proje birden çok video + gevşek görüntü içerebilir. Her analiz,
  // takip ve yörünge gösterimi AKTİF dosyanın ait olduğu kapsamla sınırlanır.

  // Aktif dosyanın ait olduğu video base'i (gevşek görüntüyse null).
  function _activeVideoBase() {
    const f = S.files?.[S.idx];
    return (f && f._vidBase != null) ? f._vidBase : null;
  }
  // Bir videonun tüm kare indeksleri (global S.files indeksleri, sıralı).
  function _videoIndices(base) {
    const out = [];
    S.files.forEach((f, i) => { if (f._vidBase === base) out.push(i); });
    return out;
  }
  // Bir analizin işleyeceği dosya indeksleri (bağlama göre):
  //  • aktif video karesi → o videonun kareleri
  //  • gevşek görüntü     → tüm gevşek görüntüler (karışık projede)
  //  • hiç video yoksa     → tüm dosyalar (eski tek-dizi davranışı)
  function _scopeIndices() {
    const base = _activeVideoBase();
    if (base != null) return _videoIndices(base);
    const hasVideo = S.files.some(f => f._vidBase != null);
    const loose = [];
    S.files.forEach((f, i) => { if (f._vidBase == null) loose.push(i); });
    return (hasVideo && loose.length) ? loose : S.files.map((_, i) => i);
  }
  // Yörünge/CASA GÖSTERİM kapsamı: aktif video; karışık projede gevşek görüntü → boş.
  function _displayScopeIndices() {
    const base = _activeVideoBase();
    if (base != null) return _videoIndices(base);
    if (!S.files.some(f => f._vidBase != null)) return S.files.map((_, i) => i); // eski tek-dizi
    return [];
  }
  // Aktif kapsamın kimliği (trackingData/metrik önbelleği anahtarı).
  function _scopeKey() {
    const base = _activeVideoBase();
    if (base != null) return base;
    return S.files.some(f => f._vidBase != null) ? '__loose__' : '__all__';
  }

  let _displayBase;            // trackingData o an hangi kapsama ait
  const _metricsByVideo = {};  // kapsam anahtarı → metricsByGid (CASA tablosu için)

  // Aktif dosya değişince (özellikle başka videoya geçince) yörünge/CASA'yı
  // o kapsama göre yeniden kur. loadI() içinden çağrılır.
  function syncTrackingForActive() {
    const key = _scopeKey();
    if (key === _displayBase) return false;   // kapsam değişmedi → yeniden kurmaya gerek yok
    _displayBase = key;
    rebuildTrackingData();
    cellMetrics = _metricsByVideo[key] || {};
    if (typeof renderMetricsTable === 'function') renderMetricsTable(cellMetrics);
    return true;
  }

  // ── RAPORLAMA İÇİN: tüm videoların takip verisi (aktif state'i bozmadan) ──
  // Projedeki farklı video base'leri (görülme sırasına göre).
  function listVideoBases() {
    const seen = []; const set = new Set();
    S.files.forEach(f => { if (f._vidBase != null && !set.has(f._vidBase)) { set.add(f._vidBase); seen.push(f._vidBase); } });
    return seen;
  }
  // Belirli bir videonun trackingData'sı — kare indeksi VİDEO-YEREL (0..N-1),
  // böylece raporda kare numaraları o videoya göre anlamlı olur.
  function trackingDataForBase(base) {
    const idxs = _videoIndices(base);
    const td = {};
    idxs.forEach((gi, local) => {
      (S.files[gi].shapes || []).forEach(sh => {
        if (sh?.gid == null || !sh?.pts?.length) return;
        const gid = String(sh.gid);
        if (!td[gid]) td[gid] = {};
        const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        td[gid][local] = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY };
      });
    });
    return td;
  }
  // O videonun (varsa) sunucu CASA metrikleri (gid → metrik).
  function getMetricsForBase(base) { return _metricsByVideo[base] || {}; }

  // Bir video analiz edildi mi? (karelerinden herhangi birinde takip ID'li şekil var mı)
  function _videoAnalyzed(base) {
    return S.files.some(f => f._vidBase === base && (f.shapes || []).some(s => s.gid != null));
  }
  // O videonun ilk karesine atla (videolar arası hızlı geçiş).
  function gotoVideo(base) {
    const idx = S.files.findIndex(f => f._vidBase === base);
    if (idx >= 0 && typeof loadI === 'function') loadI(idx);
  }

  // ── MODEL YÜKLEYİCİLER ────────────────────────────

  async function loadYoloModel(file) {
    if (!file) return;
    if (!file.name.endsWith('.pt') && !file.name.endsWith('.pth')) {
      toast('Sadece .pt veya .pth modeli yüklenebilir.', 'error');
      return;
    }
    yoloFile = file;
    yoloServerModel = file.name;
    elA('yolo-mname').textContent = shortName(file);
    elA('yolo-mname').classList.add('loaded');
    const hint = elA('yolo-step-hint');
    if (hint) hint.style.display = '';
    setStatus('yolo-status', `Server modu — ${file.name}`);
    toast(`YOLO modeli seçildi: ${file.name}`, 'info');
    _fetchAndApplyLabels(file.name);
    _checkServerAndNotify('yolo-status');
    refreshButtons();
  }

  async function loadClsModel(file) {
    if (!file) return;
    if (!file.name.endsWith('.pt') && !file.name.endsWith('.pth')) {
      toast('Sadece .pt veya .pth modeli yüklenebilir.', 'error');
      return;
    }
    clsFile = file;
    clsServerModel = file.name;
    elA('cls-mname').textContent = shortName(file);
    elA('cls-mname').classList.add('loaded');
    const hint = elA('cls-step-hint');
    if (hint) hint.style.display = '';
    setStatus('cls-status', `Server modu — ${file.name}`);
    toast(`Sınıflandırıcı seçildi: ${file.name}`, 'info');
    _refreshClsClasses(file.name);
    _fetchAndApplyLabels(file.name).then(_renderClsClasses);
    _checkServerAndNotify('cls-status');
    refreshButtons();
  }

  async function loadSegModel(file) {
    if (!file) return;
    if (!file.name.endsWith('.pt') && !file.name.endsWith('.pth')) {
      toast('Sadece .pt veya .pth modeli yüklenebilir.', 'error');
      return;
    }
    segFile = file;
    segServerModel = file.name;
    elA('seg-mname').textContent = shortName(file);
    elA('seg-mname').classList.add('loaded');
    const hint = elA('seg-step-hint');
    if (hint) hint.style.display = '';
    setStatus('seg-status', `Server modu — ${file.name}`);
    toast(`Segmentasyon modeli seçildi: ${file.name}`, 'info');
    _fetchAndApplyLabels(file.name);
    _checkServerAndNotify('seg-status');
    refreshButtons();
  }

  // ── BUTON ETKİNLEŞTİRME ───────────────────────────
  function refreshButtons() {
    const canTrack = _supportsTracking(yoloServerModel);
    _setTrackingVisible(canTrack);
    // YOLO detect
    elA('btn-yolo-img').disabled = !yoloFile;
    elA('btn-yolo-all').disabled = !yoloFile;
    elA('btn-track').disabled = !yoloFile || !canTrack;
    // Classifier
    elA('btn-cls-sel').disabled = !clsFile;
    elA('btn-cls-all').disabled = !clsFile;
    if (elA('btn-cls-whole')) elA('btn-cls-whole').disabled = !clsFile;
    if (elA('btn-cls-whole-all')) elA('btn-cls-whole-all').disabled = !clsFile;
    // Segmentation
    elA('btn-seg-img').disabled = !segFile;
    elA('btn-seg-all').disabled = !segFile;
    // Morph — these buttons exist only if morphServerModel is set
    const morphReady = !!morphServerModel;
    const btnMorphImg = elA('btn-morph-img');
    const btnMorphAll = elA('btn-morph-all');
    if (btnMorphImg) btnMorphImg.disabled = !morphReady;
    if (btnMorphAll) btnMorphAll.disabled = !morphReady;
    // CASA
    elA('btn-casa').disabled = !_casaReady;
  }

  /** Görüntü / dosya gereksinimi kontrolü — false dönerse işlem iptal */
  function _requireImg(btnLabel) {
    if (!(S.idx >= 0 && S.img)) {
      toast(`"${btnLabel}" için önce sol panelden bir görüntü açın.`, 'warn');
      return false;
    }
    return true;
  }
  function _requireFiles(btnLabel) {
    if (S.files.length === 0) {
      toast(`"${btnLabel}" için önce sol panelden görüntü dosyaları açın.`, 'warn');
      return false;
    }
    return true;
  }

  /** Server bağlantı kontrolü */
  function _requireServer(statusId) {
    if (!ServerAI || !ServerAI.isConnected()) {
      toast('Python sunucusuna bağlı değil. AI sekmesinden "Bağlan" butonuna tıklayın.', 'error');
      if (statusId) setStatus(statusId, 'Server bağlı değil');
      return false;
    }
    return true;
  }

  /** Mevcut görüntüden ImageData al */
  function _getImgData() {
    if (!S.img) return null;
    try {
      const c = document.createElement('canvas');
      c.width = S.iw; c.height = S.ih;
      c.getContext('2d').drawImage(S.img, 0, 0);
      return c.getContext('2d').getImageData(0, 0, S.iw, S.ih);
    } catch { return null; }
  }

  // ── YOLO TEK GÖRÜNTÜ ─────────────────────────────
  async function runYoloImg() {
    if (!_requireImg('Mevcut Görüntüde Çalıştır')) return;
    if (!_requireServer('yolo-status')) return;

    setStatus('yolo-status', 'Çalıştırıyor…');
    setProgress('yolo-prog', 0);
    elA('btn-yolo-img').disabled = true;

    const confThreshold = (+elA('yolo-conf').value || 70) / 100;

    try {
      setProgress('yolo-prog', 20);
      setStatus('yolo-status', `Server'a gönderiliyor (${yoloServerModel})…`);
      const imgData = _getImgData();
      if (!imgData) {
        toast('Görüntü verisi alınamadı. Görüntünün tam yüklendiğinden emin olun.', 'error');
        setStatus('yolo-status', 'Görüntü verisi alınamadı');
        elA('btn-yolo-img').disabled = false;
        setProgress('yolo-prog', 0);
        return;
      }

      const dets = await ServerAI.runYoloInference(imgData, yoloServerModel, confThreshold, _detectOpts());
      const boxes = dets.map(d => ({ x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, label: d.label, conf: d.conf }));
      setProgress('yolo-prog', 80);

      if (S.shapes.length > 0) {
        const ok = confirm(`Mevcut ${S.shapes.length} şekil silinip YOLO sonuçları yüklensin mi?`);
        if (!ok) {
          elA('btn-yolo-img').disabled = false;
          setStatus('yolo-status', 'İptal edildi.');
          setProgress('yolo-prog', 0);
          return;
        }
        S.shapes = []; S.sel = [];
      }

      boxes.forEach(b => S.shapes.push(bboxToShape(b.x1, b.y1, b.x2, b.y2, b.label, null, { conf: b.conf, src: 'yolo' })));
      S.sel = [];
      setProgress('yolo-prog', 100);
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      setStatus('yolo-status', `${boxes.length} nesne tespit edildi`);
      toast(`${boxes.length} nesne tespit edildi`, 'success');
    } catch (e) {
      console.error('YOLO hatası:', e);
      const msg = e.name === 'AbortError' ? 'İstek zaman aşımına uğradı (sunucu yanıt vermedi).' : e.message;
      toast('YOLO hatası: ' + msg, 'error');
      setStatus('yolo-status', 'Hata: ' + msg);
    }

    elA('btn-yolo-img').disabled = false;
    setTimeout(() => setProgress('yolo-prog', 0), 1500);
  }

  // ── YOLO TÜM GÖRÜNTÜLER ───────────────────────────
  async function runYoloAll() {
    if (!_requireFiles('Tüm Görüntülerde Çalıştır')) return;
    if (!_requireServer('yolo-status')) return;

    elA('btn-yolo-all').disabled = true;
    setStatus('yolo-status', 'Tüm görüntülerde çalıştırıyor…');
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false; // reset before starting
    const confThreshold = (+elA('yolo-conf').value || 70) / 100;

    const scope = _scopeIndices();
    // Video dosyası eldeyse: kare kare yükleme yerine dosyayı gönder, tespit sunucuda
    try {
      if (await _detectVideoIfPossible(scope, confThreshold, 'Tespit')) { elA('btn-yolo-all').disabled = false; window._abortOp = false; return; }
    } catch (e) {
      elA('btn-yolo-all').disabled = false;
      if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
      if (window._abortOp) { setStatus('yolo-status', 'İptal edildi'); window._abortOp = false; return; }
      toast(`Video tespiti hatası: ${e.message}`, 'error'); setStatus('yolo-status', 'Hata: ' + e.message);
      window._abortOp = false; return;
    }
    for (let k = 0; k < scope.length; k++) {
      const i = scope[k];
      if (window._abortOp) { setStatus('yolo-status', 'İptal edildi'); break; }
      setProgress('yolo-prog', Math.round(k / scope.length * 100));
      window.setOpProgress(k, scope.length, 'Tespit');
      setStatus('yolo-status', `${k + 1}/${scope.length}: ${S.files[i].name}`);
      try {
        const imgData = await loadImageDataForFile(S.files[i]);
        if (imgData) {
          const dets = await ServerAI.runYoloInference(imgData, yoloServerModel, confThreshold, _detectOpts());
          S.files[i].shapes = dets.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'yolo' }));
          _liveRenderIfActive(i);
        }
      } catch (e) {
        if (window._abortOp) { setStatus('yolo-status', 'İptal edildi'); break; }
        console.error(`YOLO all hatası (${S.files[i].name}):`, e);
        toast(`Hata: ${S.files[i].name} — ${e.message}`, 'error');
      }
    }

    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setProgress('yolo-prog', 100);
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (!window._abortOp) {
      setStatus('yolo-status', `Tamamlandı: ${S.files.length} görüntü`);
      toast('Tüm görüntülerde tespit tamamlandı', 'success');
    } else {
      setStatus('yolo-status', 'İptal edildi');
    }
    elA('btn-yolo-all').disabled = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    window._abortOp = false;
    setTimeout(() => setProgress('yolo-prog', 0), 1500);
  }

  // ── Dosya için ImageData yükle ─────────────────────
  function loadImageDataForFile(fileObj) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        resolve(ctx.getImageData(0, 0, c.width, c.height));
      };
      img.onerror = () => resolve(null);
      img.src = fileObj.url;
    });
  }

  // ── MORFOLOJİ ANALİZİ ──────────────────────────────
  // NOT: Boya/Morfoloji modelleri YOLO classify görevidir.
  // runYoloInference (/api/detect) DEĞİL, runMorphInference (/api/classify) kullanır.
  async function runMorphImg() {
    if (!morphServerModel) { toast('Önce bir Morfoloji modeli seçin.', 'warn'); return; }
    if (!_requireImg('Morfoloji Analiz')) return;
    if (!_requireServer('morph-status')) return;

    setStatus('morph-status', 'Analiz ediliyor…');
    setProgress('morph-prog', 10);
    elA('btn-morph-img').disabled = true;
    const confThreshold = (+elA('morph-conf').value || 50) / 100;

    try {
      const imgData = _getImgData();
      if (!imgData) {
        toast('Görüntü verisi alınamadı.', 'error');
        setStatus('morph-status', 'Görüntü verisi alınamadı');
        elA('btn-morph-img').disabled = false;
        setProgress('morph-prog', 0);
        return;
      }

      setProgress('morph-prog', 30);
      setStatus('morph-status', `Server'a gönderiliyor (${morphServerModel})…`);

      // Morfoloji modelleri classify tipidir — /api/classify kullan
      const result = await ServerAI.runMorphInference(imgData, morphServerModel, confThreshold);
      setProgress('morph-prog', 80);

      // Sonuç: classify → { label, confidence } veya detect → [{x1,y1,x2,y2,label,conf}]
      let boxes = [];
      if (Array.isArray(result)) {
        boxes = result;
      } else if (result && result.label) {
        // Tek sınıflandırma sonucu — tüm görüntüyü kaplayan kutu olarak ekle
        boxes = [{ x1: 0, y1: 0, x2: S.iw, y2: S.ih, label: result.label, conf: result.confidence }];
      }

      if (boxes.length === 0) {
        toast('Hiç nesne bulunamadı. Güven eşiğini düşürmeyi deneyin.', 'warn');
        setStatus('morph-status', 'Sonuç yok.');
        setProgress('morph-prog', 0);
        elA('btn-morph-img').disabled = false;
        return;
      }

      if (S.shapes.length > 0) {
        const ok = confirm(`Mevcut ${S.shapes.length} şekil silinip analiz sonuçları yüklensin mi?`);
        if (!ok) {
          elA('btn-morph-img').disabled = false;
          setStatus('morph-status', 'İptal edildi.');
          setProgress('morph-prog', 0);
          return;
        }
        S.shapes = []; S.sel = [];
      }

      boxes.forEach(b => S.shapes.push(bboxToShape(b.x1, b.y1, b.x2, b.y2, b.label, null, { conf: b.conf, src: 'morph' })));
      S.sel = [];
      setProgress('morph-prog', 100);
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      setStatus('morph-status', `${boxes.length} sperm analiz edildi`);
      toast(`${boxes.length} sperm morfoloji analiz edildi`, 'success');
    } catch (e) {
      console.error('Morfoloji analiz hatası:', e);
      const msg = e.name === 'AbortError' ? 'İstek zaman aşımına uğradı (sunucu yanıt vermedi).' : e.message;
      toast('Analiz hatası: ' + msg, 'error');
      setStatus('morph-status', 'Hata: ' + msg);
    }

    elA('btn-morph-img').disabled = false;
    setTimeout(() => setProgress('morph-prog', 0), 1500);
  }

  async function runMorphAll() {
    if (!morphServerModel) { toast('Önce bir Morfoloji modeli seçin.', 'warn'); return; }
    if (!_requireFiles('Tüm Görüntülerde Morfoloji')) return;
    if (!_requireServer('morph-status')) return;

    elA('btn-morph-all').disabled = true;
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false; // reset before starting
    const confThreshold = (+elA('morph-conf').value || 50) / 100;

    const scope = _scopeIndices();
    for (let k = 0; k < scope.length; k++) {
      const i = scope[k];
      if (window._abortOp) { setStatus('morph-status', 'İptal edildi'); break; }
      setProgress('morph-prog', Math.round(k / scope.length * 100));
      window.setOpProgress(k, scope.length, 'Morfoloji');
      setStatus('morph-status', `${k + 1}/${scope.length}: ${S.files[i].name}`);
      try {
        const imgData = await loadImageDataForFile(S.files[i]);
        if (imgData) {
          const result = await ServerAI.runMorphInference(imgData, morphServerModel, confThreshold);
          let boxes = Array.isArray(result) ? result : (result && result.label ? [{ x1: 0, y1: 0, x2: imgData.width, y2: imgData.height, label: result.label, conf: result.confidence }] : []);
          S.files[i].shapes = boxes.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'morph' }));
          _liveRenderIfActive(i);
        }
      } catch (e) {
        if (window._abortOp) { setStatus('morph-status', 'İptal edildi'); break; }
        console.error(`Morfoloji all hatası (${S.files[i].name}):`, e);
        toast(`Hata: ${S.files[i].name} — ${e.message}`, 'error');
      }
    }

    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setProgress('morph-prog', 100);
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (!window._abortOp) {
      setStatus('morph-status', `${S.files.length} görüntü tamamlandı`);
      toast('Tüm görüntüler morfoloji analiz edildi', 'success');
    } else {
      setStatus('morph-status', 'İptal edildi');
    }
    elA('btn-morph-all').disabled = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    window._abortOp = false;
    setTimeout(() => setProgress('morph-prog', 0), 1500);
  }

  // ── YOLO TAKİP (video kareleri) ───────────────────
  async function runTrack() {
    if (!_requireFiles('Takip')) return;
    if (!_requireServer('track-status')) return;

    videoFPS = +elA('track-fps').value || 25;
    pixelSize = +elA('track-px').value || 0.37;

    elA('btn-track').disabled = true;
    setStatus('track-status', 'Takip başlatılıyor…');
    trackingData = {};
    S.focusGid = null;
    Object.keys(gidColors).forEach(k => delete gidColors[k]);
    _casaReady = false;
    elA('btn-casa').disabled = true;
    elA('casa-status').textContent = 'Takip işleniyor…';
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false; // reset before starting

    const confThreshold = (+elA('yolo-conf').value || 70) / 100;
    const procFps = +elA('track-fps').value || 10;   // kareler bu FPS'te çıkarıldı (dt = 1/procFps)
    let aborted = false;

    // Takip yalnız AKTİF videonun kareleri üzerinde çalışır (çoklu video desteği).
    // Her kare işlenir — kareler zaten istenen FPS'te çıkarıldığı için tekrar seyreltilmez.
    const keepIdx = _scopeIndices();
    if (_activeVideoBase() == null && S.files.some(f => f._vidBase != null)) {
      toast('Takip için bir video karesi seçin.', 'warn');
      setStatus('track-status', 'Takip için video seçin'); elA('btn-track').disabled = false;
      if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
      return;
    }

    // PARÇALI GÖNDERİM: kareler CHUNK'lık parçalar halinde kodlanıp gönderilir; sunucu
    // aynı session_id ile tracker durumunu korur ve sonucu son parçada döndürür.
    // (Tek dev JSON gövdesi 300+ karede tarayıcıda oluşturulamıyor / 512 MB sınırını aşıyordu.)
    const CHUNK = Math.max(1, +window.TRACK_CHUNK || 20);
    const sessionId = 'trk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const trackOpts = _trackOpts();
    let metricsByGid = {};
    let res = null;
    // Sunucu kare indeksi → istemci dosya indeksi. Parçalı yolda birebir (keepIdx[k]);
    // video dosyası yolunda sunucunun kare zamanına en yakın _vidTime'lı kare seçilir.
    let mapFrame = k => keepIdx[k];
    const vBase = _activeVideoBase();
    const vFile = (vBase != null && S.videoFiles) ? S.videoFiles[vBase] : null;
    const uploadChk = elA('track-upload-video');
    const useVideo = !!vFile && (uploadChk ? uploadChk.checked : true);
    try {
      if (useVideo) {
        // ── VİDEO DOSYASI YOLU: dosya bir kez yüklenir, kareler sunucuda çıkarılır ──
        const mb = (vFile.size / 1e6).toFixed(1);
        setStatus('track-status', `Video yükleniyor (${mb} MB)…`);
        window.setOpProgress(0, 100, `Video yükleniyor (${mb} MB)`);
        res = await ServerAI.runTrackVideo(vFile, yoloServerModel, {
          confidence: confThreshold, targetFps: procFps, calibration: pixelSize,
          ...trackOpts, maxFrames: keepIdx.length,
        }, (pct, phase) => {
          if (phase === 'upload') { window.setOpProgress(pct, 100, `Video yükleniyor (${mb} MB)`); setStatus('track-status', `Video yükleniyor… %${pct}`); }
          else { window.setOpProgress(0, 0, 'Sunucuda kare çıkarma + takip…'); setStatus('track-status', 'Sunucuda kareler çıkarılıyor ve takip çalışıyor…'); }
        });
        const times = keepIdx.map(i => ({ i, t: +(S.files[i]._vidTime || 0) })).sort((a, b) => a.t - b.t);
        const ft = res.frame_times || [];
        mapFrame = k => {
          const t = ft[k];
          if (t == null || !times.length) return keepIdx[k];
          let lo = 0, hi = times.length - 1;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid].t < t) lo = mid + 1; else hi = mid; }
          const c = times[lo], p = times[lo - 1];
          return (p && Math.abs(p.t - t) < Math.abs(c.t - t)) ? p.i : c.i;
        };
        if (res.src_fps && Math.abs(res.src_fps - procFps) > 0.01)
          console.info(`[track_video] kaynak ${res.src_fps} FPS → ${procFps} FPS örnekleme, ${res.frame_count} kare`);
      }
      const total = useVideo ? 0 : keepIdx.length;
      for (let start = 0; start < total; start += CHUNK) {
        if (window._abortOp) { setStatus('track-status', 'İptal edildi'); aborted = true; break; }
        const end = Math.min(total, start + CHUNK);
        const framesB64 = [];
        for (let k = start; k < end; k++) {
          if (window._abortOp) break;
          window.setOpProgress(k, total, 'Takip — kare hazırlanıyor');
          const imgData = await loadImageDataForFile(S.files[keepIdx[k]]);
          framesB64.push(imgData ? ServerAI.imageDataToBase64(imgData) : '');
        }
        if (window._abortOp) { setStatus('track-status', 'İptal edildi'); aborted = true; break; }
        const isFinal = end >= total;
        window.setOpProgress(end, total, isFinal ? 'Takip — son parça + metrikler' : 'Takip — sunucuda işleniyor');
        setStatus('track-status', `Takip: ${end}/${total} kare gönderildi…`);
        res = await ServerAI.runTrackSequence(framesB64, yoloServerModel, {
          confidence: confThreshold,
          srcFps: procFps,            // sunucuda tekrar seyreltme yok (srcFps == targetFps)
          targetFps: procFps,
          calibration: pixelSize,     // µm/piksel — metrikler de hesaplansın
          ...trackOpts,               // takip yöntemi + parametreleri + IoU/imgsz
          sessionId, chunkIndex: Math.floor(start / CHUNK), frameOffset: start, final: isFinal,
        });
      }
    } catch (e) {
      aborted = true;
      if (window._abortOp) {
        setStatus('track-status', 'İptal edildi');
      } else {
        const msg = e.name === 'AbortError' ? 'İstek zaman aşımına uğradı (sunucu yanıt vermedi).' : e.message;
        console.error('Track hatası:', e);
        toast(`Takip hatası: ${msg}`, 'error');
        setStatus('track-status', 'Hata: ' + msg);
      }
    }

    if (!aborted && res && res.cells) {
      try {
        // Takipten önce ilgili karelerin eski şekillerini temizle (tespit+takip
        // üst üste birikmesin → her kare yalnız takip kutularını içersin).
        keepIdx.forEach(i => { S.files[i].shapes = []; });

        // cells[].frames[].frame = gönderilen dizideki konum → orijinal dosya indeksine eşle
        for (const cell of (res.cells || [])) {
          const gid = cell.cell_id;
          if (!trackingData[gid]) trackingData[gid] = {};
          for (const fr of cell.frames) {
            const origIdx = mapFrame(fr.frame);
            if (origIdx == null) continue;
            trackingData[gid][origIdx] = { x: fr.x, y: fr.y, w: fr.w, h: fr.h };
            const sh = bboxToShape(fr.x - fr.w / 2, fr.y - fr.h / 2,
                                   fr.x + fr.w / 2, fr.y + fr.h / 2,
                                   fr.label, gid, { conf: fr.conf, src: 'track' });
            (S.files[origIdx].shapes = S.files[origIdx].shapes || []).push(sh);
          }
        }
        (res.metrics || []).forEach(m => { metricsByGid[m.cell_id] = m; });
      } catch (e) {
        aborted = true;
        if (window._abortOp) {
          setStatus('track-status', 'İptal edildi');
        } else {
          const msg = e.name === 'AbortError' ? 'İstek zaman aşımına uğradı (sunucu yanıt vermedi).' : e.message;
          console.error('Track hatası:', e);
          toast(`Takip hatası: ${msg}`, 'error');
        }
      }
    }

    // Sadece takip edilen karelerin şekillerini sıfırla (boş kareler temizlensin)
    keepIdx.forEach(i => { if (!S.files[i].shapes) S.files[i].shapes = []; });

    cellMetrics = metricsByGid;
    _metricsByVideo[_scopeKey()] = metricsByGid;   // bu videonun CASA metrikleri (videolar arası geçişte korunur)
    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setProgress('track-prog', 100);

    if (!aborted) {
      _casaReady = true;
      elA('btn-casa').disabled = false;
      elA('casa-status').textContent = `${keepIdx.length} kare takip edildi — rapor hazır`;
      if (typeof renderMetricsTable === 'function') renderMetricsTable(metricsByGid);
    }
    // Şekiller üzerinden trackingData'yı tekrar kur (JSON export/import uyumu için)
    rebuildTrackingData();
    _afterTrackingUpdate();
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    const objCount = Object.keys(trackingData).length;
    if (!aborted) {
      setStatus('track-status', `Takip tamamlandı: ${objCount} nesne`);
      if (objCount) toast(`Takip tamamlandı — ${objCount} nesne, ${keepIdx.length} kare`, 'success');
      else toast('Takip tamamlandı ama hiç iz bulunamadı. Güven eşiğini düşürün, görüntü boyutunu artırın (Nesne Tespiti bölümü) veya farklı bir tespit modeli deneyin.', 'warn');
    }
    elA('btn-track').disabled = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    window._abortOp = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    setTimeout(() => setProgress('track-prog', 0), 1500);
    if (typeof render === 'function') render();
  }

  // Sınıflandırma sonucunu şekle YAPISAL olarak uygula (morfoloji raporu için).
  // Backend {label, confidence, class_idx, arch} döndürür; class_idx sayısal indeks,
  // insan-okunur ad MorphReport.className() ile classes.txt sırasından çözülür.
  // sh.cls = {idx, name, conf} → raporlama modülü buradan toplulaştırır (etiket
  // metnini ayrıştırmaya gerek kalmaz). Görünen etiket de artık ad ile gösterilir.
  function _applyClsResult(sh, result) {
    const idx = (result.class_idx != null)
      ? +result.class_idx
      : (/^\d+$/.test(String(result.label)) ? +result.label : null);
    // Ad önceliği: (1) dosyadan yüklenip henüz kaydedilmemiş liste, (2) sunucunun modele özel
    // classes.txt'ten çözdüğü ad (class_name), (3) genel 18 sınıflık liste.
    const local = (clsClasses.source === 'local' && clsClasses.model === clsServerModel) ? clsClasses.list : null;
    const name = (local && idx != null && local[idx]) ? local[idx]
      : result.class_name ? String(result.class_name)
      : (window.MorphReport && idx != null)
        ? window.MorphReport.className(idx)
        : String(result.label);
    const conf = +result.confidence || 0;
    const pred = `${name} (${Math.round(conf * 100)}%)`;
    sh.cls = { idx, name, conf };
    sh.label = pred;
    sh.color = lc(pred);
    if (!S.allLbls.includes(pred)) S.allLbls.push(pred);
    return pred;
  }

  // ── SINIFLANDIRICI (seçili şekil) ─────────────────
  async function classifySel() {
    if (!S.sel.length) { toast('Önce bir şekil seçin', 'warn'); return; }
    if (!_requireImg('Seçili Şekli Sınıflandır')) return;
    if (!_requireServer('cls-status')) return;

    const sh = S.shapes.find(s => s.id === S.sel[0]);
    if (!sh) return;

    setStatus('cls-status', 'Sınıflandırılıyor…');
    elA('btn-cls-sel').disabled = true;

    const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
    const x1 = Math.max(0, Math.min(...xs));
    const y1 = Math.max(0, Math.min(...ys));
    const x2 = Math.min(S.iw, Math.max(...xs));
    const y2 = Math.min(S.ih, Math.max(...ys));

    try {
      const imgData = _getImgData();
      if (!imgData) {
        toast('Görüntü verisi alınamadı.', 'error');
        elA('btn-cls-sel').disabled = false;
        return;
      }
      const result = await ServerAI.runClassifier(imgData, clsServerModel, x1, y1, x2, y2, clsArch);
      const pred = _applyClsResult(sh, result);
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      if (typeof renderMorphInline === 'function') renderMorphInline();
      setStatus('cls-status', `Sonuç: ${pred}`);
      toast(`Sınıflandırıldı: ${pred}`, 'success');
    } catch (e) {
      console.error('Sınıflandırma hatası:', e);
      toast('Sınıflandırma hatası: ' + e.message, 'error');
      setStatus('cls-status', 'Hata: ' + e.message);
    }

    elA('btn-cls-sel').disabled = false;
  }

  // ── SINIFLANDIRICI (tüm şekiller) ─────────────────
  async function classifyAll() {
    if (!clsFile) { toast('Önce bir Sınıflandırıcı modeli seçin.', 'warn'); return; }
    if (!_requireServer('cls-status')) return;

    elA('btn-cls-all').disabled = true;
    let total = 0;
    let errors = 0;
    setStatus('cls-status', clsSendMode === 'batch'
      ? 'Tüm şekiller sınıflandırılıyor (toplu gönderim)…'
      : 'Tüm şekiller sınıflandırılıyor…');
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false;

    const scope = _scopeIndices();
    for (let k = 0; k < scope.length; k++) {
      const fi = scope[k];
      const f = S.files[fi];
      if (window._abortOp) { setStatus('cls-status', 'İptal edildi'); break; }
      window.setOpProgress(k, scope.length, 'Sınıflandırma');
      setStatus('cls-status', `${k + 1}/${scope.length}: ${f.name}`);
      const imgData = await loadImageDataForFile(f);

      // ── TOPLU GÖNDERİM: bu görüntünün tüm şekilleri tek istekte ──
      if (clsSendMode === 'batch' && imgData && (f.shapes || []).length) {
        const shapes = f.shapes;
        const crops = shapes.map((sh, si) => {
          const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
          return {
            id: si,
            x1: Math.max(0, Math.min(...xs)),
            y1: Math.max(0, Math.min(...ys)),
            x2: Math.min(imgData.width, Math.max(...xs)),
            y2: Math.min(imgData.height, Math.max(...ys)),
          };
        });
        try {
          const results = await ServerAI.runClassifierBatch(imgData, clsServerModel, crops, clsArch);
          for (const r of results) {
            if (!r) continue;
            const sh = shapes[+r.id];
            if (!sh) continue;
            if (r.error) { errors++; continue; }
            _applyClsResult(sh, r);
          }
        } catch (e) {
          if (window._abortOp) break;
          console.error('Cls batch hatası:', e);
          errors += shapes.length;
          toast(`Toplu sınıflandırma hatası (${f.name}): ${e.message}`, 'error');
        }
        total += shapes.length;
        continue;
      }

      for (const sh of (f.shapes || [])) {
        if (window._abortOp) break;
        const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
        const x1 = Math.max(0, Math.min(...xs));
        const y1 = Math.max(0, Math.min(...ys));
        const x2 = Math.min(imgData ? imgData.width : 640, Math.max(...xs));
        const y2 = Math.min(imgData ? imgData.height : 480, Math.max(...ys));

        if (imgData) {
          try {
            const result = await ServerAI.runClassifier(imgData, clsServerModel, x1, y1, x2, y2, clsArch);
            _applyClsResult(sh, result);
          } catch (e) {
            if (window._abortOp) break;
            console.error('Cls all hatası:', e);
            errors++;
            if (errors <= 3) toast(`Sınıflandırma hatası: ${e.message}`, 'error');
          }
        }
        total++;
      }
    }
    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (typeof renderMorphInline === 'function') renderMorphInline();
    const errMsg = errors > 0 ? ` (${errors} hata)` : '';
    if (!window._abortOp) {
      setStatus('cls-status', `${total} şekil sınıflandırıldı${errMsg}`);
      toast(`${total} şekil sınıflandırıldı${errMsg}`, errors > 0 ? 'warn' : 'success');
    } else {
      setStatus('cls-status', 'İptal edildi');
    }
    elA('btn-cls-all').disabled = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    window._abortOp = false;
  }

  // ── SEGMENTASYON (mevcut görüntü) ─────────────────
  async function segImg() {
    if (!_requireImg('Segmentasyon')) return;
    if (!_requireServer('seg-status')) return;

    setStatus('seg-status', 'Segmentasyon uygulanıyor…');
    setProgress('seg-prog', 0);
    elA('btn-seg-img').disabled = true;

    try {
      setProgress('seg-prog', 20);
      setStatus('seg-status', `Server'a gönderiliyor (${segServerModel})…`);
      const imgData = _getImgData();
      if (!imgData) {
        toast('Görüntü verisi alınamadı.', 'error');
        setStatus('seg-status', 'Görüntü verisi alınamadı');
        elA('btn-seg-img').disabled = false;
        setProgress('seg-prog', 0);
        return;
      }

      const segments = await ServerAI.runUnetInference(imgData, segServerModel, _segOpts());
      setProgress('seg-prog', 80);

      if (S.shapes.length && segments.length) {
        const ok = confirm(`${S.shapes.length} mevcut şekil silinip segmentasyon sonuçları yüklensin mi?`);
        if (!ok) {
          elA('btn-seg-img').disabled = false;
          setStatus('seg-status', 'İptal edildi.');
          setProgress('seg-prog', 0);
          return;
        }
        S.shapes = []; S.sel = [];
      }

      for (const pts of segments) {
        S.shapes.push({ id: uid(), type: 'polygon', pts, label: 'Segment', color: lc('Segment'), vis: true, fill: true });
      }

      setProgress('seg-prog', 100);
      setD(); pH(); rSL(); rCL(); rInsp(); render();
      setStatus('seg-status', `${segments.length} segment bulundu`);
      toast(`${segments.length} segment eklendi`, 'success');
    } catch (e) {
      console.error('Segmentasyon hatası:', e);
      toast('Segmentasyon hatası: ' + e.message, 'error');
      setStatus('seg-status', 'Hata: ' + e.message);
    }

    elA('btn-seg-img').disabled = false;
    setTimeout(() => setProgress('seg-prog', 0), 1500);
  }

  // ── SEGMENTASYON (tüm görüntüler) ─────────────────
  async function segAll() {
    if (!_requireFiles('Tüm Görüntülerde Segmentasyon')) return;
    if (!_requireServer('seg-status')) return;

    elA('btn-seg-all').disabled = true;
    setStatus('seg-status', 'Tüm görüntülerde segmentasyon…');
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();

    window._abortOp = false; // reset before starting
    for (let fi = 0; fi < S.files.length; fi++) {
      if (window._abortOp) { setStatus('seg-status', 'İptal edildi'); break; }
      setProgress('seg-prog', Math.round(fi / S.files.length * 100));
      window.setOpProgress(fi, S.files.length, 'Segmentasyon');
      setStatus('seg-status', `${fi + 1}/${S.files.length}: ${S.files[fi].name}`);
      try {
        const imgData = await loadImageDataForFile(S.files[fi]);
        if (imgData) {
          const segments = await ServerAI.runUnetInference(imgData, segServerModel, _segOpts());
          S.files[fi].shapes = segments.map(pts => ({
            id: uid(), type: 'polygon', pts, label: 'Segment', color: lc('Segment'), vis: true, fill: true
          }));
          _liveRenderIfActive(fi);
        }
      } catch (e) {
        if (window._abortOp) { setStatus('seg-status', 'İptal edildi'); break; }
        console.error(`Seg all hatası (${S.files[fi].name}):`, e);
        toast(`Segmentasyon hatası: ${S.files[fi].name} — ${e.message}`, 'error');
      }
    }

    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setProgress('seg-prog', 100);
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (!window._abortOp) {
      setStatus('seg-status', 'Tüm görüntüler segmentlendi');
      toast('Segmentasyon tamamlandı', 'success');
    } else {
      setStatus('seg-status', 'İptal edildi');
    }
    elA('btn-seg-all').disabled = false;
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    window._abortOp = false;
    setTimeout(() => setProgress('seg-prog', 0), 1500);
  }

  // ── CASA RAPORU (CSV) ─────────────────────────────
  async function exportCASA() {
    const dt = 1 / (+elA('track-fps')?.value || videoFPS || 25);
    const px = +elA('track-px')?.value || pixelSize || 0.37;

    const smooth = (pts, k = 5) => {
      if (pts.length <= 2) return pts.slice();
      return pts.map((_, i) => {
        const s = Math.max(0, i - k), e = Math.min(pts.length, i + k + 1);
        const sl = pts.slice(s, e);
        return { x: sl.reduce((a, b) => a + b.x, 0) / sl.length, y: sl.reduce((a, b) => a + b.y, 0) / sl.length };
      });
    };
    const VCL = pts => { let d = 0; for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return (d / ((pts.length - 1) * dt)) * px; };
    const VSL = pts => (Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y) / ((pts.length - 1) * dt)) * px;
    const VAP = pts => VCL(smooth(pts));
    const ALH = pts => { const sp = smooth(pts); return (pts.map((p, i) => Math.hypot(p.x - sp[i].x, p.y - sp[i].y)).reduce((a, b) => a + b, 0) / pts.length) * px; };
    const STR = (vsl, vap) => vap > 0 ? (vsl / vap) * 100 : 0;
    const LIN = (vsl, vcl) => vcl > 0 ? (vsl / vcl) * 100 : 0;
    const WOB = (vap, vcl) => vcl > 0 ? (vap / vcl) * 100 : 0;   // WHO 2010 zorunlu metrik
    const GRADE = (vcl, vsl, vap) => 'Grade ' + _calcGRADE(vcl, vsl, vap);

    // Projedeki TÜM videoları kapsa; her satır "Video" sütunuyla kaynağına bağlı.
    // (Hiç video yoksa aktif trackingData'ya düş — saf kare dizisi / eski davranış.)
    const sources = listVideoBases().map(b => ({ label: b, td: trackingDataForBase(b), sm: _metricsByVideo[b] || {} }));
    if (!sources.length && Object.keys(trackingData).length) {
      sources.push({ label: (S.project?.name || 'analiz'), td: trackingData, sm: cellMetrics });
    }

    const rows = [];
    for (const src of sources) {
      const vrows = [];
      for (const [gid, frames] of Object.entries(src.td)) {
        const sorted = Object.entries(frames).sort((a, b) => +a[0] - +b[0]);
        if (sorted.length < 2) continue;
        const pts = sorted.map(([, p]) => p);
        // Sunucu metrikleri varsa onları kullan; yoksa istemci hesabına düş.
        const sm = src.sm[gid] || src.sm[+gid];
        const vcl = sm ? +sm.VCL : VCL(pts);
        const vsl = sm ? +sm.VSL : VSL(pts);
        const vap = sm ? +sm.VAP : VAP(pts);
        const alh = sm ? +sm.ALH_mean : ALH(pts);
        vrows.push({
          "Video": src.label,
          "ID": +gid,
          "First_Frame": +sorted[0][0] + 1,
          "Last_Frame": +sorted[sorted.length - 1][0] + 1,
          "Visible_Frame_Count": sorted.length,
          "VCL": vcl, "VSL": vsl, "VAP": vap,
          "STR (%)": sm ? +sm.STR : STR(vsl, vap),
          "LIN (%)": sm ? +sm.LIN : LIN(vsl, vcl),
          "WOB (%)": (sm && sm.WOB != null) ? +sm.WOB : WOB(vap, vcl),
          "ALH": alh, "ALH_max": sm ? +sm.ALH_max : alh, "BCF": sm ? +sm.BCF : 0,
          "Grade": sm ? sm.grade : GRADE(vcl, vsl, vap)
        });
      }
      if (!vrows.length) continue;
      // Bu videoya ait ağırlıklı ortalama satırı
      const tot = vrows.reduce((a, r) => a + r.Visible_Frame_Count, 0);
      const wavg = key => (vrows.reduce((a, r) => a + parseFloat(r[key]) * r.Visible_Frame_Count, 0) / tot);
      vrows.push({
        "Video": src.label, "ID": "ORTALAMA", "First_Frame": "", "Last_Frame": "", "Visible_Frame_Count": tot,
        "VCL": wavg("VCL"), "VSL": wavg("VSL"), "VAP": wavg("VAP"),
        "STR (%)": wavg("STR (%)"), "LIN (%)": wavg("LIN (%)"), "WOB (%)": wavg("WOB (%)"),
        "ALH": wavg("ALH"), "ALH_max": wavg("ALH_max"), "BCF": wavg("BCF"), "Grade": ""
      });
      rows.push(...vrows);
    }

    if (!rows.length) { toast('Analiz verisi bulunamadı — önce takip çalıştırın', 'warn'); return; }

    const headers = Object.keys(rows[0]);
    const csvLines = [
      headers.join(';'),
      ...rows.map(r => headers.map(h => {
        let v = r[h] ?? '';
        // Sayıları (noktalı) virgüllü formata çevir ki Excel Türkçe sürümünde sayı olarak tanısın
        if (typeof v === 'number' && !Number.isInteger(v)) {
          v = v.toFixed(2).replace('.', ',');
        } else if (typeof v === 'string' && v.match(/^-?\d+\.\d+$/)) {
          v = v.replace('.', ',');
        }
        return typeof v === 'string' && v.includes(';') ? `"${v}"` : v;
      }).join(';'))
    ];
    const blob = new Blob(['\uFEFF' + csvLines.join('\n')], { type: 'text/csv;charset=utf-8' });
    
    try {
      if (window.showSaveFilePicker) {
        const handle = await window.showSaveFilePicker({
          suggestedName: 'casa_sperm_analizi.csv',
          types: [{ description: 'CSV Dosyası', accept: {'text/csv': ['.csv']} }]
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        toast('CASA raporu bilgisayarınıza kaydedildi (CSV)', 'success');
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'casa_sperm_analizi.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        toast('CASA raporu indirildi (CSV)', 'success');
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Dosya kaydetme hatası:', e);
        toast('Dosya kaydedilemedi', 'error');
      }
    }
    
    setStatus('casa-status', `${rows.length - 1} nesne analiz edildi`);
  }

  // ── MODEL SEÇİCİ KÖPRÜLER ─────────────────────────
  function selYoloModel() { elA('fi-yolo').click(); }
  function selClsModel() { elA('fi-cls').click(); }
  function selSegModel() { elA('fi-seg').click(); }

  // ── SINIFLANDIRICI MİMARİSİ (Torch) ───────────────
  /** Sınıflandırıcı mimarisini ayarla: auto / CapsNet / alexnet / resnet18 … */
  function setClsArch(arch) {
    clsArch = arch || 'auto';
    setStatus('cls-status', clsArch === 'auto'
      ? 'Mimari: otomatik tespit'
      : `Mimari: ${clsArch}`);
  }
  function getClsArch() { return clsArch; }

  // ── MODELE ÖZEL SINIF ADLARI (classes.txt) ────────
  // Sınıflandırıcı yalnız indeks üretir; indeks → ad eşlemesi eğitimdeki sınıf sırasına
  // bağlıdır ve modelden modele değişir. Her modelin kendi listesi sunucuda model dosyasının
  // yanında (<model>.classes.txt) saklanır; sunucu sınıflandırma yanıtına adı (class_name) ekler.
  function _parseClassesText(text) {
    let lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).map(l => l.trim());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    if (!lines.length) return { error: 'Dosya boş.' };
    // "0: Ad" / "0 Ad" / "0,Ad" biçimi (indeksler 0'dan sıralıysa) → yalnız ad alınır
    const m = lines.map(l => l.match(/^(\d+)\s*[:=,;\t ]\s*(.+)$/));
    if (m.every((x, i) => x && +x[1] === i)) lines = m.map(x => x[2].trim());
    const blank = lines.findIndex(l => !l);
    if (blank >= 0) return { error: `${blank + 1}. satır boş — satır sırası sınıf indeksidir, aradaki boş satır eşlemeyi kaydırır.` };
    const long = lines.findIndex(l => l.length > 80);
    if (long >= 0) return { error: `${long + 1}. satır çok uzun (en fazla 80 karakter).` };
    if (lines.length > 1000) return { error: `Çok fazla satır (${lines.length}); en fazla 1000 sınıf.` };
    return { list: lines };
  }

  /** Seçili sınıflandırıcının çıkardığı sınıf sayısı (model etiketleri alındıysa), yoksa null. */
  function _clsModelClassCount() {
    if (!clsServerModel || typeof ServerAI === 'undefined') return null;
    const n = Object.keys(ServerAI.getCachedLabels(clsServerModel) || {}).length;
    return n > 0 ? n : null;
  }

  function _classifiedShapeCount() {
    let n = 0;
    (S.files || []).forEach((f, i) => {
      const shapes = (i === S.idx && Array.isArray(S.shapes)) ? S.shapes : (f.shapes || []);
      shapes.forEach(sh => { if (sh && sh.cls && sh.cls.idx != null) n++; });
    });
    return n;
  }

  function _renderClsClasses() {
    const badge = elA('cls-classes-badge'), info = elA('cls-classes-info');
    if (!badge || !info) return;
    const det = elA('cls-classes-det'), ol = elA('cls-classes-list');
    const bLoad = elA('btn-cls-classes-load'), bSave = elA('btn-cls-classes-save');
    const bDel = elA('btn-cls-classes-del'), bApply = elA('btn-cls-classes-apply');
    const has = !!clsServerModel, list = clsClasses.list, src = clsClasses.source;
    if (bLoad) bLoad.disabled = !has;
    if (bSave) bSave.disabled = !(has && src === 'local');
    if (bDel) {
      bDel.style.display = (has && src !== 'none') ? '' : 'none';
      bDel.textContent = src === 'local' ? 'Vazgeç' : 'Sunucudan Kaldır';
    }
    if (bApply) bApply.style.display = (has && list) ? '' : 'none';
    badge.className = 'cls-classes-badge ' + (src === 'server' ? 'ok' : src === 'local' ? 'warn' : '');
    badge.textContent = !has ? '—' : src === 'server' ? 'Sunucuda kayıtlı' : src === 'local' ? 'Kaydedilmedi' : 'Genel liste';
    if (!has) info.textContent = 'Önce bir sınıflandırıcı modeli seçin.';
    else if (src === 'none') info.textContent = 'Bu model için kayıtlı sınıf dosyası yok; genel 18 sınıflık liste kullanılıyor. Modeli eğitirken kullandığınız classes.txt dosyasını yükleyin.';
    else {
      const nc = _clsModelClassCount();
      let t = `${list.length} sınıf · 0 = ${list[0]} … ${list.length - 1} = ${list[list.length - 1]}`;
      if (src === 'local') t += ' · yalnız bu oturumda geçerli; kalıcı olması için sunucuya kaydedin.';
      if (nc != null && nc !== list.length) t += ` ⚠ Model ${nc} sınıf üretiyor, listede ${list.length} ad var.`;
      info.textContent = t;
    }
    if (det && ol) {
      det.style.display = (has && list) ? '' : 'none';
      ol.innerHTML = '';
      (list || []).forEach(n => { const li = document.createElement('li'); li.textContent = n; ol.appendChild(li); });
    }
  }

  /** Model seçilince: bekleyen (kaydedilmemiş) liste varsa onu, yoksa sunucudaki kaydı getir. */
  async function _refreshClsClasses(modelName) {
    if (_clsPending[modelName]) {
      clsClasses = { model: modelName, list: _clsPending[modelName], source: 'local' };
      _renderClsClasses();
      return;
    }
    clsClasses = { model: modelName, list: null, source: 'none' };
    _renderClsClasses();
    if (typeof ServerAI === 'undefined' || !ServerAI.fetchModelClasses) return;
    try {
      const d = await ServerAI.fetchModelClasses(modelName);
      if (clsServerModel !== modelName || _clsPending[modelName]) return;   // bu arada model/liste değişti
      if (d && Array.isArray(d.classes) && d.classes.length) clsClasses = { model: modelName, list: d.classes, source: 'server' };
    } catch (_) { /* sunucu yok / eski sürüm → genel liste */ }
    _renderClsClasses();
  }

  async function loadClsClassesFile(file) {
    if (!file) return;
    if (!clsServerModel) { toast('Önce bir sınıflandırıcı modeli seçin.', 'warn'); return; }
    if (file.size > 200 * 1024) { toast('Dosya çok büyük — classes.txt her satırda bir sınıf adı içeren küçük bir metin dosyası olmalı.', 'error'); return; }
    let text;
    try { text = await file.text(); } catch (e) { toast('Dosya okunamadı: ' + e.message, 'error'); return; }
    const { list, error } = _parseClassesText(text);
    if (error) { toast('classes.txt: ' + error, 'error'); return; }
    _clsPending[clsServerModel] = list;
    clsClasses = { model: clsServerModel, list, source: 'local' };
    _renderClsClasses();
    const nc = _clsModelClassCount();
    const dup = list.length - new Set(list.map(x => x.toLowerCase())).size;
    if (nc != null && nc !== list.length) toast(`Dikkat: model ${nc} sınıf üretiyor, dosyada ${list.length} satır var.`, 'warn');
    else if (dup > 0) toast(`${list.length} sınıf yüklendi (${dup} ad yineleniyor — raporda birleşir).`, 'warn');
    else toast(`${list.length} sınıf yüklendi. Kalıcı olması için "Sunucuya Kaydet"e basın.`, 'success');
  }

  async function saveClsClasses() {
    const model = clsServerModel;
    if (!model || clsClasses.source !== 'local' || !clsClasses.list) return;
    const nc = _clsModelClassCount();
    if (nc != null && nc !== clsClasses.list.length &&
        !confirm(`Model ${nc} sınıf üretiyor ama listede ${clsClasses.list.length} ad var. Yine de kaydedilsin mi?`)) return;
    const b = elA('btn-cls-classes-save'); if (b) b.disabled = true;
    try {
      const d = await ServerAI.saveModelClasses(model, clsClasses.list);
      delete _clsPending[model];
      if (clsServerModel === model) clsClasses = { model, list: d.classes, source: 'server' };
      toast(`Sınıf adları sunucuya kaydedildi: ${model} (${d.count} sınıf)`, 'success');
    } catch (e) {
      toast('Sınıf adları kaydedilemedi: ' + e.message, 'error');
    }
    _renderClsClasses();
  }

  /** Kaydedilmemiş listeden vazgeç ya da sunucudaki kaydı kaldır. */
  async function removeClsClasses() {
    const model = clsServerModel;
    if (!model) return;
    if (clsClasses.source === 'local') {
      delete _clsPending[model];
      await _refreshClsClasses(model);
      return;
    }
    if (clsClasses.source !== 'server') return;
    if (!confirm(`"${model}" için sunucuda kayıtlı sınıf adları kaldırılsın mı? Model yeniden genel 18 sınıflık listeyle okunur.`)) return;
    try {
      await ServerAI.deleteModelClasses(model);
      toast('Sınıf adları sunucudan kaldırıldı.', 'success');
    } catch (e) {
      toast('Kaldırılamadı: ' + e.message, 'error');
    }
    await _refreshClsClasses(model);
  }

  /** Projedeki mevcut sınıflandırma sonuçlarının adlarını (indeksleri sabit) bu listeye göre yenile. */
  function applyClsClassesToShapes() {
    const list = clsClasses.list;
    if (!list) return;
    const n = _classifiedShapeCount();
    if (!n) { toast('Projede sınıflandırılmış şekil yok.', 'warn'); return; }
    if (!confirm(`Projedeki ${n} sınıflandırılmış şeklin adı bu listeye göre (indeks → ad) yeniden yazılacak.\n\nYalnız bu sonuçlar "${clsServerModel}" modeliyle üretildiyse onaylayın.`)) return;
    let changed = 0;
    const fix = (sh, count) => {
      if (!sh || !sh.cls || sh.cls.idx == null || !list[sh.cls.idx]) return;
      const name = list[sh.cls.idx];
      if (sh.cls.name === name) return;
      const pred = `${name} (${Math.round((+sh.cls.conf || 0) * 100)}%)`;
      sh.cls.name = name; sh.label = pred; sh.color = lc(pred);
      if (!S.allLbls.includes(pred)) S.allLbls.push(pred);
      if (count) changed++;
    };
    // Etkin dosyanın canlı kopyası S.shapes; S.files[S.idx].shapes onun (belki eski) kaydı — ikisi de düzeltilir.
    (S.files || []).forEach((f, i) => (f.shapes || []).forEach(sh => fix(sh, i !== S.idx)));
    (S.shapes || []).forEach(sh => fix(sh, true));
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (typeof renderMorphInline === 'function') renderMorphInline();
    toast(changed ? `${changed} şeklin sınıf adı güncellendi.` : 'Adlar zaten bu listeyle uyumlu.', changed ? 'success' : 'info');
  }

  /** Etkin sınıflandırıcının sınıf listesi (yoksa null) — rapor "olası sınıf" sayısı için. */
  function getClsClasses() { return (clsClasses.model === clsServerModel && clsClasses.list) ? clsClasses.list.slice() : null; }

  function setClsSendMode(mode) {
    clsSendMode = (mode === 'batch') ? 'batch' : 'single';
    try { localStorage.setItem('labelme_cls_send_mode', clsSendMode); } catch (_) { }
    const sel = document.getElementById('cls-send-mode');
    if (sel && sel.value !== clsSendMode) sel.value = clsSendMode;
    setStatus('cls-status', clsSendMode === 'batch'
      ? 'Gönderim: toplu (görüntü başına tek istek)'
      : 'Gönderim: tek tek (şekil başına istek)');
  }
  function getClsSendMode() { return clsSendMode; }

  // ── YARDIMCI: Model türü tespit ────────────────────────
  function _isMorphModel(name) {
    // Yalnızca Boya (morphology) modelleri tracking'i desteklemez; YOLO/Motility
    // detect modelleri takibi destekler.
    const n = (name || '').toLowerCase();
    return n.includes('boya') || n.includes('morpholog');
  }

  /** Detect modelleri tracking destekler; morph/classify modeller desteklemez */
  function _supportsTracking(modelName) {
    return !!modelName && !_isMorphModel(modelName);
  }

  /** Takip alt bölümünü göster/gizle */
  function _setTrackingVisible(visible) {
    const sec = elA('det-track-section');
    if (sec) sec.style.display = visible ? '' : 'none';
  }

  // ── SERVER MODEL SEÇİCİ (dropdown'dan) ─────────────
  // ── Model label'larını sunucudan çek ve S.allLbls'a ekle ──
  async function _fetchAndApplyLabels(modelName) {
    if (typeof ServerAI === 'undefined') return;
    try {
      const names = await ServerAI.fetchModelLabels(modelName);
      const labels = Object.values(names).filter(Boolean);
      if (!labels.length) return;

      // Standart COCO modeli koruması: Sperm projesine 80 genel nesne sınıfının eklenmesini engelle
      if (labels.includes('person') && labels.includes('bicycle') && labels.includes('car')) {
        return;
      }

      let added = [];
      labels.forEach(lbl => {
        if (!S.allLbls.includes(lbl)) { S.allLbls.push(lbl); added.push(lbl); }
      });
      if (added.length) {
        toast(`Label'lar yüklendi: ${added.join(', ')}`, 'info');
        if (typeof rCL === 'function') rCL();  // Sınıflar panelini yenile
      }
    } catch (_) { }
  }

  function loadYoloModelByName(modelName, opts = {}) {
    // Normal YOLO detect modeli → sadece YOLO slotuna
    yoloServerModel = modelName;
    yoloFile = { name: modelName };
    const el = elA('yolo-mname');
    if (el) { el.textContent = modelName; el.classList.add('loaded'); }
    const hint = elA('yolo-step-hint');
    if (hint) hint.style.display = '';
    setStatus('yolo-status', `Server modu — ${modelName}`);
    // Detay (dx) akışında model seçilince analiz hemen başlar; "görüntü açın" yönergesi yanıltıcı.
    if (!opts.silent)
      toast(`Model seçildi ✓  Görüntü açın ve "Mevcut Görüntüde Tespit Et" butonuna basın.`, 'success');
    _fetchAndApplyLabels(modelName);
    _checkServerAndNotify('yolo-status');
    refreshButtons();
  }

  function loadMorphModelByName(modelName, opts = {}) {
    morphServerModel = modelName;
    const inner = elA('morph-mname-inner');
    if (inner) inner.textContent = modelName;
    if (elA('btn-morph-img')) elA('btn-morph-img').disabled = false;
    if (elA('btn-morph-all')) elA('btn-morph-all').disabled = false;
    setStatus('morph-status', `Model hazır — ${modelName}`);
    if (!opts.silent) toast(`Morfoloji modeli seçildi ✓`, 'success');
    _fetchAndApplyLabels(modelName);
    _checkServerAndNotify('morph-status');
    refreshButtons();
  }

  function loadClsModelByName(modelName, opts = {}) {
    clsServerModel = modelName;
    clsFile = { name: modelName };
    const el = elA('cls-mname');
    if (el) { el.textContent = modelName; el.classList.add('loaded'); }
    const hint = elA('cls-step-hint');
    if (hint) hint.style.display = '';
    setStatus('cls-status', `Server modu — ${modelName}`);
    if (!opts.silent) toast(`Sınıflandırıcı seçildi ✓`, 'success');
    _refreshClsClasses(modelName);
    _fetchAndApplyLabels(modelName).then(_renderClsClasses);
    _checkServerAndNotify('cls-status');
    refreshButtons();
  }

  function loadSegModelByName(modelName, opts = {}) {
    segServerModel = modelName;
    segFile = { name: modelName };
    const el = elA('seg-mname');
    if (el) { el.textContent = modelName; el.classList.add('loaded'); }
    const hint = elA('seg-step-hint');
    if (hint) hint.style.display = '';
    setStatus('seg-status', `Server modu — ${modelName}`);
    if (!opts.silent) toast(`Segmentasyon modeli seçildi ✓  Görüntü açın ve "Mevcut Görüntüde" butonuna basın.`, 'success');
    _fetchAndApplyLabels(modelName);
    _checkServerAndNotify('seg-status');
    refreshButtons();
  }

  // ── YARDIMCI: Server bağlantı kontrolü + bildirim ──
  async function _checkServerAndNotify(statusId) {
    if (!ServerAI) return;
    setStatus(statusId, 'Server kontrol ediliyor…');
    const ok = await ServerAI.checkConnection();
    const url = ServerAI.getServerUrl();
    if (ok) {
      setStatus(statusId, `Server bağlı ✓ (${url})`);
    } else {
      setStatus(statusId, `Server bağlanamadı — ${url}`);
      toast(`Python sunucusuna bağlanılamadı (${url}). AI sekmesinden "Bağlan" butonuna tıklayın.`, 'error');
    }
  }

  // ── KAYIP KARELERİ DOLDUR (FILL GAP) ────────────────
  function fillTrackingGaps() {
    if (!trackingData || !Object.keys(trackingData).length) {
      toast('Önce takip (tracking) çalıştırılmalıdır.', 'warn');
      return;
    }

    let addedCount = 0;
    const gids = Object.keys(trackingData);

    gids.forEach(gid => {
      const frames = trackingData[gid];
      const sortedIdx = Object.keys(frames).map(Number).sort((a, b) => a - b);
      if (sortedIdx.length < 2) return;

      for (let i = 0; i < sortedIdx.length - 1; i++) {
        const startIdx = sortedIdx[i];
        const endIdx = sortedIdx[i + 1];
        const gap = endIdx - startIdx;

        if (gap > 1) {
          // Boşluk var, doldur
          const startPos = frames[startIdx];
          const endPos = frames[endIdx];

          for (let fIdx = startIdx + 1; fIdx < endIdx; fIdx++) {
            const ratio = (fIdx - startIdx) / gap;
            const interpPos = {
              x: startPos.x + (endPos.x - startPos.x) * ratio,
              y: startPos.y + (endPos.y - startPos.y) * ratio,
              w: startPos.w + (endPos.w - startPos.w) * ratio,
              h: startPos.h + (endPos.h - startPos.h) * ratio
            };

            // trackingData güncelle
            frames[fIdx] = interpPos;

            // S.files güncelle
            const x1 = interpPos.x - interpPos.w / 2;
            const y1 = interpPos.y - interpPos.h / 2;
            const x2 = interpPos.x + interpPos.w / 2;
            const y2 = interpPos.y + interpPos.h / 2;

            const newShape = bboxToShape(x1, y1, x2, y2, 'Sperm', gid);
            if (!S.files[fIdx].shapes) S.files[fIdx].shapes = [];
            S.files[fIdx].shapes.push(newShape);
            addedCount++;
          }
        }
      }
    });

    if (addedCount > 0) {
      S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
      setD(); pH(); rSL(); rCL(); render(); rFL();
      toast(`${addedCount} adet eksik kare (gap) dolduruldu.`, 'success');
    } else {
      toast('Doldurulacak boşluk bulunamadı.', 'info');
    }
  }

  // ── YÖRÜNGELERİ AÇ/KAPA (TOGGLE) ────────────────
  function _hasDrawableTrajectories(curFrame) {
    const curGids = new Set(
      (S.shapes || []).filter(s => s.gid != null).map(s => String(s.gid))
    );
    if (!curGids.size) return false;
    for (const gid of curGids) {
      const frames = trackingData[gid];
      if (!frames) continue;
      const count = Object.keys(frames).filter(fi => +fi <= curFrame).length;
      if (count >= 2) return true;
    }
    return false;
  }

  function toggleFullTrajectories() {
    if (S.traj.mode === 'all') {
      S.traj.mode = 'off';
      if (typeof toast === 'function') toast('Yörüngeler kapatıldı.', 'info');
    } else {
      rebuildTrackingData();
      if (!trackingData || !Object.keys(trackingData).length) {
        if (typeof toast === 'function')
          toast('Yörünge için önce "Hareket Analizi" çalıştırın.', 'warn');
        return;
      }
      if (S.idx < 0) {
        if (typeof toast === 'function') toast('Önce bir kare seçin.', 'warn');
        return;
      }
      if (!_hasDrawableTrajectories(S.idx)) {
        if (typeof toast === 'function') toast('Bu karede çizilecek yörünge yok (en az 2 kare gerekli).', 'warn');
        return;
      }
      S.traj.mode = 'all';
      if (typeof showTrajPanel === 'function') showTrajPanel();
      if (typeof toast === 'function') toast('Yörüngeler açıldı.', 'info');
    }
    if (typeof _syncTrajUI === 'function') _syncTrajUI();
    if (typeof _syncTrajDrawButton === 'function') _syncTrajDrawButton();
    if (typeof render === 'function') render();
  }

  // ── GÖRSEL RAPOR MODALI (Chart.js) ───────────────────
  let charts = {};

  function openReportModal() {
    if (!_casaReady || !Object.keys(trackingData).length) {
      toast('Önce takip çalıştırılmalıdır.', 'warn');
      return;
    }

    const modal = document.getElementById('report-modal');
    modal.classList.add('open');

    // ── Mod: Panel (dashboard) — paylaşılan .rpt-* tasarımı ──
    document.getElementById('report-title').textContent = 'CASA Analiz Raporu';
    document.getElementById('chart-pie-title').textContent = 'Hareketlilik Dağılımı (Grades)';
    document.getElementById('chart-bar-title').textContent = 'Ortalama Kinematik Değerler';
    document.getElementById('chart-scatter-title').textContent = 'Seçili Sperm Yörüngesi (X/Y)';

    // Tema-duyarlı grafik renkleri (CSS değişkenlerinden okunur)
    const _cvR = (nm, f) => { try { const v = getComputedStyle(document.body).getPropertyValue(nm).trim(); return v || f; } catch (_) { return f; } };
    const cText = _cvR('--lbl2', '#8e8e93');
    const cGrid = _cvR('--sep', 'rgba(120,178,192,0.12)');

    // Kohort: aktif karede görünen ID'ler; bulunamazsa tüm hücreler (masaüstü active_ids)
    const dt = 1 / videoFPS;
    const curIdx = S.idx;
    const activeIds = new Set();
    for (const [gid, frames] of Object.entries(trackingData)) {
      if (frames[curIdx] != null) activeIds.add(gid);
    }
    // Satır kurucu: useAll=false → yalnız aktif kareye kadar (masaüstü live görünüm);
    // useAll=true → tüm sekans (tam yörüngeler). Kohort da moda göre seçilir.
    function _buildCohortRows(useAll) {
      const cohort = useAll ? new Set(Object.keys(trackingData)) : activeIds;
      const grades = { A: 0, B: 0, C: 0, D: 0 };
      const sumMetric = { VCL: 0, VSL: 0, VAP: 0, ALH: 0 };
      const rows = [];          // {gid, vcl, vsl, vap, alh, grade}
      for (const gid of cohort) {
        const frames = trackingData[gid];
        const sorted = Object.entries(frames)
          .filter(([f]) => useAll || +f <= curIdx)
          .sort((a, b) => +a[0] - +b[0]);
        if (sorted.length < 2) continue;

        // Min. kare filtresi: kısa izler kohorta girmez (KPI/grafik/tablo)
        if (S.minTrackFrames > 0 && sorted.length < S.minTrackFrames) continue;
        const pts = sorted.map(([, p]) => p);
        const sm = cellMetrics[gid] || cellMetrics[+gid];   // sunucu metrikleri varsa
        const vcl = sm ? +sm.VCL : _calcVCL(pts, dt);
        const vsl = sm ? +sm.VSL : _calcVSL(pts, dt);
        const vap = sm ? +sm.VAP : _calcVAP(pts, dt);
        const alh = sm ? +(sm.ALH_mean ?? sm.ALH) : _calcALH(pts);
        const grade = sm ? (sm.grade || '').replace('Grade ', '') || _calcGRADE(vcl, vsl, vap)
                         : _calcGRADE(vcl, vsl, vap);
        const str = sm && sm.STR != null ? +sm.STR : (vap > 0 ? vsl / vap * 100 : 0);
        const lin = sm && sm.LIN != null ? +sm.LIN : (vcl > 0 ? vsl / vcl * 100 : 0);
        const wob = sm && sm.WOB != null ? +sm.WOB : (vcl > 0 ? vap / vcl * 100 : 0);
        const bcf = sm && sm.BCF != null ? +sm.BCF : null;
        const mad = sm && sm.MAD != null ? +sm.MAD : _calcMAD(pts);

        if (grades[grade] != null) grades[grade]++;
        sumMetric.VCL += vcl; sumMetric.VSL += vsl; sumMetric.VAP += vap; sumMetric.ALH += alh;
        rows.push({ gid, vcl, vsl, vap, alh, str, lin, wob, bcf, mad, grade, frames: sorted.length,
          lastFrame: +sorted[sorted.length - 1][0] });
      }
      return { grades, sumMetric, rows };
    }

    // Önce aktif-kare kohortu dene; boşsa (ör. ilk karelerde nesne başına <2 nokta)
    // tüm sekansa düş — böylece motility yapıldığında rapor DAİMA sonuç gösterir.
    let allMode = activeIds.size === 0;
    let built = _buildCohortRows(allMode);
    if (built.rows.length === 0 && !allMode) { allMode = true; built = _buildCohortRows(true); }
    const { grades, sumMetric, rows } = built;

    if (!rows.length) { toast(S.minTrackFrames > 0 ? `Min. kare filtresi (${S.minTrackFrames}) hiç sperm bırakmadı.` : 'Bu karede analiz edilecek ID\'li sperm bulunamadı.', 'warn'); }
    const n = rows.length;
    const mf = document.getElementById('rpt-min-frames'); if (mf) mf.value = S.minTrackFrames || 0;
    if (!n) { document.getElementById('report-kpis').innerHTML = ''; document.getElementById('report-metric-table').innerHTML = '<div class="ai-status">Filtreye uyan sperm yok</div>'; return; }

    // ── Üst özet + KPI bandı ──
    const fastest = rows.reduce((a, b) => (b.vcl > a.vcl ? b : a), rows[0]);
    const frameName = S.files[curIdx]?.name || `Kare ${curIdx + 1}`;
    const avgVCL = sumMetric.VCL / n, avgVSL = sumMetric.VSL / n;
    const avgVAP = sumMetric.VAP / n, avgALH = sumMetric.ALH / n;
    const motile = grades.A + grades.B + grades.C;         // WHO hareketli (A+B+C)
    const progressive = grades.A + grades.B;               // WHO ilerleyen (A+B)
    const pctMotile = (motile / n * 100).toFixed(1);
    const pctProg = (progressive / n * 100).toFixed(1);

    const totalFramesTracked = new Set(Object.values(trackingData).flatMap(fr => Object.keys(fr))).size;
    document.getElementById('report-sub').textContent =
      `${escH(frameName)} · ${n} izlenen sperm · ${totalFramesTracked} kare · ${allMode ? 'tüm kohort' : 'aktif karede görünen'}`
      + (S.minTrackFrames > 0 ? ` · min ${S.minTrackFrames} kare filtresi` : '');

    const kCards = [
      { lbl: 'İzlenen Sperm', val: n, sub: escH(frameName) },
      { cls: 'k-green', lbl: 'Hareketli (A+B+C)', val: `%${pctMotile}`, sub: `${motile} / ${n} sperm` },
      { cls: 'k-blue', lbl: 'İlerleyen (A+B)', val: `%${pctProg}`, sub: `${progressive} / ${n} sperm` },
      { lbl: 'Ort. VCL', val: avgVCL.toFixed(1), unit: 'µm/s', sub: `VSL ${avgVSL.toFixed(1)} · VAP ${avgVAP.toFixed(1)}` },
      { lbl: 'Ort. ALH', val: avgALH.toFixed(2), unit: 'µm', sub: 'salınım genliği' },
      { cls: 'k-purple', lbl: 'En Hızlı', val: `ID ${fastest.gid}`, valSmall: true, sub: `VCL ${fastest.vcl.toFixed(1)} µm/s` },
    ];
    document.getElementById('report-kpis').innerHTML = kCards.map(c => {
      const valStyle = c.valSmall ? ' style="font-size:16px;font-weight:660"' : '';
      const unit = c.unit ? `<small>${c.unit}</small>` : '';
      return `<div class="rpt-kpi ${c.cls || ''}">
        <div class="k-lbl">${escH(c.lbl)}</div>
        <div class="k-val"${valStyle}>${escH(String(c.val))}${unit}</div>
        <div class="k-sub">${c.sub}</div>
      </div>`;
    }).join('');

    // ── Grafik 1: Pasta (Grade dağılımı, sayı + yüzde) ──
    const gColors = { A: '#2ecc71', B: '#3498db', C: '#f1c40f', D: '#e74c3c' };
    const gKeys = ['A', 'B', 'C', 'D'].filter(k => grades[k] > 0);
    _renderChart('chart-pie', 'pie', {
      labels: gKeys.map(k => `Grade ${k} (${grades[k]} adet)`),
      datasets: [{
        data: gKeys.map(k => grades[k]),
        backgroundColor: gKeys.map(k => gColors[k])
      }]
    }, {
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { color: cText, boxWidth: 11, boxHeight: 11, padding: 8, font: { size: 10.5 } } },
        title: { display: true, text: `Toplam: ${n}`, color: cText }
      }
    }, [_piePctPlugin]);

    // ── Grafik 2: Bar (ortalama kinematik değerler, masaüstü mean()) ──
    _renderChart('chart-bar', 'bar', {
      labels: ['VCL', 'VSL', 'VAP', 'ALH'],
      datasets: [{
        label: 'Ortalama (µm/s veya µm)',
        data: [sumMetric.VCL / n, sumMetric.VSL / n, sumMetric.VAP / n, sumMetric.ALH / n],
        backgroundColor: ['#1abc9c', '#2980b9', '#8e44ad', '#d35400'],
        borderRadius: 6, borderSkipped: false, maxBarThickness: 64
      }]
    }, {
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { color: cText }, grid: { color: cGrid } },
        x: { ticks: { color: cText }, grid: { display: false } }
      }
    }, [_barValuePlugin]);

    // ── Grafik 3: Scatter (en hızlı spermin yörüngesi) ──
    const fastFrames = Object.entries(trackingData[fastest.gid])
      .filter(([f]) => allMode || +f <= curIdx)
      .sort((a, b) => +a[0] - +b[0])
      .map(([, p]) => ({ x: p.x, y: p.y }));
    document.getElementById('chart-scatter-title').textContent =
      `En Hızlı Spermin Yörüngesi — ID ${fastest.gid}`;
    _renderChart('chart-scatter', 'scatter', {
      datasets: [{
        label: `ID ${fastest.gid} Yörüngesi`,
        data: fastFrames,
        borderColor: '#bf5af2',
        showLine: true
      }]
    }, {
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: cText } } },
      scales: {
        x: { type: 'linear', position: 'bottom', ticks: { color: cText }, grid: { color: cGrid } },
        y: { reverse: true, ticks: { color: cText }, grid: { color: cGrid } } // Görüntü koordinatları
      }
    });

    // ── Hücre başına metrik tablosu (.rpt-* stili, grade pill'li, sıralanabilir) ──
    _rptRows = rows;
    _renderReportTable();
  }

  // Rapor tablosu sıralama durumu ve yeniden çizim
  let _rptRows = [];
  let _rptSort = { key: 'vcl', dir: -1 };
  const _RPT_COLS = [
    ['gid', 'Nesne', 0], ['vcl', 'VCL', 1], ['vsl', 'VSL', 1], ['vap', 'VAP', 1], ['alh', 'ALH', 2],
    ['str', 'STR %', 1], ['lin', 'LIN %', 1], ['wob', 'WOB %', 1], ['bcf', 'BCF Hz', 2], ['mad', 'MAD °', 1],
    ['frames', 'Kare', 0], ['grade', 'Sınıf', null],
  ];
  function _renderReportTable() {
    const gColors = { A: '#2ecc71', B: '#3498db', C: '#f1c40f', D: '#e74c3c' };
    const { key, dir } = _rptSort;
    const val = (r, k) => (k === 'gid' ? +r.gid : (k === 'grade' ? 'ABCD'.indexOf(r.grade) : (r[k] == null ? -Infinity : +r[k])));
    const sorted = _rptRows.slice().sort((a, b) => (val(a, key) - val(b, key)) * dir);
    const arrow = k => (k === key ? (dir < 0 ? ' ▼' : ' ▲') : '');
    const head = _RPT_COLS.map(([k, lbl, dec]) => `<th class="sortable${k === key ? ' sorted' : ''}${dec != null ? ' num' : ''}" onclick="AI.sortReport('${k}')" title="Sırala">${lbl}${arrow(k)}</th>`).join('');
    const body = sorted.map(r => {
      const gcol = gColors[r.grade] || '#7f8c8d';
      const cell = (k, dec) => (k === 'gid') ? `<td>ID ${escH(r.gid)}</td>`
        : (k === 'grade') ? `<td><span class="rpt-gpill" style="background:${gcol}">${escH(r.grade || '—')}</span></td>`
        : `<td class="num">${r[k] == null ? '—' : (+r[k]).toFixed(dec)}</td>`;
      return '<tr>' + _RPT_COLS.map(([k, , dec]) => cell(k, dec)).join('') + '</tr>';
    }).join('');
    const lbl = (_RPT_COLS.find(c => c[0] === key) || [])[1] || key;
    document.getElementById('report-metric-table').innerHTML =
      `<div class="rpt-tsec">
        <h3>Hücre Başına Kinematik (${escH(lbl)}'e göre ${dir < 0 ? 'azalan' : 'artan'}) — başlığa tıklayarak sıralayın</h3>
        <div class="rpt-tablewrap"><table class="rpt-tbl">
          <thead><tr>${head}</tr></thead>
          <tbody>${body}</tbody>
        </table></div>
      </div>`;
  }
  function sortReport(key) {
    if (_rptSort.key === key) _rptSort.dir = -_rptSort.dir; else _rptSort = { key, dir: (key === 'gid' || key === 'grade') ? 1 : -1 };
    _renderReportTable();
  }
  /** Min. kare filtresi (sonuç tablosu + rapor + video üstü metrikler); source: 'report'|'table' */
  function setMinTrackFrames(v, source) {
    S.minTrackFrames = Math.max(0, Math.round(+v || 0));
    try { localStorage.setItem('labelme_min_track_frames', String(S.minTrackFrames)); } catch (_) {}
    if (typeof renderMetricsTable === 'function') renderMetricsTable(cellMetrics);
    if (source === 'report') openReportModal();
    if (typeof render === 'function') render();
  }

  function _renderChart(id, type, data, options = {}, plugins = []) {
    if (charts[id]) charts[id].destroy();
    const ctx = document.getElementById(id).getContext('2d');
    charts[id] = new Chart(ctx, {
      type,
      data,
      options: {
        responsive: true,
        plugins: { legend: { labels: { color: '#8e8e93' } } },
        ...options
      },
      plugins
    });
  }

  // Pasta dilimlerine "%xx.x (N adet)" yazan inline eklenti (masaüstü autopct eşdeğeri)
  const _piePctPlugin = {
    id: 'piePct',
    afterDatasetsDraw(chart) {
      const ds = chart.data.datasets[0];
      if (!ds) return;
      const total = ds.data.reduce((a, b) => a + b, 0) || 1;
      const meta = chart.getDatasetMeta(0);
      const ctx = chart.ctx;
      meta.data.forEach((arc, i) => {
        const v = ds.data[i];
        if (!v) return;
        const pos = arc.tooltipPosition();
        const pct = (v / total * 100).toFixed(1);
        ctx.save();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillText(`${pct}%`, pos.x, pos.y - 7);
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText(`(${v} adet)`, pos.x, pos.y + 8);
        ctx.restore();
      });
    }
  };

  // Çubukların üstüne sayısal değer yazan inline eklenti (masaüstü ax.text eşdeğeri)
  const _barValuePlugin = {
    id: 'barValue',
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      chart.data.datasets.forEach((ds, di) => {
        const meta = chart.getDatasetMeta(di);
        if (meta.type && meta.type !== 'bar') return;
        meta.data.forEach((bar, i) => {
          const v = ds.data[i];
          if (v == null) return;
          ctx.save();
          ctx.fillStyle = '#e5e5e7';
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(Number(v).toFixed(2), bar.x, bar.y - 3);
          ctx.restore();
        });
      });
    }
  };

  function closeReportModal() {
    const modal = document.getElementById('report-modal');
    modal.classList.remove('open');
  }

  // Yardımcı CASA fonk
  const _calcVCL = (pts, dt) => { let d = 0; for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return (d / ((pts.length - 1) * dt)) * pixelSize; };
  const _calcVSL = (pts, dt) => (Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y) / ((pts.length - 1) * dt)) * pixelSize;
  const _calcVAP = (pts, dt) => _calcVCL(_smooth(pts), dt);
  const _calcALH = (pts) => { if (pts.length < 2) return 0; const sp = _smooth(pts); return (pts.reduce((a, p, i) => a + Math.hypot(p.x - sp[i].x, p.y - sp[i].y), 0) / pts.length) * pixelSize; };
  /** WHO sınıf eşikleri (uzman paneli girişleri; yoksa varsayılan 5 / 25 / 75). */
  function _gradeParams() {
    const n = (id, d) => { const el = elA(id); const v = el ? parseFloat(el.value) : NaN; return Number.isFinite(v) ? v : d; };
    return { vcl_min: n('track-grade-vcl', 5), vsl_a: n('track-grade-vsl', 25), str_min: n('track-grade-str', 75) };
  }
  const _calcGRADE = (vcl, vsl, vap) => { const p = _gradeParams(); if (vcl < p.vcl_min) return 'D'; const str = vap > 0 ? (vsl / vap) * 100 : 0; if (vsl > p.vsl_a && str > p.str_min) return 'A'; if (vsl <= p.vsl_a && str > p.str_min) return 'B'; return 'C'; };
  const _calcMAD = (pts) => { const ang = []; for (let i = 1; i < pts.length; i++) { const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y; if (dx || dy) ang.push(Math.atan2(dy, dx)); } if (ang.length < 2) return 0; let t = 0; for (let i = 1; i < ang.length; i++) { let d = ang[i] - ang[i - 1]; d = ((d + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; t += Math.abs(d); } return t / (ang.length - 1) * 180 / Math.PI; };
  const _calcSTR = (vsl, vap) => vap > 0 ? (vsl / vap) * 100 : 0;   // doğrusallık (yol)
  const _calcLIN = (vsl, vcl) => vcl > 0 ? (vsl / vcl) * 100 : 0;   // doğrusallık (toplam)
  const _calcWOB = (vap, vcl) => vcl > 0 ? (vap / vcl) * 100 : 0;   // salınım oranı
  const _smooth = (pts, k = 15) => {
    if (pts.length <= 2) return pts.slice();
    const sm = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const s = Math.max(0, i - k), e = Math.min(pts.length, i + k + 1);
      const sl = pts.slice(s, e);
      sm.push({ x: sl.reduce((a, b) => a + b.x, 0) / sl.length, y: sl.reduce((a, b) => a + b.y, 0) / sl.length });
    }
    sm.push(pts[pts.length - 1]);
    return sm;
  };

  // ── 13. DETAYLI TEK-NESNE CASA GRAFİĞİ ──────────
  function openSingleCASA(gid) {
    if (!trackingData || !trackingData[gid]) {
      toast('Bu nesne için takip verisi yok', 'warn'); return;
    }
    const frames = trackingData[gid];
    const sorted = Object.entries(frames).sort((a, b) => +a[0] - +b[0]);
    if (sorted.length < 2) { toast('Yetersiz veri', 'warn'); return; }
    const dt = 1 / videoFPS;
    const pts = sorted.map(([, p]) => p);
    const sm = cellMetrics[gid] || cellMetrics[+gid];   // sunucu metrikleri varsa onları kullan
    const vcl = sm ? +sm.VCL : _calcVCL(pts, dt);
    const vsl = sm ? +sm.VSL : _calcVSL(pts, dt);
    const vap = sm ? +sm.VAP : _calcVAP(pts, dt);
    const alh = sm ? +(sm.ALH_mean ?? sm.ALH) : _calcALH(pts);
    const lin = sm && sm.LIN != null ? +sm.LIN : _calcLIN(vsl, vcl);
    const str = sm && sm.STR != null ? +sm.STR : _calcSTR(vsl, vap);
    const wob = _calcWOB(vap, vcl);
    const sp = _smooth(pts);
    const modal = document.getElementById('report-modal');
    modal.style.display = 'flex'; modal.classList.remove('hidden');

    // ── Mod: Tek sperm — başlıklar + metrik tablosu (masaüstü ax_table) ──
    document.getElementById('report-title').textContent = `CASA Detay — ID ${gid}`;
    document.getElementById('report-summary').style.display = 'none';
    document.getElementById('chart-scatter-wrap').style.display = '';
    document.getElementById('chart-pie-title').textContent = 'Ham vs Düzeltilmiş Yörünge';
    document.getElementById('chart-bar-title').textContent = 'Kare Başı Hız (µm/s)';
    document.getElementById('chart-scatter-title').textContent = 'Çizgisellik Sapması — ALH (µm)';

    const tbl = document.getElementById('report-metric-table');
    tbl.style.display = 'block';
    const _rows = [
      ['VCL', `${vcl.toFixed(1)} µm/s`], ['VSL', `${vsl.toFixed(1)} µm/s`],
      ['VAP', `${vap.toFixed(1)} µm/s`], ['LIN', `${lin.toFixed(1)} %`],
      ['STR', `${str.toFixed(1)} %`], ['WOB', `${wob.toFixed(1)} %`],
      ['ALH', `${alh.toFixed(2)} µm`],
    ];
    tbl.innerHTML =
      `<h3 style="font-size:14px; margin-top:0">Kinematik Metrikler — ID ${gid}</h3>` +
      `<table style="width:100%; border-collapse:collapse; font-size:13px">` +
      `<tr style="font-weight:700; border-bottom:1px solid var(--bd)">` +
      `<td style="padding:6px 10px">Metrik</td><td style="padding:6px 10px">Değer</td></tr>` +
      _rows.map(([m, v]) =>
        `<tr style="border-bottom:1px solid var(--bd)">` +
        `<td style="padding:6px 10px; font-weight:600">${m}</td>` +
        `<td style="padding:6px 10px">${v}</td></tr>`).join('') +
      `</table>`;

    _renderChart('chart-pie', 'scatter', {
      datasets: [
        {
          label: `ID ${gid} — Ham Yol`, data: pts.map(p => ({ x: p.x, y: p.y })),
          borderColor: '#ff453a', showLine: true, pointRadius: 2
        },
        {
          label: `ID ${gid} — Düzeltilmiş`, data: sp.map(p => ({ x: p.x, y: p.y })),
          borderColor: '#30d158', showLine: true, pointRadius: 1, borderDash: [5, 3]
        }
      ]
    }, {
      scales: { y: { reverse: true } }, plugins: {
        title: { display: true, text: `Ham vs Smooth — ID ${gid}`, color: '#ccc' }
      }
    });
    const speeds = [];
    for (let i = 1; i < pts.length; i++) speeds.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) / dt * pixelSize);
    _renderChart('chart-bar', 'line', {
      labels: speeds.map((_, i) => i + 1),
      datasets: [{ label: 'Hız (µm/s)', data: speeds, borderColor: '#0a84ff', fill: true, backgroundColor: 'rgba(10,132,255,0.1)' }]
    }, { plugins: { title: { display: true, text: `VCL:${vcl.toFixed(1)} VSL:${vsl.toFixed(1)} VAP:${vap.toFixed(1)}`, color: '#ccc' } } });
    const devs = pts.map((p, i) => Math.hypot(p.x - sp[i].x, p.y - sp[i].y) * pixelSize);
    _renderChart('chart-scatter', 'bar', {
      labels: devs.map((_, i) => i + 1),
      datasets: [{ label: 'Sapma (µm)', data: devs, backgroundColor: '#bf5af2' }]
    }, { plugins: { title: { display: true, text: `ALH Ort: ${(devs.reduce((a, b) => a + b, 0) / devs.length).toFixed(2)} µm`, color: '#ccc' } } });
  }

  // ── project_data.tracking_results şeması ──
  // {calibration_factor, fps, cells:[{id, trajectory:[{frame,x,y,w,h}], metrics}]}
  function getTrackingResults() {
    const cells = [];
    for (const [gid, frames] of Object.entries(trackingData)) {
      const trajectory = Object.entries(frames)
        .sort((a, b) => +a[0] - +b[0])
        .map(([fi, p]) => ({ frame: +fi, x: p.x, y: p.y, w: p.w, h: p.h }));
      if (!trajectory.length) continue;
      cells.push({
        id: +gid,
        trajectory,
        metrics: cellMetrics[gid] || cellMetrics[+gid] || null,
      });
    }
    return {
      calibration_factor: pixelSize,
      fps: videoFPS,
      cells,
    };
  }

  // ── DOKTOR MODU: MODA DUYARLI ANALİZ ──────────────
  // Görüntü yüklenmişse Boya (morfoloji); video kareleri yüklenmişse
  // YOLO (tespit/takip) + Motility seçenekleri gösterilir. Çıktı türünü
  // doktor seçer. Model, ilgili açılır listeden seçilir.

  async function _autoEnsureServer() {
    if (typeof ServerAI === 'undefined') return false;
    if (ServerAI.isConnected && ServerAI.isConnected()) return true;
    try { await ServerAI.checkConnection(); } catch (_) {}
    return !!(ServerAI.isConnected && ServerAI.isConnected());
  }

  function _dxSel(id) { const el = document.getElementById(id); return (el && el.value) ? el.value : null; }

  // Sunucudaki modelleri çekip tür bazında açılır listeleri doldurur.
  async function _dxPopulateModels() {
    if (typeof ServerAI === 'undefined') return;
    let models = [];
    try { models = await ServerAI.fetchModelList(); } catch (_) {}
    if (!models || !models.length) return;
    const low = s => (s || '').toLowerCase();
    const fill = (id, filter) => {
      const el = document.getElementById(id); if (!el) return;
      const cur = el.value;
      const opts = models.filter(filter);
      el.innerHTML = opts.length
        ? opts.map(m => `<option value="${m}">${m.replace(/\.(pt|pth)$/i, '')}</option>`).join('')
        : '<option value="">(uygun model yok)</option>';
      if (cur && opts.includes(cur)) el.value = cur;
    };
    // YOLO = tespit + takip (hareket analizi). Motility modelleri de aynı işi
    // yapan detect modelleridir → ayrı tutulmaz, bu listeye dahildir. Yalnız
    // segmentasyon (unet) ve sınıflandırıcılar (caps/evl) + Boya morfoloji hariç.
    const isYolo = m => low(m).endsWith('.pt') &&
                        !low(m).includes('unet') &&
                        !low(m).includes('u_net') &&
                        !low(m).includes('caps') &&
                        !low(m).includes('evl') &&
                        !/boya|morpholog/.test(low(m));
    const isBoya = m => low(m).endsWith('.pt') && /boya|morpholog/.test(low(m));
    // Sınıflandırıcı: tüm torch checkpoint'leri (.pth → CapsNet/ResNet/
    // ClassificationModel.pth dahil) + ada göre caps/evl olan .pt'ler.
    const isCls  = m => {
      const l = low(m);
      if (l.endsWith('.pth')) return true;
      return l.endsWith('.pt') && /capsnet|caps|evl/.test(l);
    };
    fill('dx-vyolo', isYolo);   // video: tespit + takip (YOLO/Motility)
    fill('dx-boya',  isBoya);   // görüntü: Boya morfoloji
    fill('dx-icls',  isCls);    // CapsNet / Evl sınıflandırıcı

    // Basit mod: YOLO Tespiti açılır listesi (isim bağımsız — Models/'deki tüm yolo
    // detect modelleri). dx select'lerinden farklı olarak başa bir placeholder konur:
    // böylece doldurma sırasında istemeden ilk model yüklenmez; kullanıcı seçince
    // onchange → loadYoloModelByName tetiklenir. Zaten yüklü model (yoloServerModel)
    // korunur.
    // Uzman bölüm seçicileri: klasördeki TÜM modeller seçilebilir; ada göre uygun görünenler
    // "Önerilen", kalanlar "Diğer modeller" grubunda (filtre değil, sıralama).
    const fillGrouped = (id, filter, current) => {
      const el = document.getElementById(id); if (!el) return;
      const rec = models.filter(filter), other = models.filter(m => !filter(m));
      const opt = m => `<option value="${m}"${m === current ? ' selected' : ''}>${m.replace(/\.(pt|pth)$/i, '')}</option>`;
      el.innerHTML = `<option value=""${current ? '' : ' selected'}>— model seçin —</option>`
        + (rec.length ? `<optgroup label="Önerilen (${rec.length})">${rec.map(opt).join('')}</optgroup>` : '')
        + (other.length ? `<optgroup label="Diğer modeller (${other.length})">${other.map(opt).join('')}</optgroup>` : '');
      if (current && !models.includes(current)) el.insertAdjacentHTML('beforeend', `<option value="${current}" selected>${current} (bulunamadı)</option>`);
    };
    fillGrouped('yolo-model-sel', isYolo, yoloServerModel);
    fillGrouped('cls-model-sel', m => isCls(m) || isBoya(m), clsServerModel);
    fillGrouped('seg-model-sel', m => /unet|u_net/.test(low(m)), segServerModel);
  }

  // Analiz panelini dosya türüne göre güncelle (rFL / dosya yükleme sonrası çağrılır).
  async function dxRefreshPanel() {
    const lbl = document.getElementById('dx-mode-label');
    const imgB = document.getElementById('dx-image-mode');
    const vidB = document.getElementById('dx-video-mode');
    const upStep = document.getElementById('dx-step-upload');
    // Sonuç + Rapor adımları yalnız hareket (CASA) analizinde anlamlı → görüntü modunda gizle.
    const resStep = document.getElementById('dx-step-results');
    const repStep = document.getElementById('dx-step-report');
    if (!lbl) return;
    // Tamamlanan aşamayı gizle: dosya yüklendiyse "Yükle" adımını kaldır.
    if (upStep) upStep.style.display = S.files.length ? 'none' : '';
    if (!S.files.length) {
      lbl.textContent = 'Önce dosya yükleyin';
      if (imgB) imgB.style.display = 'none'; if (vidB) vidB.style.display = 'none';
      if (resStep) resStep.style.display = 'none';
      if (repStep) repStep.style.display = 'none';
      return;
    }
    // Resim/video OTOMATİK ALGILAMA KALDIRILDI: normal modda tüm analizler ve
    // tüm modeller her zaman çalıştırılabilir. Aşağıdaki etiket yalnız bilgilendirme;
    // hiçbir analiz bloğunu artık gizlemiyor.
    const base = _activeVideoBase();
    const vidBases = new Set(S.files.filter(f => f._vidBase != null).map(f => f._vidBase));
    const looseCount = S.files.filter(f => f._vidBase == null).length;
    const parts = [];
    if (vidBases.size) parts.push(`${vidBases.size} video`);
    if (looseCount)    parts.push(`${looseCount} görüntü`);
    lbl.textContent = (parts.join('  ·  ') || `${S.files.length} dosya`)
      + (base != null ? `  ·  aktif: ${base}` : '');
    // Tüm analiz blokları ve sonuç/rapor adımları DAİMA görünür.
    if (imgB) imgB.style.display = ''; if (vidB) vidB.style.display = '';
    if (resStep) resStep.style.display = (_casaReady && Object.keys(trackingData).length) ? '' : 'none';
    if (repStep) repStep.style.display = '';
    if (typeof Analysis !== 'undefined' && Analysis.refreshReportButtons) { try { Analysis.refreshReportButtons(); } catch (_) {} }

    // Videolar arası hızlı geçiş seçici (≥2 video olunca). Her seçenekte analiz durumu.
    const sw = document.getElementById('dx-video-switch');
    if (sw) {
      const vb = listVideoBases();
      if (vb.length >= 2) {
        const active = _activeVideoBase();
        sw.style.display = '';
        sw.innerHTML = `<label class="dx-field">Video seç (${vb.length})`
          + `<select class="dx-select" onchange="AI.gotoVideo(this.value)">`
          + (active == null ? `<option value="" selected disabled>— bir video seçin —</option>` : '')
          + vb.map(b => `<option value="${escH(b)}"${b === active ? ' selected' : ''}>${escH(b)}${_videoAnalyzed(b) ? ' ✓' : ' • analiz yok'}</option>`).join('')
          + `</select></label>`;
      } else {
        sw.style.display = 'none';
      }
    }
    // Rapor uyarısı: analiz edilmemiş videolar rapora girmez.
    const warnEl = document.getElementById('dx-report-warn');
    if (warnEl) {
      const vb = listVideoBases();
      const notDone = vb.filter(b => !_videoAnalyzed(b));
      if (vb.length && notDone.length) {
        warnEl.style.display = '';
        warnEl.innerHTML = `⚠ Analiz edilmemiş ${notDone.length} video rapora girmeyecek: `
          + `<b>${notDone.map(escH).join(', ')}</b>. Her birini seçip <b>Hareket Analizi</b> çalıştırın.`;
      } else {
        warnEl.style.display = 'none';
      }
    }
    await _dxPopulateModels();
  }

  async function _dxRun(label, selId, loader, runner) {
    if (!_requireFiles(label)) return;
    setStatus('dx-analyze-status', 'Sunucuya bağlanılıyor…');
    if (!(await _autoEnsureServer())) {
      setStatus('dx-analyze-status', 'Sunucuya bağlanılamadı');
      toast('Sunucuya bağlanılamadı.', 'error'); return;
    }
    const m = _dxSel(selId);
    if (!m) { setStatus('dx-analyze-status', 'Önce bir model seçin.'); toast('Önce bir model seçin.', 'warn'); return; }
    // silent: dx akışında model seçimi yönerge toast'u göstermesin (analiz hemen başlıyor).
    loader(m, { silent: true });
    setStatus('dx-analyze-status', `${label} çalışıyor…`);
    try { await runner(); setStatus('dx-analyze-status', `${label} tamamlandı ✓`); }
    catch (e) { setStatus('dx-analyze-status', 'Hata: ' + (e.message || e)); }
  }

  // selId parametresi HTML onclick'inden gelir (hangi dropdown'dan model alınacak).
  // YOLO ve Motility tek sınıf: ikisi de detect + ByteTrack ile hareket analizi yapar.
  const dxMorph    = selId => _dxRun('Morfoloji Analizi',    selId, loadMorphModelByName,    runMorphAll);
  const dxDetect   = selId => _dxRun('Hücre Tespiti',        selId, loadYoloModelByName,     runYoloAll);
  const dxCASA     = selId => _dxRun('Hareket Analizi',      selId, loadYoloModelByName,     runTrack);
  const dxClsAll   = selId => _dxRun('Sınıflandırma',        selId, loadClsModelByName,     classifyAll);

  // İçe aktarılan JSON'u işle: takip ID'li şekillerden yörünge + CASA üret.
  // (Masaüstü "Load Label Files" sonrası trajectory/CASA hazırlamasıyla aynı.)
  async function processImportedTracking() {
    videoFPS  = +elA('track-fps')?.value || 30;
    pixelSize = +elA('track-px')?.value || 0.37;
    rebuildTrackingData();
    if (!trackingData || !Object.keys(trackingData).length) return;

    // Yörünge switch'ini görünür yap ama kapalı başlat (kullanıcı açar)
    S.traj.mode = 'off';
    if (typeof showTrajPanel === 'function') showTrajPanel();
    if (typeof _syncTrajUI === 'function') _syncTrajUI();
    if (typeof _syncTrajDrawButton === 'function') _syncTrajDrawButton();

    // CASA metriklerini hesapla (sunucu erişilebilirse) ve tabloyu doldur
    const cells = Object.entries(trackingData).map(([gid, frames]) => ({
      cell_id: +gid,
      frames: Object.entries(frames).sort((a, b) => +a[0] - +b[0])
        .map(([fi, p]) => ({ frame: +fi, x: p.x, y: p.y })),
    }));
    try {
      if (await _autoEnsureServer()) {
        const metrics = await ServerAI.runMetrics(cells, pixelSize, videoFPS);
        cellMetrics = {};
        metrics.forEach(m => { cellMetrics[m.cell_id] = m; });
        if (typeof renderMetricsTable === 'function') renderMetricsTable(cellMetrics);
        _casaReady = true;
        const cb = elA('btn-casa'); if (cb) cb.disabled = false;
        const cs = document.getElementById('casa-status');
        if (cs) cs.textContent = `${Object.keys(trackingData).length} nesne içe aktarıldı — rapor hazır`;
      }
    } catch (_) { /* sunucu yoksa yalnız yörünge/overlay gösterilir */ }
    if (typeof render === 'function') render();
    if (typeof toast === 'function') toast(`${Object.keys(trackingData).length} takipli nesne işlendi`, 'success');
  }

  // ══════════════════════════════════════════════════════════════
  //  ANALİZ SEKMESİ BORU HATLARI (v10) — modeller sunucudaki analiz
  //  varsayılanlarından gelir (analysis.js → applyAnalysisSettings).
  //  scope: 'current' (mevcut görüntü) | 'all' (kapsamdaki tüm dosyalar)
  // ══════════════════════════════════════════════════════════════
  function _pipelineIndices(scope) {
    if (scope === 'current') {
      if (!(S.idx >= 0 && S.files[S.idx])) { toast('Önce sol panelden bir görüntü açın.', 'warn'); return []; }
      return [S.idx];
    }
    return _scopeIndices();
  }

  /** Ortak döngü: ilerleme + iptal + hata toplama. fn(i, imgData) → Promise */
  async function _pipelineLoop(label, scope, fn) {
    if (!_requireServer('dx-analyze-status')) return { done: 0, errors: 0 };
    const idxs = _pipelineIndices(scope);
    if (!idxs.length) return { done: 0, errors: 0 };
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false;
    let done = 0, errors = 0;
    for (let k = 0; k < idxs.length; k++) {
      const i = idxs[k];
      if (window._abortOp) break;
      window.setOpProgress(k, idxs.length, label);
      setStatus('dx-analyze-status', `${label}: ${k + 1}/${idxs.length} — ${S.files[i].name}`);
      try {
        const imgData = await loadImageDataForFile(S.files[i]);
        if (!imgData) { errors++; continue; }
        if (!S.files[i]._w) { S.files[i]._w = imgData.width; S.files[i]._h = imgData.height; }
        await fn(i, imgData);
        _liveRenderIfActive(i);
        done++;
      } catch (e) {
        if (window._abortOp) break;
        errors++;
        console.error(`${label} hatası (${S.files[i].name}):`, e);
        if (errors <= 3) toast(`${S.files[i].name}: ${e.message}`, 'error');
      }
    }
    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    if (typeof renderMorphInline === 'function') renderMorphInline();
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    const aborted = window._abortOp; window._abortOp = false;
    if (aborted) { setStatus('dx-analyze-status', 'İptal edildi'); toast('İşlem iptal edildi', 'warn'); }
    else {
      setStatus('dx-analyze-status', `${label} tamamlandı — ${done} görüntü${errors ? ` (${errors} hata)` : ''}`);
      toast(`${label}: ${done} görüntü tamamlandı${errors ? ` (${errors} hata)` : ''}`, errors ? 'warn' : 'success');
    }
    if (errors && !done) throw new Error(`${errors} görüntüde hata`);
    return { done, errors, aborted };
  }

  /** Şekillerin sınırlayıcı kutularını toplu sınıflandır ve sonuçları şekle uygula. */
  async function _classifyShapesBatch(imgData, shapes) {
    if (!shapes.length) return;
    const crops = shapes.map((sh, si) => {
      const xs = sh.pts.map(p => p.x), ys = sh.pts.map(p => p.y);
      return { id: si, x1: Math.max(0, Math.min(...xs)), y1: Math.max(0, Math.min(...ys)),
               x2: Math.min(imgData.width, Math.max(...xs)), y2: Math.min(imgData.height, Math.max(...ys)) };
    });
    if (clsSendMode === 'batch') {
      const results = await ServerAI.runClassifierBatch(imgData, clsServerModel, crops, clsArch);
      for (const r of results) { if (r && !r.error && shapes[+r.id]) _applyClsResult(shapes[+r.id], r); }
    } else {
      for (let si = 0; si < shapes.length; si++) {
        if (window._abortOp) break;
        const c = crops[si];
        const r = await ServerAI.runClassifier(imgData, clsServerModel, c.x1, c.y1, c.x2, c.y2, clsArch);
        _applyClsResult(shapes[si], r);
      }
    }
  }

  /** Tespit (YOLO) → kutular, ardından kutuların sınıflandırılması. */
  function pipelineDetectClassify(scope) {
    if (!yoloServerModel) throw new Error('Tespit modeli ayarlanmamış');
    if (!clsServerModel) throw new Error('Sınıflandırma modeli ayarlanmamış');
    const conf = (+elA('yolo-conf').value || 30) / 100;
    return _pipelineLoop('Tespit + Sınıflandırma', scope, async (i, imgData) => {
      const dets = await ServerAI.runYoloInference(imgData, yoloServerModel, conf, _detectOpts());
      const shapes = dets.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'yolo' }));
      await _classifyShapesBatch(imgData, shapes);
      S.files[i].shapes = shapes;
    });
  }

  /** Kapsam bir videonun kareleriyse ve video dosyası eldeyse: dosyayı yükleyip tespiti
   *  sunucuda kare kare çalıştırır, sonuçları zamana göre karelere eşler. true = yapıldı. */
  async function _detectVideoIfPossible(idxs, conf, label = 'Tespit') {
    if (!idxs.length) return false;
    const base = S.files[idxs[0]] && S.files[idxs[0]]._vidBase;
    if (base == null || !idxs.every(i => S.files[i]._vidBase === base)) return false;
    const vFile = S.videoFiles ? S.videoFiles[base] : null;
    const chk = elA('track-upload-video');
    if (!vFile || (chk && !chk.checked)) return false;
    const mb = (vFile.size / 1e6).toFixed(1);
    const fps = +elA('track-fps')?.value || 10;
    if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
    window._abortOp = false;
    setStatus('yolo-status', `Video yükleniyor (${mb} MB)…`);
    setStatus('dx-analyze-status', `${label}: video yükleniyor (${mb} MB)…`);
    window.setOpProgress(0, 100, `Video yükleniyor (${mb} MB)`);
    let res;
    try {
      res = await ServerAI.runDetectVideo(vFile, yoloServerModel, {
        confidence: conf, targetFps: fps, ..._detectOpts(), maxFrames: idxs.length,
      }, (pct, phase) => {
        if (phase === 'upload') { window.setOpProgress(pct, 100, `Video yükleniyor (${mb} MB)`); setStatus('dx-analyze-status', `${label}: video yükleniyor… %${pct}`); }
        else { window.setOpProgress(0, 0, 'Sunucuda kare çıkarma + tespit…'); setStatus('dx-analyze-status', `${label}: sunucuda kareler çıkarılıyor ve tespit çalışıyor…`); }
      });
    } finally {
      if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    }
    // Sunucu karesi → en yakın _vidTime'lı istemci karesi
    const times = idxs.map(i => ({ i, t: +(S.files[i]._vidTime || 0) })).sort((a, b) => a.t - b.t);
    const nearest = t => {
      let lo = 0, hi = times.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid].t < t) lo = mid + 1; else hi = mid; }
      const c = times[lo], p = times[lo - 1];
      return (p && Math.abs(p.t - t) < Math.abs(c.t - t)) ? p.i : c.i;
    };
    idxs.forEach(i => { S.files[i].shapes = []; });
    const ft = res.frame_times || [];
    (res.frames || []).forEach((dets, k) => {
      const i = ft[k] != null ? nearest(ft[k]) : idxs[k];
      if (i == null) return;
      S.files[i].shapes = dets.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'yolo' }));
    });
    S.shapes = JSON.parse(JSON.stringify(S.files[S.idx]?.shapes || []));
    setD(); pH(); rSL(); rCL(); rInsp(); render(); rFL();
    setStatus('yolo-status', `Tamamlandı: ${res.frame_count} kare, ${res.count} tespit (video dosyası)`);
    setStatus('dx-analyze-status', `${label} tamamlandı — ${res.frame_count} kare, ${res.count} tespit`);
    toast(`${label}: ${res.frame_count} karede ${res.count} tespit (video dosyasıyla)`, 'success');
    return true;
  }

  /** Yalnız tespit. */
  async function pipelineDetect(scope) {
    if (!yoloServerModel) throw new Error('Tespit modeli ayarlanmamış');
    const conf = (+elA('yolo-conf').value || 30) / 100;
    if (scope !== 'current' && await _detectVideoIfPossible(_pipelineIndices(scope), conf, 'Tespit')) return { done: 1, errors: 0 };
    return _pipelineLoop('Tespit', scope, async (i, imgData) => {
      const dets = await ServerAI.runYoloInference(imgData, yoloServerModel, conf, _detectOpts());
      S.files[i].shapes = dets.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'yolo' }));
    });
  }

  /** Yalnız sınıflandırma: bölge seçmeden TÜM görüntü tek örnek olarak sınıflandırılır;
   *  sonuç görüntüyü kaplayan tek bir kutu (sh.cls dolu → morfoloji raporuna girer). */
  function pipelineClassifyWhole(scope) {
    if (!clsServerModel) throw new Error('Sınıflandırma modeli ayarlanmamış');
    return _pipelineLoop('Sınıflandırma', scope, async (i, imgData) => {
      const r = await ServerAI.runClassifier(imgData, clsServerModel, 0, 0, imgData.width, imgData.height, clsArch);
      // Boya (YOLO-classify) modelleri classify yerine tespit listesi döndürebilir
      if (r && Array.isArray(r.detections)) {
        S.files[i].shapes = r.detections.map(d => bboxToShape(d.x1, d.y1, d.x2, d.y2, d.label, null, { conf: d.conf, src: 'morph' }));
        return;
      }
      const sh = bboxToShape(0, 0, imgData.width, imgData.height, 'Görüntü', null, { src: 'whole' });
      _applyClsResult(sh, r);
      S.files[i].shapes = [sh];
    });
  }

  /** Segmentasyon (U-Net) → poligonlar, ardından poligon kutularının sınıflandırılması. */
  function pipelineSegClassify(scope) {
    if (!segServerModel) throw new Error('Segmentasyon modeli ayarlanmamış');
    if (!clsServerModel) throw new Error('Sınıflandırma modeli ayarlanmamış');
    return _pipelineLoop('Segmentasyon + Sınıflandırma', scope, async (i, imgData) => {
      const segments = await ServerAI.runUnetInference(imgData, segServerModel, _segOpts());
      const shapes = segments.map(pts => ({ id: uid(), type: 'polygon', pts, label: 'Segment', color: lc('Segment'), vis: true, fill: true, src: 'seg' }));
      await _classifyShapesBatch(imgData, shapes);
      S.files[i].shapes = shapes;
    });
  }

  /** Yalnız segmentasyon. */
  function pipelineSeg(scope) {
    if (!segServerModel) throw new Error('Segmentasyon modeli ayarlanmamış');
    return _pipelineLoop('Segmentasyon', scope, async (i, imgData) => {
      const segments = await ServerAI.runUnetInference(imgData, segServerModel, _segOpts());
      S.files[i].shapes = segments.map(pts => ({ id: uid(), type: 'polygon', pts, label: 'Segment', color: lc('Segment'), vis: true, fill: true, src: 'seg' }));
    });
  }

  /** Sunucudaki analiz varsayılanlarını model slotlarına ve parametre alanlarına uygula (sessiz). */
  function applyAnalysisSettings(cfg) {
    if (!cfg) return;
    if (cfg.detect_model && cfg.detect_model !== yoloServerModel) loadYoloModelByName(cfg.detect_model, { silent: true });
    if (cfg.cls_model && cfg.cls_model !== clsServerModel) loadClsModelByName(cfg.cls_model, { silent: true });
    if (cfg.seg_model && cfg.seg_model !== segServerModel) loadSegModelByName(cfg.seg_model, { silent: true });
    const conf = elA('yolo-conf');
    if (conf && cfg.detect_conf) { conf.value = Math.round(cfg.detect_conf * 100); const v = elA('yolo-conf-val'); if (v) v.textContent = conf.value + '%'; }
    if (elA('track-fps') && cfg.track_fps) elA('track-fps').value = cfg.track_fps;
    if (elA('track-px') && cfg.px_um) elA('track-px').value = cfg.px_um;
    if (cfg.cls_arch) { clsArch = cfg.cls_arch; const a = elA('cls-arch'); if (a) a.value = cfg.cls_arch; }
    if (typeof cfg.cls_batch === 'boolean') {
      clsSendMode = cfg.cls_batch ? 'batch' : 'single';
      const sel = elA('cls-send-mode'); if (sel) sel.value = clsSendMode;
    }
    // Tespit ince ayarı
    const iou = elA('yolo-iou');
    if (iou) { iou.value = Math.round((cfg.detect_iou != null ? cfg.detect_iou : 0.7) * 100); const v = elA('yolo-iou-val'); if (v) v.textContent = (iou.value / 100).toFixed(2); }
    if (elA('yolo-imgsz')) elA('yolo-imgsz').value = String(cfg.detect_imgsz || 0);
    // Takip yöntemi + parametreleri ('none' → uzman panelinde varsayılan yöntem kalır)
    const tm = elA('track-method');
    if (tm && cfg.track_method && cfg.track_method !== 'none') tm.value = cfg.track_method;
    const setNum = (id, v) => { const el = elA(id); if (el) el.value = (v == null ? '' : v); };
    setNum('track-new', cfg.track_new_thresh); setNum('track-match', cfg.track_match_thresh); setNum('track-buffer', cfg.track_buffer);
    // Segmentasyon ince ayarı
    const st = elA('seg-thresh');
    if (st) { st.value = Math.round((cfg.seg_threshold != null ? cfg.seg_threshold : 0.5) * 100); const v = elA('seg-thresh-val'); if (v) v.textContent = (st.value / 100).toFixed(2); }
    setNum('seg-minarea', cfg.seg_min_area != null ? cfg.seg_min_area : 50);
    setNum('seg-simplify', cfg.seg_simplify != null ? cfg.seg_simplify : 0.005);
    setNum('track-grade-vcl', cfg.grade_vcl_min != null ? cfg.grade_vcl_min : 5);
    setNum('track-grade-vsl', cfg.grade_vsl_a != null ? cfg.grade_vsl_a : 25);
    setNum('track-grade-str', cfg.grade_str_min != null ? cfg.grade_str_min : 75);
    refreshButtons();
  }

  /** Uzman panelindeki o anki tüm seçim/parametreleri döndür (Analiz Varsayılanları → "Mevcut seçimleri al"). */
  function getCurrentParams() {
    const d = _detectOpts(), t = _trackOpts(), sg = _segOpts();
    return {
      detect_model: yoloServerModel, cls_model: clsServerModel || morphServerModel, seg_model: segServerModel,
      detect_conf: (+elA('yolo-conf')?.value || 30) / 100, detect_iou: d.iou, detect_imgsz: d.imgsz || 0,
      track_method: t.tracker, track_new_thresh: t.trackerParams?.new_track_thresh ?? null,
      track_match_thresh: t.trackerParams?.match_thresh ?? null, track_buffer: t.trackerParams?.track_buffer ?? null,
      track_fps: +elA('track-fps')?.value || 10, px_um: +elA('track-px')?.value || 0.37,
      cls_arch: clsArch, cls_batch: clsSendMode === 'batch',
      seg_threshold: sg.threshold ?? 0.5, seg_min_area: sg.minArea ?? 50, seg_simplify: sg.simplify ?? 0.005,
      grade_vcl_min: _gradeParams().vcl_min, grade_vsl_a: _gradeParams().vsl_a, grade_str_min: _gradeParams().str_min,
    };
  }

  /** Hareket sonuçları tablosundan: ize git — bulunduğu en yakın kareyi aç, kutusunu seç ve vurgula. */
  function focusCell(gid) {
    const frames = trackingData && trackingData[gid];
    if (!frames) { toast('#' + gid + ' için yörünge verisi yok', 'warn'); return; }
    const idxs = Object.keys(frames).map(Number).sort((a, b) => a - b);
    if (!idxs.length) return;
    // Mevcut karede varsa orada kal; yoksa mevcut kareye en yakın kareye git
    const target = idxs.includes(S.idx) ? S.idx : idxs.reduce((best, i) => Math.abs(i - S.idx) < Math.abs(best - S.idx) ? i : best, idxs[0]);
    S.focusGid = gid;
    if (target !== S.idx && typeof loadI === 'function') loadI(target);
    const pick = () => {
      const sh = (S.shapes || []).find(x => x.gid != null && String(x.gid) === String(gid));
      if (sh) { S.sel = [sh.id]; if (typeof rSL === 'function') rSL(); if (typeof rInsp === 'function') rInsp(); }
      if (typeof render === 'function') render();
      document.querySelectorAll('#metrics-table tr.active').forEach(r => r.classList.remove('active'));
      const row = document.querySelector('#metrics-table tr[data-gid="' + gid + '"]');
      if (row) { row.classList.add('active'); row.scrollIntoView({ block: 'nearest' }); }
    };
    // loadI görüntüyü asenkron yükler → şekiller geldikten sonra seç
    setTimeout(pick, target !== S.idx ? 250 : 0);
    setStatus('dx-analyze-status', 'Sperm #' + gid + ' · ' + idxs.length + ' karede takip edildi (kare ' + (idxs[0] + 1) + '–' + (idxs[idxs.length - 1] + 1) + ')');
  }

  const getModels = () => ({ detect: yoloServerModel, cls: clsServerModel, seg: segServerModel, morph: morphServerModel });
  const isCasaReady = () => !!(_casaReady && Object.keys(trackingData).length);

  // Dış erişim (public API)
  return {
    pipelineDetectClassify, pipelineDetect, pipelineClassifyWhole, pipelineSegClassify, pipelineSeg,
    applyAnalysisSettings, getModels, isCasaReady, getCurrentParams, focusCell, sortReport, setMinTrackFrames,
    dxRefreshPanel, dxMorph, dxDetect, dxCASA, dxClsAll, processImportedTracking,
    populateModelSelectors: _dxPopulateModels,
    loadYoloModel, loadClsModel, loadSegModel,
    loadYoloModelByName, loadClsModelByName, loadSegModelByName,
    loadMorphModelByName,
    selYoloModel, selClsModel, selSegModel,
    setClsArch, getClsArch,
    loadClsClassesFile, saveClsClasses, removeClsClasses, applyClsClassesToShapes, getClsClasses,
    refreshButtons,
    runYoloImg, runYoloAll, runTrack,
    runMorphImg, runMorphAll,
    classifySel, classifyAll, setClsSendMode, getClsSendMode,
    segImg, segAll,
    exportCASA,
    fillTrackingGaps,
    toggleFullTrajectories,
    openReportModal,
    closeReportModal,
    openSingleCASA,

    rebuildTrackingData,
    syncTrackingForActive,
    activeVideoBase: _activeVideoBase,
    videoIndices: _videoIndices,
    listVideoBases,
    trackingDataForBase,
    getMetricsForBase,
    gotoVideo,

    getTrackingData: () => trackingData,
    getCellMetrics: () => cellMetrics,
    getGidColor: gidColor,
    getCellMetrics: () => cellMetrics,
    getTrackingResults,
    getGradeColor: gradeColor,
    getGidGrade: gid => (cellMetrics[gid] || cellMetrics[+gid] || {}).grade || null,
  };
})();

// AI modülünü global yap — kod tabanı her yerde window.AI bekliyor ama
// 'const AI' window'a bağlanmadığı için tanımsız kalıyordu (panel/yörünge
// kontrolleri çalışmıyordu). Burada açıkça atanır.
window.AI = AI;

// ── WHO motilite sınıfı → renk (yörünge renk kodlaması) ──
function gradeColor(grade) {
  switch ((grade || '').replace('Grade ', '').trim().toUpperCase()) {
    case 'A': return '#30d158'; // yeşil  — hızlı ilerleyen
    case 'B': return '#ffd60a'; // sarı   — yavaş ilerleyen
    case 'C': return '#ff9f0a'; // turuncu— yerinde hareketli
    case 'D': return '#ff453a'; // kırmızı— hareketsiz
    default:  return null;
  }
}

// ── Sağ panelde per-hücre metrik tablosu ──
let _mtSort = { key: 'gid', dir: 1 };
const _MT_COLS = [
  ['gid', 'ID', 0], ['VCL', 'VCL', 1], ['VSL', 'VSL', 1], ['VAP', 'VAP', 1], ['ALH_mean', 'ALH', 2],
  ['STR', 'STR', 1], ['LIN', 'LIN', 1], ['WOB', 'WOB', 1], ['BCF', 'BCF', 2], ['MAD', 'MAD', 1],
  ['frames', 'Kare', 0], ['grade', 'Sınıf', null],
];
function sortMetricsTable(key) {
  if (_mtSort.key === key) _mtSort.dir = -_mtSort.dir; else _mtSort = { key, dir: (key === 'gid' || key === 'grade') ? 1 : -1 };
  if (typeof AI !== 'undefined' && AI.getCellMetrics) renderMetricsTable(AI.getCellMetrics());
}
function renderMetricsTable(metricsByGid) {
  const host = document.getElementById('metrics-table');
  if (!host) return;
  const td = (typeof AI !== 'undefined' && AI.getTrackingData) ? (AI.getTrackingData() || {}) : {};
  const nFrames = gid => Object.keys(td[gid] || {}).length;
  const allFrames = new Set(); Object.values(td).forEach(fr => Object.keys(fr).forEach(k => allFrames.add(k)));
  const minF = S.minTrackFrames || 0;
  let rows = Object.values(metricsByGid || {}).map(m => ({ ...m, gid: m.cell_id, frames: nFrames(m.cell_id) }));
  const totalRows = rows.length;
  rows = rows.filter(r => r.frames >= minF);
  const filterHtml = '<span class="mt-filter" title="En az bu kadar karede takip edilen spermler listelenir">Min. kare '
    + '<input type="number" id="mt-min-frames" min="0" step="1" value="' + minF + '" onchange="AI.setMinTrackFrames(this.value, \'table\')"></span>';
  if (!totalRows) { host.innerHTML = '<div class="ai-status">Metrik verisi yok</div>'; return; }
  const grades = { A: 0, B: 0, C: 0, D: 0 };
  rows.forEach(m => { const g = (m.grade || '').replace('Grade ', ''); if (grades[g] != null) grades[g]++; });
  const { key, dir } = _mtSort;
  const val = r => (key === 'gid' ? +r.gid : (key === 'grade' ? 'ABCD'.indexOf((r.grade || '').replace('Grade ', '')) : (r[key] == null ? -Infinity : +r[key])));
  rows.sort((a, b) => (val(a) - val(b)) * dir);
  let html = '<div class="mt-summary">'
    + '<span><b>' + rows.length + '</b>' + (rows.length !== totalRows ? ' / ' + totalRows : '') + ' iz</span>'
    + '<span><b>' + allFrames.size + '</b> kare takip</span>'
    + '<span title="WHO sınıfları">A <b>' + grades.A + '</b> · B <b>' + grades.B + '</b> · C <b>' + grades.C + '</b> · D <b>' + grades.D + '</b></span>'
    + filterHtml
    + '<span class="mt-hint">Satıra tıkla → o sperme git · başlığa tıkla → sırala</span></div>';
  const arrow = k => (k === key ? (dir < 0 ? ' ▼' : ' ▲') : '');
  html += '<div class="mt-scroll"><table class="metrics-tbl"><thead><tr>'
    + _MT_COLS.map(([k, lbl]) => '<th class="sortable' + (k === key ? ' sorted' : '') + '" onclick="sortMetricsTable(\'' + k + '\')" title="Sırala">' + lbl + arrow(k) + '</th>').join('')
    + '</tr></thead><tbody>';
  for (const m of rows) {
    const col = gradeColor(m.grade) || '#888';
    const g = (m.grade || '').replace('Grade ', '');
    const act = (S.focusGid != null && String(S.focusGid) === String(m.cell_id)) ? ' class="active"' : '';
    const num = (k, dec) => '<td>' + (m[k] == null ? '—' : (+m[k]).toFixed(dec)) + '</td>';
    html += '<tr' + act + ' data-gid="' + m.cell_id + '" onclick="AI.focusCell(' + JSON.stringify(m.cell_id) + ')" title="Bu sperme git (#' + m.cell_id + ')">'
      + '<td>#' + (m.cell_id ?? '') + '</td>'
      + num('VCL', 1) + num('VSL', 1) + num('VAP', 1) + num('ALH_mean', 2)
      + num('STR', 1) + num('LIN', 1) + num('WOB', 1) + num('BCF', 2) + num('MAD', 1)
      + '<td>' + m.frames + '</td>'
      + '<td><span class="grade-pill" style="background:' + col + '">' + g + '</span></td>'
      + '</tr>';
  }
  html += '</tbody></table></div>';
  host.innerHTML = html;
}

// ── GLOBAL HTML onclick BAĞLANTILARI ─────────────
const selYoloModel = () => AI.selYoloModel();
const selClsModel = () => AI.selClsModel();
const selSegModel = () => AI.selSegModel();
const setClsArch = (a) => AI.setClsArch(a);
const setClsSendMode = (m) => AI.setClsSendMode(m);
// Kaydedilmiş gönderim modunu açılışta seçiciye yansıt
document.addEventListener('DOMContentLoaded', () => { const el = document.getElementById('cls-send-mode'); if (el) el.value = AI.getClsSendMode(); });
const aiRunYoloImg = () => AI.runYoloImg();
const aiRunMorphImg = () => AI.runMorphImg();
const aiRunMorphAll = () => AI.runMorphAll();
const aiRunYoloAll = () => AI.runYoloAll();
const aiRunTrack = () => AI.runTrack();
const aiClassifySel = () => AI.classifySel();
const aiClassifyAll = () => AI.classifyAll();
const aiSegImg = () => (document.getElementById('seg-with-cls')?.checked ? AI.pipelineSegClassify('current') : AI.segImg());
const aiSegAll = () => (document.getElementById('seg-with-cls')?.checked ? AI.pipelineSegClassify('all') : AI.segAll());
const aiClassifyWhole = () => AI.pipelineClassifyWhole('current');
const aiClassifyWholeAll = () => AI.pipelineClassifyWhole('all');
const aiExportCASA = () => AI.exportCASA();

// Uzman Modu: teknik sekmeleri/araçları aç-kapat (doktor varsayılan: kapalı)
function toggleExpertMode(on) {
  document.body.classList.toggle('expert', !!on);
  if (!on && typeof stab === 'function') stab('analiz'); // doktor görünümüne dön
  // Admin olmayan hesapta AI sekmesi açık kalmışsa Analiz'e dön
  if (on && !document.body.classList.contains('admin')) {
    const aiTab = document.getElementById('tab-ai');
    if (aiTab && aiTab.classList.contains('active') && typeof stab === 'function') stab('analiz');
  }
}
const fillTrackingGaps = () => AI.fillTrackingGaps();
const toggleFullTrajectories = () => AI.toggleFullTrajectories();
const openReportModal = () => AI.openReportModal();
const closeReportModal = () => AI.closeReportModal();

// ── MODEL DİZİNİ AYARLA ──────────────────────────────
async function setModelDirFromInput() {
  const input = document.getElementById('model-dir-input');
  const statusEl = document.getElementById('model-dir-status');
  if (!input || !input.value.trim()) {
    if (statusEl) statusEl.textContent = 'Bir dizin yolu girin';
    return;
  }
  const dir = input.value.trim();
  if (statusEl) statusEl.textContent = 'Ayarlanıyor…';
  try {
    const r = await fetch(`${ServerAI.getServerUrl()}/api/set_model_dir`, {
      method: 'POST',
      headers: ServerAI.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ model_dir: dir }),
    });
    const data = await r.json();
    if (r.ok) {
      ServerAI.setModelDir(dir);
      if (statusEl) statusEl.textContent = `✓ ${data.count} model bulundu — ${dir}`;
      toast(`Model dizini ayarlandı: ${data.count} model`, 'success');
    } else {
      if (statusEl) statusEl.textContent = `${data.detail || 'Hata'}`;
      toast('Model dizini ayarlanamadı: ' + (data.detail || 'Hata'), 'error');
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = 'Sunucuya bağlanılamadı';
    toast('Sunucuya bağlanılamadı — önce "Bağlan" butonuna tıklayın.', 'error');
  }
}

// ── SERVER BAĞLANTI KONTROLÜ ──────────────────────
async function checkServerConn() {
  const statusEl = document.getElementById('server-status');
  const dotEl = document.getElementById('server-dot');
  const urlInput = document.getElementById('server-url-input');

  // Boş bırakılırsa otomatik algılanan URL'i (sayfanın adresi) koru; üzerine yazma.
  if (urlInput && urlInput.value.trim()) ServerAI.setServerUrl(urlInput.value.trim());
  if (statusEl) statusEl.textContent = 'Bağlanılıyor…';
  if (dotEl) dotEl.style.background = 'var(--lbl4)';

  const ok = await ServerAI.checkConnection();
  if (ok) {
    if (dotEl) dotEl.style.background = 'var(--green)';
    if (statusEl) statusEl.textContent = `Bağlı ✓  ${ServerAI.getServerUrl()}`;

    try {
      const models = await ServerAI.fetchModelList();
      const modelDir = ServerAI.getModelDir();
      let info = '';
      if (models.length > 0) info += `  —  ${models.length} model bulundu`;
      if (modelDir) info += `  (${modelDir})`;
      if (statusEl && info) statusEl.textContent += info;
      if (models.length === 0 && statusEl) {
        statusEl.textContent += '  —  Models/ klasöründe model bulunamadı';
      }
      // Basit + uzman mod model açılır listelerini sunucudaki modellerle doldur.
      try { AI.populateModelSelectors(); } catch (_) { }
      // Analiz varsayılanları (sunucuda kayıtlı) — giriş yapılmışsa yüklenir
      if (typeof Analysis !== 'undefined') { try { Analysis.init(); } catch (_) { } }
      const dirInput = document.getElementById('model-dir-input');
      const dirStatus = document.getElementById('model-dir-status');
      if (dirInput && modelDir && !dirInput.value) dirInput.value = modelDir;
      if (dirStatus && modelDir) {
        dirStatus.textContent = models.length > 0
          ? `✓ ${models.length} model bulundu — ${modelDir}`
          : `Model bulunamadı — ${modelDir}`;
      }
    } catch (_) { }
    toast('Python sunucusuna bağlandı ✓', 'success');
  } else {
    if (dotEl) dotEl.style.background = 'var(--red)';
    if (statusEl) statusEl.textContent =
      `Bağlanamadı — ${ServerAI.getServerUrl()} adresinde sunucu çalışıyor mu?`;
    toast(`Sunucuya bağlanılamadı — ${ServerAI.getServerUrl()}. Adresi kontrol edin veya sistem yöneticinize başvurun.`, 'error');
  }
}
