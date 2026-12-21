"""Unit tests for Three-Tier Hardware Skill Verification (Tier 1 AST Lint & Tier 2 3D OBB SAT / Kinodynamics / Phase Rules)."""
from __future__ import annotations

import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SKILLS_ROOT = Path(__file__).resolve().parents[1] / "hardware-skills"
LINT_SCRIPT = SKILLS_ROOT / "hardware-skill-development-loop" / "scripts" / "code-lint.py"
AUDIT_SCRIPT = SKILLS_ROOT / "hardware-skill-development-loop" / "scripts" / "motion-audit.py"
VISUAL_SCRIPT = SKILLS_ROOT / "hardware-skill-development-loop" / "scripts" / "visual-audit.py"


def _load_mod(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Tier1AstLinterTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lint = _load_mod("code_lint", LINT_SCRIPT)

    def test_clean_handler_with_env_fallback_and_finally_passes_zero_issues(self) -> None:
        src = """
import math, os, time
import interface_to_unity as sim

def run_clean(entity: str):
    ip = os.environ.get("SIMU_TARGET_IP", "172.29.10.10")
    url = os.getenv("SIMU_LAUNCHER_URL") or "http://172.29.10.10:8021"
    glb = "/workspace/src/simu_qywx/assets/window.glb"
    sim.configure_target_ip(ip)
    sim.set_entity_pose_publish_rate(25.0)
    try:
        for i in range(40):
            pose = sim.get_entity_pose_state(entity)
            if not pose:
                pose = sim.get_entity_http(entity, timeout=1.0)
            yaw_err = math.atan2(math.sin(target_yaw - cur_yaw), math.cos(target_yaw - cur_yaw))
            sim.set_entity_velocity(entity, 0.5, 0.8 * yaw_err)
            time.sleep(0.05)
    finally:
        sim.set_entity_velocity(entity, 0.0, 0.0)
        sim.set_entity_pose_publish_rate(0)
    return url, glb
"""
        rep = self.lint.lint_source(src, "clean.py")
        self.assertTrue(rep["ok"], rep)
        self.assertEqual(rep["errors"], [])
        self.assertEqual(rep["warnings"], [])

    def test_detects_blocking_loop_call_unreleased_lease_tmp_glb_hardcoded_ip_and_unwrapped_yaw(self) -> None:
        bad_src = """
import subprocess, time
import interface_to_unity as sim

def run_buggy(entity: str):
    url = "http://172.29.10.10:8021/api/v1/simulation/status"
    sim.create_entity_http("wall_1", "/tmp/window_wall.glb", x=5.0, y=0.0, z=0.0)
    sim.set_image_publish_rate(15, quality=80)
    dt = 0.05
    while True:
        ents = sim.get_entities_http(timeout=2.0)
        scan = sim.get_entity_lidar_state(entity)
        subprocess.run(["echo", "tick"])
        err = target_yaw - current_yaw
        sim.set_entity_velocity(entity, 1.0, 0.5 * err)
        time.sleep(dt)
    return url, ents, scan
"""
        rep = self.lint.lint_source(bad_src, "buggy.py")
        self.assertFalse(rep["ok"])
        err_rules = {e["rule"] for e in rep["errors"]}
        warn_rules = {w["rule"] for w in rep["warnings"]}
        self.assertIn("hardcoded_sim_ip", err_rules)
        self.assertIn("ephemeral_tmp_model_uri", err_rules)
        self.assertIn("unreleased_stream_lease", err_rules)
        self.assertIn("blocking_call_in_control_loop", err_rules)
        self.assertIn("actuator_without_finally_stop", warn_rules)
        self.assertIn("unwrapped_angle_diff", warn_rules)


class Tier2MotionAuditUpgradeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.audit = _load_mod("motion_audit", AUDIT_SCRIPT)

    def test_rotated_window_frame_passes_3d_obb_where_coarse_world_aabb_falsely_collides(self) -> None:
        # Building facade with window centered at (8.0, 1.0, 3.0), rotated +35 deg CCW around +Z.
        # Opening width = 1.80 m (y_local in [-0.90, +0.90]), height = 1.60 m (z in [2.20, 3.80]), wall thickness = 0.30 m.
        yaw_deg = 35.0
        yaw_rad = math.radians(yaw_deg)
        nx, ny = math.cos(yaw_rad), math.sin(yaw_rad)  # window normal direction
        tx, ty = -ny, nx  # along-wall tangent direction
        cx, cy, cz = 8.0, 1.0, 3.0

        # Four structural OBBs forming the rotated building facade around the window:
        # Left wall wing (y_local centered at -2.90, width 4.00 -> inner edge at -0.90)
        # Right wall wing (y_local centered at +2.90, width 4.00 -> inner edge at +0.90)
        # Bottom sill (z centered at 1.10, height 2.20 -> top edge at 2.20)
        # Top lintel (z centered at 4.50, height 1.40 -> bottom edge at 3.80)
        obbs = [
            (cx - 2.90 * tx, cy - 2.90 * ty, 2.60, 0.30, 4.00, 5.20, yaw_deg),
            (cx + 2.90 * tx, cy + 2.90 * ty, 2.60, 0.30, 4.00, 5.20, yaw_deg),
            (cx, cy, 1.10, 0.30, 1.80, 2.20, yaw_deg),
            (cx, cy, 4.50, 0.30, 1.80, 1.40, yaw_deg),
        ]

        # UAV [0.45, 0.45, 0.45, 0.20, 0.25] flies cleanly along the rotated window normal through (cx, cy, cz)!
        samples = []
        for i in range(41):
            u = i / 40.0
            s = -3.0 + 6.0 * (0.5 - 0.5 * math.cos(math.pi * u))
            samples.append({
                "t": round(i * 0.08, 3),
                "x": cx + s * nx,
                "y": cy + s * ny,
                "z": cz,
                "yaw_deg": yaw_deg,
            })

        # 1. Exact 3D OBB SAT check passes with ~0.45m lateral clearance (0.90 - 0.45 = 0.45m) and 0.55m vertical clearance!
        rep_obb = self.audit.analyze_samples(
            samples,
            straight_line_check=False,
            body_extents=(0.45, 0.45, 0.45, 0.20, 0.25),
            obstacle_obbs=obbs,
        )
        self.assertTrue(rep_obb["ok"], rep_obb["warnings"])
        self.assertEqual(rep_obb["envelope_collision_count"], 0)
        self.assertAlmostEqual(rep_obb["min_envelope_clearance_m"], 0.45, delta=0.03)

        # 2. Meanwhile, wrapping the rotated left/right pillars into world-aligned AABBs inflates across the opening!
        inflated_aabbs = []
        for ocx, ocy, ocz, osx, osy, osz, oyaw in obbs[:2]:
            c, s = abs(math.cos(math.radians(oyaw))), abs(math.sin(math.radians(oyaw)))
            hx = 0.5 * osx * c + 0.5 * osy * s
            hy = 0.5 * osx * s + 0.5 * osy * c
            inflated_aabbs.append((ocx - hx, ocx + hx, ocy - hy, ocy + hy, ocz - 0.5 * osz, ocz + 0.5 * osz))
        rep_aabb = self.audit.analyze_samples(
            samples,
            straight_line_check=False,
            body_extents=(0.45, 0.45, 0.45, 0.20, 0.25),
            obstacle_aabbs=inflated_aabbs,
        )
        self.assertGreater(rep_aabb["envelope_collision_count"], 0)

        # 3. Shifting the UAV down by -1.20 m (simulating uncompensated UavObj visual mesh offset!) hits the bottom sill OBB!
        low_samples = [{**r, "z": cz - 1.20} for r in samples]
        rep_hit = self.audit.analyze_samples(
            low_samples,
            straight_line_check=False,
            body_extents=(0.45, 0.45, 0.45, 0.20, 0.25),
            obstacle_obbs=obbs,
        )
        self.assertFalse(rep_hit["ok"])
        self.assertGreater(rep_hit["envelope_collision_count"], 0)
        self.assertEqual(rep_hit["first_envelope_collision"]["obstacle_index"], 2)  # bottom sill

    def test_adaptive_substepping_catches_sparse_frame_tunneling_across_thin_obb_wall(self) -> None:
        # Thin 0.08m wall at x=1.5m; sparse samples jump from x=0.8m to x=2.2m in one interval
        samples = [
            {"t": 0.0, "x": 0.0, "y": 0.0, "z": 2.0, "yaw_deg": 0.0},
            {"t": 0.5, "x": 0.8, "y": 0.0, "z": 2.0, "yaw_deg": 0.0},
            {"t": 1.0, "x": 2.2, "y": 0.0, "z": 2.0, "yaw_deg": 0.0},
            {"t": 1.5, "x": 2.8, "y": 0.0, "z": 2.0, "yaw_deg": 0.0},
            {"t": 2.0, "x": 2.8, "y": 0.0, "z": 2.0, "yaw_deg": 0.0},
        ]
        rep = self.audit.analyze_samples(
            samples,
            straight_line_check=False,
            body_extents=(0.20, 0.20, 0.20, 0.15, 0.15),
            obstacle_obbs=[(1.5, 0.0, 2.0, 0.08, 4.0, 4.0, 0.0)],
        )
        self.assertFalse(rep["ok"])
        self.assertGreater(rep["envelope_collision_count"], 0)

    def test_kinodynamic_envelope_accepts_cosine_profile_and_flags_pose_teleport_spike(self) -> None:
        smooth = []
        for i in range(41):
            t = i * 0.05
            u = i / 40.0
            x = 3.0 * (0.5 - 0.5 * math.cos(math.pi * u))
            yaw = 25.0 * (0.5 - 0.5 * math.cos(math.pi * u))
            smooth.append({"t": round(t, 3), "x": x, "y": 0.0, "z": 3.0, "yaw_deg": yaw})
        rep_ok = self.audit.analyze_samples(smooth, straight_line_check=False, kinodynamic_preset="uav")
        self.assertTrue(rep_ok["ok"], rep_ok["warnings"])

        # Inject a single-frame 0.9m pose jump + 40 deg yaw snap at i=20
        teleported = [dict(r) for r in smooth]
        for k in range(20, len(teleported)):
            teleported[k]["x"] += 0.90
            teleported[k]["yaw_deg"] += 40.0
        rep_bad = self.audit.analyze_samples(teleported, straight_line_check=False, kinodynamic_preset="uav")
        self.assertFalse(rep_bad["ok"])
        joined = "\n".join(rep_bad["warnings"])
        self.assertIn("kinodynamic_accel_exceeded", joined)
        self.assertIn("kinodynamic_yaw_rate_exceeded", joined)

    def test_declarative_phase_rules_validate_order_and_stage_hold_invariants(self) -> None:
        rows = [
            {"t": 0.0, "stage": "approach", "x": 0.0, "y": 0.0, "z": 3.0, "yaw_deg": 10.0},
            {"t": 0.5, "stage": "approach", "x": 1.0, "y": 0.2, "z": 3.0, "yaw_deg": 18.0},
            {"t": 1.0, "stage": "align", "x": 1.50, "y": 0.30, "z": 3.00, "yaw_deg": 20.0},
            {"t": 1.3, "stage": "align", "x": 1.51, "y": 0.30, "z": 3.00, "yaw_deg": 20.2},
            {"t": 1.6, "stage": "align", "x": 1.51, "y": 0.31, "z": 3.00, "yaw_deg": 20.1},
            {"t": 2.2, "stage": "pass", "x": 3.00, "y": 0.85, "z": 3.00, "yaw_deg": 20.1},
            {"t": 2.8, "stage": "pass", "x": 4.50, "y": 1.40, "z": 3.00, "yaw_deg": 20.0},
            {"t": 3.3, "stage": "exit", "x": 4.50, "y": 1.40, "z": 3.00, "yaw_deg": 20.0},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "phased.jsonl"
            p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
            proc_ok = subprocess.run(
                [
                    sys.executable, "-B", str(AUDIT_SCRIPT), str(p),
                    "--phase-rule", "order=approach>align>pass>exit",
                    "--phase-rule", "stage=align:min_dur_s=0.5,max_drift_m=0.05,max_speed_mps=0.15",
                    "--phase-rule", "stage=pass:max_yaw_span_deg=1.5",
                ],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc_ok.returncode, 0, proc_ok.stdout)

            proc_fail = subprocess.run(
                [
                    sys.executable, "-B", str(AUDIT_SCRIPT), str(p),
                    "--phase-rule", "order=align>approach",
                    "--phase-rule", "stage=pass:max_speed_mps=0.5",
                ],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc_fail.returncode, 1)
            rep_fail = json.loads(proc_fail.stdout)
            joined = "\n".join(rep_fail["warnings"])
            self.assertIn("phase_rule_order_violation", joined)
            self.assertIn("phase_rule_violation", joined)

    def test_uav_banking_tilt_allowance_and_nonstop_min_speed_phase_rule(self) -> None:
        # Smooth non-stop curve with 14 deg dynamic banking roll during flight, settling level (0 deg) at end
        samples = []
        for i in range(41):
            t = i * 0.05
            u = i / 40.0
            s = 0.5 - 0.5 * math.cos(math.pi * u)
            roll = 14.0 * math.sin(math.pi * u) ** 2  # peaks at 14 deg mid-flight, 0 deg at start and end
            spd = (math.pi / 2.0) * (8.0 / 2.0) * math.sin(math.pi * u)
            stage = "cruise_cross" if 0.25 <= u <= 0.75 else ("settle" if u > 0.95 else "curve_in")
            samples.append({
                "t": round(t, 4),
                "x": round(8.0 * s, 5),
                "y": round(1.2 * math.sin(math.pi * s), 5),
                "z": 4.0,
                "roll_deg": round(roll, 3),
                "pitch_deg": round(-0.5 * roll, 3),
                "yaw_deg": 0.0,
                "speed_mps": round(spd, 4),
                "stage": stage,
            })

        # Ground vehicle preset ('car') must reject 14 deg roll tilt (> 5 deg default)
        rep_car = self.audit.analyze_samples(samples, straight_line_check=False, kinodynamic_preset="car")
        self.assertFalse(rep_car["ok"])
        self.assertTrue(any("attitude_impulse_peak" in w for w in rep_car["warnings"]))

        # UAV preset ('uav') allows smooth dynamic banking (<= 28 deg) with level terminal settle, and min_speed_mps passes
        rep_uav = self.audit.analyze_samples(
            samples,
            straight_line_check=False,
            kinodynamic_preset="uav",
            phase_rules=["stage=cruise_cross:min_speed_mps=1.5"],
        )
        self.assertTrue(rep_uav["ok"], rep_uav["warnings"])

        # Stopping mid-crossing must trigger min_speed_mps violation
        stopped = [dict(r) for r in samples]
        stopped[20]["speed_mps"] = 0.02
        rep_stop = self.audit.analyze_samples(
            stopped,
            straight_line_check=False,
            kinodynamic_preset="uav",
            phase_rules=["stage=cruise_cross:min_speed_mps=0.5"],
        )
        self.assertFalse(rep_stop["ok"])
        self.assertTrue(any("min_speed_mps" in w for w in rep_stop["warnings"]))


try:
    import numpy as _np
    from PIL import Image as _PILImage
except ImportError:  # pragma: no cover
    _np = None
    _PILImage = None


@unittest.skipIf(_np is None or _PILImage is None, "numpy/Pillow required for Tier 3 visual audit tests")
class Tier3VisualAuditTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.vis = _load_mod("visual_audit", VISUAL_SCRIPT)

    @staticmethod
    def _synthetic_unity_bg(w: int = 640, h: int = 360) -> "_np.ndarray":
        img = _np.zeros((h, w, 3), dtype=_np.uint8)
        half = h // 2
        # Blue-to-horizon sky
        for y in range(half):
            u = y / float(max(1, half - 1))
            img[y, :, 0] = int(125 + 95 * u)
            img[y, :, 1] = int(165 + 65 * u)
            img[y, :, 2] = int(230 + 20 * u)
        # Neutral gray ground
        for y in range(half, h):
            u = (y - half) / float(max(1, h - half - 1))
            g = int(150 - 55 * u)
            img[y, :, :] = g
        return img

    @classmethod
    def _render_window_frame(
        cls,
        *,
        wall_scale: float,
        hole_shift_up_px: int = 0,
        solid_wall_hit: bool = False,
        w: int = 640,
        h: int = 360,
    ) -> "_np.ndarray":
        img = cls._synthetic_unity_bg(w, h)
        if wall_scale <= 0.0:
            return img
        cx, cy = w // 2, h // 2
        ww = min(w, int(w * wall_scale))
        wh = min(h, int(h * wall_scale))
        wx0, wx1 = max(0, cx - ww // 2), min(w, cx + ww // 2)
        wy0, wy1 = max(0, cy - wh // 2), min(h, cy + wh // 2)
        img[wy0:wy1, wx0:wx1] = _np.array([152, 118, 102], dtype=_np.uint8)  # terracotta wall
        if not solid_wall_hit:
            bg = cls._synthetic_unity_bg(w, h)
            hw = int(ww * 0.45)
            hh = int(wh * 0.48)
            hy_c = cy - hole_shift_up_px
            hx0, hx1 = max(wx0, cx - hw // 2), min(wx1, cx + hw // 2)
            hy0, hy1 = max(wy0, hy_c - hh // 2), min(wy1, hy_c + hh // 2)
            if hy1 > hy0 and hx1 > hx0:
                img[hy0:hy1, hx0:hx1] = bg[hy0:hy1, hx0:hx1]
        return img

    def test_detects_uncompensated_wall_clip_and_passes_centered_aperture_with_contact_sheet(self) -> None:
        target_xyz = (8.0, 0.0, 4.0)

        # Case A: Uncompensated (+4.8m forward, -1.2m vertical) -> at root x=-0.8m (d_cam=4.0m),
        # hole is shifted UP by ~110px (~16.5 deg -> est dz ≈ -1.2m) and at root x=3.2m camera hits solid sill!
        bad_frames = [
            {"t": 0.0, "pose": {"x": -0.8, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.85, hole_shift_up_px=85)},
            {"t": 0.5, "pose": {"x": 1.2, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.95, hole_shift_up_px=105)},
            {"t": 1.0, "pose": {"x": 3.2, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=1.00, solid_wall_hit=True)},
            {"t": 1.5, "pose": {"x": 5.5, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.0)},
            {"t": 2.2, "pose": {"x": 8.0, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.0)},
        ]
        kfs_bad, rep_bad = self.vis.evaluate_visual_timeline(bad_frames, target_xyz=target_xyz)
        self.assertFalse(rep_bad["ok"])
        self.assertGreaterEqual(rep_bad["crossing_center_occlusion_ratio"], 0.90)
        self.assertAlmostEqual(rep_bad["forward_crossing_lead_m"], 4.8, delta=0.1)
        self.assertGreater(rep_bad["aim_aperture_offset_deg"]["up_deg"], 8.0)
        self.assertLess(rep_bad["estimated_camera_local_offset_m"]["up_m"], -0.3)

        # Case B: Properly compensated -> hole centered on crosshair (0 shift), breakthrough at root x=3.2m
        # passes cleanly EVEN WITH target_xyz=(8.0, 0.0, 4.0) while still reporting forward_crossing_lead_m=+4.9m!
        good_frames = [
            {"t": 0.0, "pose": {"x": -1.5, "y": 0.0, "z": 5.2, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.50, hole_shift_up_px=0)},
            {"t": 0.6, "pose": {"x": 1.2, "y": 0.0, "z": 5.2, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.80, hole_shift_up_px=0)},
            {"t": 1.1, "pose": {"x": 3.2, "y": 0.0, "z": 5.2, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=1.00, hole_shift_up_px=0)},
            {"t": 1.8, "pose": {"x": 5.8, "y": 0.0, "z": 5.2, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.0)},
            {"t": 2.4, "pose": {"x": 6.5, "y": 0.0, "z": 5.2, "yaw_ecom_deg": 0.0},
             "rgb": self._render_window_frame(wall_scale=0.0)},
        ]
        kfs_ok, rep_ok = self.vis.evaluate_visual_timeline(good_frames, target_xyz=target_xyz)
        self.assertTrue(rep_ok["ok"], rep_ok["warnings"])
        self.assertEqual(rep_ok["crossing_center_occlusion_ratio"], 0.0)
        self.assertAlmostEqual(rep_ok["forward_crossing_lead_m"], 4.8, delta=0.1)
        self.assertAlmostEqual(rep_ok["aim_aperture_offset_deg"]["up_deg"], 0.0, delta=1.5)

        with tempfile.TemporaryDirectory() as tmp:
            sheet = Path(tmp) / "sheet.png"
            self.vis.compose_contact_sheet(kfs_bad, sheet)
            self.assertTrue(sheet.is_file())
            with _PILImage.open(sheet) as im:
                self.assertEqual(im.size, (1280, 720))

    def test_detects_3pv_body_ground_drop_wall_collision_and_extracts_native_pip(self) -> None:
        target_xyz = (8.0, 0.0, 4.0)
        # Build a 1280x720 viewport with dark native bottom-left '可见光相机' card + inner clear FPV sky
        vp_solid = self._render_window_frame(wall_scale=1.0, solid_wall_hit=True, w=1280, h=720)
        vp_solid[540:714, 30:276] = _np.array([14, 22, 34], dtype=_np.uint8)
        inner_fpv = self._synthetic_unity_bg(220, 126)
        vp_solid[580:706, 42:262] = inner_fpv

        extracted = self.vis._extract_native_pip_rgb(vp_solid)
        self.assertIsNotNone(extracted)
        self.assertEqual(extracted.shape, (126, 220, 3))

        # Even when onboard FPV <SensorRoot> is clear sky, if 3rd-person viewport shows 3D body slammed into solid wall
        # at obstacle crossing (d_root_obs <= 0.85 m), visual-audit must flag visual_3pv_body_occluded_at_crossing!
        clear_fpv = self._synthetic_unity_bg(320, 180)
        vp_open = self._synthetic_unity_bg(1280, 720)
        frames_3pv_drop = [
            {"t": 0.0, "pose": {"x": 2.0, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0}, "rgb": clear_fpv, "viewport_rgb": vp_open},
            {"t": 1.0, "pose": {"x": 5.0, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0}, "rgb": clear_fpv, "viewport_rgb": vp_open},
            {"t": 2.0, "pose": {"x": 7.9, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0}, "rgb": clear_fpv, "viewport_rgb": vp_solid},
            {"t": 3.0, "pose": {"x": 10.5, "y": 0.0, "z": 4.0, "yaw_ecom_deg": 0.0}, "rgb": clear_fpv, "viewport_rgb": vp_open},
        ]
        _, rep_drop = self.vis.evaluate_visual_timeline(frames_3pv_drop, target_xyz=target_xyz)
        self.assertFalse(rep_drop["ok"])
        self.assertGreaterEqual(rep_drop["crossing_3pv_center_occlusion_ratio"], 0.90)
        self.assertTrue(any("visual_3pv_body_occluded_at_crossing" in w for w in rep_drop["warnings"]))


if __name__ == "__main__":
    unittest.main()
