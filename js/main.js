/* ================================================================
   main.js — Uygulama Başlangıç Noktası
================================================================ */

// Kalıcı kullanıcı ayarlarını yükle (tema, autoSave, keepPrev, vb.) — Özellik ⑭
if (typeof loadSettings === 'function') loadSettings();

// Canvas'ı sarıcı elemana senkronize et
rszC();

// Geçmişe ilk boş durum ekle
pH();

// Varsayılan aracı etkinleştir
setTool('polygon');

// Video oynatıcıyı başlat
if (typeof Player !== 'undefined') Player.init();

// İlk frame'i çiz
requestAnimationFrame(() => render());

// ── Proje modal sekmesi ─────────────────────────────
function switchProjTab(tab) {
  ['cloud','local','server'].forEach(t => {
    const btn = document.getElementById('ptab-' + t);
    const pan = document.getElementById('pp-' + t);
    if (btn) btn.classList.toggle('active', t === tab);
    if (pan) pan.classList.toggle('active', t === tab);
  });

  if (tab === 'server') {
    // Sunucu bağlantı durumunu güncelle
    const statusEl = document.getElementById('proj-server-status');
    if (statusEl) {
      if (typeof ServerAI !== 'undefined' && ServerAI.isConnected()) {
        statusEl.textContent = 'Sunucu bağlı ✓  Veriler sunucuda kalır; etiketler proje klasörüne kaydedilir.';
        statusEl.style.color = 'var(--green)';
        // Proje listesi + veri gezgini
        if (typeof Project !== 'undefined') { Project.listServerProjects(); Project.browseServer(''); }
      } else {
        statusEl.textContent = 'Sunucuya bağlanılamadı. Sayfayı yenileyip tekrar deneyin.';
        statusEl.style.color = 'var(--red)';
      }
    }
  }
}

// Sunucu URL girişini otomatik algılanan adresle (sayfanın kendi URL'i) doldur.
// Böylece checkServerConn() doğru adresi okur; kullanıcı isterse elle değiştirebilir.
(() => {
  const su = document.getElementById('server-url-input');
  if (su && typeof ServerAI !== 'undefined') su.value = ServerAI.getServerUrl();
})();

// Otomatik sunucu bağlantısı
setTimeout(() => {
  if (typeof checkServerConn === 'function') {
    checkServerConn();
  }
}, 500);
