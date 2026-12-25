/**
 * report_export.js — Rapor pencerelerini PNG olarak kaydet (html2canvas).
 * Düğme: <button class="rpt-x rpt-png" onclick="exportReportPNG(this)">⤓</button>
 * Panel (.rpt-panel) kaydırma sınırları geçici olarak kaldırılıp tam içerik yakalanır.
 */
async function exportReportPNG(btn) {
  const panel = btn && btn.closest ? btn.closest('.rpt-panel') : null;
  if (!panel) return;
  if (typeof html2canvas !== 'function') { toast('PNG kaydetme kütüphanesi yüklenemedi (çevrimdışı?)', 'error'); return; }
  const body = panel.querySelector('.rpt-body');
  const title = (panel.querySelector('h2')?.textContent || 'rapor').trim();
  const prevPanel = panel.style.cssText, prevBody = body ? body.style.cssText : '';
  const bg = getComputedStyle(document.body).getPropertyValue('--bg2').trim() || '#111d25';
  const tools = panel.querySelectorAll('.rpt-tools, .rpt-x');
  tools.forEach(el => { el.dataset._vis = el.style.visibility; el.style.visibility = 'hidden'; });
  try {
    panel.style.maxHeight = 'none'; panel.style.height = 'auto';
    if (body) { body.style.overflow = 'visible'; body.style.maxHeight = 'none'; }
    if (typeof toast === 'function') toast('PNG hazırlanıyor…', 'info');
    const canvas = await html2canvas(panel, { backgroundColor: bg, scale: 2, useCORS: true, logging: false });
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    const name = title.toLowerCase().replace(/[^a-z0-9çğıöşü]+/gi, '_').replace(/^_|_$/g, '') || 'rapor';
    canvas.toBlob(blob => {
      if (!blob) { toast('PNG oluşturulamadı', 'error'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${name}_${stamp}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      if (typeof toast === 'function') toast('Rapor PNG olarak kaydedildi', 'success');
    }, 'image/png');
  } catch (e) {
    console.error('PNG export:', e);
    if (typeof toast === 'function') toast('PNG kaydedilemedi: ' + e.message, 'error');
  } finally {
    panel.style.cssText = prevPanel; if (body) body.style.cssText = prevBody;
    tools.forEach(el => { el.style.visibility = el.dataset._vis || ''; });
  }
}
window.exportReportPNG = exportReportPNG;
