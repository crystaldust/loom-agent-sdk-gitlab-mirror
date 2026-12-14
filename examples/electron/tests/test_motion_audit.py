"""Unit tests for cross-platform 6-DOF headless motion quality auditor."""
from __future__ import annotations

import importlib.util
import json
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

    def test_clean_straight_line_3d_trace_passes_with_zero_warnings(self) -> None:
        samples = []
        # 2.5s stationary idle at z=0.31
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
        # Active straight forward motion with smooth height change and ramp restore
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
        # 2.0s settled post-task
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
        # 4ms physics contact chatter backward drift (-180mm during idle) + z=0.0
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
        # Active run with -5.5 deg pitch spike and 18cm lateral swerve / 12 deg yaw wobble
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
        # Post-task unsettled sliding (-120mm backward slide) + -1.85 deg residual nose-up tilt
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


if __name__ == "__main__":
    unittest.main()
