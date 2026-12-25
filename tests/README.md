# Test paketi (pytest)

Backend için kapsamlı otomatik test paketi. FastAPI `TestClient` ile gerçek HTTP
akışı; ağır ML modelleri **mock'lanır** (torch/ultralytics gerektirmez).

## Çalıştırma

```bash
# Bağımlılıklar (runtime + test):
pip install -r requirements-dev.txt

# Tüm testler:
pytest

# Kapsam raporu:
pytest --cov=. --cov-report=term-missing

# Tek dosya:
pytest tests/test_auth.py -v
```

## Kapsanan alanlar

| Dosya | Kapsam |
|---|---|
| `test_auth.py` | login (başarı/yanlış/bilinmeyen), JWT (exp/iat/tamper/yanlış-secret/silinmiş-kullanıcı), register-403, admin create-user (auth/rol/şifre-min/kullanıcı-min/duplicate), **rate-limit (429)**, SHA-256→bcrypt yükseltme |
| `test_meta.py` | `/health` (açık+minimal), `/config` `/models` `/model-labels` (auth), yalnız `.pt/.pth` listeleme, `set_model_dir` |
| `test_inference.py` | tüm uç noktalarda auth-401, mock'lu detect/classify/segment/track happy-path, bozuk base64→400, model-tipi reddi, **model_path traversal→404**, track frame-cap→413, metrics calibration+skipped |
| `test_files_sandbox.py` | sandbox auth, browse/open/image/save, **path-traversal→403**, bozuk project.json→meta_error, image query-token auth |
| `test_projects_api.py` | CRUD, **kullanıcılar-arası izolasyon (IDOR)**, delete→204 |
| `test_file_routes.py` | upload **uzantı allowlist** (.html/.js reddi), `_safe_filename`, dosya CRUD, çapraz-kullanıcı |
| `test_model_registry.py` | `_model_type` dalları + cache, `_infer_arch_from_name`, `_resolve_model_path` **traversal hapsi** |
| `test_casa.py` | CASA formülleri, **WOB**, kenar durumlar (2-nokta/durağan/sıfır-fps/sıfır-kalibrasyon), grade sınırları, tek-kare atlama |
| `test_security.py` | gövde boyut limiti→413, CORS parse, `/openapi.json` |

## Notlar

- `tests/conftest.py` her testten önce DB'yi sıfırlar (izolasyon) ve `admin` /
  `demo` kullanıcılarını tohumlar. Token fixture'ları: `admin_headers`, `user_headers`.
- ML model yükleyiciler (`_load_yolo_detect` vb.) `monkeypatch` ile mock'lanır →
  testler torch/ultralytics olmadan da çalışır.
