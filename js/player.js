/* ================================================================
   player.js — Kare Oynatıcı (Video Player)
   - Sadece video yüklenince player bar görünür
   - Space tuşu ile play/pause, hız kontrolü
   - Progress bar: mouse drag + touch drag + click
================================================================ */

const Player = (() => {
  let _timer    = null;
  let _playing  = false;
  let _fps      = 8;
  let _looping  = true;
  let _hasVideo = false;

  const $ = id => document.getElementById(id);
  function _btnEl()   { return $('pl-btn'); }
  function _barEl()   { return $('player-bar'); }
  function _trackEl() { return $('pl-track'); }
  function _thumbEl() { return $('pl-thumb'); }
  function _fpsEl()   { return $('pl-fps'); }
  function _cntEl()   { return $('pl-cnt'); }

  // ── GÖRÜNÜRLÜK ────────────────────────────────────
  function showBar() {
    const bar = _barEl();
    if (bar) { bar.style.display = 'flex'; }
    _hasVideo = true;
    _updateProgress();   // bar gösterilir gösterilmez aktif videonun kare sayacını yaz
  }

  function hideBar() {
    const bar = _barEl();
    if (bar) { bar.style.display = 'none'; }
    _hasVideo = false;
    pause();
  }

  /** Aktif dosyanın ait olduğu video bloğunun [start,end] global indeks aralığı.
      Gevşek görüntüde tek elemanlı aralık döner (oynatma yok). */
  function _block() {
    const f = S.files[S.idx];
    if (!f || f._vidBase == null) return { start: S.idx, end: S.idx };
    let start = S.idx, end = S.idx;
    while (start > 0 && S.files[start - 1] && S.files[start - 1]._vidBase === f._vidBase) start--;
    while (end < S.files.length - 1 && S.files[end + 1] && S.files[end + 1]._vidBase === f._vidBase) end++;
    return { start, end };
  }

  /** Oynatıcıyı yalnız AKTİF dosya bir video karesiyse göster (karışık proje). */
  function syncVisibility() {
    const active = S.files[S.idx];
    const showFor = !!(active && active._vidFrame != null);
    if (showFor && !_hasVideo) showBar();
    else if (!showFor && _hasVideo) hideBar();
    else if (showFor) _updateProgress();
  }

  // ── DURUM ──────────────────────────────────────────
  function isPlaying() { return _playing; }

  function _updateUI() {
    const btn = _btnEl();
    if (!btn) return;
    btn.innerHTML = _playing
      ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21"/></svg>';
    btn.title = _playing ? 'Durdur  Space' : 'Oynat  Space';
    _updateProgress();
  }

  function _updateProgress() {
    const thumb = _thumbEl();
    const cnt   = _cntEl();
    if (!thumb || !S.files.length) return;
    // İlerleme AKTİF videonun kareleri üzerinden (global liste değil).
    const { start, end } = _block();
    const len   = end - start + 1;
    const local = S.idx - start;
    const pct   = len > 1 ? (local / (len - 1)) * 100 : 0;
    thumb.style.left = Math.max(0, Math.min(100, pct)) + '%';
    if (cnt) cnt.textContent = (local + 1) + ' / ' + len;
  }

  // ── OYNATMA ────────────────────────────────────────
  function play() {
    const { start, end } = _block();
    if (end - start < 1) return;   // tek kare/görüntü → oynatılacak dizi yok
    _playing = true;
    _schedule();
    _updateUI();
  }

  function pause() {
    _playing = false;
    if (_timer) { clearTimeout(_timer); _timer = null; }
    _updateUI();
  }

  function toggle() { if (_playing) pause(); else play(); }

  function _schedule() {
    if (!_playing) return;
    _timer = setTimeout(() => {
      if (!_playing) return;
      // Oynatma AKTİF video bloğu içinde döner (başka videoya/görüntüye taşmaz).
      const { start, end } = _block();
      if (S.idx < end) {
        loadI(S.idx + 1);
      } else if (_looping) {
        loadI(start);
      } else {
        pause(); return;
      }
      _updateProgress();
      _schedule();
    }, 1000 / _fps);
  }

  // ── HIZ ────────────────────────────────────────────
  function setFps(v) {
    _fps = Math.max(1, Math.min(60, Number(v)));
    const el = _fpsEl();
    if (el) el.textContent = _fps + ' fps';
    if (_playing) { clearTimeout(_timer); _schedule(); }
  }

  // ── PROGRESS BAR ───────────────────────────────────
  function _seekFromClientX(clientX) {
    const track = _trackEl();
    if (!track || !S.files.length) return;
    const { start, end } = _block();
    const len  = end - start + 1;
    const rect = track.getBoundingClientRect();
    const pct  = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx  = start + Math.round(pct * (len - 1));
    if (idx !== S.idx) loadI(idx);
    _updateProgress();
  }

  // ── BAŞLATMA ───────────────────────────────────────
  let _initDone = false;
  function init() {
    // İdempotent: init() iki kez çağrılırsa (HMR/refactor) document-seviyesi
    // mousemove/mouseup/touch dinleyicileri üst üste binmesin.
    if (_initDone) return;
    _initDone = true;

    const btn = _btnEl();
    // Tıklayınca odağı bırak: aksi halde Space hem belge kısayolunu hem de odaklı
    // butonu tetikleyip iki kez toggle eder (video "durmuyor" görünür).
    if (btn) btn.addEventListener('click', () => { toggle(); btn.blur(); });

    const track = _trackEl();
    if (track) {
      let dragging = false;

      track.addEventListener('click', e => _seekFromClientX(e.clientX));

      track.addEventListener('mousedown', e => {
        dragging = true;
        pause();
        _seekFromClientX(e.clientX);
        e.preventDefault();
      });
      document.addEventListener('mousemove', e => {
        if (dragging) _seekFromClientX(e.clientX);
      });
      document.addEventListener('mouseup', () => { dragging = false; });

      // Touch desteği
      track.addEventListener('touchstart', e => {
        dragging = true;
        pause();
        _seekFromClientX(e.touches[0].clientX);
        e.preventDefault();
      }, { passive: false });
      document.addEventListener('touchmove', e => {
        if (dragging) _seekFromClientX(e.touches[0].clientX);
      }, { passive: true });
      document.addEventListener('touchend', () => { dragging = false; });
    }

    const fpsUp   = $('pl-fps-up');
    const fpsDown = $('pl-fps-down');
    if (fpsUp)   fpsUp.addEventListener('click',   () => setFps(_fps + 1));
    if (fpsDown) fpsDown.addEventListener('click', () => setFps(_fps - 1));

    const loopBtn = $('pl-loop');
    if (loopBtn) {
      loopBtn.addEventListener('click', () => {
        _looping = !_looping;
        loopBtn.classList.toggle('active', _looping);
        loopBtn.title = _looping ? 'Döngü: AÇIK' : 'Döngü: KAPALI';
      });
      loopBtn.classList.toggle('active', _looping);
    }

    _updateUI();
  }

  // Kare değişince: aktif dosya video↔görüntü arası geçtiyse barı göster/gizle,
  // aynı video içindeyse yalnız ilerlemeyi güncelle.
  function onFrameChange() { syncVisibility(); }

  return {
    init, play, pause, toggle, isPlaying, setFps,
    showBar, hideBar, syncVisibility,
    onFrameChange, _updateProgress,
  };
})();
