/* ================================================================
   MORFOLOJİ RAPORLAMA MODÜLÜ
   ================================================================
   Amaç: Mevcut morfolojik sınıflandırma sonuçlarını (ai.js → sh.cls)
   GÖRÜNTÜ (oküler alan) ve PROJE bazında toplulaştırıp kullanıcıya
   rapor sunmak. Sınıflandırma pipeline'ı DEĞİŞMEZ — bu modül yalnız
   var olan sonuçları okur, sayar, gösterir ve dışa aktarır.

   Bağımlılıklar (hepsi zaten yüklü): S (state.js, global), Chart (CDN),
   XLSX (SheetJS, CDN). Backend'e hiç istek atmaz.

   Veri kaynağı: her şekildeki sh.cls = {idx, name, conf} alanı
   (ai.js _applyClsResult ile yazılır). cls'i olmayan kutular
   "sınıflandırılmamış" sayılır (dağılıma karışmaz).

   TASARIM: Rapor, CASA ile paylaşılan #report-modal'ı ARTIK kullanmaz.
   Kendine ait, izole #morph-modal DOM'unu + scoped CSS'i çalışma
   anında bir kez enjekte eder ("Specimen Ink" token'larıyla uyumlu,
   açık/koyu temaya duyarlı). Böylece CASA raporu hiç etkilenmez.
================================================================ */

