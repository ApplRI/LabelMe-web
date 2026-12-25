/* ================================================================
   project.js — Proje Yönetimi
   - Lokal mod: FileSystem Access API ile klasör aç, içine kaydet
   - Sunucu modu: FastAPI /projects/* endpoint'leri üzerinden
   - Her projenin kendi etiket listesi project.json'da saklanır
================================================================ */

const Project = (() => {

  // ── PROJE MODAL DOM ──────────────────────────────
  const MODAL_ID = 'proj-modal';

  // ── LOKAL: FileSystem Access API ─────────────────

  /** Lokal klasör seçici — FileSystem Access API */
  async function openLocalFolder() {
    if (!('showDirectoryPicker' in window)) {
      toast('Tarayıcınız dosya sistemi erişimini desteklemiyor. Chrome/Edge kullanın.', 'error');
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await _loadFromHandle(handle);
    } catch (e) {
      if (e.name !== 'AbortError') toast('Klasör açılamadı: ' + e.message, 'error');
    }
  }

  async function _loadFromHandle(handle) {
    toast('Proje yükleniyor…', 'info');

    // project.json oku (varsa)
    let meta = {};
    try {
      const pf = await handle.getFileHandle('project.json');
      const f  = await pf.getFile();
      meta = JSON.parse(await f.text());
    } catch (_) { /* project.json yoksa yeni proje */ }

    // Görselleri ve videoları tara
    const imageFiles = [];
    const videoFiles = [];
    for await (const [name, fh] of handle.entries()) {
      if (fh.kind !== 'file') continue;
      const ext = name.split('.').pop().toLowerCase();
      if (['jpg','jpeg','png','bmp','tif','tiff','webp'].includes(ext)) {
        imageFiles.push({ name, handle: fh });
      } else if (['mp4','webm','ogg','avi','mov','mkv'].includes(ext)) {
        videoFiles.push({ name, handle: fh });
      }
    }
    imageFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    videoFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    // Yeni projeyi başlat
    _resetForNewProject();
    S.project.dirHandle = handle;
    S.project.name      = handle.name;
    S.project.mode      = 'local';
    S.project.dir       = handle.name;

    // Etiketleri meta'dan yükle
    _applyMeta(meta);

    // Görselleri yükle (blob URL'e çevir)
    await _loadImageHandles(imageFiles, meta.files || []);

    // Videoları işle (kare çıkart)
    if (videoFiles.length) {
      toast(`${videoFiles.length} video bulundu, kareler çıkarılıyor…`, 'info', 'video_extract');
      if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
      for (const { name, handle: fh } of videoFiles) {
        if (window._abortOp) { toast('İptal edildi', 'warn'); break; }
        const alreadyLoaded = S.files.find(x => x._vidBase === name.replace(/\.[^/.]+$/, ''));
        try {
          const file = await fh.getFile();
          // Video dosyası referansı: hızlı tespit/takip (dosya yükleme) için — kareler
          // zaten yüklü olsa da kaydedilir.
          (S.videoFiles = S.videoFiles || {})[name.replace(/\.[^/.]+$/, '')] = file;
          if (alreadyLoaded) continue;
          await _extractVideoFrames(file, meta.files || []);
        } catch(e) { console.error('Video yüklenemedi:', name, e); }
      }
      if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    }

    _afterLoad(meta);
    const totalFiles = imageFiles.length + videoFiles.length;
    if (!totalFiles) {
      toast(`Proje açıldı: ${handle.name} — Klasörde henüz görsel/video yok.`, 'warn');
    } else {
      let msg = `Proje açıldı: ${handle.name}  (${imageFiles.length} görsel`;
      if (videoFiles.length) msg += `, ${videoFiles.length} video → ${S.files.filter(f=>f._vidFrame).length} kare`;
      msg += ')';
      toast(msg, 'success');
    }
  }

  // ── VIDEO KARE ÇIKARICI (ortak) ─────────────────
  async function _extractVideoFrames(file, savedFiles) {
    const savedMap = {};
    (savedFiles || []).forEach(f => { savedMap[f.name] = f; });

    await new Promise(resolve => {
      const url = URL.createObjectURL(file);
      const vid = document.createElement('video');
      vid.src   = url;
      vid.muted = true;
      vid.onloadedmetadata = () => {
        const duration    = vid.duration;
        const fpsEl       = document.getElementById('track-fps');
        const extractFps  = (fpsEl && +fpsEl.value > 0) ? +fpsEl.value : 10;
        const totalFrames = Math.ceil(duration * extractFps);
        const interval    = 1 / extractFps;
        let currentTime   = 0;
        let frameIndex    = 1;

        const nextFrame = () => {
          if (window._abortOp) { URL.revokeObjectURL(url); resolve(); return; }
          if (currentTime > duration) { URL.revokeObjectURL(url); resolve(); return; }
          vid.currentTime = currentTime;
        };

        vid.onseeked = () => {
          const canvas = document.createElement('canvas');
          canvas.width  = vid.videoWidth;
          canvas.height = vid.videoHeight;
          canvas.getContext('2d').drawImage(vid, 0, 0);
          const dataUrl  = canvas.toDataURL('image/jpeg', 0.85);
          const baseName = file.name.replace(/\.[^/.]+$/, '');
          const frameName = `${baseName}_frame_${frameIndex}.jpg`;

          if (!S.files.find(x => x.name === frameName)) {
            const saved = savedMap[frameName] || {};
            S.files.push({
              name: frameName, url: dataUrl,
              shapes: saved.shapes || [], flags: saved.flags || {},
              bright: saved.bright || 0, cnt: saved.cnt || 0,
              _size: dataUrl.length,
              _vidFrame: frameIndex, _vidTime: currentTime,
              _vidBase: baseName,
              _w: canvas.width, _h: canvas.height,
            });
          }

          if (frameIndex % 10 === 0) {
            const pct = Math.round((frameIndex / totalFrames) * 100);
            toast(`${file.name}: %${pct} (${frameIndex}/${totalFrames} kare)`, 'info', 'video_extract');
            if (typeof rFL === 'function') rFL();
          }

          currentTime += interval; frameIndex++;
          setTimeout(nextFrame, 0);
        };
        vid.onerror = resolve;
        nextFrame();
      };
      vid.onerror = resolve;
    });
  }

  async function _loadImageHandles(imageFiles, savedFiles) {
    const savedMap = {};
    (savedFiles || []).forEach(f => { savedMap[f.name] = f; });

    await Promise.all(imageFiles.map(({ name, handle: fh }) =>
      new Promise(async resolve => {
        try {
          const file    = await fh.getFile();
          const url     = URL.createObjectURL(file);
          const img     = new Image();
          img.onload = () => {
            const saved = savedMap[name] || {};
            S.files.push({
              name,
              url,
              _blobUrl: url,        // temizlik için referans
              _localHandle: fh,     // yeniden okuma için
              shapes: saved.shapes || [],
              flags:  saved.flags  || {},
              bright: saved.bright || 0,
              cnt:    saved.cnt    || 0,
              _w: img.naturalWidth,
              _h: img.naturalHeight,
              _size: file.size,
            });
            resolve();
          };
          img.onerror = resolve;
          img.src = url;
        } catch (e) { resolve(); }
      })
    ));
  }

  // ── SUNUCU MODU ───────────────────────────────────

  async function _serverErr(r) {
    let d = `HTTP ${r.status}`;
    try { const j = await r.json(); if (j.detail) d = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail); } catch (_) {}
    return new Error(d);
  }

  /** Sunucudaki projeyi aç (PROJECTS_ROOT altındaki proje klasörü). */
  async function openServerFolder(serverDir) {
    if (!serverDir) return;
    const url = ServerAI.getServerUrl();
    try {
      toast('Sunucu projesi yükleniyor…', 'info');
      const r = await fetch(`${url}/projects/open`, {
        method: 'POST',
        headers: ServerAI.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ project_dir: serverDir }),
      });
      if (!r.ok) throw await _serverErr(r);
      await _loadServerProject(await r.json());
    } catch (e) {
      toast('Proje açılamadı: ' + e.message, 'error');
    }
  }

  /** Veri klasöründen (DATA_ROOT, salt okunur) yeni sunucu projesi oluştur ve aç. */
  async function createServerProject(dataDir, suggested) {
    if (!dataDir) return;
    const name = prompt('Proje adı (sunucudaki proje klasörü):', suggested || dataDir.split(/[\\/]/).pop());
    if (name == null) return;
    const clean = name.trim();
    if (!clean) { toast('Proje adı boş olamaz.', 'warn'); return; }
    const url = ServerAI.getServerUrl();
    try {
      toast('Sunucu projesi oluşturuluyor…', 'info');
      const r = await fetch(`${url}/projects/create`, {
        method: 'POST',
        headers: ServerAI.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: clean, data_dir: dataDir }),
      });
      if (r.status === 409) {
        if (!confirm(`"${clean}" adında bir proje zaten var. Mevcut proje açılsın mı?`)) return;
        const lr = await fetch(`${url}/projects/list`, { headers: ServerAI.authHeaders() });
        const rows = lr.ok ? ((await lr.json()).projects || []) : [];
        const hit = rows.find(p => p.name === clean || p.path.split(/[\\/]/).pop() === clean);
        if (!hit) throw new Error('Mevcut proje bulunamadı');
        return openServerFolder(hit.path);
      }
      if (!r.ok) throw await _serverErr(r);
      await _loadServerProject(await r.json());
    } catch (e) {
      toast('Proje oluşturulamadı: ' + e.message, 'error');
    }
  }

  /** /projects/open|create yanıtını yükle: görseller akıtılır, videolar indirilip kareleri çıkarılır. */
  async function _loadServerProject(data) {
    _resetForNewProject();
    S.project.serverDir = data.project_dir;
    S.project.dataDir   = data.data_dir || '';
    S.project.name      = (data.meta && data.meta.name) || data.project_dir.split(/[\\/]/).pop();
    S.project.mode      = 'server';
    if (data.meta_error) toast(data.meta_error, 'warn');

    _applyMeta(data.meta || {});
    const savedFiles = (data.meta && data.meta.files) || [];
    await _loadServerImages(data.images || [], savedFiles);

    const videos = data.videos || [];
    if (videos.length) {
      toast(`${videos.length} video bulundu, kareler çıkarılıyor…`, 'info', 'video_extract');
      if (typeof window.showCancelBtn === 'function') window.showCancelBtn();
      window._abortOp = false;
      for (const v of videos) {
        if (window._abortOp) { toast('İptal edildi', 'warn'); break; }
        try { await _loadServerVideo(v, savedFiles); }
        catch (e) { console.error('Sunucu videosu yüklenemedi:', v.name, e); toast(`${v.name}: ${e.message}`, 'error'); }
      }
      if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();
    }

    _afterLoad(data.meta || {});
    let msg = `Sunucu projesi açıldı: ${S.project.name}  (${data.image_count || 0} görsel`;
    if (videos.length) msg += `, ${videos.length} video → ${S.files.filter(f => f._vidFrame).length} kare`;
    msg += ')';
    toast(msg, 'success');
  }

  /** Sunucudaki videoyu indir (blob → File), takip/tespit için sunucu yolunu işaretle, kareleri çıkar. */
  async function _loadServerVideo(v, savedFiles) {
    const url = ServerAI.getServerUrl();
    const base = v.name.replace(/\.[^/.]+$/, '');
    const mb = ((v.size || 0) / 1e6).toFixed(1);
    toast(`${v.name} indiriliyor (${mb} MB)…`, 'info', 'video_extract');
    const r = await fetch(`${url}/projects/video?path=${encodeURIComponent(v.path)}`, { headers: ServerAI.authHeaders() });
    if (!r.ok) throw await _serverErr(r);
    const blob = await r.blob();
    const file = new File([blob], v.name, { type: blob.type || 'video/mp4' });
    file._serverPath = v.path;          // /api/track_video & detect_video: yükleme yerine server_path
    (S.videoFiles = S.videoFiles || {})[base] = file;
    if (S.files.some(x => x._vidBase === base)) return;   // kareler zaten yüklü (yeniden açma)
    await _extractVideoFrames(file, savedFiles);
  }

  /** Sunucudaki projeleri listele (PROJECTS_ROOT). */
  async function listServerProjects() {
    const host = document.getElementById('proj-server-list');
    if (!host) return;
    host.innerHTML = '<div class="pbitem" style="color:var(--lbl4)">Yükleniyor…</div>';
    try {
      const r = await fetch(`${ServerAI.getServerUrl()}/projects/list`, { headers: ServerAI.authHeaders() });
      if (!r.ok) throw await _serverErr(r);
      const rows = (await r.json()).projects || [];
      host.innerHTML = '';
      if (!rows.length) {
        host.innerHTML = '<div class="pbitem" style="color:var(--lbl4)">Henüz proje yok — aşağıdan bir veri klasörü seçin.</div>';
        return;
      }
      rows.forEach(p => {
        const row = document.createElement('div');
        row.className = 'pbitem pbdir' + (p.data_missing ? ' pbwarn' : '');
        row.title = p.path + (p.data_dir ? `\nVeri: ${p.data_dir}` : '');
        const nm = document.createElement('span'); nm.textContent = p.name;
        const sub = document.createElement('span'); sub.className = 'pbsub';
        sub.textContent = p.data_missing ? 'veri klasörü bulunamadı' : (p.data_dir || '').split(/[\\/]/).pop();
        const cnt = document.createElement('span'); cnt.className = 'pbcount';
        cnt.textContent = `${p.img_count} görsel · ${p.video_count} video`;
        row.appendChild(nm); row.appendChild(sub); row.appendChild(cnt);
        if (!p.data_missing) row.addEventListener('click', () => { closeModal(); openServerFolder(p.path); });
        host.appendChild(row);
      });
    } catch (e) {
      host.innerHTML = `<div class="proj-browse-err">Liste alınamadı: ${e.message}</div>`;
    }
  }

  async function _loadServerImages(imageList, savedFiles) {
    const url = ServerAI.getServerUrl();
    const savedMap = {};
    (savedFiles || []).forEach(f => { savedMap[f.name] = f; });

    await Promise.all(imageList.map(({ name, path }) =>
      new Promise(resolve => {
        const imgUrl = ServerAI.authImageUrl(`${url}/projects/image?path=${encodeURIComponent(path)}`);
        const img = new Image();
        img.onload = () => {
          const saved = savedMap[name] || {};
          S.files.push({
            name,
            url: imgUrl,
            _serverPath: path,
            shapes: saved.shapes || [],
            flags:  saved.flags  || {},
            bright: saved.bright || 0,
            cnt:    saved.cnt    || 0,
            _w: img.naturalWidth,
            _h: img.naturalHeight,
          });
          resolve();
        };
        img.onerror = resolve;
        img.src = imgUrl;
      })
    ));
  }

  // ── YENİLEME ──────────────────────────────────────

  /**
   * Mevcut proje klasörünü yeniden tarar:
   * - Yeni eklenen görselleri bulup listeye ekler
   * - Silinmiş görselleri listeden çıkarır
   * - Mevcut annotation'ları korur
   */
  async function refreshProject() {
    if (S.project.mode === 'local' && S.project.dirHandle) {
      await _refreshLocal();
    } else if (S.project.mode === 'server' && S.project.serverDir) {
      await _refreshServer();
    } else {
      toast('Açık proje yok. Önce bir proje klasörü açın.', 'warn');
    }
  }

  async function _refreshLocal() {
    const handle = S.project.dirHandle;
    toast('Klasör yenileniyor…', 'info');

    // project.json oku (güncel meta)
    let meta = {};
    try {
      const pf = await handle.getFileHandle('project.json');
      const f  = await pf.getFile();
      meta = JSON.parse(await f.text());
    } catch (_) {}

    // Klasördeki tüm görsel ve videoları tara
    const imageFiles = [];
    const videoFiles = [];
    for await (const [name, fh] of handle.entries()) {
      if (fh.kind !== 'file') continue;
      const ext = name.split('.').pop().toLowerCase();
      if (['jpg','jpeg','png','bmp','tif','tiff','webp'].includes(ext)) {
        imageFiles.push({ name, handle: fh });
      } else if (['mp4','webm','ogg','avi','mov','mkv'].includes(ext)) {
        videoFiles.push({ name, handle: fh });
      }
    }
    imageFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    videoFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    // Mevcut annotation'ları koru: name → shapes/flags/bright/cnt
    const existingMap = {};
    S.files.forEach(f => { existingMap[f.name] = f; });

    // Aktif görselin mevcut annotation'larını kaydet
    if (S.idx >= 0 && S.files[S.idx]) {
      const cur = S.files[S.idx];
      cur.shapes = JSON.parse(JSON.stringify(S.shapes));
      cur.bright = S.bright;
      cur.cnt    = S.cnt;
      cur.flags  = JSON.parse(JSON.stringify(S.flags));
      existingMap[cur.name] = cur;
    }

    // Eski blob URL'leri temizle (sadece artık olmayan dosyalar için)
    const newNames = new Set(imageFiles.map(f => f.name));
    S.files.forEach(f => {
      if (f._blobUrl && !newNames.has(f.name)) URL.revokeObjectURL(f._blobUrl);
    });

    // Yeni dosya listesini oluştur
    const savedMeta = meta.files || [];
    const savedMap = {};
    savedMeta.forEach(f => { savedMap[f.name] = f; });

    const added = [];
    const kept  = [];

    await Promise.all(imageFiles.map(({ name, handle: fh }) =>
      new Promise(async resolve => {
        if (existingMap[name]) {
          // Zaten var — annotation'ları koru, sadece handle güncelle
          existingMap[name]._localHandle = fh;
          kept.push(existingMap[name]);
          resolve();
        } else {
          // Yeni dosya — yükle
          try {
            const file = await fh.getFile();
            const url  = URL.createObjectURL(file);
            const img  = new Image();
            img.onload = () => {
              const saved = savedMap[name] || {};
              const entry = {
                name,
                url,
                _blobUrl: url,
                _localHandle: fh,
                shapes: saved.shapes || [],
                flags:  saved.flags  || {},
                bright: saved.bright || 0,
                cnt:    saved.cnt    || 0,
                _w: img.naturalWidth,
                _h: img.naturalHeight,
                _size: file.size,
              };
              added.push(entry);
              resolve();
            };
            img.onerror = resolve;
            img.src = url;
          } catch (e) { resolve(); }
        }
      })
    ));

    // Listeyi yeniden oluştur: mevcut sırayı koru + yeni dosyaları sona ekle
    S.files = [...kept, ...added];
    S.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    // Yeni videoları işle (daha önce yüklenmemiş olanlar)
    if (videoFiles.length && typeof window.showCancelBtn === 'function') window.showCancelBtn();
    for (const { name, handle: fh } of videoFiles) {
      if (window._abortOp) break;
      const alreadyLoaded = S.files.find(x => x._vidBase === name.replace(/\.[^/.]+$/, ''));
      try {
        const file = await fh.getFile();
        (S.videoFiles = S.videoFiles || {})[name.replace(/\.[^/.]+$/, '')] = file;   // hızlı tespit/takip
        if (alreadyLoaded) continue;
        await _extractVideoFrames(file, savedMeta);
      } catch(e) { console.error('Video yüklenemedi:', name, e); }
    }
    if (typeof window.hideCancelBtn === 'function') window.hideCancelBtn();

    // Aktif index'i güncelle
    if (S.idx >= 0 && S.files[S.idx]) {
      // idx hâlâ geçerli
    } else if (S.files.length > 0) {
      S.idx = 0;
    } else {
      S.idx = -1;
    }

    if (typeof rFL === 'function') rFL();
    if (S.files.length > 0 && typeof loadI === 'function') loadI(Math.min(S.idx, S.files.length - 1));
    if (typeof rCL === 'function') rCL();

    const removedCount = Object.keys(existingMap).filter(n => !newNames.has(n)).length;
    let msg = `Yenilendi: ${S.files.length} görsel`;
    if (added.length)   msg += `, +${added.length} yeni`;
    if (removedCount)   msg += `, -${removedCount} silindi`;
    toast(msg, added.length || removedCount ? 'success' : 'info');
  }

  async function _refreshServer() {
    const serverDir = S.project.serverDir;
    const url = ServerAI.getServerUrl();
    toast('Sunucu projesi yenileniyor…', 'info');

    try {
      const r = await fetch(`${url}/projects/open`, {
        method: 'POST',
        headers: ServerAI.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ project_dir: serverDir }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();

      // Mevcut annotation'ları koru
      const existingMap = {};
      S.files.forEach(f => { existingMap[f.name] = f; });
      if (S.idx >= 0 && S.files[S.idx]) {
        const cur = S.files[S.idx];
        cur.shapes = JSON.parse(JSON.stringify(S.shapes));
        cur.bright = S.bright;
        cur.cnt    = S.cnt;
        cur.flags  = JSON.parse(JSON.stringify(S.flags));
        existingMap[cur.name] = cur;
      }

      const savedMeta = (data.meta?.files) || [];
      const savedMap = {};
      savedMeta.forEach(f => { savedMap[f.name] = f; });

      const newImages = data.images || [];
      const newNames = new Set(newImages.map(i => i.name));

      const added = [];
      const kept  = [];

      await Promise.all(newImages.map(({ name, path }) =>
        new Promise(resolve => {
          if (existingMap[name]) {
            existingMap[name]._serverPath = path;
            kept.push(existingMap[name]);
            resolve();
          } else {
            const imgUrl = ServerAI.authImageUrl(`${url}/projects/image?path=${encodeURIComponent(path)}`);
            const img = new Image();
            img.onload = () => {
              const saved = savedMap[name] || {};
              added.push({
                name,
                url: imgUrl,
                _serverPath: path,
                shapes: saved.shapes || [],
                flags:  saved.flags  || {},
                bright: saved.bright || 0,
                cnt:    saved.cnt    || 0,
                _w: img.naturalWidth,
                _h: img.naturalHeight,
              });
              resolve();
            };
            img.onerror = resolve;
            img.src = imgUrl;
          }
        })
      ));

      S.files = [...kept, ...added];
      S.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

      if (S.idx < 0 || S.idx >= S.files.length) S.idx = S.files.length > 0 ? 0 : -1;

      if (typeof rFL === 'function') rFL();
      if (S.files.length > 0 && typeof loadI === 'function') loadI(Math.min(S.idx, S.files.length - 1));
      if (typeof rCL === 'function') rCL();

      const removedCount = Object.keys(existingMap).filter(n => !newNames.has(n)).length;
      let msg = `Yenilendi: ${S.files.length} görsel`;
      if (added.length)  msg += `, +${added.length} yeni`;
      if (removedCount)  msg += `, -${removedCount} silindi`;
      toast(msg, added.length || removedCount ? 'success' : 'info');

    } catch (e) {
      toast('Yenileme hatası: ' + e.message, 'error');
    }
  }

  // ── KAYDETME ──────────────────────────────────────

  /** Mevcut projeyi kaydet (lokal veya sunucu) */
  async function saveProject() {
    // Aktif görüntünün verilerini state'e aktar
    if (S.idx >= 0 && S.files[S.idx]) {
      S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
      S.files[S.idx].bright = S.bright;
      S.files[S.idx].cnt    = S.cnt;
      S.files[S.idx].flags  = JSON.parse(JSON.stringify(S.flags));
    }

    const projectData = _buildProjectData();

    if (S.project.mode === 'cloud') {
      if (typeof Auth !== 'undefined') await Auth.syncProjectData();
    } else if (S.project.mode === 'server' && S.project.serverDir) {
      await _saveToServer(projectData);
    } else if (S.project.mode === 'local' && S.project.dirHandle) {
      await _saveToLocalHandle(projectData);
    } else {
      // Proje klasörü tanımlı değil — indir
      _downloadProjectJson(projectData);
    }
  }

  function _buildProjectData() {
    const names = [...S.allLbls];                 // tüm etiketler (sıra = renk sırası)
    const colors = {};
    names.forEach(n => { try { if (typeof lc === 'function') colors[n] = lc(n); } catch (_) {} });

    const isVid = f => f._vidFrame != null || f._vidBase != null;
    const mode  = S.files.length ? (S.files.some(isVid) ? 'video' : 'image') : 'empty';
    const fpsEl = document.getElementById('track-fps');
    const pxEl  = document.getElementById('track-px');

    // Görüntü verisi yalnızca "Görüntü Verisiyle Kaydet" açıkken gömülür.
    const embed = !!S.saveData;
    let totalShapes = 0; const perLabel = {};
    const files = S.files.map(f => {
      const shapes = f.shapes || [];
      totalShapes += shapes.length;
      shapes.forEach(s => { const k = s.label || 'unlabeled'; perLabel[k] = (perLabel[k] || 0) + 1; });
      const o = {
        name:   f.name,
        _w:     f._w,
        _h:     f._h,
        shapes,
        flags:  f.flags  || {},
        bright: f.bright || 0,
        cnt:    f.cnt    || 0,
      };
      if (f._vidBase  != null) o._vidBase  = f._vidBase;
      if (f._vidFrame != null) o._vidFrame = f._vidFrame;
      if (f._vidTime  != null) o._vidTime  = f._vidTime;
      if (embed && f.url && f.url.startsWith('data:')) o.imageData = f.url.split(',')[1];
      return o;
    });

    const data = {
      type:    'LabelMeWebProject',
      version: '3.0',
      app:     'labelme-web-v9',
      name:    S.project.name || 'proje',
      savedAt: new Date().toISOString(),
      analysis: {
        mode,
        frameCount: S.files.filter(isVid).length,
        imageCount: S.files.filter(f => !isVid(f)).length,
        imagesEmbedded: embed,
      },
      casa: {
        fps:       +(fpsEl && fpsEl.value) || null,
        pixelSize: +(pxEl && pxEl.value)   || null,
      },
      labels:       { names, colors },
      flags:        S.allFlags,
      files,
      summary:      { fileCount: S.files.length, totalShapes, perLabel },
      // ── Geriye uyumluluk (v2.0 okuyucular) ──
      customLabels: names,
      allFlags:     S.allFlags,
    };

    // Takip + CASA sonuçları (varsa)
    const tracking = {};
    if (window.AI) {
      if (AI.getTrackingData)    { const td = AI.getTrackingData();    if (td && Object.keys(td).length) tracking.data = td; }
      if (AI.getTrackingResults) { const tr = AI.getTrackingResults(); if (tr && tr.cells && tr.cells.length) tracking.results = tr; }
    }
    if (Object.keys(tracking).length) {
      data.tracking = tracking;
      if (tracking.results) data.tracking_results = tracking.results;  // geri uyum
    }
    return data;
  }

  async function _saveToLocalHandle(data) {
    try {
      const pf = await S.project.dirHandle.getFileHandle('project.json', { create: true });
      const wr = await pf.createWritable();
      await wr.write(JSON.stringify(data, null, 2));
      await wr.close();
      setD(false);
      toast('Proje kaydedildi ✓', 'success');
    } catch (e) {
      toast('Kaydetme hatası: ' + e.message, 'error');
    }
  }

  async function _saveToServer(data) {
    if (S.project.dataDir) data.data_dir = S.project.dataDir;   // sunucu projesi: veri klasörü bağı korunur
    try {
      const r = await fetch(`${ServerAI.getServerUrl()}/projects/save`, {
        method: 'POST',
        headers: ServerAI.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ project_dir: S.project.serverDir, project: data }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setD(false);
      toast('Proje sunucuya kaydedildi ✓', 'success');
    } catch (e) {
      toast('Sunucu kaydetme hatası: ' + e.message, 'error');
    }
  }

  function _downloadProjectJson(data) {
    const a = document.createElement('a');
    a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(data, null, 2));
    a.download = (S.project.name || 'proje') + '.json';
    a.click();
    setD(false);
    toast('Proje JSON olarak indirildi', 'info');
  }

  // ── ETİKET YÖNETİMİ ──────────────────────────────

  function addCustomLabel(lbl) {
    lbl = lbl.trim();
    if (!lbl || S.allLbls.includes(lbl)) return false;
    S.allLbls.push(lbl);
    if (typeof rCL === 'function') rCL();
    setD();
    return true;
  }

  function removeCustomLabel(lbl) {
    const i = S.allLbls.indexOf(lbl);
    if (i < 0) return false;
    S.allLbls.splice(i, 1);
    delete lColors[lbl];
    if (typeof rCL === 'function') rCL();
    setD();
    return true;
  }

  function renameCustomLabel(oldLbl, newLbl) {
    newLbl = newLbl.trim();
    if (!newLbl) return false;
    const i = S.allLbls.indexOf(oldLbl);
    if (i < 0 || S.allLbls.includes(newLbl)) return false;
    S.allLbls[i] = newLbl;
    // Tüm şekilleri güncelle
    S.files.forEach(f => f.shapes.forEach(sh => { if (sh.label === oldLbl) sh.label = newLbl; }));
    S.shapes.forEach(sh => { if (sh.label === oldLbl) sh.label = newLbl; });
    if (lColors[oldLbl]) { lColors[newLbl] = lColors[oldLbl]; delete lColors[oldLbl]; }
    if (typeof rCL === 'function') rCL();
    if (typeof rSL === 'function') rSL();
    if (typeof render === 'function') render();
    setD();
    return true;
  }

  // ── MODAL ─────────────────────────────────────────

  function openModal() {
    const m = document.getElementById(MODAL_ID);
    if (m) m.classList.add('open');
  }

  function closeModal() {
    const m = document.getElementById(MODAL_ID);
    if (m) m.classList.remove('open');
  }

  // Sunucu dosya gezgini durumu
  let _browserPath  = '';
  let _browserItems = null;

  async function browseServer(path) {
    const base = ServerAI.getServerUrl();
    try {
      const r = await fetch(`${base}/projects/browse?path=${encodeURIComponent(path || '')}`, {
        headers: ServerAI.authHeaders(),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      _browserPath  = data.path;
      _browserItems = data;
      _renderBrowser();
    } catch (e) {
      const el = document.getElementById('proj-browser-content');
      if (el) el.innerHTML = `<div class="proj-browse-err">Bağlanılamadı: ${e.message}</div>`;
    }
  }

  function _renderBrowser() {
    const el = document.getElementById('proj-browser-content');
    if (!el || !_browserItems) return;

    const { path, parent, dirs, files, has_project } = _browserItems;
    const pathEl = document.getElementById('proj-browser-path');
    if (pathEl) pathEl.textContent = path;

    let html = '';
    if (parent !== null) {
      html += `<div class="pbitem pbup" onclick="Project._browse('${_esc(parent)}')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15,18 9,12 15,6"/></svg>
        ..
      </div>`;
    }
    const _h = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    dirs.forEach(d => {
      const n = (d.img_count || 0) + (d.video_count || 0);
      html += `<div class="pbitem pbdir" onclick="Project._browse('${_esc(d.path)}')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        ${_h(d.name)}${n ? `<span class="pbcount">${d.img_count || 0} görsel · ${d.video_count || 0} video</span>` : ''}
      </div>`;
    });
    (files || []).forEach(f => {
      html += `<div class="pbitem pbfile" title="${_h(f.name)}">${f.kind === 'video' ? '🎞' : '🖼'} ${_h(f.name)}<span class="pbcount">${((f.size || 0) / 1e6).toFixed(1)} MB</span></div>`;
    });
    if (!dirs.length && !(files || []).length) {
      html += `<div class="pbitem" style="color:var(--lbl4)">${parent ? 'Klasör boş' : 'Veri klasörü boş'}</div>`;
    }
    el.innerHTML = html;

    // Oluştur butonu: bu klasörde görsel/video varsa
    const selBtn = document.getElementById('proj-browser-select');
    if (selBtn) {
      const ni = _browserItems.img_count || 0, nv = _browserItems.video_count || 0;
      selBtn.disabled = !(ni + nv);
      selBtn.textContent = (ni + nv) ? `Bu Klasörden Proje Oluştur (${ni} görsel, ${nv} video)` : 'Bu Klasörde görsel/video yok';
    }
  }

  function _esc(s) { return (s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

  async function _openFromBrowser() {
    if (!_browserPath) return;
    closeModal();
    await createServerProject(_browserPath, _browserPath.split(/[\\/]/).pop());
  }

  // ── YARDIMCI ──────────────────────────────────────

  function _resetForNewProject() {
    if (typeof Player !== 'undefined') Player.pause();
    // Eski blob URL'leri temizle
    S.files.forEach(f => { if (f._blobUrl) URL.revokeObjectURL(f._blobUrl); });
    S.files   = [];
    S.idx     = -1;
    S.img     = null;
    S.shapes  = [];
    if (typeof resetHist === 'function') resetHist();
    S.project = { name: '', dir: '', dirHandle: null, serverDir: '', dataDir: '', mode: 'local', saved: false };
    setD(false);
    if (typeof rFL === 'function') rFL();
    if (typeof rSL === 'function') rSL();
    if (typeof rCL === 'function') rCL();
    if (typeof rInsp === 'function') rInsp();
    if (typeof rFLG === 'function') rFLG();
    if (typeof clearCanvas === 'function') clearCanvas();
    const es = document.getElementById('es');
    if (es) es.classList.remove('hidden');
    _updateEmptyState(false);
  }

  function _applyMeta(meta) {
    if (!meta) return;
    // Etiketleri projeden yükle (v3.0: labels.names, v2.0: customLabels)
    const saved = (meta.labels && meta.labels.names) || meta.customLabels || [];
    S.allLbls.length = 0;
    saved.forEach(l => { if (l) S.allLbls.push(l); });
    // Etiket renklerini geri yükle (round-trip)
    const colors = meta.labels && meta.labels.colors;
    if (colors && typeof window.seedLabelColors === 'function') window.seedLabelColors(colors);
    // Bayrakları güncelle (v3.0: flags, v2.0: allFlags)
    if (meta.flags)         S.allFlags = meta.flags;
    else if (meta.allFlags) S.allFlags = meta.allFlags;
    // Proje adı
    if (meta.name) S.project.name = meta.name;
    // CASA ayarları (fps / piksel boyutu)
    if (meta.casa) {
      const fpsEl = document.getElementById('track-fps');
      const pxEl  = document.getElementById('track-px');
      if (fpsEl && meta.casa.fps)       fpsEl.value = meta.casa.fps;
      if (pxEl  && meta.casa.pixelSize) pxEl.value  = meta.casa.pixelSize;
    }
  }

  function _afterLoad(meta) {
    S.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (typeof rFL === 'function') rFL();
    if (S.files.length > 0) {
      if (typeof loadI === 'function') loadI(0);
    } else {
      // Proje açık ama görsel yok — empty state'i güncelle
      _updateEmptyState(true);
    }
    if (typeof Player !== 'undefined') Player.syncVisibility();
    if (typeof rCL === 'function') rCL();
    // Başlık güncelle
    _updateTitle();
    // Takip/CASA kaydı varsa → şekillerden yörünge + metrik tablosunu yeniden kur
    if ((meta.tracking || meta.tracking_results) && window.AI && AI.processImportedTracking) {
      setTimeout(() => { try { AI.processImportedTracking(); } catch (_) {} }, 0);
    }
  }

  function _updateEmptyState(projectOpen) {
    const icon    = document.getElementById('es-icon');
    const title   = document.getElementById('es-title');
    const sub     = document.getElementById('es-sub');
    const btn     = document.getElementById('es-refresh-btn');
    if (!icon) return;
    if (projectOpen) {
      icon.textContent  = '';
      title.textContent = 'Klasörde Görsel Yok';
      sub.textContent   = 'Proje klasörüne görsel ekleyip "Görselleri Yenile" butonuna basın.';
      if (btn) btn.style.display = '';
    } else {
      icon.textContent  = '';
      title.textContent = 'Proje Aç';
      sub.textContent   = 'Lokal klasör veya sunucu üzerinden proje seçin';
      if (btn) btn.style.display = 'none';
    }
  }

  function _updateTitle() {
    const n = S.project.name || '';
    document.title = n ? `LabelMe — ${n}` : 'LabelMe';
    const badge = document.getElementById('proj-name-badge');
    if (badge) badge.textContent = n || '(Adsız Proje)';
  }

  // ── PUBLIC API ────────────────────────────────────
  return {
    openLocalFolder,
    openServerFolder,
    createServerProject,
    listServerProjects,
    saveProject,
    refreshProject,
    addCustomLabel,
    removeCustomLabel,
    renameCustomLabel,
    openModal,
    closeModal,
    browseServer,
    _browse: browseServer,
    _openFromBrowser,
    _updateTitle,
    buildProjectData: _buildProjectData,
    applyMeta: _applyMeta,
    afterLoad: _afterLoad,
    // Çalışma alanını sessizce sıfırla (onay/toast yok) — oturum değişiminde
    // (giriş/çıkış) önceki kullanıcının projesinin bellekte kalmasını önler.
    resetWorkspace: _resetForNewProject,
  };

})();
