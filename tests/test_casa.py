"""CASA kinematik metrikleri — formül doğruluğu + kenar durumlar (WOB dahil)."""
import math

import pytest

import casa


def _approx(a, b, tol=1e-6):
    return math.isclose(a, b, rel_tol=1e-6, abs_tol=tol)


# ── Temel doğruluk ────────────────────────────────────────────────────────────
def test_straight_line_constant_velocity():
    # x: 0,10,20,30 ; dt=1 ; s=1 → her adım 10 px → VCL=VSL=VAP=10
    pts = [(0, 0), (10, 0), (20, 0), (30, 0)]
    m = casa.compute_cell_metrics(pts, fps=1.0, s=1.0)
    assert _approx(m["VCL"], 10.0)
    assert _approx(m["VSL"], 10.0)
    assert _approx(m["VAP"], 10.0)
    assert _approx(m["STR"], 100.0)
    assert _approx(m["LIN"], 100.0)
    assert _approx(m["WOB"], 100.0)


def test_wob_is_vap_over_vcl():
    # Zikzak: VCL > VAP → WOB < 100
    pts = [(0, 0), (10, 10), (20, 0), (30, 10), (40, 0)]
    m = casa.compute_cell_metrics(pts, fps=1.0, s=1.0)
    assert 0 < m["WOB"] <= 100
    expected = (m["VAP"] / m["VCL"]) * 100 if m["VCL"] > 0 else 0
    assert _approx(m["WOB"], round(expected, 2), tol=0.01)


def test_wob_present_in_output_keys():
    m = casa.compute_cell_metrics([(0, 0), (5, 0)], fps=1.0, s=1.0)
    for k in ("VCL", "VSL", "VAP", "ALH_mean", "ALH_max", "BCF", "STR", "LIN", "WOB", "grade"):
        assert k in m


# ── Kenar durumlar ────────────────────────────────────────────────────────────
def test_two_point_track_vcl_equals_vsl():
    pts = [(0, 0), (10, 0)]
    m = casa.compute_cell_metrics(pts, fps=1.0, s=1.0)
    assert _approx(m["VCL"], m["VSL"])     # iki nokta: yol = yer değiştirme


def test_stationary_cell_is_grade_d():
    pts = [(5, 5)] * 6
    m = casa.compute_cell_metrics(pts, fps=10.0, s=0.37)
    assert m["VCL"] == 0.0
    assert m["grade"] == "Grade D"


def test_zero_fps_does_not_crash():
    m = casa.compute_cell_metrics([(0, 0), (10, 0)], fps=0, s=1.0)
    assert isinstance(m["VCL"], float)   # dt=1 fallback, patlamaz


def test_zero_calibration_yields_zero_velocity():
    m = casa.compute_cell_metrics([(0, 0), (10, 0), (20, 0)], fps=1.0, s=0.0)
    assert m["VCL"] == 0.0
    assert m["grade"] == "Grade D"


def test_str_lin_wob_guarded_against_zero_division():
    # Tek noktaya çökmüş gibi: tüm metrikler 0, bölme hatası yok
    pts = [(0, 0), (0, 0), (0, 0)]
    m = casa.compute_cell_metrics(pts, fps=1.0, s=1.0)
    assert m["STR"] == 0.0 and m["LIN"] == 0.0 and m["WOB"] == 0.0


# ── classify_grade sınır değerleri ────────────────────────────────────────────
def test_grade_d_below_vcl_5():
    assert casa.classify_grade(vcl=4.9, vsl=100, vap=100) == "Grade D"


def test_grade_a_high_vsl_high_str():
    # vsl>25 ve str>75 → A
    assert casa.classify_grade(vcl=50, vsl=40, vap=45) == "Grade A"


def test_grade_b_low_vsl_high_str():
    # vsl<=25 ve str>75
    assert casa.classify_grade(vcl=10, vsl=20, vap=24) == "Grade B"


def test_grade_c_low_str():
    # str<=75 → C (vcl>=5)
    assert casa.classify_grade(vcl=30, vsl=10, vap=30) == "Grade C"


# ── compute_metrics_for_cells ─────────────────────────────────────────────────
def test_single_frame_tracks_skipped():
    cells = [
        {"cell_id": 1, "frames": [{"frame": 0, "x": 0, "y": 0}]},                       # tek kare → atla
        {"cell_id": 2, "frames": [{"frame": 0, "x": 0, "y": 0}, {"frame": 1, "x": 9, "y": 0}]},
    ]
    out = casa.compute_metrics_for_cells(cells, fps=10.0, s=0.37)
    assert len(out) == 1
    assert out[0]["cell_id"] == 2


def test_empty_cells_returns_empty():
    assert casa.compute_metrics_for_cells([], fps=10.0, s=0.37) == []


def test_frames_sorted_before_metrics():
    # Karışık sıralı kareler doğru sıralanmalı (VSL ilk→son noktayı kullanır)
    cells = [{"cell_id": 1, "frames": [
        {"frame": 2, "x": 20, "y": 0},
        {"frame": 0, "x": 0, "y": 0},
        {"frame": 1, "x": 10, "y": 0},
    ]}]
    out = casa.compute_metrics_for_cells(cells, fps=1.0, s=1.0)
    assert _approx(out[0]["VSL"], 10.0)   # (20-0)/2 adım


# ── Yardımcılar ───────────────────────────────────────────────────────────────
def test_downsample_indices():
    assert casa.downsample_indices(9, 30, 10) == [0, 3, 6]
    assert casa.downsample_indices(5, 10, 10) == [0, 1, 2, 3, 4]   # target>=src
    assert casa.downsample_indices(5, 30, 0) == [0, 1, 2, 3, 4]    # geçersiz target


def test_smooth_path_preserves_endpoints():
    pts = [(0, 0), (5, 9), (10, 0), (15, 9)]
    sm = casa.smooth_path(pts, 1)
    assert sm[0] == pts[0]
    assert sm[-1] == pts[-1]
    assert len(sm) == len(pts)



def test_grade_params_and_mad():
    import casa
    # varsayılan eşikler
    assert casa.classify_grade(4.9, 0, 0) == "Grade D"
    assert casa.classify_grade(50, 30, 35) == "Grade A"      # STR 85 > 75, VSL 30 > 25
    assert casa.classify_grade(50, 20, 22) == "Grade B"      # STR 90, VSL 20 <= 25
    assert casa.classify_grade(50, 20, 40) == "Grade C"      # STR 50
    # eşikler değiştirilebilir
    assert casa.classify_grade(50, 30, 35, {"vsl_a": 40}) == "Grade B"
    assert casa.classify_grade(50, 30, 35, {"str_min": 90}) == "Grade C"
    assert casa.classify_grade(50, 30, 35, {"vcl_min": 60}) == "Grade D"
    # MAD: düz çizgi 0, zigzag büyük
    assert casa._mad([(0, 0), (1, 0), (2, 0), (3, 0)]) == 0.0
    assert casa._mad([(0, 0), (1, 1), (2, 0), (3, 1)]) > 80
    m = casa.compute_cell_metrics([(0, 0), (1, 0.2), (2, 0), (3, 0.2), (4, 0)], 10.0, 1.0, {"vcl_min": 0.1})
    assert "MAD" in m and m["MAD"] >= 0
    rows = casa.compute_metrics_for_cells([{"cell_id": 3, "frames": [{"frame": i, "x": i * 2.0, "y": 0.0} for i in range(6)]}], 10.0, 0.37)
    assert rows[0]["frame_count"] == 6 and rows[0]["cell_id"] == 3
