/**
 * analysis.js — Analiz sekmesi (normal mod) + sunucuda saklanan analiz varsayılanları
 * ==================================================================================
 * Normal modda kullanıcı MODEL SEÇMEZ. Hangi tespit / sınıflandırma / segmentasyon
 * modelinin ve parametrelerin kullanılacağı uzman modundaki AI sekmesinden
 * ("Analiz Varsayılanları") bir kez ayarlanır ve sunucuda (/api/analysis-settings)
 * saklanır. Analiz sekmesindeki düğmeler bu ayarları yükler, AI modülündeki model
 * slotlarına uygular ve ilgili boru hattını (AI.pipeline*) çalıştırır.
 *
 * Bölümler (index.html #tab-analiz):
 *   1. Video / Hareket        → tespit + takip (+ CASA metrikleri)
 *   2. Görüntü: Tespit & Sınıflandırma → tespit+sınıflandırma | sadece tespit | sadece sınıflandırma
 *   3. Görüntü: Segmentasyon  → segmentasyon+sınıflandırma | sadece segmentasyon
 *   4. Raporlar               → hareket (CASA), morfoloji, segmentasyon grafik raporları + indirmeler
 */
const AnalysisSettings = (() => {
  const DEFAULTS = {
    detect_model: '', detect_conf: 0.30, track_fps: 10, px_um: 0.37,
    cls_model: '', cls_arch: 'auto', cls_batch: true, seg_model: '',
    track_method: 'bytetrack_sperm', track_new_thresh: null, track_match_thresh: null, track_buffer: null,
    detect_iou: null, detect_imgsz: 0, seg_threshold: 0.5, seg_min_area: 50, seg_simplify: 0.005,
    grade_vcl_min: 5, grade_vsl_a: 25, grade_str_min: 75,
  };
  const TRACK_LABELS = { none: 'takip yok (kare kare tespit)', bytetrack_sperm: 'ByteTrack (sperm)', bytetrack: 'ByteTrack', botsort: 'BoT-SORT', ocsort: 'OC-SORT', deepocsort: 'Deep OC-SORT', fasttrack: 'FastTrack', tracktrack: 'TrackTrack' };
  let _cfg = null;         // sunucudan yüklenen ayarlar
  let _models = [];        // sunucudaki model dosyaları
  let _warnings = [];
  let _loadedAt = 0;

  const $ = id => document.getElementById(id);
  const _url = () => (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '');
  const _hdr = (extra) => (typeof ServerAI !== 'undefined' ? ServerAI.authHeaders(extra || {}) : (extra || {}));

  /** Sunucudan ayarları çek (force=false ise 60 sn önbellek). */
  async function load(force = false) {
    if (!force && _cfg && (Date.now() - _loadedAt) < 60000) return _cfg;
    const r = await fetch(`${_url()}/api/analysis-settings`, { headers: _hdr(), credentials: 'include' });
    if (!r.ok) throw new Error(`Ayarlar alınamadı (${r.status})`);
    const d = await r.json();
    _cfg = Object.assign({}, DEFAULTS, d.settings || {});
    _models = d.models || [];
    _warnings = d.warnings || [];
    _loadedAt = Date.now();
    _renderSummary();
    return _cfg;
  }

  /** Ayarları sunucuya yaz (kısmi). */
  async function save(partial) {
    const r = await fetch(`${_url()}/api/analysis-settings`, {
      method: 'PUT', credentials: 'include',
      headers: _hdr({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(partial),
    });
    if (!r.ok) {
      let detail = `Kaydedilemedi (${r.status})`;
      try { const d = await r.json(); if (d.detail) detail = typeof d.detail === 'string' ? d.detail : JSON.stringify(d.detail); } catch (_) {}
      throw new Error(detail);
    }
    const d = await r.json();
    _cfg = Object.assign({}, DEFAULTS, d.settings || {});
    _models = d.models || [];
    _warnings = d.warnings || [];
    _loadedAt = Date.now();
    _renderSummary();
    return _cfg;
  }

  const get = () => _cfg || Object.assign({}, DEFAULTS);
  const models = () => _models.slice();
  const warnings = () => _warnings.slice();

  // ── Model filtreleri (ai.js _dxPopulateModels ile aynı kurallar) ──
  const low = s => (s || '').toLowerCase();
  const isDetect = m => low(m).endsWith('.pt') && !/unet|u_net|caps|evl|boya|morpholog/.test(low(m));
  const isCls    = m => low(m).endsWith('.pth') || (low(m).endsWith('.pt') && /capsnet|caps|evl|boya|morpholog/.test(low(m)));
  const isSeg    = m => /unet|u_net/.test(low(m));

  // ── Uzman AI sekmesi: "Analiz Varsayılanları" formu ──
  // Model klasöründeki TÜM dosyalar seçilebilir; ada göre "önerilen"ler üstte gruplanır,
  // kalanlar "Diğer modeller" grubunda listelenir (filtre değil, yalnız sıralama).
  function _fillSelect(id, filter, value) {
    const el = $(id); if (!el) return;
    const cur = value != null ? value : el.value;
    const rec = _models.filter(filter);
    const other = _models.filter(m => !filter(m));
    const opt = m => `<option value="${m}">${m.replace(/\.(pt|pth)$/i, '')}</option>`;
    let html = '<option value="">— seçilmedi —</option>';
    if (rec.length) html += `<optgroup label="Önerilen (${rec.length})">${rec.map(opt).join('')}</optgroup>`;
    if (other.length) html += `<optgroup label="Diğer modeller (${other.length})">${other.map(opt).join('')}</optgroup>`;
    el.innerHTML = html;
    // Kayıtlı model klasörde yoksa da seçili görünsün (uyarıyla)
    if (cur && !_models.includes(cur)) el.insertAdjacentHTML('beforeend', `<option value="${cur}">${cur} (bulunamadı)</option>`);
    el.value = cur || '';
  }

  function renderForm() {
    const c = get();
    _fillSelect('as-detect-model', isDetect, c.detect_model);
    _fillSelect('as-cls-model', isCls, c.cls_model);
    _fillSelect('as-seg-model', isSeg, c.seg_model);
    const conf = $('as-conf'); if (conf) { conf.value = Math.round((+c.detect_conf || 0.3) * 100); const v = $('as-conf-val'); if (v) v.textContent = conf.value + '%'; }
    const fps = $('as-fps'); if (fps) fps.value = c.track_fps;
    const px = $('as-px'); if (px) px.value = c.px_um;
    const arch = $('as-cls-arch'); if (arch) arch.value = c.cls_arch || 'auto';
    const batch = $('as-cls-batch'); if (batch) batch.checked = !!c.cls_batch;
    const setV = (id, v) => { const el = $(id); if (el) el.value = (v == null ? '' : v); };
    setV('as-iou', c.detect_iou); setV('as-imgsz', String(c.detect_imgsz || 0));
    setV('as-track-method', c.track_method || 'bytetrack_sperm');
    setV('as-track-new', c.track_new_thresh); setV('as-track-match', c.track_match_thresh); setV('as-track-buffer', c.track_buffer);
    setV('as-seg-thresh', c.seg_threshold); setV('as-seg-minarea', c.seg_min_area); setV('as-seg-simplify', c.seg_simplify);
    setV('as-grade-vcl', c.grade_vcl_min); setV('as-grade-vsl', c.grade_vsl_a); setV('as-grade-str', c.grade_str_min);
    const tp = $('as-track-params'); if (tp) tp.style.opacity = (c.track_method === 'none') ? '.5' : '1';
    const st = $('as-status');
    if (st) {
      const who = c.updated_by ? ` · son kayıt: ${c.updated_by}${c.updated_at ? ' (' + new Date(c.updated_at).toLocaleString('tr-TR') + ')' : ''}` : '';
      st.textContent = (_warnings.length ? '⚠ ' + _warnings.join(' ') : 'Sunucuda kayıtlı ayarlar yüklendi') + who;
    }
  }

  async function saveFromForm() {
    const st = $('as-status');
    const body = {
      detect_model: ($('as-detect-model') || {}).value || '',
      cls_model: ($('as-cls-model') || {}).value || '',
      seg_model: ($('as-seg-model') || {}).value || '',
      detect_conf: Math.min(0.99, Math.max(0.01, (+($('as-conf') || {}).value || 30) / 100)),
      track_fps: +($('as-fps') || {}).value || 10,
      px_um: +($('as-px') || {}).value || 0.37,
      cls_arch: ($('as-cls-arch') || {}).value || 'auto',
      cls_batch: !!(($('as-cls-batch') || {}).checked),
      track_method: ($('as-track-method') || {}).value || 'bytetrack_sperm',
      detect_imgsz: +(($('as-imgsz') || {}).value || 0),
      seg_threshold: +(($('as-seg-thresh') || {}).value || 0.5),
      seg_min_area: +(($('as-seg-minarea') || {}).value || 0),
      seg_simplify: +(($('as-seg-simplify') || {}).value || 0),
      grade_vcl_min: +(($('as-grade-vcl') || {}).value ?? 5), grade_vsl_a: +(($('as-grade-vsl') || {}).value ?? 25), grade_str_min: +(($('as-grade-str') || {}).value ?? 75),
    };
    // İsteğe bağlı sayısal alanlar: boş bırakılırsa yöntemin varsayılanı (sunucuda null saklanır)
    const optNum = (id) => { const v = parseFloat(($(id) || {}).value); return Number.isFinite(v) ? v : null; };
    body.detect_iou = optNum('as-iou'); body.track_new_thresh = optNum('as-track-new');
    body.track_match_thresh = optNum('as-track-match'); body.track_buffer = optNum('as-track-buffer');
    if (st) st.textContent = 'Kaydediliyor…';
    try {
      await save(body);
      renderForm();
      applyToAI();
      if (typeof toast === 'function') toast('Analiz varsayılanları sunucuya kaydedildi ✓', 'success');
    } catch (e) {
      if (st) st.textContent = 'Hata: ' + e.message;
      if (typeof toast === 'function') toast('Ayarlar kaydedilemedi: ' + e.message, 'error');
    }
  }

  /** Uzman modda o an seçili modelleri/parametreleri forma aktar (kaydetmez). */
  function takeCurrent() {
    if (typeof AI === 'undefined' || !AI.getModels) return;
    if (AI.getCurrentParams) {
      const p = AI.getCurrentParams();
      const setSel = (id, v) => { const el = $(id); if (el && v) { if (![...el.options].some(o => o.value === v)) el.insertAdjacentHTML('beforeend', `<option value="${v}">${v}</option>`); el.value = v; } };
      setSel('as-detect-model', p.detect_model); setSel('as-cls-model', p.cls_model); setSel('as-seg-model', p.seg_model);
      const setV = (id, v) => { const el = $(id); if (el) el.value = (v == null ? '' : v); };
      setV('as-conf', Math.round(p.detect_conf * 100)); const cv = $('as-conf-val'); if (cv) cv.textContent = Math.round(p.detect_conf * 100) + '%';
      setV('as-iou', p.detect_iou); setV('as-imgsz', String(p.detect_imgsz || 0));
      setV('as-track-method', p.track_method); setV('as-track-new', p.track_new_thresh); setV('as-track-match', p.track_match_thresh); setV('as-track-buffer', p.track_buffer);
      setV('as-fps', p.track_fps); setV('as-px', p.px_um); setV('as-cls-arch', p.cls_arch);
      const b = $('as-cls-batch'); if (b) b.checked = !!p.cls_batch;
      setV('as-seg-thresh', p.seg_threshold); setV('as-seg-minarea', p.seg_min_area); setV('as-seg-simplify', p.seg_simplify);
      setV('as-grade-vcl', p.grade_vcl_min); setV('as-grade-vsl', p.grade_vsl_a); setV('as-grade-str', p.grade_str_min);
      const st = $('as-status'); if (st) st.textContent = 'Mevcut seçimler forma alındı — kaydetmek için "Sunucuya Kaydet".';
      return;
    }
    const m = AI.getModels();
    const set = (id, v) => { const el = $(id); if (el && v) { if (![...el.options].some(o => o.value === v)) el.insertAdjacentHTML('beforeend', `<option value="${v}">${v}</option>`); el.value = v; } };
    set('as-detect-model', m.detect);
    set('as-cls-model', m.cls || m.morph);
    set('as-seg-model', m.seg);
    const conf = $('yolo-conf'); if (conf && $('as-conf')) { $('as-conf').value = conf.value; const v = $('as-conf-val'); if (v) v.textContent = conf.value + '%'; }
    const fps = $('track-fps'); if (fps && $('as-fps')) $('as-fps').value = fps.value;
    const px = $('track-px'); if (px && $('as-px')) $('as-px').value = px.value;
    if ($('as-cls-arch') && AI.getClsArch) $('as-cls-arch').value = AI.getClsArch();
    if ($('as-cls-batch') && AI.getClsSendMode) $('as-cls-batch').checked = AI.getClsSendMode() === 'batch';
    const st = $('as-status'); if (st) st.textContent = 'Mevcut seçimler forma alındı — kaydetmek için "Sunucuya Kaydet".';
  }

  /** Ayarları AI modülünün model slotlarına ve parametre alanlarına uygula. */
  function applyToAI() {
    if (typeof AI === 'undefined' || !AI.applyAnalysisSettings) return;
    AI.applyAnalysisSettings(get());
  }

  // ── Analiz sekmesi: yapılandırma özeti ──
  function _renderSummary() {
    const el = $('dx-config-summary'); if (!el) return;
    const c = get();
    const nm = v => v ? v.replace(/\.(pt|pth)$/i, '') : '<span class="dx-missing">ayarlanmadı</span>';
    el.innerHTML =
      `<span><b>Tespit</b> ${nm(c.detect_model)} · eşik %${Math.round((+c.detect_conf || 0) * 100)}</span>` +
      `<span><b>Sınıflandırma</b> ${nm(c.cls_model)}</span>` +
      `<span><b>Segmentasyon</b> ${nm(c.seg_model)}</span>` +
      `<span><b>Takip</b> ${TRACK_LABELS[c.track_method] || c.track_method}</span>` +
      `<span><b>Video</b> ${c.track_fps} FPS · ${c.px_um} µm/px</span>` +
      `<span><b>WHO</b> D: VCL&lt;${c.grade_vcl_min} · A/B: VSL ${c.grade_vsl_a} · STR&gt;${c.grade_str_min}%</span>` +
      (_warnings.length ? `<span class="dx-missing">⚠ ${_warnings.join(' ')}</span>` : '');
    const vb = $('dx-video-btn');
    if (vb) vb.textContent = (c.track_method === 'none') ? 'Kare Kare Tespit (takip kapalı)' : 'Tespit + Takip (Hareket Analizi)';
  }

  // ── Model dosyası yönetimi (uzman AI sekmesi; yükleme/silme yalnız admin) ──
  function _fmtSize(b) { return b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB'; }

  async function renderModelList() {
    const host = $('as-model-list'); if (!host) return;
    let d;
    try {
      const r = await fetch(`${_url()}/api/models/detail`, { headers: _hdr(), credentials: 'include' });
      if (!r.ok) throw new Error(`(${r.status})`);
      d = await r.json();
    } catch (e) { host.innerHTML = `<div class="ai-status">Model listesi alınamadı ${e.message}</div>`; return; }
    const isAdmin = (typeof Auth !== 'undefined' && Auth.user && Auth.user.role === 'admin');
    const hint = $('as-upload-hint');
    if (hint) hint.textContent = d.writable ? `Klasör: ${d.model_dir}` : `⚠ Klasör yazılabilir değil: ${d.model_dir}`;
    _models = d.models.map(m => m.name);
    host.innerHTML = d.models.length
      ? `<table class="as-model-tbl"><tbody>${d.models.map(m =>
          `<tr><td title="${m.name}">${m.name}</td><td class="sz">${_fmtSize(m.size)}</td>` +
          (isAdmin ? `<td class="del"><button class="ai-btn sec" title="Sil" onclick="asDeleteModel('${m.name.replace(/'/g, "\\'")}')">✕</button></td>` : '') +
          `</tr>`).join('')}</tbody></table>`
      : '<div class="ai-status">Klasörde model yok</div>';
    renderForm();
  }

  function uploadModel(file, overwrite = false) {
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      fd.append('file', file, file.name);
      fd.append('overwrite', overwrite ? 'true' : 'false');
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${_url()}/api/models/upload`);
      const h = _hdr({}); Object.keys(h).forEach(k => xhr.setRequestHeader(k, h[k]));
      xhr.withCredentials = true;
      const bar = $('as-upload-prog'), st = $('as-upload-status');
      xhr.upload.onprogress = e => { if (e.lengthComputable && bar) bar.style.width = Math.round(e.loaded / e.total * 100) + '%'; if (st && e.lengthComputable) st.textContent = `Yükleniyor… ${_fmtSize(e.loaded)} / ${_fmtSize(e.total)}`; };
      xhr.onload = () => {
        let d = {}; try { d = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(d);
        else reject(Object.assign(new Error(d.detail || `Sunucu hatası ${xhr.status}`), { status: xhr.status }));
      };
      xhr.onerror = () => reject(new Error('Ağ hatası'));
      xhr.send(fd);
    });
  }

  async function uploadFromInput() {
    const inp = $('as-upload-file'); const st = $('as-upload-status'); const bar = $('as-upload-prog');
    if (!inp || !inp.files || !inp.files.length) { toast('Önce bir .pt/.pth dosyası seçin.', 'warn'); return; }
    const btn = $('as-upload-btn'); if (btn) btn.disabled = true;
    let done = 0;
    for (const file of Array.from(inp.files)) {
      if (bar) bar.style.width = '0%';
      if (st) st.textContent = `Yükleniyor: ${file.name}`;
      try {
        try { await uploadModel(file, false); }
        catch (e) {
          if (e.status === 409 && confirm(`"${file.name}" sunucuda zaten var. Üzerine yazılsın mı?`)) await uploadModel(file, true);
          else throw e;
        }
        done++;
        toast(`${file.name} yüklendi ✓`, 'success');
      } catch (e) {
        if (st) st.textContent = `Hata (${file.name}): ${e.message}`;
        toast(`${file.name}: ${e.message}`, 'error');
      }
    }
    if (bar) bar.style.width = '0%';
    if (st && done) st.textContent = `${done} model yüklendi`;
    inp.value = '';
    const nm = $('as-upload-name'); if (nm) nm.textContent = 'dosya seçilmedi';
    if (btn) btn.disabled = true;
    await renderModelList();
    if (typeof AI !== 'undefined' && AI.populateModelSelectors) { try { AI.populateModelSelectors(); } catch (_) {} }
  }

  async function deleteModel(name) {
    if (!confirm(`"${name}" sunucudan silinsin mi? Bu işlem geri alınamaz.`)) return;
    try {
      const r = await fetch(`${_url()}/api/models/${encodeURIComponent(name)}`, { method: 'DELETE', headers: _hdr(), credentials: 'include' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || `(${r.status})`);
      toast(`${name} silindi`, 'success');
    } catch (e) { toast(`Silinemedi: ${e.message}`, 'error'); }
    await renderModelList();
    if (typeof AI !== 'undefined' && AI.populateModelSelectors) { try { AI.populateModelSelectors(); } catch (_) {} }
  }

  return { load, save, get, models, warnings, renderForm, saveFromForm, takeCurrent, applyToAI, DEFAULTS,
           renderModelList, uploadFromInput, deleteModel };
})();


