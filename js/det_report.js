/**
 * det_report.js — Tespit raporu (paylaşılan .rpt-* tasarımı, Chart.js)
 * ======================================================================
 * Nesne tespiti (YOLO) veya takip sonucu üretilen kutuları toplulaştırır:
 *   - görüntü/kare başına tespit adedi, toplam, ortalama güven
 *   - sınıf (etiket) dağılımı, güven histogramı
 * Tespit şekli: type 'rectangle' ve src 'yolo' | 'track' | 'morph' (conf alanı olan kutular).
 */
const DetReport = (() => {
  let _built = false;
  const _isDet = sh => sh && sh.type === 'rectangle' && (sh.src === 'yolo' || sh.src === 'track' || sh.src === 'morph' || sh.conf != null);
  const _cv = (n, f) => { try { const v = getComputedStyle(document.body).getPropertyValue(n).trim(); return v || f; } catch (_) { return f; } };
  const _baseLabel = sh => String(sh.label || '?').replace(/\s*#\d+$/, '').replace(/\s*\(\d+%\)$/, '');

  function build() {
    const perImage = [], classCounts = {}, hist = new Array(10).fill(0);
    let total = 0, confSum = 0, confN = 0, tracked = 0;
    S.files.forEach((f, i) => {
      const shapes = (i === S.idx && Array.isArray(S.shapes)) ? S.shapes : (f.shapes || []);
      const dets = shapes.filter(_isDet);
      if (!dets.length) return;
      let cs = 0, cn = 0;
      dets.forEach(sh => {
        const k = _baseLabel(sh); classCounts[k] = (classCounts[k] || 0) + 1;
        if (sh.gid != null || sh.src === 'track') tracked++;
        if (typeof sh.conf === 'number') { cs += sh.conf; cn++; hist[Math.min(9, Math.floor(sh.conf * 10))]++; }
      });
      perImage.push({ name: f.name, count: dets.length, meanConf: cn ? cs / cn : null });
      total += dets.length; confSum += cs; confN += cn;
    });
    return { perImage, total, classCounts, hist, meanConf: confN ? confSum / confN : null, tracked };
  }

  function _ensureModal() {
    if (_built) return; _built = true;
    const modal = document.createElement('div');
    modal.id = 'det-modal'; modal.className = 'rpt-modal';
    modal.innerHTML = `
      <div class="rpt-panel" role="dialog" aria-modal="true" aria-label="Tespit Raporu">
        <div class="rpt-head">
          <div style="min-width:0">
            <div class="rpt-eyebrow">Nesne Tespiti · Dağılım</div>
            <h2>Tespit Raporu</h2>
            <div class="rpt-sub" id="detrpt-sub"></div>
          </div>
          <div class="rpt-tools"><button class="rpt-x rpt-png" onclick="exportReportPNG(this)" aria-label="PNG kaydet" title="Raporu PNG olarak kaydet">⤓</button><button class="rpt-x" id="detrpt-close" aria-label="Kapat" title="Kapat (Esc)">✕</button></div>
        </div>
        <div class="rpt-body">
          <div class="rpt-kpis" id="detrpt-kpis"></div>
          <div class="rpt-grid">
            <div class="rpt-card"><h3>Sınıf Dağılımı</h3><div class="rpt-chartbox"><canvas id="detrpt-pie"></canvas></div></div>
            <div class="rpt-card"><h3>Güven Histogramı</h3><div class="rpt-chartbox"><canvas id="detrpt-hist"></canvas></div></div>
          </div>
          <div class="rpt-card" style="margin-bottom:20px"><h3>Görüntü / Kare Başına Tespit</h3><div class="rpt-chartbox"><canvas id="detrpt-bar"></canvas></div></div>
          <div class="rpt-tables" id="detrpt-tables"></div>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) closeReport(); });
    modal.querySelector('#detrpt-close').addEventListener('click', closeReport);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { const m = document.getElementById('det-modal'); if (m && m.classList.contains('open')) closeReport(); } });
  }

  function _chart(id, type, data, options) {
    const old = Chart.getChart(id); if (old) old.destroy();
    new Chart(document.getElementById(id).getContext('2d'), { type, data, options });
  }

  function openReport() {
    const d = build();
    if (!d.total) { const msg = 'Raporlanacak tespit yok. Önce tespit veya takip çalıştırın.'; if (typeof toast === 'function') toast(msg, 'warn'); else alert(msg); return; }
    _ensureModal();
    const cText = _cv('--lbl2', '#8e8e93'), cGrid = _cv('--sep', 'rgba(120,178,192,0.12)');
    document.getElementById('det-modal').classList.add('open');
    document.getElementById('detrpt-sub').textContent = `${d.perImage.length} görüntü/kare · ${d.total} tespit` + (d.tracked ? ` · ${d.tracked} takipli kutu` : '');
    const kpi = (v, l) => `<div class="rpt-kpi"><div class="k-lbl">${l}</div><div class="k-val">${v}</div></div>`;
    const classes = Object.entries(d.classCounts).sort((a, b) => b[1] - a[1]);
    document.getElementById('detrpt-kpis').innerHTML =
      kpi(d.perImage.length, 'Görüntü / kare') + kpi(d.total, 'Tespit') +
      kpi((d.total / d.perImage.length).toFixed(1), 'Tespit / görüntü') +
      (d.meanConf != null ? kpi(Math.round(d.meanConf * 100) + '%', 'Ort. güven') : '') +
      kpi(classes.length, 'Sınıf') + (classes[0] ? kpi(classes[0][0], 'Baskın sınıf') : '');
    const palette = ['#119bb4', '#2ed47f', '#ffd60a', '#ff9f0a', '#bf5af2', '#5bd6e6', '#ff4d42', '#f5a623', '#9fb4bd', '#30d158'];
    _chart('detrpt-pie', 'pie', { labels: classes.map(([k, v]) => `${k} (${v})`),
      datasets: [{ data: classes.map(c => c[1]), backgroundColor: classes.map((_, i) => palette[i % palette.length]), borderColor: _cv('--bg2', '#111d25'), borderWidth: 2 }] },
      { maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { color: cText, boxWidth: 12, font: { size: 11 } } } } });
    _chart('detrpt-hist', 'bar', { labels: d.hist.map((_, i) => `${i * 10}-${i * 10 + 10}%`),
      datasets: [{ label: 'Tespit', data: d.hist, backgroundColor: '#119bb4' }] },
      { maintainAspectRatio: false, plugins: { legend: { display: false } },
        scales: { x: { ticks: { color: cText, font: { size: 9 } }, grid: { color: cGrid } }, y: { beginAtZero: true, ticks: { color: cText, precision: 0 }, grid: { color: cGrid } } } });
    const many = d.perImage.length > 60;
    _chart('detrpt-bar', many ? 'line' : 'bar', { labels: d.perImage.map((p, i) => many ? String(i + 1) : (p.name.length > 16 ? p.name.slice(0, 14) + '…' : p.name)),
      datasets: [{ label: 'Tespit', data: d.perImage.map(p => p.count), backgroundColor: '#2ed47f', borderColor: '#2ed47f', pointRadius: many ? 0 : 3, tension: .2 }] },
      { maintainAspectRatio: false, plugins: { legend: { display: false } },
        scales: { x: { ticks: { color: cText, font: { size: 9 }, maxTicksLimit: 20 }, grid: { color: cGrid } }, y: { beginAtZero: true, ticks: { color: cText, precision: 0 }, grid: { color: cGrid } } } });
    let html = '<table class="metrics-tbl"><thead><tr><th>Görüntü / kare</th><th>Tespit</th><th>Ort. güven</th></tr></thead><tbody>';
    for (const p of d.perImage) html += `<tr><td>${p.name}</td><td>${p.count}</td><td>${p.meanConf != null ? Math.round(p.meanConf * 100) + '%' : '—'}</td></tr>`;
    html += `<tr><td><b>TOPLAM</b></td><td><b>${d.total}</b></td><td>${d.meanConf != null ? Math.round(d.meanConf * 100) + '%' : '—'}</td></tr></tbody></table>`;
    document.getElementById('detrpt-tables').innerHTML = html;
  }

  function closeReport() {
    const m = document.getElementById('det-modal'); if (m) m.classList.remove('open');
    ['detrpt-pie', 'detrpt-hist', 'detrpt-bar'].forEach(id => { const c = Chart.getChart(id); if (c) c.destroy(); });
  }

  function exportCSV() {
    const d = build();
    if (!d.total) { toast('Raporlanacak tespit yok.', 'warn'); return; }
    const rows = [['goruntu', 'tespit', 'ort_guven']];
    d.perImage.forEach(p => rows.push([p.name, p.count, p.meanConf != null ? (p.meanConf * 100).toFixed(1) : '']));
    rows.push([]); rows.push(['sinif', 'adet']); Object.entries(d.classCounts).forEach(([k, v]) => rows.push([k, v]));
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'tespit_raporu.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  return { build, openReport, closeReport, exportCSV };
})();
window.DetReport = DetReport;
const openDetReport = () => DetReport.openReport();
const exportDetCSV = () => DetReport.exportCSV();
