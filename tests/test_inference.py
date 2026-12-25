"""Inference uç noktaları: auth, model-mock'lu happy-path, doğrulama/limit hataları."""
import types

import pytest

import routes_inference as ri


# ── Auth zorunlu (token yoksa 401) ────────────────────────────────────────────
@pytest.mark.parametrize("path,payload", [
    ("/api/detect",  {"image_b64": "x", "model_path": "m.pt", "model_name": "m.pt"}),
    ("/api/classify", {"image_b64": "x", "model_path": "m.pt", "model_name": "m.pt"}),
    ("/api/segment", {"image_b64": "x", "model_path": "m.pt", "model_name": "m.pt"}),
    ("/api/track",   {"frames_b64": ["x"], "model_path": "m.pt", "model_name": "m.pt"}),
    ("/api/metrics", {"cells": [], "fps": 10}),
])
def test_inference_requires_auth(client, path, payload):
    assert client.post(path, json=payload).status_code == 401


def test_sam_predict_endpoint_removed(client, admin_headers):
    # SAM tamamen kaldırıldı → uç nokta yok (404)
    assert client.post("/api/sam-predict", json={}, headers=admin_headers).status_code == 404


# ── detect ────────────────────────────────────────────────────────────────────
def test_detect_success(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_detect")
    fake = types.SimpleNamespace(
        run=lambda img, conf, **kw: [{"x1": 1, "y1": 2, "x2": 3, "y2": 4, "label": "sperm", "conf": 0.9}])
    monkeypatch.setattr(ri, "_load_yolo_detect", lambda path: fake)
    r = client.post("/api/detect",
                    json={"image_b64": jpeg_b64, "model_path": "yolov8n.pt", "model_name": "yolov8n.pt"},
                    headers=admin_headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["count"] == 1
    assert body["detections"][0]["label"] == "sperm"


def test_detect_bad_base64_returns_400(client, admin_headers, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    r = client.post("/api/detect",
                    json={"image_b64": "!!!not-base64!!!", "model_path": "m.pt", "model_name": "m.pt"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_detect_rejects_unet_model(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "u_net.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "unet")
    r = client.post("/api/detect",
                    json={"image_b64": jpeg_b64, "model_path": "u_net.pt", "model_name": "u_net.pt"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_detect_rejects_torch_model(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "caps.pth")
    monkeypatch.setattr(ri, "_model_type", lambda n: "torch")
    r = client.post("/api/detect",
                    json={"image_b64": jpeg_b64, "model_path": "caps.pth", "model_name": "caps.pth"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_detect_missing_model_404(client, admin_headers, jpeg_b64):
    # gerçek _resolve_model_path: model dir'de olmayan ad → 404
    r = client.post("/api/detect",
                    json={"image_b64": jpeg_b64, "model_path": "yok.pt", "model_name": "yok.pt"},
                    headers=admin_headers)
    assert r.status_code == 404


def test_detect_model_path_traversal_blocked(client, admin_headers, jpeg_b64):
    # /etc/passwd → basename 'passwd' model dir'de yok → 404 (RCE engellendi)
    r = client.post("/api/detect",
                    json={"image_b64": jpeg_b64, "model_path": "/etc/passwd", "model_name": "/etc/passwd"},
                    headers=admin_headers)
    assert r.status_code == 404


# ── classify ──────────────────────────────────────────────────────────────────
def test_classify_yolo_classify_success(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_classify")
    fake = types.SimpleNamespace(run=lambda img: {"label": "Normal", "confidence": 0.88, "class_idx": 0})
    monkeypatch.setattr(ri, "_load_yolo_classify", lambda path: fake)
    r = client.post("/api/classify",
                    json={"image_b64": jpeg_b64, "model_path": "m.pt", "model_name": "Boya1.pt"},
                    headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["label"] == "Normal"


# ── segment ───────────────────────────────────────────────────────────────────
def test_segment_success(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    fake = types.SimpleNamespace(predict_to_polygons=lambda img, **kw: [[{"x": 1, "y": 2}, {"x": 3, "y": 4}, {"x": 5, "y": 6}]])
    monkeypatch.setattr(ri, "_load_unet", lambda path: fake)
    r = client.post("/api/segment",
                    json={"image_b64": jpeg_b64, "model_path": "u_net.pt", "model_name": "u_net.pt"},
                    headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["count"] == 1


# ── track ─────────────────────────────────────────────────────────────────────
def test_track_empty_frames_400(client, admin_headers):
    r = client.post("/api/track",
                    json={"frames_b64": [], "model_path": "m.pt", "model_name": "m.pt"},
                    headers=admin_headers)
    assert r.status_code == 400


def test_track_frame_cap_413(client, admin_headers, monkeypatch):
    monkeypatch.setattr(ri, "_MAX_TRACK_FRAMES", 2)
    r = client.post("/api/track",
                    json={"frames_b64": ["a", "b", "c"], "model_path": "m.pt", "model_name": "m.pt"},
                    headers=admin_headers)
    assert r.status_code == 413


def test_track_success_with_metrics(client, admin_headers, make_jpeg, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_detect", lambda path: object())
    cells = [{"cell_id": 1, "frames": [
        {"frame": 0, "x": 0, "y": 0}, {"frame": 1, "x": 10, "y": 0}, {"frame": 2, "x": 20, "y": 0}]}]
    monkeypatch.setattr(ri, "run_track", lambda model, frames, conf, frame_rate: cells)
    frames = [make_jpeg(), make_jpeg(), make_jpeg()]
    r = client.post("/api/track",
                    json={"frames_b64": frames, "model_path": "m.pt", "model_name": "m.pt",
                          "src_fps": 30, "target_fps": 10, "calibration_factor": 0.5},
                    headers=admin_headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["count"] == 1
    assert body["calibration_factor"] == 0.5
    assert "metrics" in body and "metrics_skipped" in body


# ── metrics ───────────────────────────────────────────────────────────────────
def test_metrics_reports_calibration_and_skipped(client, admin_headers):
    payload = {"fps": 10, "calibration_factor": 0.5, "cells": [
        {"cell_id": 1, "frames": [{"frame": 0, "x": 0, "y": 0}, {"frame": 1, "x": 9, "y": 2}, {"frame": 2, "x": 18, "y": 0}]},
        {"cell_id": 2, "frames": [{"frame": 0, "x": 5, "y": 5}]},   # tek kare → skipped
    ]}
    r = client.post("/api/metrics", json=payload, headers=admin_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 1
    assert body["skipped"] == 1
    assert body["calibration_factor"] == 0.5
    assert "WOB" in body["metrics"][0]


# ── classify_batch (toplu gönderim) ───────────────────────────────────────────
def test_classify_batch_torch_success(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "caps.pth")
    monkeypatch.setattr(ri, "_model_type", lambda n: "torch")
    calls = {}
    def run_batch(imgs):
        calls["n"] = len(imgs)
        return [{"label": str(i), "confidence": 0.9, "class_idx": i, "arch": "CapsNet"} for i in range(len(imgs))]
    fake = types.SimpleNamespace(run_batch=run_batch)
    monkeypatch.setattr(ri, "_load_torch", lambda path, arch=None: fake)
    crops = [{"id": "a", "x1": 0, "y1": 0, "x2": 32, "y2": 32},
             {"id": "b", "x1": 10, "y1": 10, "x2": 10, "y2": 40},   # geçersiz (alan sıfır) → error
             {"id": "c", "x1": 16, "y1": 16, "x2": 64, "y2": 64}]
    r = client.post("/api/classify_batch",
                    json={"image_b64": jpeg_b64, "model_path": "caps.pth", "model_name": "best_evl.pth", "crops": crops},
                    headers=admin_headers)
    assert r.status_code == 200, r.text
    d = r.json()
    assert calls["n"] == 2 and d["count"] == 2 and d["skipped"] == 1
    assert [x["id"] for x in d["results"]] == ["a", "b", "c"]
    assert d["results"][0]["class_idx"] == 0 and d["results"][2]["class_idx"] == 1
    assert "error" in d["results"][1]


def test_classify_batch_yolo_classify(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_classify")
    fake = types.SimpleNamespace(run_batch=lambda imgs: [{"label": "Normal", "confidence": 0.8, "class_idx": 0}] * len(imgs))
    monkeypatch.setattr(ri, "_load_yolo_classify", lambda path: fake)
    r = client.post("/api/classify_batch",
                    json={"image_b64": jpeg_b64, "model_path": "m.pt", "model_name": "Boya1.pt",
                          "crops": [{"x1": 0, "y1": 0, "x2": 20, "y2": 20}, {"x1": 5, "y1": 5, "x2": 30, "y2": 30}]},
                    headers=admin_headers)
    assert r.status_code == 200, r.text
    assert r.json()["count"] == 2 and r.json()["results"][1]["id"] == 1


def test_classify_batch_empty_crops_400(client, admin_headers, jpeg_b64):
    r = client.post("/api/classify_batch",
                    json={"image_b64": jpeg_b64, "model_path": "m.pt", "model_name": "Boya1.pt", "crops": []},
                    headers=admin_headers)
    assert r.status_code == 400


def test_classify_batch_detect_model_400(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "yolo.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_detect")
    r = client.post("/api/classify_batch",
                    json={"image_b64": jpeg_b64, "model_path": "yolo.pt", "model_name": "yolov8n.pt",
                          "crops": [{"x1": 0, "y1": 0, "x2": 20, "y2": 20}]},
                    headers=admin_headers)
    assert r.status_code == 400



# ── track: takip yöntemi + parametreler + segment parametreleri ────────────────
def test_track_passes_tracker_options(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    seen = {}
    def fake_run_track(model, frames, conf, frame_rate, tracker=None, tracker_params=None, iou=None, imgsz=None):
        list(frames); seen.update(dict(conf=conf, tracker=tracker, tracker_params=tracker_params, iou=iou, imgsz=imgsz))
        return []
    monkeypatch.setattr(ri, "run_track", fake_run_track)
    r = client.post("/api/track", headers=admin_headers,
                    json={"model_path": "m.pt", "model_name": "Motility.pt", "frames_b64": [jpeg_b64, jpeg_b64],
                          "confidence": 0.2, "src_fps": 10, "target_fps": 10,
                          "tracker": "botsort", "tracker_params": {"new_track_thresh": 0.1, "track_buffer": 45},
                          "iou": 0.6, "imgsz": 1280})
    assert r.status_code == 200, r.text
    assert seen["tracker"] == "botsort" and seen["tracker_params"]["track_buffer"] == 45
    assert seen["iou"] == 0.6 and seen["imgsz"] == 1280 and seen["conf"] == 0.2


def test_track_rejects_unknown_tracker(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    r = client.post("/api/track", headers=admin_headers,
                    json={"model_path": "m.pt", "model_name": "Motility.pt", "frames_b64": [jpeg_b64],
                          "tracker": "deepsort"})
    assert r.status_code == 400


def test_segment_passes_params(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "u.pt")
    seen = {}
    def fake(img, threshold=0.5, min_area=50.0, simplify=0.005):
        seen.update(threshold=threshold, min_area=min_area, simplify=simplify); return []
    monkeypatch.setattr(ri, "_load_unet", lambda path: types.SimpleNamespace(predict_to_polygons=fake))
    r = client.post("/api/segment", headers=admin_headers,
                    json={"image_b64": jpeg_b64, "model_path": "u.pt", "model_name": "u_net.pt",
                          "threshold": 0.35, "min_area": 120, "simplify": 0.01})
    assert r.status_code == 200
    assert seen == {"threshold": 0.35, "min_area": 120, "simplify": 0.01}


def test_resolve_tracker_cfg_writes_override_file():
    import ai_models, yaml, os
    base = ai_models.resolve_tracker_cfg("bytetrack_sperm", None)
    assert base.endswith("bytetrack_sperm.yaml")
    p = ai_models.resolve_tracker_cfg("botsort", {"new_track_thresh": 0.12, "track_buffer": 40})
    assert os.path.exists(p) and p != base
    cfg = yaml.safe_load(open(p))
    assert cfg["tracker_type"] == "botsort" and cfg["new_track_thresh"] == 0.12 and cfg["track_buffer"] == 40
    try:
        ai_models.resolve_tracker_cfg("deepsort"); assert False
    except ValueError:
        pass



# ── parçalı takip oturumu ─────────────────────────────────────────────────────
def test_track_chunked_session(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    calls = []
    def fake_run_track(model, frames, conf, frame_rate, tracker=None, tracker_params=None, iou=None, imgsz=None,
                       reset=True, frame_offset=0):
        n = len(list(frames)); calls.append((reset, frame_offset, n))
        # her parçada aynı hücre (id 7) devam eder, ikinci parçada yeni hücre (id 9)
        cells = [{"cell_id": 7, "frames": [{"frame": frame_offset + i, "x": 10 + i, "y": 5, "w": 4, "h": 4, "conf": .9, "label": "s"} for i in range(n)]}]
        if frame_offset > 0:
            cells.append({"cell_id": 9, "frames": [{"frame": frame_offset, "x": 1, "y": 1, "w": 2, "h": 2, "conf": .5, "label": "s"}]})
        return cells
    monkeypatch.setattr(ri, "run_track", fake_run_track)
    base = {"model_path": "m.pt", "model_name": "Motility.pt", "src_fps": 10, "target_fps": 10,
            "calibration_factor": 0.37, "session_id": "sess-1"}
    r1 = client.post("/api/track", headers=admin_headers,
                     json={**base, "frames_b64": [jpeg_b64] * 3, "chunk_index": 0, "frame_offset": 0, "final": False})
    assert r1.status_code == 200 and r1.json()["ok"] and r1.json()["frames_done"] == 3
    r2 = client.post("/api/track", headers=admin_headers,
                     json={**base, "frames_b64": [jpeg_b64] * 2, "chunk_index": 1, "frame_offset": 3, "final": True})
    assert r2.status_code == 200, r2.text
    d = r2.json()
    assert calls == [(True, 0, 3), (False, 3, 2)]
    assert d["frame_count"] == 5 and d["count"] == 2
    c7 = next(c for c in d["cells"] if c["cell_id"] == 7)
    assert [f["frame"] for f in c7["frames"]] == [0, 1, 2, 3, 4]
    assert "metrics" in d
    # oturum kapandı: aynı id ile devam etmek 409
    r3 = client.post("/api/track", headers=admin_headers,
                     json={**base, "frames_b64": [jpeg_b64], "chunk_index": 2, "frame_offset": 5, "final": True})
    assert r3.status_code == 409


def test_track_chunked_requires_equal_fps(client, admin_headers, jpeg_b64, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    r = client.post("/api/track", headers=admin_headers,
                    json={"model_path": "m.pt", "model_name": "Motility.pt", "frames_b64": [jpeg_b64],
                          "src_fps": 30, "target_fps": 10, "session_id": "s2", "final": False})
    assert r.status_code == 400



# ── video dosyasıyla takip ────────────────────────────────────────────────────
def _make_video(path, n=25, fps=25.0, size=(64, 48)):
    import cv2, numpy as np
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, size)
    assert vw.isOpened()
    for i in range(n):
        fr = np.zeros((size[1], size[0], 3), dtype=np.uint8); fr[:, :, 1] = (i * 9) % 255
        vw.write(fr)
    vw.release()


def test_track_video_samples_frames(client, admin_headers, tmp_path, monkeypatch):
    vid = tmp_path / "v.mp4"; _make_video(vid, n=25, fps=25.0)
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    seen = {}
    def fake_run_track(model, frames, conf, frame_rate, tracker=None, tracker_params=None, iou=None, imgsz=None,
                       reset=True, frame_offset=0):
        fr = list(frames); seen.update(n=len(fr), size=fr[0].size, tracker=tracker, tp=tracker_params, reset=reset)
        return [{"cell_id": 1, "frames": [{"frame": i, "x": 10 + i, "y": 5, "w": 4, "h": 4, "conf": .9, "label": "s"} for i in range(len(fr))]}]
    monkeypatch.setattr(ri, "run_track", fake_run_track)
    with open(vid, "rb") as fh:
        r = client.post("/api/track_video", headers=admin_headers,
                        files={"file": ("v.mp4", fh, "video/mp4")},
                        data={"model_path": "m.pt", "model_name": "Motility.pt", "target_fps": "5", "confidence": "0.2",
                              "calibration_factor": "0.37", "tracker": "botsort", "tracker_params": "{\"track_buffer\": 12}"})
    assert r.status_code == 200, r.text
    d = r.json()
    # 25 kare @25fps → 5 fps örnekleme: idx 0,5,10,15,20 → 5 kare, zamanlar 0,0.2,...
    assert seen["n"] == 5 and seen["size"] == (64, 48) and seen["tracker"] == "botsort" and seen["tp"] == {"track_buffer": 12}
    assert d["frame_count"] == 5 and d["frame_times"] == [0.0, 0.2, 0.4, 0.6, 0.8]
    assert d["src_fps"] == 25.0 and d["count"] == 1 and "metrics" in d


def test_track_video_rejects_bad_file(client, admin_headers, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    r = client.post("/api/track_video", headers=admin_headers,
                    files={"file": ("x.mp4", b"not a video at all" * 100, "video/mp4")},
                    data={"model_path": "m.pt", "model_name": "Motility.pt"})
    assert r.status_code == 400



def test_detect_video_per_frame(client, admin_headers, tmp_path, monkeypatch):
    vid = tmp_path / "d.mp4"; _make_video(vid, n=20, fps=10.0)
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_detect")
    calls = []
    fake = types.SimpleNamespace(run=lambda img, conf, iou=None, imgsz=None: (calls.append((conf, iou, imgsz)) or [{"x1": 1, "y1": 2, "x2": 3, "y2": 4, "label": "s", "conf": 0.7}]))
    monkeypatch.setattr(ri, "_load_yolo_detect", lambda path: fake)
    with open(vid, "rb") as fh:
        r = client.post("/api/detect_video", headers=admin_headers, files={"file": ("d.mp4", fh, "video/mp4")},
                        data={"model_path": "m.pt", "model_name": "yolo.pt", "target_fps": "5", "confidence": "0.4", "iou": "0.6", "imgsz": "640"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["frame_count"] == 10 and len(d["frames"]) == 10 and d["count"] == 10
    assert d["frame_times"][:3] == [0.0, 0.2, 0.4] and calls[0] == (0.4, 0.6, 640)
