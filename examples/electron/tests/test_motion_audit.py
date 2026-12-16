"""Unit tests for cross-platform 6-DOF motion quality, ZOH dedup & 3D envelope clearance auditor."""
from __future__ import annotations

import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT_PATH = (
    Path(__file__).resolve().parents[1]
    / "hardware-skills"
    / "hardware-skill-development-loop"
    / "scripts"
    / "motion-audit.py"
)


def load_module():
    spec = importlib.util.spec_from_file_location("motion_audit", SCRIPT_PATH)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class MotionAuditTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = load_module()

    def _run_positional_cli(self, rows: list[dict], *extra_args: str) -> tuple[int, dict]:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "traj.jsonl"
            p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-B", str(SCRIPT_PATH), str(p), *extra_args],
                capture_output=True,
                text=True,
                check=False,
            )
            return proc.returncode, json.loads(proc.stdout.strip())

    # === 6-DOF ROS 2 / phased odometry motion quality tests ===
    def test_clean_straight_line_3d_trace_passes_with_zero_warnings(self) -> None:
        samples = []
        for i in range(50):
            samples.append({
                "t": round(i * 0.05, 3),
                "phase": "idle",
                "x": 0.001,
                "y": 0.0,
                "z": 0.310,
                "roll_deg": 0.05,
                "pitch_deg": 0.30,
                "yaw_deg": 0.05,
                "speed_mps": 0.001,
            })
        for i in range(100):
            t = 2.5 + i * 0.05
            s = i / 99.0
            z = 0.225 if 0.2 <= s <= 0.8 else 0.310
            samples.append({
                "t": round(t, 3),
                "phase": "active",
                "x": round(3.0 * s, 4),
                "y": round(0.002 * s, 4),
                "z": z,
                "roll_deg": 0.10,
                "pitch_deg": 0.35,
                "yaw_deg": 0.12,
                "speed_mps": 0.25 if s < 0.95 else 0.01,
            })
        for i in range(40):
            samples.append({
                "t": round(7.5 + i * 0.05, 3),
                "phase": "post",
                "x": 3.000,
                "y": 0.002,
                "z": 0.365,
                "roll_deg": 0.08,
                "pitch_deg": 0.25,
                "yaw_deg": 0.10,
                "speed_mps": 0.000,
            })

        report = self.mod.analyze_samples(samples, expect_3d_z=True)
        self.assertTrue(report["ok"], report["warnings"])
        self.assertTrue(report["passed"])
        self.assertEqual(report["warnings"], [])
        self.assertAlmostEqual(report["metrics"]["net_xy_displacement_m"], 3.0, places=2)

    def test_natural_nonzero_idle_standing_pitch_does_not_false_alarm(self) -> None:
        samples = [
            {"t": i * 0.05, "phase": "idle" if i < 20 else ("active" if i < 60 else "post"),
             "x": 0.0 if i < 20 else (1.5 * (i - 20) / 40.0 if i < 60 else 1.5),
             "y": 0.0, "z": 0.32, "roll_deg": 0.1, "pitch_deg": -2.05, "yaw_deg": 0.0, "speed_mps": 0.0}
            for i in range(80)
        ]
        report = self.mod.analyze_samples(samples, expect_3d_z=True)
        self.assertTrue(report["ok"], report["warnings"])

    def test_detects_2d_z_zero_idle_drift_pitch_impulse_swerve_and_post_slide(self) -> None:
        samples = []
        for i in range(40):
            samples.append({
                "t": round(i * 0.05, 3),
                "phase": "idle",
                "x": round(-0.0045 * i, 4),
                "y": 0.0,
                "z": 0.0,
                "roll_deg": 0.2,
                "pitch_deg": 0.5,
                "yaw_deg": 0.3,
                "speed_mps": 0.09,
            })
        for i in range(60):
            s = i / 59.0
            samples.append({
                "t": round(2.0 + i * 0.05, 3),
                "phase": "active",
                "x": round(-0.18 + 2.8 * s, 4),
                "y": round(0.18 * (s * (1.0 - s) * 4.0), 4),
                "z": 0.0,
                "roll_deg": 0.3,
                "pitch_deg": -5.55 if i == 55 else -1.8,
                "yaw_deg": 11.9 * s,
                "speed_mps": 0.28,
            })
        for i in range(30):
            samples.append({
                "t": round(5.0 + i * 0.05, 3),
                "phase": "post",
                "x": round(2.62 - 0.0045 * i, 4),
                "y": 0.02,
                "z": 0.0,
                "roll_deg": 0.2,
                "pitch_deg": -1.85,
                "yaw_deg": 2.8,
                "speed_mps": 0.095,
            })

        report = self.mod.analyze_samples(samples, expect_3d_z=True)
        self.assertFalse(report["ok"])
        self.assertFalse(report["passed"])
        joined = "\n".join(report["warnings"])
        self.assertIn("z_odom_flat_zero", joined)
        self.assertIn("excessive_idle_drift", joined)
        self.assertIn("attitude_impulse_peak", joined)
        self.assertIn("residual_terminal_tilt", joined)
        self.assertIn("unsettled_terminal_state", joined)
        self.assertIn("lateral_swerve_or_heading_drift", joined)

    def test_cli_offline_trace_and_strict_exit_code(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            trace_file = Path(tmp) / "trace.jsonl"
            rows = [
                {"t": i * 0.1, "phase": "idle", "x": -0.02 * i, "y": 0.0, "z": 0.0,
                 "roll_deg": 0.0, "pitch_deg": 0.0, "yaw_deg": 0.0, "speed_mps": 0.2}
                for i in range(10)
            ]
            trace_file.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

            proc = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "--trace", str(trace_file), "--expect-3d-z", "--strict"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            payload = json.loads(proc.stdout)
            self.assertFalse(payload["ok"])
            self.assertGreaterEqual(len(payload["warnings"]), 2)

    # === Platform-agnostic JSONL / ZOH dedup / static-anchor / 3D envelope tests ===
    def test_passes_smooth_forward_trajectory_and_clean_stop(self) -> None:
        rows = []
        for i in range(31):
            t = i * 0.1
            u = i / 30.0
            x = 3.0 * (0.5 - 0.5 * math.cos(math.pi * u))
            rows.append({"t": round(t, 3), "x": round(x, 4), "y": 0.0, "z": 0.35})
        for j in range(1, 5):
            rows.append({"t": round(3.0 + j * 0.1, 3), "x": 3.0, "y": 0.0, "z": 0.35})

        code, rep = self._run_positional_cli(rows, "--min-displacement-m", "2.8", "--max-end-speed-mps", "0.05")
        self.assertEqual(code, 0, rep)
        self.assertTrue(rep["passed"])
        self.assertAlmostEqual(rep["net_displacement_m"], 3.0, places=2)
        self.assertEqual(rep["reverse_drift_m"], 0.0)
        self.assertLessEqual(rep["end_speed_mps"], 0.01)

    def test_rejects_static_anchor_zero_motion(self) -> None:
        rows = [{"t": i * 0.1, "cartesian": {"x": 0.0, "y": 0.0, "z": 0.45}} for i in range(15)]
        code, rep = self._run_positional_cli(rows)
        self.assertEqual(code, 1)
        self.assertFalse(rep["passed"])
        self.assertTrue(any("static anchor" in f for f in rep["failures"]), rep)

    def test_rejects_startup_backward_chatter(self) -> None:
        rows = [
            {"t": 0.0, "x": 0.0, "y": 0.0},
            {"t": 0.2, "x": -0.09, "y": 0.0},
            {"t": 0.4, "x": -0.16, "y": 0.0},
            {"t": 1.0, "x": 0.5, "y": 0.0},
            {"t": 2.0, "x": 1.3, "y": 0.0},
            {"t": 3.0, "x": 2.0, "y": 0.0},
        ]
        code, rep = self._run_positional_cli(rows, "--max-reverse-drift-m", "0.08")
        self.assertEqual(code, 1)
        self.assertFalse(rep["passed"])
        self.assertGreaterEqual(rep["reverse_drift_m"], 0.15)

    def test_collapses_zero_order_hold_duplicate_polls_without_inflating_speed_or_hz(self) -> None:
        rows = []
        for pkt in range(16):
            x = round(pkt * 0.08, 4)
            for sub in range(4):
                t = round(pkt * 0.20 + sub * 0.05, 3)
                rows.append({"t": t, "x": x, "y": 0.0, "z": 0.34})
        for sub in range(1, 9):
            rows.append({"t": round(3.15 + sub * 0.05, 3), "x": 1.20, "y": 0.0, "z": 0.34})

        code, rep = self._run_positional_cli(rows, "--min-displacement-m", "1.1", "--max-end-speed-mps", "0.05")
        self.assertEqual(code, 0, rep)
        self.assertTrue(rep["passed"])
        self.assertEqual(rep["raw_sample_count"], 72)
        self.assertEqual(rep["sample_count"], 17)
        self.assertLessEqual(rep["speed_max_mps"], 0.45)
        self.assertLessEqual(rep["effective_hz"], 6.0)
        self.assertEqual(rep["end_speed_mps"], 0.0)

    def test_rejects_3d_envelope_nose_overlap_and_passes_proper_clearance(self) -> None:
        clipping_rows = [
            {"t": 0.0, "x": 0.0, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 1.0, "x": 0.6, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 2.0, "x": 1.13, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 3.0, "x": 1.13, "y": 0.0, "z": -0.20, "body_height_m": 0.18, "yaw_rad": 0.0},
            {"t": 5.0, "x": 2.60, "y": 0.0, "z": -0.20, "body_height_m": 0.18, "yaw_rad": 0.0},
            {"t": 6.0, "x": 2.60, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 7.0, "x": 3.20, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 7.4, "x": 3.20, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
        ]
        code_bad, rep_bad = self._run_positional_cli(
            clipping_rows,
            "--body-extents", "0.34,0.30,0.20,0.10",
            "--obstacle-corridor", "1.40,2.20,-0.60,0.60,0.33,0.85",
        )
        self.assertEqual(code_bad, 1, rep_bad)
        self.assertFalse(rep_bad["passed"])
        self.assertGreater(rep_bad["envelope_collision_count"], 0)
        self.assertGreaterEqual(rep_bad["max_envelope_penetration_m"], 0.06)

        clean_rows = [
            {"t": 0.0, "x": 0.0, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 1.2, "x": 0.95, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 2.2, "x": 0.95, "y": 0.0, "z": -0.20, "body_height_m": 0.18, "yaw_rad": 0.0},
            {"t": 4.2, "x": 1.80, "y": 0.0, "z": -0.20, "body_height_m": 0.18, "yaw_rad": 0.0},
            {"t": 6.2, "x": 2.60, "y": 0.0, "z": -0.20, "body_height_m": 0.18, "yaw_rad": 0.0},
            {"t": 7.2, "x": 2.60, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 8.6, "x": 3.40, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
            {"t": 9.0, "x": 3.40, "y": 0.0, "z": 0.0, "body_height_m": 0.38, "yaw_rad": 0.0},
        ]
        code_ok, rep_ok = self._run_positional_cli(
            clean_rows,
            "--body-extents", "0.34,0.30,0.20,0.10",
            "--obstacle-corridor", "1.40,2.20,-0.60,0.60,0.33,0.85",
        )
        self.assertEqual(code_ok, 0, rep_ok)
        self.assertTrue(rep_ok["passed"])
        self.assertEqual(rep_ok["envelope_collision_count"], 0)
        self.assertGreaterEqual(rep_ok["min_envelope_clearance_m"], 0.045)


if __name__ == "__main__":
    unittest.main()
