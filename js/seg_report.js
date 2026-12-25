/**
 * seg_report.js — Segmentasyon raporu (paylaşılan .rpt-* tasarımı, Chart.js)
 * ============================================================================
 * Segmentasyon (U-Net) sonucu üretilen poligonları toplulaştırır:
 *   - görüntü başına segment adedi, toplam/ortalama alan (px²), kapsama (%)
 *   - segmentler sınıflandırılmışsa (segmentasyon + sınıflandırma) sınıf dağılımı
 * Segment şekli: type 'polygon' ve (src === 'seg' veya label 'Segment' / sh.seg).
 */
const SegReport = (() => {
  let _built = false;

  const _isSeg = sh => sh && sh.type === 'polygon' && (sh.src === 'seg' || sh.seg === true || sh.label === 'Segment');

  /** Shoelace — poligon alanı (px²) */
  function _area(pts) {
    if (!pts || pts.length < 3) return 0;
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  }

  function _cv(name, fallback) {
    try { const v = getComputedStyle(document.body).getPropertyValue(name).trim(); return v || fallback; } catch (_) { return fallback; }
  }

  function build() {
    const perImage = [];
    const classCounts = {};
    let total = 0, totalArea = 0, classified = 0;
    S.files.forEach((f, i) => {
      const shapes = (i === S.idx && Array.isArray(S.shapes)) ? S.shapes : (f.shapes || []);
      const segs = shapes.filter(_isSeg);
      if (!segs.length) return;
      const areas = segs.map(s => _area(s.pts));
      const sumA = areas.reduce((a, b) => a + b, 0);
      const imgArea = (f._w && f._h) ? f._w * f._h : 0;
      segs.forEach(s => {
        if (s.cls) {
          classified++;
          const k = s.cls.name || String(s.cls.idx);
          classCounts[k] = (classCounts[k] || 0) + 1;
        }
      });
      perImage.push({ name: f.name, count: segs.length, area: sumA, mean: sumA / segs.length,
                      coverage: imgArea ? sumA / imgArea * 100 : null });
      total += segs.length; totalArea += sumA;
    });
    return { perImage, total, totalArea, classified, classCounts };
  }

  function _ensureModal() {
    if (_built) return; _built = true;
    const modal = document.createElement('div');
    modal.id = 'seg-modal';
    modal.className = 'rpt-modal';
    modal.innerHTML = `
      <div class="rpt-panel" role="dialog" aria-modal="true" aria-label="Segmentasyon Raporu">
        <div class="rpt-head">
          <div style="min-width:0">
            <div class="rpt-eyebrow">Segmentasyon · Alan Analizi</div>
            <h2>Segmentasyon Raporu</h2>
            <div class="rpt-sub" id="segrpt-sub"></div>
          </div>
          <div class="rpt-tools"><button class="rpt-x rpt-png" onclick="exportReportPNG(this)" aria-label="PNG kaydet" title="Raporu PNG olarak kaydet">⤓</button><button class="rpt-x" id="segrpt-close" aria-label="Kapat" title="Kapat (Esc)">✕</button></div>
        </div>
        <div class="rpt-body">
          <div class="rpt-kpis" id="segrpt-kpis"></div>
          <div class="rpt-grid">
            <div class="rpt-card"><h3 id="segrpt-pie-title">Sınıf Dağılımı</h3><div class="rpt-chartbox"><canvas id="segrpt-pie"></canvas></div></div>
            <div class="rpt-card"><h3>Görüntü Başına Segment Adedi</h3><div class="rpt-chartbox"><canvas id="segrpt-bar"></canvas></div></div>
          </div>
          <div class="rpt-tables" id="segrpt-tables"></div>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) closeReport(); });
    modal.querySelector('#segrpt-close').addEventListener('click', closeReport);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { const m = document.getElementById('seg-modal'); if (m && m.classList.contains('open')) closeReport(); }
    });
  }

  function _chart(id, type, data, options) {
    const old = Chart.getChart(id); if (old) old.destroy();
    const ctx = document.getElementById(id).getContext('2d');
    new Chart(ctx, { type, data, options });
  }

  function openReport() {
    const d = build();
    if (!d.total) {
      const msg = 'Raporlanacak segment yok. Önce segmentasyon çalıştırın.';
      if (typeof toast === 'function') toast(msg, 'warn'); else alert(msg);
      return;
    }
    _ensureModal();
    const cText = _cv('--lbl2', '#8e8e93'), cGrid = _cv('--sep', 'rgba(120,178,192,0.12)');
    const modal = document.getElementById('seg-modal');
    modal.classList.add('open');
    const covs = d.perImage.filter(p => p.coverage != null).map(p => p.coverage);
    const meanCov = covs.length ? covs.reduce((a, b) => a + b, 0) / covs.length : null;
    document.getElementById('segrpt-sub').textContent =
      `${d.perImage.length} görüntü · ${d.total} segment` + (d.classified ? ` · ${d.classified} sınıflandırılmış` : '');

    const kpi = (v, l) => `<div class="rpt-kpi"><div class="k-lbl">${l}</div><div class="k-val">${v}</div></div>`;
    document.getElementById('segrpt-kpis').innerHTML =
      kpi(d.perImage.length, 'Görüntü') + kpi(d.total, 'Segment') +
      kpi((d.total / d.perImage.length).toFixed(1), 'Segment / görüntü') +
      kpi(Math.round(d.totalArea / d.total).toLocaleString('tr-TR'), 'Ort. alan (px²)') +
      (meanCov != null ? kpi(meanCov.toFixed(1) + '%', 'Ort. kapsama') : '') +
      (d.classified ? kpi(Object.keys(d.classCounts).length, 'Sınıf') : '');

    // Pasta: sınıf dağılımı (varsa) — yoksa görüntü başına pay
    const palette = ['#119bb4', '#2ed47f', '#ffd60a', '#ff9f0a', '#bf5af2', '#5bd6e6', '#ff4d42', '#f5a623', '#9fb4bd', '#30d158'];
    let pieLabels, pieData, pieTitle;
    if (d.classified) {
      const ent = Object.entries(d.classCounts).sort((a, b) => b[1] - a[1]);
      pieLabels = ent.map(([k, v]) => `${k} (${v})`); pieData = ent.map(e => e[1]); pieTitle = 'Sınıf Dağılımı';
    } else {
      pieLabels = d.perImage.map(p => `${p.name} (${p.count})`); pieData = d.perImage.map(p => p.count); pieTitle = 'Segmentlerin Görüntülere Dağılımı';
    }
    document.getElementById('segrpt-pie-title').textContent = pieTitle;
    _chart('segrpt-pie', 'pie', {
      labels: pieLabels,
      datasets: [{ data: pieData, backgroundColor: pieData.map((_, i) => palette[i % palette.length]), borderColor: _cv('--bg2', '#111d25'), borderWidth: 2 }],
    }, { maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { color: cText, boxWidth: 12, font: { size: 11 } } } } });

    _chart('segrpt-bar', 'bar', {
      labels: d.perImage.map(p => p.name.length > 18 ? p.name.slice(0, 16) + '…' : p.name),
      datasets: [{ label: 'Segment', data: d.perImage.map(p => p.count), backgroundColor: '#bf5af2' }],
    }, { maintainAspectRatio: false, plugins: { legend: { display: false } },
         scales: { x: { ticks: { color: cText, font: { size: 10 } }, grid: { color: cGrid } },
                   y: { beginAtZero: true, ticks: { color: cText, precision: 0 }, grid: { color: cGrid } } } });

    // Tablo
    let html = '<table class="metrics-tbl"><thead><tr><th>Görüntü</th><th>Segment</th><th>Toplam alan (px²)</th><th>Ort. alan (px²)</th><th>Kapsama</th></tr></thead><tbody>';
    for (const p of d.perImage) {
      html += `<tr><td>${p.name}</td><td>${p.count}</td><td>${Math.round(p.area).toLocaleString('tr-TR')}</td><td>${Math.round(p.mean).toLocaleString('tr-TR')}</td><td>${p.coverage != null ? p.coverage.toFixed(1) + '%' : '—'}</td></tr>`;
    }
    html += '</tbody></table>';
    document.getElementById('segrpt-tables').innerHTML = html;
  }

  function closeReport() {
    const m = document.getElementById('seg-modal'); if (m) m.classList.remove('open');
    ['segrpt-pie', 'segrpt-bar'].forEach(id => { const c = Chart.getChart(id); if (c) c.destroy(); });
  }

  /** CSV: görüntü başına özet */
  function exportCSV() {
    const d = build();
    if (!d.total) { toast('Raporlanacak segment yok.', 'warn'); return; }
    const rows = [['goruntu', 'segment', 'toplam_alan_px2', 'ort_alan_px2', 'kapsama_yuzde']];
    d.perImage.forEach(p => rows.push([p.name, p.count, Math.round(p.area), Math.round(p.mean), p.coverage != null ? p.coverage.toFixed(2) : '']));
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'segmentasyon_raporu.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  return { build, openReport, closeReport, exportCSV };
})();
window.SegReport = SegReport;
const openSegReport = () => SegReport.openReport();
const exportSegCSV = () => SegReport.exportCSV();
