# LabelMe-Web

Mikroskop görüntüleri ve videoları için web tabanlı etiketleme ve sperm analizi
uygulaması. Masaüstü LabelMe iş akışını tarayıcıya taşır; üzerine yapay zekâ ile
tespit, takip, sınıflandırma, segmentasyon ve CASA (bilgisayar destekli sperm
analizi) ölçümlerini ekler.

**Canlı uygulama:** <https://annotater.hilab.yildiz.edu.tr/>

## Proje ekibi

- **Ekip:** Eray Yılmaz, Enes İpek
- **Danışman:** Doç. Dr. Hamza Osman İlhan
- **Kurum:** Yıldız Teknik Üniversitesi, Bilgisayar Mühendisliği Bölümü

## Özellikler

- **Etiketleme:** görüntü ve video kareleri üzerinde şekil çizme, düzenleme, geri alma; JSON ve YOLO biçiminde dışa aktarma
- **Tespit ve takip:** YOLO ile nesne tespiti, ultralytics izleyicileriyle video üzerinde takip
- **Sınıflandırma ve segmentasyon:** morfoloji / hareket sınıflandırması, U-Net segmentasyonu
- **CASA:** yörüngelerden kinematik metrikler (VCL, VSL, VAP, LIN, STR, WOB vb.) ve hareket derecelendirmesi
- **Raporlar:** tespit, hareket, morfoloji ve segmentasyon raporları; Excel, CSV ve PNG çıktısı
- **Kullanıcılar ve projeler:** JWT ile giriş, admin / kullanıcı rolleri, yerel ve sunucu projeleri

## Teknolojiler

| Katman | Kullanılanlar |
|---|---|
| Backend | Python, FastAPI, SQLAlchemy, SQLite |
| Yapay zekâ | PyTorch, Ultralytics YOLO, OpenCV |
| Frontend | HTML, CSS, JavaScript (Canvas 2D, derleme adımı yok) |
| Sunucu | Docker, Docker Compose, Uvicorn |

## Klasör yapısı

```
server.py              Uygulama girişi: middleware, router'lar, statik dosyalar
settings.py            Ortam değişkenleri, CORS ve sınırlar
auth.py                Giriş, JWT, kullanıcı ve parola yönetimi
db.py, schemas.py      Veritabanı tabloları ve istek modelleri
projects.py            Kullanıcı projeleri API'si
file_routes.py         Proje dosyası yükleme / indirme
routes_files.py        Sunucudaki veri ve proje klasörleri
routes_inference.py    Tespit, takip, sınıflandırma, segmentasyon, metrikler
routes_models.py       Model yükleme / silme (admin)
routes_settings.py     Analiz varsayılanları
routes_meta.py         Sağlık kontrolü ve model listesi
ai_models.py           Model sarmalayıcıları (YOLO, U-Net, sınıflandırıcılar)
model_registry.py      Model yükleme ve önbellek
casa.py                CASA kinematik hesapları
bytetrack_sperm.yaml   Takip ayarları

index.html             Arayüz
js/                    Arayüz modülleri (çizim, dosyalar, yapay zekâ, raporlar)
css/, brand/           Stil dosyaları ve logolar

Dockerfile, docker-compose.yml   Sunucu kurulumu
Models/                Model ağırlıkları buraya konur
tests/, tools/         Otomatik testler ve GPU kontrol betiği
```

## Çalıştırma

### Docker ile

```bash
docker compose up --build
```

Ardından <http://localhost:8000> adresini açın. Varsayılan imaj CUDA sürümünü kurar;
yalnız CPU için önce şu komutla derleyin:

```bash
docker compose build --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cpu
```

### Docker olmadan

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn server:app --port 8000
```

### İlk giriş (yalnız yerel geliştirme)

| Kullanıcı | Parola | Rol |
|---|---|---|
| `admin` | `dev-admin-pass` | admin |
| `demo` | `dev-user-pass` | kullanıcı |

Gerçek bir sunucuda `.env.example` dosyasını `.env` olarak kopyalayıp güçlü değerler
girin. `LABELME_ENV=production` iken uygulama varsayılan JWT anahtarı veya admin
parolasıyla başlamaz.

## Testler

```bash
pip install -r requirements-dev.txt
pytest
```

Testler modelleri taklit eder, ağırlık dosyası gerekmez. Ayrıntılar: [tests/README.md](tests/README.md)

## Depoda olmayanlar

Model ağırlıkları, hasta görüntüleri ve videoları, etiket verileri, veritabanı ve
sunucuya özel ayarlar gizlilik ve boyut nedeniyle depoya eklenmemiştir.
