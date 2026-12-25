"""tests/test_server_projects.py — Sunucu projeleri: DATA_ROOT (salt okunur) + PROJECTS_ROOT (yazılabilir),
video listeleme/akıtma, proje oluşturma, track_video/detect_video `server_path`."""
import json
import types

import pytest

import routes_inference as ri


# ── browse: DATA_ROOT ────────────────────────────────────────────────────────
def test_browse_data_root_lists_dirs_with_counts(client, admin_headers, sample_data, tmp_paths):
    r = client.get("/projects/browse", headers=admin_headers)
    assert r.status_code == 200
    b = r.json()
    assert b["parent"] is None and b["root"] == str(tmp_paths["data_root"].resolve())
    d = {x["name"]: x for x in b["dirs"]}
    assert d["deney1"]["img_count"] == 2 and d["deney1"]["video_count"] == 1
    assert d["bos"]["img_count"] == 0


def test_browse_data_dir_lists_files_with_kind(client, admin_headers, sample_data):
    r = client.get(f"/projects/browse?path={sample_data}", headers=admin_headers)
    assert r.status_code == 200
    b = r.json()
    kinds = {f["name"]: f["kind"] for f in b["files"]}
    assert kinds == {"a.png": "image", "b.png": "image", "v1.mp4": "video"}
    assert b["img_count"] == 2 and b["video_count"] == 1 and b["parent"] is not None


def test_browse_projects_root_is_outside_data_root_403(client, admin_headers, tmp_paths):
    r = client.get(f"/projects/browse?path={tmp_paths['projects_root']}", headers=admin_headers)
    assert r.status_code == 403


# ── create / open / list ─────────────────────────────────────────────────────
def test_create_project_from_data_dir_then_open(client, admin_headers, sample_data, tmp_paths):
    r = client.post("/projects/create", headers=admin_headers, json={"name": "Deney 1", "data_dir": str(sample_data)})
    assert r.status_code == 200, r.text
    b = r.json()
    pdir = tmp_paths["projects_root"] / "Deney 1"
    assert b["project_dir"] == str(pdir.resolve()) and b["data_dir"] == str(sample_data.resolve())
    assert b["image_count"] == 2 and b["video_count"] == 1 and b["videos"][0]["name"] == "v1.mp4"
    meta = json.loads((pdir / "project.json").read_text(encoding="utf-8"))
    assert meta["name"] == "Deney 1" and meta["data_dir"] == str(sample_data.resolve()) and meta["created_by"] == "admin"
    # veri klasörüne hiçbir şey yazılmadı
    assert sorted(p.name for p in sample_data.iterdir()) == ["a.png", "b.png", "v1.mp4"]

    r2 = client.post("/projects/open", headers=admin_headers, json={"project_dir": str(pdir)})
    assert r2.status_code == 200 and r2.json()["video_count"] == 1 and r2.json()["meta"]["data_dir"]

    r3 = client.get("/projects/list", headers=admin_headers)
    rows = {p["name"]: p for p in r3.json()["projects"]}
    assert rows["Deney 1"]["img_count"] == 2 and rows["Deney 1"]["video_count"] == 1
    assert rows["Deney 1"]["data_dir"] == str(sample_data.resolve()) and rows["Deney 1"]["data_missing"] is False


def test_create_duplicate_409_and_bad_inputs(client, admin_headers, sample_data, tmp_paths):
    ok = client.post("/projects/create", headers=admin_headers, json={"name": "P", "data_dir": str(sample_data)})
    assert ok.status_code == 200
    assert client.post("/projects/create", headers=admin_headers,
                       json={"name": "P", "data_dir": str(sample_data)}).status_code == 409
    # kötü ad
    for bad in ("", "../x", "a/b", "x" * 81):
        assert client.post("/projects/create", headers=admin_headers,
                           json={"name": bad, "data_dir": str(sample_data)}).status_code == 400
    # veri kökü dışı / olmayan veri klasörü
    assert client.post("/projects/create", headers=admin_headers,
                       json={"name": "Q", "data_dir": str(tmp_paths["projects_root"])}).status_code == 403
    assert client.post("/projects/create", headers=admin_headers,
                       json={"name": "Q", "data_dir": str(tmp_paths["data_root"] / "yok")}).status_code == 404
    assert client.post("/projects/create", json={"name": "Q", "data_dir": str(sample_data)}).status_code == 401


def test_open_legacy_project_with_images_in_project_dir(client, admin_headers, sample_project):
    """Eski davranış: project.json'da data_dir yoksa görseller proje klasörünün kendisinden."""
    r = client.post("/projects/open", headers=admin_headers, json={"project_dir": str(sample_project)})
    assert r.status_code == 200
    b = r.json()
    assert b["image_count"] == 2 and b["video_count"] == 0 and b["data_dir"] == str(sample_project.resolve())


def test_open_project_with_missing_data_dir_404(client, admin_headers, tmp_paths):
    pdir = tmp_paths["projects_root"] / "kayip"; pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "project.json").write_text(json.dumps({"name": "k", "data_dir": str(tmp_paths["data_root"] / "silindi")}), encoding="utf-8")
    assert client.post("/projects/open", headers=admin_headers, json={"project_dir": str(pdir)}).status_code == 404
    rows = {p["name"]: p for p in client.get("/projects/list", headers=admin_headers).json()["projects"]}
    assert rows["k"]["data_missing"] is True


