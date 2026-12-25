"""GPU duman testi — container içinde çalıştır:
    docker exec -w /app labelme-web python tools/gpu_smoke_test.py

Torch/CUDA durumunu, aygıt seçimini ve üç inference yolunu (YOLO detect, torch
sınıflandırıcı, U-Net) gerçek model dosyalarıyla dener; GPU'da ve CPU'da süre ölçer.
Model dosyaları /app/Models altında aranır; bulunamayanlar atlanır.
"""
from __future__ import annotations
import os, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, os.getcwd())  # /tmp gibi bir yerden calistirilsa da /app bulunsun
import numpy as np
from PIL import Image

import torch
print(f"torch {torch.__version__} | cuda build {torch.version.cuda} | cuda available {torch.cuda.is_available()}")
if torch.cuda.is_available():
    print("GPU:", torch.cuda.get_device_name(0))

import ai_models, model_registry
print("LABELME_DEVICE =", os.environ.get("LABELME_DEVICE", "auto"), "->", ai_models.get_device())

mdir = model_registry._get_model_dir()
print("Model dizini:", mdir)
img = Image.fromarray((np.random.rand(480, 640, 3) * 255).astype("uint8"))

def timed(label, fn, n=3):
    fn()  # ısınma
    t = time.perf_counter()
    for _ in range(n):
        out = fn()
    dt = (time.perf_counter() - t) / n
    print(f"  {label}: {dt*1000:.0f} ms/örnek")
    return out

def first_existing(*names):
    for n in names:
        p = mdir / n
        if p.exists():
            return str(p)
    return None

# 1) YOLO detect
p = first_existing("yolov8n.pt", "yolo11n.pt", "YOLOv8_BoostTract_AllData.pt")
if p:
    print("\n[YOLO detect]", Path(p).name)
    m = ai_models.YoloModel(); m.load(p)
    shapes = timed("detect", lambda: m.run(img, conf=0.05))
    print("  tespit:", len(shapes))
else:
    print("\n[YOLO detect] model yok, atlandı")

# 2) Torch sınıflandırıcı (CapsNet)
p = first_existing("best_evl_result_fold1.pth", "best_FixCapsNet_0809_125945.pth", "ClassificationModel.pth")
if p:
    print("\n[Torch classify]", Path(p).name)
    try:
        arch = model_registry._infer_arch_from_name(Path(p).name)
        m = model_registry._load_torch(p, arch)
        dev = next(m.model.parameters()).device
        print("  model aygıtı:", dev, "| arch:", m.arch)
        r = timed("classify", lambda: m.run(img))
        print("  sonuç:", r)
    except Exception as e:
        print("  HATA:", type(e).__name__, str(e)[:300])
else:
    print("\n[Torch classify] model yok, atlandı")

# 3) U-Net
p = first_existing("u_net_traced.pt")
if p:
    print("\n[U-Net]", Path(p).name)
    m = ai_models.UnetSegmenter(); m.load(p)
    try:
        print("  model aygıtı:", next(m.model.parameters()).device)
    except Exception:
        pass
    mask = timed("segment", lambda: m.predict(img))
    print("  maske:", mask.shape, mask.dtype)
else:
    print("\n[U-Net] model yok, atlandı")

if torch.cuda.is_available():
    print(f"\nGPU bellek kullanımı: {torch.cuda.memory_allocated()/1e6:.0f} MB ayrılmış, "
          f"{torch.cuda.memory_reserved()/1e6:.0f} MB rezerve")
print("\nOK")
