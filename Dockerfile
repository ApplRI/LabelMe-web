FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
# ultralytics/matplotlib yazılabilir config dizini ister; container'da /tmp kullan.
ENV MPLCONFIGDIR=/tmp/matplotlib
ENV YOLO_CONFIG_DIR=/tmp/ultralytics

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# torch/torchvision: varsayılan CUDA (cu128) wheel'leri.
# Ayrı layer: requirements.txt değişse bile bu dev katman cache'te kalır.
# GPU: CUDA 12.8 wheel'leri (sürücü >= 570 gerekir). CPU-only imaj için:
#   docker compose build --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG TORCH_INDEX=https://download.pytorch.org/whl/cu128
RUN pip install --no-cache-dir torch torchvision --index-url ${TORCH_INDEX}

# requirements.txt önce kopyalanır → değişmedikçe pip layer cache korunur.
# torch zaten kurulu olduğundan pip onu tekrar indirmez.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Root olmayan kullanıcı (güvenlik sertleştirmesi)
RUN useradd -m -u 1001 labelme

# Yazılabilir dizinler: /app/data (SQLite DB volume) ve /app/uploads (DB-bazlı
# proje dosya yüklemeleri). Container 'labelme' (uid 1001) olarak çalışır ve /app
# root'a ait olduğu için bu alt dizinler ÖNCEDEN labelme sahipliğiyle açılmalı —
# aksi halde file_routes.py açılışta os.makedirs('/app/uploads') ile izin hatası
# verip container'ı restart-loop'a sokar.
RUN mkdir -p /app/data /app/uploads && chown labelme:labelme /app/data /app/uploads

COPY --chown=labelme:labelme . .

USER labelme

EXPOSE 8000

# AI inference CPU-yoğun: worker sayısı UVICORN_WORKERS env ile ayarlanır.
# Varsayılan 1: SQLite eşzamanlı yazıda "database is locked" verir; ayrıca login
# rate-limiter ve model cache her worker'da ayrı tutulur. Tek-instance kurulum
# (okul makinesi) için 1 worker hem stabil hem yeterli. Merkezi DB'ye (Postgres)
# geçilirse UVICORN_WORKERS ile artırılabilir.
CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port 8000 --workers ${UVICORN_WORKERS:-1}"]
