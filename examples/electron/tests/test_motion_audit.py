import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "hardware-skills"
    / "hardware-skill-development-loop"
    / "scripts"
    / "motion-audit.py"
)


class MotionAuditTest(unittest.TestCase):
    def _run_cli(self, rows, *extra_args):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "traj.jsonl"
            p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-B", str(SCRIPT), str(p), *extra_args],
                capture_output=True,
                text=True,
                check=False,
            )
            return proc.returncode, json.loads(proc.stdout.strip())

    def test_passes_smooth_forward_trajectory_and_clean_stop(self):
        rows = []
        # Smooth ramp from x=0 to x=3.0 over 3s, then 0.3s stop hold
        for i in range(31):
            t = i * 0.1
            u = i / 30.0
            x = 3.0 * (0.5 - 0.5 * __import__("math").cos(__import__("math").pi * u))
            rows.append({"t": round(t, 3), "x": round(x, 4), "y": 0.0, "z": 0.35})
        for j in range(1, 5):
            rows.append({"t": round(3.0 + j * 0.1, 3), "x": 3.0, "y": 0.0, "z": 0.35})

        code, rep = self._run_cli(rows, "--min-displacement-m", "2.8", "--max-end-speed-mps", "0.05")
        self.assertEqual(code, 0, rep)
        self.assertTrue(rep["passed"])
        self.assertAlmostEqual(rep["net_displacement_m"], 3.0, places=2)
        self.assertEqual(rep["reverse_drift_m"], 0.0)
        self.assertLessEqual(rep["end_speed_mps"], 0.01)

    def test_rejects_static_anchor_zero_motion(self):
        rows = [{"t": i * 0.1, "cartesian": {"x": 0.0, "y": 0.0, "z": 0.45}} for i in range(15)]
        code, rep = self._run_cli(rows)
        self.assertEqual(code, 1)
        self.assertFalse(rep["passed"])
        self.assertTrue(any("static anchor" in f for f in rep["failures"]), rep)

    def test_rejects_startup_backward_chatter(self):
        # Simulates -0.16m backward chatter before moving forward to +2.0m
        rows = [
            {"t": 0.0, "x": 0.0, "y": 0.0},
            {"t": 0.2, "x": -0.09, "y": 0.0},
            {"t": 0.4, "x": -0.16, "y": 0.0},
            {"t": 1.0, "x": 0.5, "y": 0.0},
            {"t": 2.0, "x": 1.3, "y": 0.0},
            {"t": 3.0, "x": 2.0, "y": 0.0},
        ]
        code, rep = self._run_cli(rows, "--max-reverse-drift-m", "0.08")
        self.assertEqual(code, 1)
        self.assertFalse(rep["passed"])
        self.assertGreaterEqual(rep["reverse_drift_m"], 0.15)

    def test_collapses_zero_order_hold_duplicate_polls_without_inflating_speed_or_hz(self):
        # Simulator publishes at 5 Hz (every 0.20s at 0.40 m/s => 0.08m per packet),
        # while control loop polls and writes JSONL at 20 Hz (every 0.05s, 3 stale cache repeats per packet).
        rows = []
        for pkt in range(16):
            x = round(pkt * 0.08, 4)
            for sub in range(4):
                t = round(pkt * 0.20 + sub * 0.05, 3)
                rows.append({"t": t, "x": x, "y": 0.0, "z": 0.34})
        # Final 0.4s stationary settle at x = 1.20m
        for sub in range(1, 9):
            rows.append({"t": round(3.15 + sub * 0.05, 3), "x": 1.20, "y": 0.0, "z": 0.34})

        code, rep = self._run_cli(rows, "--min-displacement-m", "1.1", "--max-end-speed-mps", "0.05")
        self.assertEqual(code, 0, rep)
        self.assertTrue(rep["passed"])
        self.assertEqual(rep["raw_sample_count"], 72)
        self.assertEqual(rep["sample_count"], 17)
        # Without ZOH collapse, speed_max_mps would falsely spike to 0.08 / 0.05 = 1.60 m/s!
        self.assertLessEqual(rep["speed_max_mps"], 0.45)
        self.assertLessEqual(rep["effective_hz"], 6.0)
        self.assertEqual(rep["end_speed_mps"], 0.0)

    def test_rejects_3d_envelope_nose_overlap_and_passes_proper_clearance(self):
        # Overhead lintel spanning s in [1.40, 2.20], d in [-0.60, 0.60], height in [0.33, 0.85].
        # Vehicle extents: front=0.34m, rear=0.30m, half_width=0.20m, top_offset=0.10m above body_height_m.
        # Case A (Clipping): center stops at s=1.13 (< 1.40) while standing (body_height=0.38 => top=0.48 > 0.33),
        # so nose at s = 1.13 + 0.34 = 1.47 penetrates the lintel by 0.07m!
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
        code_bad, rep_bad = self._run_cli(
            clipping_rows,
            "--body-extents", "0.34,0.30,0.20,0.10",
            "--obstacle-corridor", "1.40,2.20,-0.60,0.60,0.33,0.85",
        )
        self.assertEqual(code_bad, 1, rep_bad)
        self.assertFalse(rep_bad["passed"])
        self.assertGreater(rep_bad["envelope_collision_count"], 0)
        self.assertGreaterEqual(rep_bad["max_envelope_penetration_m"], 0.06)

        # Case B (Zero-overlap): lowers completely at s=0.95 (nose=1.29 < 1.40) to body_height=0.18 (top=0.28 < 0.33),
        # crawls until s=2.60 (tail=2.30 > 2.20), then stands back up and continues to s=3.40.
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
        code_ok, rep_ok = self._run_cli(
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
