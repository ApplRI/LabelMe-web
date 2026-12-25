/* ================================================================
   server.js — Python Backend Köprüsü
   labelme-ytu-web-py Streamlit/FastAPI sunucusuna istek gönderir.
   
   Desteklenen modeller (Models/ klasöründen):
   - YOLOv8BoostTract_AllData.pt      → YOLO tespiti
   - Boya1_Morphologic_Model_1.pt/.2  → Morfoloji sınıflandırıcı
   - Boya2_Morphologic_Model_1.pt/.2  → Morfoloji sınıflandırıcı
   - Boya3_Morphologic_Model_1.pt/.2  → Morfoloji sınıflandırıcı
   - Motility_Model.pt                → Hareket sınıflandırıcı
   - Motility_Model_Imran.pt          → Hareket sınıflandırıcı
   - u_net.pt / u_net_traced.pt       → U-Net segmentasyon
   NOT: Sistem yalnız .pt / .pth modelleriyle çalışır (ONNX desteği kaldırıldı).
================================================================ */

const ServerAI = (() => {

  // Boş bırak → API base URL sayfanın kendi adresinden otomatik türetilir (üretim).
  // Yalnız geçici harici tünel (ngrok vb.) ile test ederken buraya o URL'i yaz.
  const TEMP_PUBLIC_API_BASE = '';

  // Sunucu URL'i — sayfayı sunan FastAPI'nin base URL'inden otomatik türetilir.
  // FastAPI hem frontend'i hem API'yi sunduğu için sayfanın kendi URL'i = API base URL'i.
  //   http://localhost:8000/                    → 'http://localhost:8000'
  //   https://site.com/labelme/                 → 'https://site.com/labelme'
  //   https://site.com/labelme/index.html       → 'https://site.com/labelme'
  // Kullanıcı AI panelinden setServerUrl() ile elle değiştirebilir.
  let _serverUrl = (() => {
    if (TEMP_PUBLIC_API_BASE) return TEMP_PUBLIC_API_BASE;
    if (typeof window === 'undefined' || !window.location) return '';
    // origin + pathname doğal olarak ?query ve #hash'i dışarıda bırakır.
    let u = window.location.origin + window.location.pathname;
    return u.replace(/\/index\.html?$/i, '').replace(/\/+$/, '');
  })();
  let _connected = false;
  let _serverModels = [];   // sunucudan gelen model listesi
  let _modelLabels = {};   // { modelName: {0: 'label', ...} }

  // ── Kimlik doğrulama başlıkları ──────────────────
  // Backend artık inference + /projects/* uç noktalarında JWT (Bearer) ister.
  function _authToken() {
    try {
      if (typeof Auth !== 'undefined' && Auth.token) return Auth.token;
      return localStorage.getItem('labelme_token') || null;
    } catch (_) { return null; }
  }

  // Ortak başlıklar + (varsa) Authorization: Bearer.
  function _authHeaders(extra) {
    const h = Object.assign({
      'ngrok-skip-browser-warning': 'true',
      'bypass-tunnel-reminder': 'true',
    }, extra || {});
    const t = _authToken();
    if (t) h['Authorization'] = 'Bearer ' + t;
    return h;
  }

  // <img src> gibi başlık gönderemeyen GET istekleri için token'ı query'e ekler
  // (örn. /projects/image). Token URL'e girer; yalnız güvenilir LAN için uygundur.
  function authImageUrl(url) {
    const t = _authToken();
    if (!t) return url;
    return url + (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(t);
  }

  // Bilinen model isimleri (resimdeki dizin yapısına göre)
  // Boya ve Motility modelleri aslında YOLO classify modelidir —
  // tek adımda hem tespiti hem sınıflandırmayı yaparlar.
  // Bu yüzden YOLO kategorisinde tutuyoruz.
  const KNOWN_MODELS = {
    yolo: [
      'yolo11n.pt',
      'yolov8n.pt',
      'Boya1_Morphologic_Model_1.pt',
      'Boya1_Morphologic_Model_2.pt',
      'Boya2_Morphologic_Model_1.pt',
      'Boya2_Morphologic_Model_2.pt',
      'Boya3_Morphologic_Model_1.pt',
      'Boya3_Morphologic_Model_2.pt',
      'Morphologic_Model_1.pt',
      'Motility_Model.pt',
    ],
    classifier: [
      'best_FixCapsNet_0809_125945.pth',
      'best_FixCapsNet_0809_130720.pth',
      'best_evl_result.pt',
    ],
    segmentation: [
      'u_net.pt',
      'u_net_traced.pt',
    ],
  };

  // Model dizini — sunucudan /config ile alınır, fallback yerel yol
  let _modelDir = '';  // boş = sunucudan henüz alınmadı

  function getModelPath(modelName) {
    // Tam yol geldiyse kullan
    if (modelName.startsWith('/') || modelName.match(/^[A-Za-z]:\\/)) return modelName;
    // Sunucudan gelen dizin varsa kullan
    if (_modelDir) return _modelDir.replace(/\/$/, '') + '/' + modelName;
    // Fallback: sunucu kendi çözecek (sadece model adı gönder)
    return modelName;
  }

  const MODEL_PATH = '';  // artık kullanılmıyor — getModelPath() kullanın

  // ── Sunucu URL Ayarla ────────────────────────────
  function setServerUrl(url) {
    _serverUrl = url.replace(/\/$/, '');
    _connected = false;
  }

  function getServerUrl() { return _serverUrl; }

  // ── Sunucu Bağlantı Kontrolü ─────────────────────
  async function checkConnection() {
    try {
      const r = await fetch(`${_serverUrl}/health`, { signal: AbortSignal.timeout(3000), headers: {'ngrok-skip-browser-warning': 'true', 'bypass-tunnel-reminder': 'true'} });
      _connected = r.ok;
      return _connected;
    } catch {
      _connected = false;
      return false;
    }
  }

  function isConnected() { return _connected; }

  // Yerel zaman aşımı denetleyicisini global "İşlemi İptal Et" denetleyicisine bağla.
  // Kullanıcı iptal ettiğinde sürmekte olan fetch isteği anında durur.
  function _linkOpAbort(controller) {
    const op = typeof window !== 'undefined' ? window._opAbortController : null;
    if (!op) return;
    if (op.signal.aborted) { controller.abort(); return; }
    op.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  // ── Sunucudan Model Listesini Al ─────────────────
  async function fetchModelList() {
    try {
      // Önce /config ile model dizinini al
      try {
        const cr = await fetch(`${_serverUrl}/config`, { signal: AbortSignal.timeout(3000), headers: _authHeaders() });
        if (cr.ok) {
          const cfg = await cr.json();
          if (cfg.model_dir) _modelDir = cfg.model_dir;
        }
      } catch (_) { }

      const r = await fetch(`${_serverUrl}/models`, { signal: AbortSignal.timeout(5000), headers: _authHeaders() });
      if (r.ok) {
        const data = await r.json();
        _serverModels = data.models || [];
        if (data.model_dir) _modelDir = data.model_dir;
        return _serverModels;
      }
    } catch { /* sunucu yoksa bilinen listeyi döndür */ }
    return [];
  }

  function getKnownModels() { return KNOWN_MODELS; }

  // ── Görüntüden Base64 üret ───────────────────────
  // Sunucuya gönderilen JPEG kalitesi: 0.85 → 0.92'ye göre ~%40 daha küçük gövde,
  // tespit/segmentasyon doğruluğunda ölçülebilir fark yok. Ağ süresi çoğunlukla yükleme.
  const UPLOAD_JPEG_QUALITY = 0.85;
  function imageDataToBase64(imageData, quality = UPLOAD_JPEG_QUALITY) {
    const canvas = document.createElement('canvas');
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(imageData, 0, 0);
    return canvas.toDataURL('image/jpeg', quality).split(',')[1];
  }

  function imgElementToBase64(imgEl) {
    const canvas = document.createElement('canvas');
    canvas.width = imgEl.naturalWidth || imgEl.width;
    canvas.height = imgEl.naturalHeight || imgEl.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgEl, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  }

  // ── YOLO Tespiti ─────────────────────────────────
  async function runYoloInference(imgData, modelName, confidence = 0.5, opts = {}) {
    const b64 = imageDataToBase64(imgData);
    const fullPath = getModelPath(modelName);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000); // 2 dk timeout
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/detect`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          image_b64: b64,
          model_path: fullPath,
          model_name: modelName,
          confidence,
          task: 'detect',
          ...(opts.iou != null ? { iou: opts.iou } : {}),
          ...(opts.imgsz ? { imgsz: opts.imgsz } : {}),
        }),
      });

      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      const data = await r.json();
      return data.detections || [];
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ── Morfoloji / Motility Çıkarsaması (YOLO Classify) ──────
  // Boya ve Motility modelleri YOLO classify görevidir.
  // /api/detect DEĞİL /api/classify endpoint'ini kullanır.
  async function runMorphInference(imgData, modelName, confidence = 0.5) {
    const b64 = imageDataToBase64(imgData);
    const fullPath = getModelPath(modelName);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/classify`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          image_b64: b64,
          model_path: fullPath,
          model_name: modelName,
          task: 'classify',
          confidence,
        }),
      });

      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      const data = await r.json();
      // Classify endpoint returns {label, confidence, class_idx, detections?}
      // If backend returns a detections array (batch detect mode), use it.
      // Otherwise wrap single result as a detection array.
      if (data.detections) return data.detections;
      // Single classify result — return as-is for the caller to handle
      return data;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ── Sınıflandırıcı (CapsNet / AlexNet / ResNet / VGG …) ──────────
  // arch: 'auto' veya boş → backend model adından/state-dict'ten tahmin eder.
  async function runClassifier(imgData, modelName, x1 = 0, y1 = 0, x2 = null, x3 = null, arch = null) {
    const b64 = imageDataToBase64(imgData);
    const fullPath = getModelPath(modelName);

    const body = {
      image_b64: b64,
      model_path: fullPath,
      model_name: modelName,
      task: 'classify',
      crop: { x1, y1, x2: x2 || imgData.width, y2: x3 || imgData.height },
    };
    // 'auto'/boş ise arch gönderme — backend otomatik tespit etsin
    if (arch && arch !== 'auto') body.arch = arch;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/classify`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });

      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      const data = await r.json();
      // class_idx: sayısal indeks; class_name: sunucudaki modele özel classes.txt'ten çözülen ad (varsa)
      return { label: data.label, confidence: data.confidence, arch: data.arch,
               class_idx: data.class_idx, class_name: data.class_name };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ── Toplu sınıflandırma: tek görüntü + çok kırpma → /api/classify_batch ──
  // crops: [{id, x1, y1, x2, y2}] — sonuçlar aynı sırayla ve id ile döner.
  // Görüntü yalnız BİR kez base64'e çevrilip gönderilir (şekil başına istek yerine).
  async function runClassifierBatch(imgData, modelName, crops, arch = null) {
    const b64 = imageDataToBase64(imgData);
    const body = {
      image_b64: b64,
      model_path: getModelPath(modelName),
      model_name: modelName,
      crops: crops,
    };
    if (arch && arch !== 'auto') body.arch = arch;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 300000); // 5 dk (çok şekilli görüntü)
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/classify_batch`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      const data = await r.json();
      return data.results || [];
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ── Video DOSYASI ile takip: multipart yükleme + sunucuda kare çıkarma (/api/track_video) ──
  // onProgress(pct, phase): phase 'upload' (0-100) | 'server' (sunucuda işleniyor)
  function runTrackVideo(file, modelName, opts = {}, onProgress = null) {
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      // Sunucu projesi: video zaten sunucuda → yükleme yerine yolu gönder
      if (file._serverPath) fd.append('server_path', file._serverPath);
      else fd.append('file', file, file.name);
      fd.append('model_path', getModelPath(modelName));
      fd.append('model_name', modelName);
      fd.append('confidence', String(opts.confidence ?? 0.25));
      fd.append('target_fps', String(opts.targetFps ?? 10));
      if (opts.calibration != null) fd.append('calibration_factor', String(opts.calibration));
      fd.append('tracker', opts.tracker || 'bytetrack_sperm');
      if (opts.trackerParams) fd.append('tracker_params', JSON.stringify(opts.trackerParams));
      if (opts.gradeParams) fd.append('grade_params', JSON.stringify(opts.gradeParams));
      if (opts.iou != null) fd.append('iou', String(opts.iou));
      if (opts.imgsz) fd.append('imgsz', String(opts.imgsz));
      if (opts.maxFrames) fd.append('max_frames', String(opts.maxFrames));
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${_serverUrl}/api/track_video`);
      const h = _authHeaders({}); Object.keys(h).forEach(k => xhr.setRequestHeader(k, h[k]));
      xhr.withCredentials = true;
      xhr.timeout = 1800000; // 30 dk (uzun video)
      xhr.upload.onprogress = e => { if (onProgress && e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100), 'upload'); };
      xhr.upload.onload = () => { if (onProgress) onProgress(100, 'server'); };
      xhr.onload = () => {
        let d = {}; try { d = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(d);
        else reject(new Error(d.detail ? (typeof d.detail === 'string' ? d.detail : JSON.stringify(d.detail)) : `Server hata: ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('Ağ hatası (video yüklenemedi)'));
      xhr.ontimeout = () => reject(new Error('İstek zaman aşımına uğradı (video takibi)'));
      xhr.onabort = () => reject(Object.assign(new Error('İptal edildi'), { name: 'AbortError' }));
      // İptal düğmesiyle bağla
      const op = typeof window !== 'undefined' ? window._opAbortController : null;
      if (op) { if (op.signal.aborted) { xhr.abort(); return; } op.signal.addEventListener('abort', () => xhr.abort(), { once: true }); }
      xhr.send(fd);
    });
  }

  // ── Video DOSYASI ile kare kare tespit (/api/detect_video) ──
  function runDetectVideo(file, modelName, opts = {}, onProgress = null) {
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      if (file._serverPath) fd.append('server_path', file._serverPath);
      else fd.append('file', file, file.name);
      fd.append('model_path', getModelPath(modelName));
      fd.append('model_name', modelName);
      fd.append('confidence', String(opts.confidence ?? 0.25));
      fd.append('target_fps', String(opts.targetFps ?? 10));
      if (opts.iou != null) fd.append('iou', String(opts.iou));
      if (opts.imgsz) fd.append('imgsz', String(opts.imgsz));
      if (opts.maxFrames) fd.append('max_frames', String(opts.maxFrames));
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${_serverUrl}/api/detect_video`);
      const h = _authHeaders({}); Object.keys(h).forEach(k => xhr.setRequestHeader(k, h[k]));
      xhr.withCredentials = true;
      xhr.timeout = 1800000;
      xhr.upload.onprogress = e => { if (onProgress && e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100), 'upload'); };
      xhr.upload.onload = () => { if (onProgress) onProgress(100, 'server'); };
      xhr.onload = () => {
        let d = {}; try { d = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(d);
        else reject(new Error(d.detail ? (typeof d.detail === 'string' ? d.detail : JSON.stringify(d.detail)) : `Server hata: ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('Ağ hatası (video yüklenemedi)'));
      xhr.ontimeout = () => reject(new Error('İstek zaman aşımına uğradı (video tespiti)'));
      xhr.onabort = () => reject(Object.assign(new Error('İptal edildi'), { name: 'AbortError' }));
      const op = typeof window !== 'undefined' ? window._opAbortController : null;
      if (op) { if (op.signal.aborted) { xhr.abort(); return; } op.signal.addEventListener('abort', () => xhr.abort(), { once: true }); }
      xhr.send(fd);
    });
  }

  // ── Çok-nesne takibi (ByteTrack, sunucu tarafı) ──
  // framesB64: sıralı kare b64 dizisi. Sunucu YOLO detect + ByteTrack ile
  // tüm yörüngeleri tek seferde üretir (frame-by-frame istemci döngüsü yerine).
  async function runTrackSequence(framesB64, modelName, opts = {}) {
    const fullPath = getModelPath(modelName);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 600000); // video uzun sürebilir
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/track`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          frames_b64: framesB64,
          model_path: fullPath,
          model_name: modelName,
          confidence: opts.confidence ?? 0.25,
          src_fps: opts.srcFps ?? 30,
          target_fps: opts.targetFps ?? 10,
          calibration_factor: opts.calibration ?? null,
          tracker: opts.tracker || 'bytetrack_sperm',
          tracker_params: opts.trackerParams || null,
          grade_params: opts.gradeParams || null,
          // Parçalı gönderim (session_id verilirse)
          ...(opts.sessionId ? { session_id: opts.sessionId, chunk_index: opts.chunkIndex || 0,
                                 frame_offset: opts.frameOffset || 0, final: opts.final !== false } : {}),
          ...(opts.iou != null ? { iou: opts.iou } : {}),
          ...(opts.imgsz ? { imgsz: opts.imgsz } : {}),
        }),
      });
      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      return await r.json(); // {fps, frame_count, cells, metrics?}
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // ── CASA metrikleri (sunucu tarafı, BCF + ALH_max dahil) ──
  async function runMetrics(cells, calibration, fps) {
    const r = await fetch(`${_serverUrl}/api/metrics`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': 'true', 'bypass-tunnel-reminder': 'true' },
      body: JSON.stringify({
        cells: cells,
        calibration_factor: calibration ?? 0.37,
        fps: fps ?? 10,
      }),
    });
    if (!r.ok) {
      let detail = `Server hata: ${r.status}`;
      try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
      throw new Error(detail);
    }
    const data = await r.json();
    return data.metrics || [];
  }

  // ── U-Net Segmentasyon ───────────────────────────
  async function runUnetInference(imgData, modelName, opts = {}) {
    const b64 = imageDataToBase64(imgData);
    const fullPath = getModelPath(modelName);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 180000); // U-Net daha uzun sürebilir
    _linkOpAbort(controller);
    try {
      const r = await fetch(`${_serverUrl}/api/segment`, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'include',
        headers: _authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          image_b64: b64,
          model_path: fullPath,
          model_name: modelName,
          task: 'segment',
          ...(opts.threshold != null ? { threshold: opts.threshold } : {}),
          ...(opts.minArea != null ? { min_area: opts.minArea } : {}),
          ...(opts.simplify != null ? { simplify: opts.simplify } : {}),
        }),
      });

      if (!r.ok) {
        let detail = `Server hata: ${r.status}`;
        try { const d = await r.json(); if (d.detail) detail = d.detail; } catch (_) {}
        throw new Error(detail);
      }
      const data = await r.json();
      return data.segments || [];
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /** Dışarıdan model dizinini elle ayarla */
  function setModelDir(dir) { _modelDir = dir; }
  function getModelDir() { return _modelDir; }

  // ── Model Label'larını Sunucudan Al ──────────────
  async function fetchModelLabels(modelName) {
    // Cache'te varsa direkt dön
    if (_modelLabels[modelName]) return _modelLabels[modelName];

    try {
      const r = await fetch(
        `${_serverUrl}/model-labels?model_name=${encodeURIComponent(modelName)}`,
        { signal: AbortSignal.timeout(5000), headers: _authHeaders() }
      );
      if (r.ok) {
        const data = await r.json();
        if (data.names && Object.keys(data.names).length > 0) {
          _modelLabels[modelName] = data.names;
          return data.names;
        }
      }
    } catch (_) { }
    return {};
  }

  function getCachedLabels(modelName) {
    return _modelLabels[modelName] || {};
  }

  // ── Modele özel sınıf adları (sunucuda <model>.classes.txt) ──────
  async function _classesReq(method, modelName, classes) {
    const q = method === 'PUT' ? '' : `?name=${encodeURIComponent(modelName)}`;
    const init = { method, headers: _authHeaders(method === 'PUT' ? { 'Content-Type': 'application/json' } : null),
                   signal: AbortSignal.timeout(15000) };
    if (method === 'PUT') init.body = JSON.stringify({ name: modelName, classes });
    const r = await fetch(`${_serverUrl}/api/model-classes${q}`, init);
    if (!r.ok) {
      let detail = `Sunucu hata: ${r.status}`;
      try { const d = await r.json(); if (d.detail) detail = typeof d.detail === 'string' ? d.detail : JSON.stringify(d.detail); } catch (_) {}
      throw new Error(detail);
    }
    return r.json();   // {model, classes:[...], count, source:'model'|'none'}
  }
  const fetchModelClasses  = modelName => _classesReq('GET', modelName);
  const saveModelClasses   = (modelName, classes) => _classesReq('PUT', modelName, classes);
  const deleteModelClasses = modelName => _classesReq('DELETE', modelName);

  // ── Public API ───────────────────────────────────
  return {
    setServerUrl,
    getServerUrl,
    checkConnection,
    isConnected,
    fetchModelList,
    getKnownModels,
    getModelPath,
    setModelDir,
    getModelDir,
    fetchModelLabels,
    getCachedLabels,
    fetchModelClasses, saveModelClasses, deleteModelClasses,
    imageDataToBase64,
    imgElementToBase64,
    runYoloInference,
    runMorphInference,
    runTrackSequence,
    runTrackVideo,
    runDetectVideo,
    runMetrics,
    runClassifier,
    runClassifierBatch,
    runUnetInference,
    authHeaders: _authHeaders,
    authImageUrl,
  };

})();