const MorphReport = (() => {

  // GENEL (varsayılan) 18 morfolojik sınıf — Türkçe alfabetik = torchvision ImageFolder
  // varsayılan indekslemesi. Yalnız modele özel sınıf dosyası (sunucuda <model>.classes.txt)
  // OLMAYAN modeller için kullanılır; farklı sırayla eğitilmiş modellerin adı sınıflandırma
  // anında şekle yazılır (sh.cls.name). Bu yüzden rapor İNDEKSE DEĞİL ADA göre toplar.
  const CLASS_NAMES = [
    'Amorf Baş',            // 0
    'Asimetrik Giriş Boyun',// 1
    'Bükük Kuyruk',         // 2
    'Bükük Boyun',          // 3
    'Dar Akrozom Alanı',    // 4
    'Kalın Giriş Boyun',    // 5
    'Konik Baş',            // 6
    'Kısa Kuyruk',          // 7
    'Kıvrımlı Kuyruk',      // 8
    'Normal',               // 9
    'Piriform Baş',         // 10
    'Uzun Kuyruk',          // 11
    'Vakuollü',             // 12
    'Yuvarlak Baş',         // 13
    'Çift Kuyruk',          // 14
    'Çift Baş',             // 15
    'İnce Giriş Boyun',     // 16
    'İğne Baş',             // 17
  ];

  const className = idx =>
    (idx != null && CLASS_NAMES[idx] != null) ? CLASS_NAMES[idx] : String(idx);

  // Şeklin sınıf adı: sınıflandırma anında yazılan ad; (eski kayıtlarda) yoksa genel listeden.
  const _clsName = cls => (cls.name != null && cls.name !== '') ? String(cls.name) : className(cls.idx);
  // "Normal" sınıfı ada göre bulunur (indeksi modele göre değişir).
  const _isNormal = name => String(name).trim().toLocaleLowerCase('tr') === 'normal';
  const _normalCount = counts => Object.keys(counts).reduce((a, k) => a + (_isNormal(k) ? counts[k] : 0), 0);
  // Renk: genel listedeki adlar eski sabit rengini korur; diğer adlar addan türetilen kararlı renk alır.
  const _colorIdx = name => {
    const i = CLASS_NAMES.indexOf(name);
    if (i >= 0) return i;
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h;
  };
  // Etkin sınıflandırıcının olası sınıf sayısı (modele özel liste varsa o, yoksa genel liste).
  const _possibleClassCount = () => {
    try {
      const l = (typeof AI !== 'undefined' && AI.getClsClasses) ? AI.getClsClasses() : null;
      if (l && l.length) return l.length;
    } catch (_) {}
    return CLASS_NAMES.length;
  };

  // 18 sınıf için ayırt edilebilir renk paleti (grafikler için sabit).
  const PALETTE = [
    '#e74c3c', '#e67e22', '#f1c40f', '#f39c12', '#d35400', '#c0392b',
    '#9b59b6', '#8e44ad', '#2980b9', '#2ecc71', '#3498db', '#1abc9c',
    '#16a085', '#27ae60', '#34495e', '#7f8c8d', '#bf5af2', '#e84393',
  ];
  const color = idx => PALETTE[idx % PALETTE.length];

  // ── Şekil kaynağı: aktif dosya için canlı S.shapes, diğerleri için f.shapes ──
  function _filesWithShapes() {
    const out = [];
    if (Array.isArray(S.files) && S.files.length) {
      S.files.forEach((f, i) => {
        const shapes = (i === S.idx && Array.isArray(S.shapes)) ? S.shapes : (f.shapes || []);
        out.push({ name: f.name || `Görüntü ${i + 1}`, shapes });
      });
    } else if (Array.isArray(S.shapes) && S.shapes.length) {
      // Tek görüntü / proje dosya listesi yoksa
      out.push({ name: (S.project && S.project.name) || 'Görüntü', shapes: S.shapes });
    }
    return out;
  }

  /**
   * Sınıf dağılımını görüntü + proje düzeyinde toplulaştır.
   * @param {'project'|'current'} scope
   * @returns {{
   *   perImage: Array<{name, counts:Object, total, unclassified}>,
   *   project: {counts:Object, total, unclassified},
   *   imagesWithCells: number
   * }}
   */
  function buildMorphDistribution(scope = 'project') {
    let files = _filesWithShapes();
    if (scope === 'current' && Array.isArray(S.files) && S.files.length) {
      const i = S.idx;
      const shapes = (Array.isArray(S.shapes) ? S.shapes : (S.files[i] && S.files[i].shapes) || []);
      files = [{ name: (S.files[i] && S.files[i].name) || `Görüntü ${i + 1}`, shapes }];
    }

    const perImage = [];
    const projCounts = Object.create(null);
    let projTotal = 0, projUncls = 0, imagesWithCells = 0;

    for (const f of files) {
      const counts = Object.create(null);
      let total = 0, uncls = 0;
      for (const sh of (f.shapes || [])) {
        if (sh && sh.cls && sh.cls.idx != null) {
          const key = _clsName(sh.cls);          // sayım anahtarı sınıf ADI
          counts[key] = (counts[key] || 0) + 1;
          total++;
          projCounts[key] = (projCounts[key] || 0) + 1;
          projTotal++;
        } else if (sh && sh.type === 'rectangle') {
          // Kutu var ama sınıflandırılmamış (ör. ham YOLO 'sperm').
          uncls++; projUncls++;
        }
      }
      if (total > 0) {
        imagesWithCells++;
        perImage.push({ name: f.name, counts, total, unclassified: uncls });
      }
    }

    return {
      perImage,
      project: { counts: projCounts, total: projTotal, unclassified: projUncls },
      imagesWithCells,
    };
  }

  // Sınıfları (ada göre) adete göre azalan sıralar (0 olanlar hariç). idx yalnız renk içindir.
  function _sortedClasses(counts) {
    return Object.keys(counts)
      .map(k => ({ idx: _colorIdx(k), name: k, count: counts[k] }))
      .filter(c => c.count > 0)
      .sort((a, b) => b.count - a.count);
  }

  // ── TEMA-DUYARLI RENK OKUMA ────────────────────────────────────────
  // Chart.js CSS değişkenlerini okuyamaz; render anında hesaplanır.
  function _cv(name, fallback) {
    try {
      const v = getComputedStyle(document.body).getPropertyValue(name).trim();
      return v || fallback;
    } catch (_) { return fallback; }
  }
  // Plugin'ler çizim anında bu modül-değişkenlerini okur (openReport ayarlar).
  let _cText = '#8e8e93', _cGrid = 'rgba(120,178,192,0.12)';
  // Canvas ctx.font CSS var() çözemez → literal mono yığını kullan.
  const _MONO = "'IBM Plex Mono','SF Mono',ui-monospace,monospace";

  // ── İZOLE MODAL: kendi DOM'u + scoped stil (CASA #report-modal'a DOKUNMAZ) ──
  let _modalBuilt = false;
  function _ensureModal() {
    if (_modalBuilt) return;
    _modalBuilt = true;

    // Stiller artık css/style.css içinde paylaşılan .rpt-* sınıflarında
    // (CASA modalıyla tek kaynak). Bu modül yalnız DOM'u kurar.

    const modal = document.createElement('div');
    modal.id = 'morph-modal';
    modal.className = 'rpt-modal';
    modal.innerHTML = `
      <div class="rpt-panel" role="dialog" aria-modal="true" aria-label="Morfoloji Raporu">
        <div class="rpt-head">
          <div style="min-width:0">
            <div class="rpt-eyebrow">Morfoloji · Sınıf Dağılımı</div>
            <h2 id="rpt-title">Morfoloji Raporu</h2>
            <div class="rpt-sub" id="rpt-subtitle"></div>
          </div>
          <div class="rpt-tools"><button class="rpt-x rpt-png" onclick="exportReportPNG(this)" aria-label="PNG kaydet" title="Raporu PNG olarak kaydet">⤓</button><button class="rpt-x" id="rpt-close" aria-label="Kapat" title="Kapat (Esc)">✕</button></div>
        </div>
        <div class="rpt-body">
          <div class="rpt-kpis" id="rpt-kpis"></div>
          <div class="rpt-grid">
            <div class="rpt-card"><h3>Sınıf Dağılımı</h3><div class="rpt-chartbox"><canvas id="rpt-pie"></canvas></div></div>
            <div class="rpt-card"><h3>Sınıf Başına Hücre Adedi</h3><div class="rpt-chartbox"><canvas id="rpt-bar"></canvas></div></div>
          </div>
          <div class="rpt-tables" id="rpt-tables"></div>
        </div>
      </div>`;
    document.body.appendChild(modal);

    modal.addEventListener('click', e => { if (e.target === modal) closeReport(); });
    modal.querySelector('#rpt-close').addEventListener('click', closeReport);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const m = document.getElementById('morph-modal');
        if (m && m.classList.contains('open')) closeReport();
      }
    });
  }

  function _destroyCharts() {
    ['rpt-pie', 'rpt-bar'].forEach(id => {
      const c = Chart.getChart(id);
      if (c) c.destroy();
    });
  }

  function closeReport() {
    const m = document.getElementById('morph-modal');
    if (m) m.classList.remove('open');
    _destroyCharts();
  }

  // ── GÖRSEL RAPOR (izole #morph-modal) ──────────────────────────────
  function openReport(scope = 'project') {
    const dist = buildMorphDistribution(scope);
    if (dist.project.total === 0) {
      const msg = 'Raporlanacak sınıflandırılmış hücre yok. Önce "Tüm Şekilleri Sınıflandır" çalıştırın.';
      if (typeof toast === 'function') toast(msg, 'warn'); else alert(msg);
      return;
    }

    _ensureModal();
    // Tema renklerini render öncesi yakala (plugin'ler bunları okur).
    _cText = _cv('--lbl2', '#8e8e93');
    _cGrid = _cv('--sep', 'rgba(120,178,192,0.12)');

    const classes = _sortedClasses(dist.project.counts);
    const total = dist.project.total;
    const top = classes[0];
    const normalCount = _normalCount(dist.project.counts);

    const modal = document.getElementById('morph-modal');
    modal.classList.add('open');
    document.getElementById('rpt-subtitle').textContent =
      `${dist.imagesWithCells} oküler alan · ${total} sınıflandırılmış hücre · ${classes.length} morfolojik sınıf`;

    // ── KPI bandı ──
    _renderKPIs({ total, imagesWithCells: dist.imagesWithCells, classCount: classes.length,
      top, normalCount, unclassified: dist.project.unclassified });

    // ── Grafik 1: Pasta (sınıf dağılımı) ──
    _renderChart('rpt-pie', 'pie', {
      labels: classes.map(c => `${c.name} (${c.count})`),
      datasets: [{
        data: classes.map(c => c.count),
        backgroundColor: classes.map(c => color(c.idx)),
        borderColor: _cv('--bg2', '#111d25'),
        borderWidth: 2,
      }],
    }, {
      maintainAspectRatio: false,
      layout: { padding: 4 },
      plugins: {
        legend: {
          position: 'right',
          labels: { color: _cText, boxWidth: 11, boxHeight: 11, padding: 8, font: { size: 10.5 } },
        },
      },
    }, [_piePctPlugin]);

    // ── Grafik 2: Yatay bar (sınıf başına adet) — taşma-güvenli etiketler ──
    _renderChart('rpt-bar', 'bar', {
      labels: classes.map(c => c.name),
      datasets: [{
        label: 'Adet',
        data: classes.map(c => c.count),
        backgroundColor: classes.map(c => color(c.idx)),
        borderRadius: 5,
        borderSkipped: false,
        maxBarThickness: 26,
      }],
    }, {
      maintainAspectRatio: false,
      indexAxis: 'y',
      // Sağda etiket için nefes payı bırak (en uzun bar kırpılmasın).
      layout: { padding: { right: 30 } },
      plugins: { legend: { display: false }, tooltip: { enabled: true } },
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0, color: _cText }, grid: { color: _cGrid } },
        y: { ticks: { color: _cText, font: { size: 11 } }, grid: { display: false } },
      },
    }, [_barValuePlugin]);

    // ── Tablolar ──
    document.getElementById('rpt-tables').innerHTML =
      _classSummaryTable(classes, total) + _perImageTable(dist);
  }

  function _renderKPIs({ total, imagesWithCells, classCount, top, normalCount, unclassified }) {
    const normalPct = total ? (normalCount / total * 100) : 0;
    const topPct = total ? (top.count / total * 100) : 0;
    const cards = [
      { lbl: 'Toplam Hücre', val: total, sub: `${imagesWithCells} oküler alan` },
      { lbl: 'Sınıf Çeşidi', val: classCount, sub: `${_possibleClassCount()} olası sınıf` },
      { cls: 'k-green', lbl: 'Normal Morfoloji',
        val: `%${normalPct.toFixed(1)}`, sub: `${normalCount} / ${total} hücre` },
      { lbl: 'Baskın Sınıf',
        valHtml: `<span class="rpt-swatch" style="display:inline-block;vertical-align:middle;background:${color(top.idx)}"></span>${_esc(top.name)}`,
        valSmall: true, sub: `${top.count} adet · %${topPct.toFixed(1)}` },
    ];
    if (unclassified > 0) {
      cards.push({ cls: 'k-amber', lbl: 'Sınıflandırılmamış',
        val: unclassified, sub: 'kutu var, sınıf yok' });
    }
    document.getElementById('rpt-kpis').innerHTML = cards.map(c => {
      const valStyle = (c.valSmall || c.valHtml) ? ' style="font-size:15px;font-weight:640"' : '';
      const val = c.valHtml || _esc(String(c.val));
      return `<div class="rpt-kpi ${c.cls || ''}">
        <div class="k-lbl">${_esc(c.lbl)}</div>
        <div class="k-val"${valStyle}>${val}</div>
        <div class="k-sub">${_esc(c.sub)}</div>
      </div>`;
    }).join('');
  }

  function _classSummaryTable(classes, total) {
    const max = classes.length ? classes[0].count : 1;
    const rows = classes.map(c => {
      const pct = c.count / total * 100;
      return `<tr>
        <td><div class="rpt-name"><span class="rpt-swatch" style="background:${color(c.idx)}"></span>${_esc(c.name)}</div></td>
        <td class="num">${c.count}</td>
        <td>
          <div class="rpt-barcell">
            <div class="rpt-track"><div class="rpt-fill" style="width:${(c.count / max * 100).toFixed(1)}%;background:${color(c.idx)}"></div></div>
            <span class="rpt-pct">%${pct.toFixed(1)}</span>
          </div>
        </td></tr>`;
    }).join('');
    return `<div class="rpt-tsec">
      <h3>Sınıf Özeti — Proje Toplamı</h3>
      <div class="rpt-tablewrap"><table class="rpt-tbl">
        <thead><tr><th>Sınıf</th><th class="num">Adet</th><th>Oran</th></tr></thead>
        <tbody>${rows}
          <tr class="total"><td>TOPLAM</td><td class="num">${total}</td><td><span class="rpt-pct" style="color:var(--lbl)">%100</span></td></tr>
        </tbody></table></div></div>`;
  }

  function _perImageTable(dist) {
    if (dist.perImage.length <= 1) return ''; // tek görüntüde anlamsız
    const rows = dist.perImage.map(img => {
      const c = _sortedClasses(img.counts);
      const topTxt = c.length
        ? `<div class="rpt-name"><span class="rpt-swatch" style="background:${color(c[0].idx)}"></span>${_esc(c[0].name)} <span style="color:var(--lbl3)">(${c[0].count})</span></div>`
        : '—';
      const unclsTxt = img.unclassified > 0 ? String(img.unclassified) : '—';
      return `<tr>
        <td>${_esc(img.name)}</td>
        <td class="num">${img.total}</td>
        <td class="num">${unclsTxt}</td>
        <td>${topTxt}</td></tr>`;
    }).join('');
    return `<div class="rpt-tsec">
      <h3>Oküler Alan (Görüntü) Bazında</h3>
      <div class="rpt-tablewrap"><table class="rpt-tbl">
        <thead><tr><th>Görüntü</th><th class="num">Hücre</th><th class="num">Sınıfsız</th><th>Baskın Sınıf</th></tr></thead>
        <tbody>${rows}</tbody></table></div></div>`;
  }

  // ── Grafik yardımcıları ────────────────────────────────────────────
  function _renderChart(id, type, data, options = {}, plugins = []) {
    const existing = Chart.getChart(id);   // önceki morf grafiğini temizle
    if (existing) existing.destroy();
    const ctx = document.getElementById(id).getContext('2d');
    new Chart(ctx, {
      type, data, plugins,
      options: { responsive: true, ...options },
    });
  }

  const _piePctPlugin = {
    id: 'piePctMorph',
    afterDatasetsDraw(chart) {
      const ds = chart.data.datasets[0];
      if (!ds) return;
      const total = ds.data.reduce((a, b) => a + b, 0) || 1;
      const meta = chart.getDatasetMeta(0);
      const ctx = chart.ctx;
      meta.data.forEach((arc, i) => {
        const v = ds.data[i];
        if (!v) return;
        const pct = v / total * 100;
        if (pct < 4) return;             // küçük dilimlerde etiket yazma (okunmaz)
        const pos = arc.tooltipPosition();
        ctx.save();
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = 'rgba(0,0,0,.35)';
        ctx.lineWidth = 3;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `bold 11px ${_MONO}`;
        ctx.strokeText(`%${pct.toFixed(0)}`, pos.x, pos.y);
        ctx.fillText(`%${pct.toFixed(0)}`, pos.x, pos.y);
        ctx.restore();
      });
    },
  };

  // Yatay bar değer etiketi — TAŞMA-GÜVENLİ:
  // etiket grafik alanına sığıyorsa çubuğun SAĞINA, sığmıyorsa (en uzun bar)
  // çubuğun İÇİNE (sağ hizalı, beyaz) çizilir → hiçbir zaman kırpılmaz.
  const _barValuePlugin = {
    id: 'barValueMorph',
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      const area = chart.chartArea;
      const meta = chart.getDatasetMeta(0);
      const ds = chart.data.datasets[0];
      ctx.save();
      ctx.font = `700 11px ${_MONO}`;
      ctx.textBaseline = 'middle';
      meta.data.forEach((bar, i) => {
        const v = ds.data[i];
        if (v == null) return;
        const txt = String(v);
        const tw = ctx.measureText(txt).width;
        const outX = bar.x + 6;
        if (outX + tw <= area.right) {
          // Çubuğun sağında (çoğu bar)
          ctx.textAlign = 'left';
          ctx.fillStyle = _cText;
          ctx.fillText(txt, outX, bar.y);
        } else {
          // Alana sığmıyor → çubuğun içine, sağ hizalı beyaz
          ctx.textAlign = 'right';
          ctx.fillStyle = '#fff';
          ctx.fillText(txt, bar.x - 6, bar.y);
        }
      });
      ctx.restore();
    },
  };

  const _esc = s => String(s).replace(/[&<>"]/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ── ANA EKRAN ÖZETİ (motility #metrics-table muadili) ──────────────
  // Sınıflandırma sonrası kullanıcının hemen görmesi için sınıflandırıcı
  // panelinde kompakt bir dağılım özeti çizer (ai.js buradan çağırır).
  function renderInline(hostId = 'morph-inline') {
    const host = document.getElementById(hostId);
    if (!host) return;
    const dist = buildMorphDistribution('project');
    const total = dist.project.total;
    if (total === 0) {
      host.style.display = 'none';
      host.innerHTML = '';
      return;
    }
    host.style.display = 'block';
    const classes = _sortedClasses(dist.project.counts);
    const max = classes[0].count || 1;
    const normalCount = _normalCount(dist.project.counts);
    const normalPct = (normalCount / total * 100).toFixed(1);
    const TOP_N = 6;
    const shown = classes.slice(0, TOP_N);
    const rows = shown.map(c => {
      const pct = (c.count / total * 100).toFixed(0);
      return `<div class="mi-row" title="${_esc(c.name)} — ${c.count} adet (%${pct})">
        <span class="mi-sw" style="background:${color(c.idx)}"></span>
        <span class="mi-nm">${_esc(c.name)}</span>
        <span class="mi-track"><span class="mi-fill" style="width:${(c.count / max * 100).toFixed(0)}%;background:${color(c.idx)}"></span></span>
        <span class="mi-ct">${c.count}</span>
      </div>`;
    }).join('');
    const moreCount = classes.length - shown.length;
    const more = moreCount > 0
      ? `<div class="mi-more">+${moreCount} sınıf daha · raporda</div>` : '';
    host.innerHTML =
      `<div class="mi-hd">
        <span class="mi-title">Morfoloji Özeti</span>
        <span class="mi-total">${total} hücre · Normal <b>%${normalPct}</b></span>
      </div>${rows}${more}`;
  }

  // ── DIŞA AKTARIM ──────────────────────────────────────────────────
  // Detay satırları: her sınıflandırılmış hücre bir satır.
  function _detailRows() {
    const rows = [];
    const files = _filesWithShapes();
    for (const f of files) {
      let n = 0;
      for (const sh of (f.shapes || [])) {
        if (sh && sh.cls && sh.cls.idx != null) {
          n++;
          rows.push({
            'Görüntü': f.name,
            'Hücre_No': n,
            'Sınıf_Idx': sh.cls.idx,
            'Sınıf_Adı': _clsName(sh.cls),
            'Güven': (sh.cls.conf != null ? sh.cls.conf : ''),
          });
        }
      }
    }
    return rows;
  }

  function _summaryRows() {
    const dist = buildMorphDistribution('project');
    const total = dist.project.total || 1;
    const rows = _sortedClasses(dist.project.counts).map(c => ({
      'Sınıf': c.name,
      'Adet': c.count,
      'Yüzde (%)': +(c.count / total * 100).toFixed(2),
    }));
    rows.push({ 'Sınıf': 'TOPLAM', 'Adet': dist.project.total, 'Yüzde (%)': 100 });
    if (dist.project.unclassified > 0) {
      rows.push({ 'Sınıf': 'Sınıflandırılmamış', 'Adet': dist.project.unclassified, 'Yüzde (%)': '' });
    }
    return rows;
  }

  function _trNum(v) {
    // Excel (TR) sayı olarak tanısın diye ondalık noktayı virgüle çevir.
    if (typeof v === 'number' && !Number.isInteger(v)) return String(v).replace('.', ',');
    return v;
  }

  async function exportCSV() {
    const detail = _detailRows();
    if (!detail.length) {
      if (typeof toast === 'function') toast('Dışa aktarılacak sınıflandırma yok.', 'warn');
      return;
    }
    const summary = _summaryRows();
    const lines = [];
    // Özet bloğu
    lines.push('SINIF DAĞILIMI (ÖZET)');
    lines.push(['Sınıf', 'Adet', 'Yüzde (%)'].join(';'));
    summary.forEach(r => lines.push([r['Sınıf'], r['Adet'], _trNum(r['Yüzde (%)'])].join(';')));
    lines.push('');
    // Detay bloğu
    lines.push('HÜCRE DETAYI');
    const dh = ['Görüntü', 'Hücre_No', 'Sınıf_Idx', 'Sınıf_Adı', 'Güven'];
    lines.push(dh.join(';'));
    detail.forEach(r => lines.push(dh.map(h => {
      let v = r[h] ?? '';
      v = _trNum(v);
      return (typeof v === 'string' && v.includes(';')) ? `"${v}"` : v;
    }).join(';')));

    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    await _saveBlob(blob, 'morfoloji_raporu.csv', 'CSV Dosyası', { 'text/csv': ['.csv'] });
  }

  function exportXLSX() {
    if (typeof XLSX === 'undefined') {
      if (typeof toast === 'function') toast('Excel kütüphanesi yüklenemedi.', 'error');
      return;
    }
    const detail = _detailRows();
    if (!detail.length) {
      if (typeof toast === 'function') toast('Dışa aktarılacak sınıflandırma yok.', 'warn');
      return;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_summaryRows()), 'Sınıf Dağılımı');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detail), 'Hücreler');
    // Görüntü bazında özet sayfası
    const dist = buildMorphDistribution('project');
    const perImg = dist.perImage.map(img => {
      const c = _sortedClasses(img.counts);
      return {
        'Görüntü': img.name,
        'Hücre': img.total,
        'Sınıflandırılmamış': img.unclassified,
        'En Çok': c.length ? c[0].name : '',
        'En Çok Adet': c.length ? c[0].count : 0,
      };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(perImg), 'Görüntü Bazında');
    XLSX.writeFile(wb, 'morfoloji_raporu.xlsx');
    if (typeof toast === 'function') toast('Morfoloji raporu indirildi (Excel)', 'success');
  }

  async function _saveBlob(blob, name, desc, accept) {
    try {
      if (window.showSaveFilePicker) {
        const handle = await window.showSaveFilePicker({
          suggestedName: name, types: [{ description: desc, accept }],
        });
        const w = await handle.createWritable();
        await w.write(blob); await w.close();
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      if (typeof toast === 'function') toast('Morfoloji raporu kaydedildi', 'success');
    } catch (e) {
      if (e.name !== 'AbortError' && typeof toast === 'function') toast('Kaydetme hatası: ' + e.message, 'error');
    }
  }

  return {
    CLASS_NAMES, className,
    buildMorphDistribution, openReport, closeReport,
    exportCSV, exportXLSX, renderInline,
  };
})();

// Global erişim: ai.js `window.MorphReport.className(idx)` ile sınıf adını
// çözer. `const MorphReport` top-level bir sözcüksel bağlamadır ve window'a
// OTOMATİK bağlanmaz → window.MorphReport tanımsız kalır ve kutu etiketinde
// sayısal indeks görünürdü. Bu satır bu kök nedeni giderir (Görev 3).
window.MorphReport = MorphReport;

// Global sarmalayıcılar (index.html onclick'leri için)
const openMorphReport = (scope) => MorphReport.openReport(scope);
const exportMorphCSV = () => MorphReport.exportCSV();
const exportMorphXLSX = () => MorphReport.exportXLSX();
const renderMorphInline = (hostId) => MorphReport.renderInline(hostId);
window.openMorphReport = openMorphReport;
window.exportMorphCSV = exportMorphCSV;
window.exportMorphXLSX = exportMorphXLSX;
window.renderMorphInline = renderMorphInline;
