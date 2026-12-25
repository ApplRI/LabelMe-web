/* ================================================================
   auth.js — Kullanıcı Girişi ve Yetkilendirme
================================================================ */

function _authStorageGet(key) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (_) { return null; }
}
function _authStorageSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}
function _authStorageRemove(key) {
  try { localStorage.removeItem(key); } catch (_) {}
}

const Auth = {
  mode: 'login', // 'login' or 'register'
  token: (() => { try { return localStorage.getItem('labelme_token') || null; } catch (_) { return null; } })(),
  user: _authStorageGet('labelme_user'),

  init() {
    const modal = document.getElementById('auth-modal');
    if (!modal) return;

    this.loadVersion();

    if (this.token && this.user) {
      this.setAuthenticated();
    } else {
      // Giriş ekranı gösteriliyorsa açık proje varsa kapat — arkada projenin
      // görüntüleri kalmasın (opak zemin görseli engeller; bu da state'i kapatır).
      this._clearWorkspace();
      modal.style.display = 'flex';
      document.getElementById('user-info').style.display = 'none';
    }
  },

  toggleMode() { /* Kayıt devre dışı — sadece admin yeni kullanıcı oluşturabilir */ },

  async submit() {
    const userInp = document.getElementById('auth-user').value.trim();
    const passInp = document.getElementById('auth-pass').value;
    const errEl = document.getElementById('auth-error');

    if (!userInp || !passInp) {
      errEl.textContent = 'Lütfen tüm alanları doldurun.';
      errEl.style.display = 'block';
      return;
    }

    errEl.style.display = 'none';

    // Use the same origin as the page if served from FastAPI, otherwise fallback to localhost:8000
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;
    const endpoint = '/api/auth/login';

    try {
      const res = await fetch(baseUrl + endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { 
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': 'true'
        },
        body: JSON.stringify({ username: userInp, password: passInp })
      });

      let data;
      try {
        data = await res.json();
      } catch (jsonErr) {
        throw new Error('Sunucudan geçersiz yanıt alındı (HTTP ' + res.status + ')');
      }

      if (!res.ok) {
        throw new Error(data.detail || 'Bir hata oluştu');
      }

      // Yeni kullanıcı giriş yapıyor → önceki kullanıcının açık projesini/dosyalarını
      // bellekten temizle. Aksi halde eski kullanıcının projesi yüklü kalmaya devam
      // ediyordu (farklı kullanıcı bilgileriyle giriş yapılsa bile).
      const switchingUser = !this.user || this.user.username !== userInp;
      if (switchingUser) this._clearWorkspace();

      this.token = data.access_token;
      this.user = { id: data.user_id, username: data.username, role: data.role || 'user' };

      try { localStorage.setItem('labelme_token', this.token); } catch (_) {}
      _authStorageSet('labelme_user', this.user);

      this.setAuthenticated();

      if (typeof toast === 'function') toast('Başarıyla giriş yapıldı.', 'success');

    } catch (e) {
      console.error('[Auth] Giriş hatası:', e);
      let msg = e.message || 'Bilinmeyen hata';
      if (msg === 'Failed to fetch' || msg.includes('NetworkError') || msg.includes('net::ERR')) {
        msg = 'Sunucuya bağlanılamadı. Lütfen Python sunucusunun çalıştığından emin olun.';
      }
      errEl.textContent = msg;
      errEl.style.display = 'block';
    }
  },

  setAuthenticated() {
    try {
      const modal = document.getElementById('auth-modal');
      if (modal) modal.style.display = 'none';

      const uInfo = document.getElementById('user-info');
      const uName = document.getElementById('user-name-display');
      if (uInfo && uName) {
        uName.textContent = this.user.username;
        uInfo.style.display = 'flex';
      }

      // Admin ise yönetim butonlarını göster; body.admin sınıfı AI sekmesini açar
      const isAdmin = this.user.role === 'admin';
      document.body.classList.toggle('admin', isAdmin);
      document.querySelectorAll('.admin-only-btn').forEach(b => { b.style.display = isAdmin ? 'inline-block' : 'none'; });
      // Admin değilse AI sekmesinde kalmasın
      if (!isAdmin && typeof stab === 'function') {
        const aiTab = document.getElementById('tab-ai');
        if (aiTab && aiTab.classList.contains('active')) stab('analiz');
      }
    } catch (e) {
      console.error('[Auth] setAuthenticated UI hatası:', e);
    }

    // Cloud projelerini yükle (hata durumunda modal kapalı kalsın)
    try { this.loadCloudProjects(); } catch (e) { console.error('[Auth] loadCloudProjects:', e); }
    // Analiz sekmesi varsayılanlarını (sunucuda kayıtlı modeller) yükle ve uygula
    if (typeof Analysis !== 'undefined') setTimeout(() => { try { Analysis.init(); } catch (e) { console.error('[Auth] Analysis.init:', e); } }, 300);

    // Eğer aktif bir proje yoksa, Proje Aç modalını otomatik olarak göster
    if (typeof Project !== 'undefined' && typeof S !== 'undefined' && (!S.project || !S.project.name)) {
      setTimeout(() => Project.openModal(), 100);
    }
  },

  logout() {
    this.token = null;
    this.user = null;
    _authStorageRemove('labelme_token');
    _authStorageRemove('labelme_user');

    // Çıkışta açık projeyi/dosyaları temizle — sıradaki kullanıcıya (veya giriş
    // ekranının ardındaki görünüme) önceki kullanıcının verisi sızmasın.
    this._clearWorkspace();

    const modal = document.getElementById('auth-modal');
    if (modal) modal.style.display = 'flex';
    document.getElementById('user-info').style.display = 'none';
    document.body.classList.remove('admin');
    document.querySelectorAll('.admin-only-btn').forEach(b => { b.style.display = 'none'; });
    this.closePasswordModal(); this.closeUsersModal();
    // Önceki kullanıcının bulut proje listesini de gizle
    const cloudList = document.getElementById('cloud-proj-list');
    if (cloudList) cloudList.innerHTML = '';

    if (typeof toast === 'function') toast('Çıkış yapıldı', 'info');
  },

  /** Açık projeyi/dosyaları bellekten sessizce temizler (oturum değişiminde). */
  _clearWorkspace() {
    try {
      if (typeof Project !== 'undefined' && typeof Project.resetWorkspace === 'function') {
        Project.resetWorkspace();
      } else if (typeof S !== 'undefined') {
        // Yedek: Project modülü yoksa en azından temel state'i sıfırla
        S.files = []; S.idx = -1; S.img = null; S.shapes = []; S.allLbls = [];
        S.project = { name: '', dir: '', dirHandle: null, serverDir: '', mode: 'local', saved: false };
        if (typeof rFL === 'function') rFL();
      }
    } catch (e) {
      console.error('[Auth] _clearWorkspace hatası:', e);
    }
  },

  /** Admin: Yeni kullanıcı oluşturma modalını aç */
  openCreateUserModal() {
    const modal = document.getElementById('admin-create-user-modal');
    if (modal) {
      modal.style.display = 'flex';
      const inp = document.getElementById('admin-new-username');
      if (inp) { inp.value = ''; inp.focus(); }
      const passInp = document.getElementById('admin-new-password');
      if (passInp) passInp.value = '';
      const errEl = document.getElementById('admin-create-error');
      if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
      const roleEl = document.getElementById('admin-new-role');
      if (roleEl) roleEl.value = 'user';
    }
  },

  closeCreateUserModal() {
    const modal = document.getElementById('admin-create-user-modal');
    if (modal) modal.style.display = 'none';
  },

  async submitCreateUser() {
    const username = (document.getElementById('admin-new-username')?.value || '').trim();
    const password = document.getElementById('admin-new-password')?.value || '';
    const role = document.getElementById('admin-new-role')?.value || 'user';
    const errEl = document.getElementById('admin-create-error');

    if (!username || !password) {
      if (errEl) { errEl.textContent = 'Kullanıcı adı ve şifre zorunludur.'; errEl.style.display = 'block'; }
      return;
    }
    if (username.length < 3) {
      if (errEl) { errEl.textContent = 'Kullanıcı adı en az 3 karakter olmalıdır.'; errEl.style.display = 'block'; }
      return;
    }
    if (password.length < 6) {
      if (errEl) { errEl.textContent = 'Şifre en az 6 karakter olmalıdır.'; errEl.style.display = 'block'; }
      return;
    }

    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;

    try {
      const res = await fetch(baseUrl + '/api/auth/admin/create-user', {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ username, password, role })
      });
      if (res.status === 401) {
        this.logout();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Kullanıcı oluşturulamadı');

      this.closeCreateUserModal();
      if (typeof toast === 'function') toast(`Kullanıcı oluşturuldu: ${data.username} (${data.role})`, 'success');
    } catch (e) {
      console.error('[Auth] Kullanıcı oluşturma hatası:', e);
      if (errEl) { errEl.textContent = e.message; errEl.style.display = 'block'; }
    }
  },

  /** /health'ten sürümü al; başlık rozeti + giriş ekranı altbilgisine yaz. */
  async loadVersion() {
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;
    try {
      const r = await fetch(baseUrl + '/health', { headers: { 'ngrok-skip-browser-warning': 'true' } });
      if (!r.ok) return;
      const d = await r.json();
      if (!d || !d.version) return;
      this.version = d.version;
      const txt = 'v' + d.version;
      const a = document.getElementById('app-version');   if (a) a.textContent = txt;
      const b = document.getElementById('login-version'); if (b) b.textContent = txt;
    } catch (e) { console.warn('[Auth] Sürüm alınamadı:', e); }
  },

  // ── Parola değiştirme (kendi hesabı) ──────────────────────────
  openPasswordModal() {
    const modal = document.getElementById('pw-modal');
    if (!modal) return;
    ['pw-current', 'pw-new', 'pw-new2'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    const errEl = document.getElementById('pw-error');
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
    modal.style.display = 'flex';
    const first = document.getElementById('pw-current'); if (first) first.focus();
  },

  closePasswordModal() {
    const modal = document.getElementById('pw-modal');
    if (modal) modal.style.display = 'none';
  },

  async submitPassword() {
    const cur = document.getElementById('pw-current')?.value || '';
    const nw = document.getElementById('pw-new')?.value || '';
    const nw2 = document.getElementById('pw-new2')?.value || '';
    const errEl = document.getElementById('pw-error');
    const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.style.display = 'block'; } };

    if (!cur || !nw || !nw2) return showErr('Tüm alanları doldurun.');
    if (nw.length < 6) return showErr('Yeni parola en az 6 karakter olmalıdır.');
    if (nw !== nw2) return showErr('Yeni parolalar eşleşmiyor.');
    if (nw === cur) return showErr('Yeni parola mevcut parolayla aynı olamaz.');

    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;
    try {
      const res = await fetch(baseUrl + '/api/auth/change-password', {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ current_password: cur, new_password: nw })
      });
      if (res.status === 401) { this.logout(); return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Parola değiştirilemedi');
      this.closePasswordModal();
      if (typeof toast === 'function') toast('Parolanız değiştirildi.', 'success');
    } catch (e) {
      console.error('[Auth] Parola değiştirme hatası:', e);
      showErr(e.message);
    }
  },

  // ── Admin: kullanıcı listesi + parola yenileme ───────────────
  openUsersModal() {
    const modal = document.getElementById('admin-users-modal');
    if (!modal) return;
    const errEl = document.getElementById('admin-users-error');
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
    modal.style.display = 'flex';
    this.loadUsers();
  },

  closeUsersModal() {
    const modal = document.getElementById('admin-users-modal');
    if (modal) modal.style.display = 'none';
  },

  async loadUsers() {
    const host = document.getElementById('admin-users-list');
    if (!host) return;
    host.innerHTML = '<div class="pbitem" style="color:var(--lbl4)">Yükleniyor…</div>';
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;
    try {
      const res = await fetch(baseUrl + '/api/auth/admin/users', { headers: this.getHeaders() });
      if (res.status === 401) { this.logout(); return; }
      const users = await res.json();
      if (!res.ok) throw new Error(users.detail || 'Kullanıcı listesi alınamadı');

      // XSS: kullanıcı adı sunucudan gelir → createElement + textContent
      host.innerHTML = '';
      users.forEach(u => {
        const row = document.createElement('div');
        row.className = 'admin-users-row';

        const un = document.createElement('span'); un.className = 'un'; un.textContent = u.username; un.title = u.username;
        const role = document.createElement('span'); role.className = 'role ' + (u.role === 'admin' ? 'admin' : ''); role.textContent = u.role;
        const inp = document.createElement('input'); inp.type = 'password'; inp.className = 'auth-inp';
        inp.placeholder = 'Yeni parola'; inp.autocomplete = 'new-password';
        const btn = document.createElement('button'); btn.className = 'ai-btn sec'; btn.textContent = 'Ayarla';
        btn.style.fontSize = '11px'; btn.style.padding = '3px 8px';
        const go = () => Auth.submitSetPassword(u.username, inp, btn);
        btn.addEventListener('click', go);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });

        row.appendChild(un); row.appendChild(role); row.appendChild(inp); row.appendChild(btn);
        host.appendChild(row);
      });
      if (!users.length) host.innerHTML = '<div class="pbitem" style="color:var(--lbl4)">Kullanıcı yok.</div>';
    } catch (e) {
      console.error('[Auth] Kullanıcı listesi hatası:', e);
      host.innerHTML = '';
      const errEl = document.getElementById('admin-users-error');
      if (errEl) { errEl.textContent = e.message; errEl.style.display = 'block'; }
    }
  },

  async submitSetPassword(username, inp, btn) {
    const errEl = document.getElementById('admin-users-error');
    const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.style.display = 'block'; } };
    if (errEl) errEl.style.display = 'none';
    const nw = (inp && inp.value) || '';
    if (nw.length < 6) return showErr(`${username}: yeni parola en az 6 karakter olmalıdır.`);
    if (!confirm(`"${username}" kullanıcısının parolası değiştirilsin mi?`)) return;

    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : '').replace(/\/+$/, '') || window.location.origin;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(baseUrl + '/api/auth/admin/set-password', {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ username, new_password: nw })
      });
      if (res.status === 401) { this.logout(); return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Parola güncellenemedi');
      if (inp) inp.value = '';
      if (typeof toast === 'function') toast(`Parola güncellendi: ${data.username}`, 'success');
    } catch (e) {
      console.error('[Auth] Parola yenileme hatası:', e);
      showErr(`${username}: ${e.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  getHeaders() {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.token}`,
      'ngrok-skip-browser-warning': 'true'
    };
  },

  // Cloud Projeleri API Çağrıları
  async loadCloudProjects() {
    const listEl = document.getElementById('cloud-proj-list');
    if (!listEl) return;

    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');

    try {
      const res = await fetch(baseUrl + '/api/projects', {
        credentials: 'include',
        headers: this.getHeaders()
      });
      if (res.status === 401) {
        this.logout();
        return;
      }
      if (!res.ok) throw new Error('Projeler alınamadı');

      const projects = await res.json();

      if (projects.length === 0) {
        listEl.innerHTML = '<div class="pbitem" style="color:var(--lbl4)">Bulutta hiç projeniz yok.</div>';
      } else {
        // XSS güvenliği: proje adı/id sunucudan gelir. innerHTML'e string
        // interpolasyonu yerine createElement + textContent kullan — böylece
        // proje adındaki HTML/JS (örn. <img onerror=...>) çalıştırılamaz.
        listEl.innerHTML = '';
        projects.forEach(p => {
          const row = document.createElement('div');
          row.className = 'pbitem';
          row.style.display = 'flex';
          row.style.justifyContent = 'space-between';
          row.addEventListener('click', () => Auth.loadProject(p.id));

          const nameEl = document.createElement('span');
          nameEl.textContent = p.name;

          const delBtn = document.createElement('button');
          delBtn.className = 'ibtn danger';
          delBtn.textContent = 'Sil';
          delBtn.style.fontSize = '10px';
          delBtn.style.padding = '0 4px';
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            Auth.deleteProject(p.id);
          });

          row.appendChild(nameEl);
          row.appendChild(delBtn);
          listEl.appendChild(row);
        });
      }
    } catch (e) {
      listEl.innerHTML = `<div class="pbitem" style="color:var(--red)">Hata: ${e.message}</div>`;
    }
  },

  async deleteProject(id) {
    if (!confirm('Projeyi kalıcı olarak silmek istediğinize emin misiniz?')) return;
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');

    try {
      const res = await fetch(baseUrl + '/api/projects/' + id, {
        method: 'DELETE',
        credentials: 'include',
        headers: this.getHeaders()
      });
      if (res.status === 401) {
        this.logout();
        return;
      }
      if (!res.ok) throw new Error('Silinemedi');

      this.loadCloudProjects();
      if (typeof toast === 'function') toast('Proje silindi', 'success');
    } catch (e) {
      if (typeof toast === 'function') toast(e.message, 'error');
    }
  },

  async loadProject(id) {
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');

    try {
      const res = await fetch(baseUrl + '/api/projects/' + id, {
        credentials: 'include',
        headers: this.getHeaders()
      });
      if (res.status === 401) {
        this.logout();
        return;
      }
      if (!res.ok) throw new Error('Proje yüklenemedi');

      const p = await res.json();

      // Load into state
      if (typeof newProject === 'function') newProject(); // clear state

      if (typeof S !== 'undefined') {
        S.project = {
          id: p.id,
          name: p.name,
          mode: 'cloud',
          saved: true
        };

        // Restore files + all metadata (labels, colors, flags, casa, tracking)
        if (p.project_data) {
          S.files = p.project_data.files || [];
          if (typeof Project !== 'undefined' && Project.applyMeta) {
            Project.applyMeta(p.project_data);
            // Sunucudaki dosyaları çek ve blob URL'lerini ayarla, sonra UI'ı yükle
            await this._loadProjectFiles(p.id);
            Project.afterLoad(p.project_data);
          } else {
            S.allLbls = p.project_data.customLabels || [];
            await this._loadProjectFiles(p.id);
            if (typeof rFL === 'function') rFL();
            if (S.files.length > 0 && typeof loadI === 'function') loadI(0);
          }
        }
      }

      if (typeof Project !== 'undefined') Project.closeModal();
      if (typeof Project !== 'undefined') Project._updateTitle();

      if (typeof toast === 'function') toast('Proje yüklendi: ' + p.name, 'success');

    } catch (e) {
      if (typeof toast === 'function') toast(e.message, 'error');
    }
  },

  async syncProjectData() {
    if (!S || !S.project || S.project.mode !== 'cloud' || !S.project.id) return;

    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');

    // Aktif frame'in tüm verilerini S.files'a aktar
    if (S.idx >= 0 && S.files[S.idx]) {
      S.files[S.idx].shapes = JSON.parse(JSON.stringify(S.shapes));
      S.files[S.idx].flags  = JSON.parse(JSON.stringify(S.flags));
      S.files[S.idx].bright = S.bright;
      S.files[S.idx].cnt    = S.cnt;
    }

    const pData = (typeof Project !== 'undefined' && Project.buildProjectData)
      ? Project.buildProjectData()
      : { files: S.files, customLabels: S.allLbls };

    try {
      const res = await fetch(baseUrl + '/api/projects/' + S.project.id, {
        method: 'PUT',
        credentials: 'include',
        headers: this.getHeaders(),
        body: JSON.stringify({ project_data: pData })
      });
      if (res.status === 401) {
        this.logout();
        return;
      }
      if (!res.ok) throw new Error('Kaydedilemedi');
      S.project.saved = true;
      if (typeof setD === 'function') setD(false);

      // Proje kaydedildikten sonra yeni dosyaları sunucuya yükle
      await this._uploadProjectFiles(S.project.id);

    } catch (e) {
      console.error('Proje senkronizasyon hatası:', e);
    }
  },

  // Yerel blob URL'si olan ama sunucuya yüklenmemiş dosyaları yükle
  async _uploadProjectFiles(projectId) {
    if (!S || !S.files || !S.files.length) return;
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');
    const authHeader = { Authorization: this.getHeaders().Authorization };

    for (const f of S.files) {
      if (f._serverFileId || !f.url) continue;
      try {
        const blob = await fetch(f.url).then(r => r.blob());
        const form = new FormData();
        form.append('file', blob, f.name);
        const res = await fetch(`${baseUrl}/api/projects/${projectId}/files`, {
          method: 'POST',
          headers: authHeader,
          body: form,
        });
        if (res.ok) {
          const data = await res.json();
          f._serverFileId = data.id;
        }
      } catch (e) {
        console.warn(`[Auth] Dosya yüklenemedi: ${f.name}`, e);
      }
    }
  },

  // Sunucudaki dosyaları çek; _serverFileId ata ve yerel URL yoksa blob URL oluştur
  async _loadProjectFiles(projectId) {
    if (!S || !S.files) return;
    const baseUrl = (typeof ServerAI !== 'undefined' ? ServerAI.getServerUrl() : window.location.origin).replace(/\/+$/, '');
    try {
      const res = await fetch(`${baseUrl}/api/projects/${projectId}/files`, {
        credentials: 'include',
        headers: this.getHeaders(),
      });
      if (!res.ok) return;
      const serverFiles = await res.json(); // [{id, filename, file_type}]

      const byName = {};
      serverFiles.forEach(sf => { byName[sf.filename] = sf; });

      // Tüm dosyalar için paralel olarak blob URL oluştur
      await Promise.all(S.files.map(async f => {
        const sf = byName[f.name];
        if (!sf) return;
        f._serverFileId = sf.id;
        if (f.url) return; // zaten yerel URL var
        try {
          const dataRes = await fetch(
            `${baseUrl}/api/projects/${projectId}/files/${sf.id}/data`,
            { credentials: 'include', headers: this.getHeaders() }
          );
          if (dataRes.ok) f.url = URL.createObjectURL(await dataRes.blob());
        } catch (e) {
          console.warn(`[Auth] Dosya indirilemedi: ${f.name}`, e);
        }
      }));
    } catch (e) {
      console.warn('[Auth] _loadProjectFiles başarısız:', e);
    }
  },
};

// Initialize auth check when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  Auth.init();
});