# ── save: yalnız PROJECTS_ROOT, data_dir korunur, kök dışı data_dir reddedilir ─
def test_save_preserves_data_dir_and_rejects_outside(client, admin_headers, sample_data, tmp_paths):
    client.post("/projects/create", headers=admin_headers, json={"name": "S", "data_dir": str(sample_data)})
    pdir = tmp_paths["projects_root"] / "S"
    r = client.post("/projects/save", headers=admin_headers,
                    json={"project_dir": str(pdir), "project": {"name": "S", "files": [{"name": "a.png", "shapes": [1]}]}})
    assert r.status_code == 200
    meta = json.loads((pdir / "project.json").read_text(encoding="utf-8"))
    assert meta["data_dir"] == str(sample_data.resolve()) and meta["files"][0]["shapes"] == [1] and meta["created_by"] == "admin"
    # veri klasörüne kaydetme girişimi → 403 (veri kökü yazılamaz)
    r2 = client.post("/projects/save", headers=admin_headers, json={"project_dir": str(sample_data), "project": {"x": 1}})
    assert r2.status_code == 403
    assert not (sample_data / "project.json").exists()
    # kök dışı data_dir kaydedilemez
    r3 = client.post("/projects/save", headers=admin_headers,
                     json={"project_dir": str(pdir), "project": {"name": "S", "data_dir": "/etc"}})
    assert r3.status_code == 403


# ── dosya akıtma ──────────────────────────────────────────────────────────────
def test_serve_image_from_data_root(client, admin_headers, sample_data):
    r = client.get(f"/projects/image?path={sample_data / 'a.png'}", headers=admin_headers)
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/")


def test_serve_video_supports_range(client, admin_headers, admin_token, sample_data):
    v = sample_data / "v1.mp4"
    r = client.get(f"/projects/video?path={v}", headers=admin_headers)
    assert r.status_code == 200 and r.headers["content-type"].startswith("video/")
    assert r.headers.get("accept-ranges") == "bytes"
    r2 = client.get(f"/projects/video?path={v}&access_token={admin_token}", headers={"Range": "bytes=0-99"})
    assert r2.status_code == 206 and len(r2.content) == 100
    # görsel uç noktası video vermez, video uç noktası görsel vermez
    assert client.get(f"/projects/video?path={sample_data / 'a.png'}", headers=admin_headers).status_code == 400
    assert client.get(f"/projects/image?path={v}", headers=admin_headers).status_code == 400


def test_serve_video_outside_roots_403(client, admin_headers, tmp_paths):
    v = tmp_paths["tmp"] / "disarida.mp4"; v.write_bytes(b"x" * 10)
    assert client.get(f"/projects/video?path={v}", headers=admin_headers).status_code == 403


# ── track_video / detect_video: server_path ───────────────────────────────────
def test_track_video_with_server_path(client, admin_headers, sample_data, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    seen = {}
    def fake_run_track(model, frames, conf, frame_rate, tracker=None, tracker_params=None, iou=None, imgsz=None,
                       reset=True, frame_offset=0):
        fr = list(frames); seen["n"] = len(fr)
        return [{"cell_id": 1, "frames": [{"frame": i, "x": 1 + i, "y": 1, "w": 2, "h": 2, "conf": .9, "label": "s"} for i in range(len(fr))]}]
    monkeypatch.setattr(ri, "run_track", fake_run_track)
    r = client.post("/api/track_video", headers=admin_headers,
                    data={"server_path": str(sample_data / "v1.mp4"), "model_path": "m.pt", "model_name": "Motility.pt",
                          "target_fps": "5", "calibration_factor": "0.37"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert seen["n"] == 5 and d["frame_count"] == 5 and d["src_fps"] == 10.0 and "metrics" in d
    assert (sample_data / "v1.mp4").exists()     # kaynak dosya silinmedi


def test_detect_video_with_server_path(client, admin_headers, sample_data, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_model_type", lambda n: "yolo_detect")
    fake = types.SimpleNamespace(run=lambda img, conf, iou=None, imgsz=None: [{"x1": 1, "y1": 2, "x2": 3, "y2": 4, "label": "s", "conf": 0.7}])
    monkeypatch.setattr(ri, "_load_yolo_detect", lambda path: fake)
    r = client.post("/api/detect_video", headers=admin_headers,
                    data={"server_path": str(sample_data / "v1.mp4"), "model_path": "m.pt", "model_name": "yolo.pt", "target_fps": "10"})
    assert r.status_code == 200, r.text
    assert r.json()["frame_count"] == 10 and (sample_data / "v1.mp4").exists()


def test_video_server_path_validation(client, admin_headers, sample_data, tmp_paths, monkeypatch):
    monkeypatch.setattr(ri, "_resolve_model_path", lambda p: "dummy.pt")
    monkeypatch.setattr(ri, "_load_yolo_track", lambda path: object())
    base = {"model_path": "m.pt", "model_name": "Motility.pt"}
    # kök dışı
    out = tmp_paths["tmp"] / "x.mp4"; out.write_bytes(b"0" * 10)
    assert client.post("/api/track_video", headers=admin_headers, data={**base, "server_path": str(out)}).status_code == 403
    # video değil
    assert client.post("/api/track_video", headers=admin_headers, data={**base, "server_path": str(sample_data / "a.png")}).status_code == 400
    # olmayan dosya
    assert client.post("/api/track_video", headers=admin_headers, data={**base, "server_path": str(sample_data / "yok.mp4")}).status_code == 404
    # ne dosya ne yol
    assert client.post("/api/track_video", headers=admin_headers, data=base).status_code == 400