/* ─────────────────────────────────────────────────────────────────────────────
 * Analiz sekmesi eylemleri (normal mod)
 * ───────────────────────────────────────────────────────────────────────────*/
const Analysis = (() => {
  const $ = id => document.getElementById(id);
  const status = (msg) => { const el = $('dx-analyze-status'); if (el) el.textContent = msg; };

  /** Kapsam: 'current' (mevcut görüntü) | 'all' (dosya listesindeki tümü) */
  function scope() {
    const el = document.querySelector('input[name="dx-scope"]:checked');
    return el ? el.value : 'all';
  }

  /** Ortak ön koşullar: sunucu bağlı, ayarlar yüklü ve AI slotlarına uygulanmış. */
  async function _prepare(required) {
    if (typeof ServerAI === 'undefined' || !ServerAI.isConnected()) {
      // Bağlantıyı sessizce dene (sayfa yeni açıldıysa)
      try { await ServerAI.checkConnection(); } catch (_) {}
      if (!ServerAI.isConnected()) {
        status('Sunucuya bağlanılamadı');
        toast('Python sunucusuna bağlanılamadı. Uzman Modu → AI → "Bağlan" ile kontrol edin.', 'error');
        return null;
      }
    }
    let cfg;
    try { cfg = await AnalysisSettings.load(); }
    catch (e) { status('Ayarlar alınamadı: ' + e.message); toast('Analiz ayarları alınamadı: ' + e.message, 'error'); return null; }
    const missing = [];
    if (required.includes('detect') && !cfg.detect_model) missing.push('Tespit modeli');
    if (required.includes('cls') && !cfg.cls_model) missing.push('Sınıflandırma modeli');
    if (required.includes('seg') && !cfg.seg_model) missing.push('Segmentasyon modeli');
    if (missing.length) {
      const msg = `${missing.join(' ve ')} ayarlanmamış. Uzman Modu → AI → "Analiz Varsayılanları" bölümünden seçip kaydedin.`;
      status(msg); toast(msg, 'warn');
      return null;
    }
    AnalysisSettings.applyToAI();
    if (!S.files.length) { status('Önce dosya ekleyin'); toast('Önce video veya görüntü ekleyin.', 'warn'); return null; }
    return cfg;
  }

  async function _run(label, required, fn) {
    const cfg = await _prepare(required);
    if (!cfg) return;
    status(`${label} çalışıyor…`);
    try {
      await fn(cfg);
      status(`${label} tamamlandı ✓`);
    } catch (e) {
      console.error(label, e);
      status('Hata: ' + (e.message || e));
      toast(`${label} hatası: ${e.message || e}`, 'error');
    }
    if (typeof AI !== 'undefined' && AI.dxRefreshPanel) AI.dxRefreshPanel();
    _refreshReportButtons();
  }

  // 1) Video / Hareket: tespit + takip (+ CASA)
  const video = () => _run('Hareket analizi', ['detect'], (cfg) =>
    (cfg.track_method === 'none') ? AI.pipelineDetect('all') : AI.runTrack());

  // 2) Görüntü: tespit & sınıflandırma
  const detectClassify = () => _run('Tespit + Sınıflandırma', ['detect', 'cls'], () => AI.pipelineDetectClassify(scope()));
  const detectOnly     = () => _run('Tespit', ['detect'], () => AI.pipelineDetect(scope()));
  const classifyOnly   = () => _run('Sınıflandırma (tüm görüntü)', ['cls'], () => AI.pipelineClassifyWhole(scope()));

  // 3) Görüntü: segmentasyon
  const segClassify = () => _run('Segmentasyon + Sınıflandırma', ['seg', 'cls'], () => AI.pipelineSegClassify(scope()));
  const segOnly     = () => _run('Segmentasyon', ['seg'], () => AI.pipelineSeg(scope()));

  // 4) Raporlar
  function reportMotion() {
    if (!AI.isCasaReady || !AI.isCasaReady()) { toast('Önce hareket analizi çalıştırın.', 'warn'); return; }
    AI.openReportModal();
  }
  function reportMorph() { if (typeof openMorphReport === 'function') openMorphReport('project'); }
  function reportDetect() { if (typeof DetReport !== 'undefined') DetReport.openReport(); }
  function reportSeg() { if (typeof SegReport !== 'undefined') SegReport.openReport(); }

  function _refreshReportButtons() {
    const casa = !!(AI.isCasaReady && AI.isCasaReady());
    const b1 = $('dx-rep-motion'); if (b1) b1.classList.toggle('dx-btn-dim', !casa);
    let cls = 0, seg = 0;
    for (const f of S.files) for (const sh of (f.shapes || [])) { if (sh.cls) cls++; if (sh.src === 'seg' || sh.label === 'Segment') seg++; }
    const b2 = $('dx-rep-morph'); if (b2) b2.classList.toggle('dx-btn-dim', !cls);
    const b3 = $('dx-rep-seg'); if (b3) b3.classList.toggle('dx-btn-dim', !seg);
    let det = 0; for (const f of S.files) for (const sh of (f.shapes || [])) { if (sh.type === 'rectangle' && (sh.src === 'yolo' || sh.src === 'track' || sh.conf != null)) det++; }
    const b4 = $('dx-rep-detect'); if (b4) b4.classList.toggle('dx-btn-dim', !det);
  }

  /** Sayfa açılışında / giriş sonrası: ayarları yükle ve özeti göster (sessiz). */
  async function init() {
    try {
      if (typeof ServerAI !== 'undefined' && !ServerAI.isConnected()) await ServerAI.checkConnection();
      await AnalysisSettings.load(true);
      AnalysisSettings.applyToAI();
      AnalysisSettings.renderForm();
      try { await AnalysisSettings.renderModelList(); } catch (_) {}
    } catch (_) { /* giriş yapılmamış olabilir */ }
    _refreshReportButtons();
  }

  return { scope, video, detectClassify, detectOnly, classifyOnly, segClassify, segOnly,
           reportMotion, reportMorph, reportSeg, reportDetect, refreshReportButtons: _refreshReportButtons, init };
})();

// Uzman AI sekmesi form olayları (index.html onclick)
const asSaveSettings  = () => AnalysisSettings.saveFromForm();
const asTakeCurrent   = () => AnalysisSettings.takeCurrent();
const asUploadModel  = () => AnalysisSettings.uploadFromInput();
const asFileChosen   = (inp) => { const n = document.getElementById('as-upload-name'); const b = document.getElementById('as-upload-btn'); const files = Array.from(inp.files || []); if (n) n.textContent = files.length ? (files.length === 1 ? files[0].name : `${files.length} dosya`) + ` (${(files.reduce((a, f) => a + f.size, 0) / 1e6).toFixed(1)} MB)` : 'dosya seçilmedi'; if (b) b.disabled = !files.length; };
const asDeleteModel  = (n) => AnalysisSettings.deleteModel(n);
const asReloadSettings = async () => { try { await AnalysisSettings.load(true); AnalysisSettings.renderForm(); AnalysisSettings.applyToAI(); try { await AnalysisSettings.renderModelList(); } catch (_) {} toast('Ayarlar sunucudan yenilendi', 'success'); } catch (e) { toast('Ayarlar alınamadı: ' + e.message, 'error'); } };
window.AnalysisSettings = AnalysisSettings;
window.Analysis = Analysis;
