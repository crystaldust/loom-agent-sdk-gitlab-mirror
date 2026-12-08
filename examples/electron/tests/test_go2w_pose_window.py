"""Regression tests for timestamped GO2-W acceptance sampling."""

import json
import math
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] /
                       "hardware-skills/go2w-skill-development/scripts"))
from pose_window import angle_delta, complete_window, max_speed, pose_mean
from strict_stand_probe import stopped_tail, verify_probe, verify_rejection


def sample(stamp, x=0.0, yaw=0.0):
    return {"t": stamp, "x": x, "y": 0.0, "z": 0.40,
            "roll": 0.0, "pitch": 0.0, "yaw": yaw}


class PoseWindowTest(unittest.TestCase):
    def test_short_window_does_not_return_zero_speed(self):
        samples = [sample(0.0), sample(0.50), sample(0.972)]
        self.assertEqual(complete_window(samples, 1.0), [])
        self.assertIsNone(max_speed(samples, 1.0))
        self.assertEqual(complete_window([sample(0.0), sample(1.98)], 2.0), [])

    def test_uses_elapsed_time_between_actual_samples(self):
        samples = [sample(0.0), sample(0.48, 0.096), sample(1.3, 0.26)]
        self.assertAlmostEqual(max_speed(samples, 1.0), 0.20)
        self.assertAlmostEqual(max_speed(samples, 0.5), 0.20)

    def test_selects_latest_complete_window(self):
        samples = [sample(0.0, 5.0), sample(1.0), sample(1.7), sample(2.9), sample(3.0)]
        window = complete_window(samples, 2.0)
        self.assertEqual(window, samples[1:])
        self.assertEqual(max_speed(window, 2.0), 0.0)

    def test_yaw_window_wraps_across_pi(self):
        samples = [sample(0.0, yaw=math.pi - 0.02), sample(1.0, yaw=-math.pi + 0.02)]
        self.assertAlmostEqual(angle_delta(pose_mean(samples)["yaw"], math.pi), 0.0)
        self.assertAlmostEqual(angle_delta(samples[0]["yaw"], samples[1]["yaw"]), 0.04)


class StrictStandProbeTest(unittest.TestCase):
    def samples(self, end=100):
        return [{**sample(i / 20, x=0.75 * min(1.0, max(0.0, i / 20 - 2))),
                 "speed": 0.75 if 40 < i < 60 else 0.0, "mode": 1}
                for i in range(end + 1)]

    def test_accepts_exact_terminal_low_speed_with_full_coverage(self):
        trace = {"request": {"mission_id": "probe"}, "response": {"accepted": True, "mission_id": "probe"},
                 "terminal": {"t": 4, "mission_id": "probe", "status": "Succeeded"},
                 "submit_t": 2, "samples": self.samples()}
        result = verify_probe(trace)
        self.assertTrue(all(result["checks"].values()), result)
        self.assertEqual(result["terminal_low_speed_s"], 1.0)

    def test_ignores_earlier_stop_and_rejects_late_motion_or_sample_gap(self):
        samples = self.samples()
        self.assertLess(stopped_tail(samples[:66]), 1.0)
        self.assertLess(stopped_tail(samples[:65] + samples[70:81]), 1.0)
        samples[79]["speed"] = 0.042
        self.assertLess(stopped_tail(samples[:81]), 1.0)

    def test_rejects_return_to_origin_and_active_holding(self):
        samples = [{**sample(i / 20), "mode": 1, "speed": 0.0} for i in range(91)]
        trace = {"request": {"mission_id": "reject"}, "response": {"accepted": False, "error": "needs target"},
                 "target_parameter": "target", "submit_t": 2.20, "response_t": 2.30,
                 "states": [{"mission_id": "prior"}],
                 "wheel_commands": [{"t": p["t"], "speed": 0, "yaw_rate": 0} for p in samples],
                 "samples": samples}
        self.assertTrue(all(verify_rejection(trace)["checks"].values()))
        samples[55]["x"] = 0.0386
        trace["wheel_commands"][60]["speed"] = 0.01
        checks = verify_rejection(trace)["checks"]
        self.assertFalse(checks["stationary"])
        self.assertFalse(checks["no_wheel_motion_request"])


class DemoAcceptanceTest(unittest.TestCase):
    def test_offline_checks_both_directions_and_keeps_driver_failure(self):
        script = Path(sys.path[0]) / "demo-acceptance.py"
        result = subprocess.run([sys.executable, "-B", str(script), "smoke"],
                                capture_output=True, text=True, check=True)
        report = json.loads(result.stdout)
        self.assertTrue(all(report["checks"].values()), report)

    def test_detects_old_flush_error_before_running_ros(self):
        script = Path(sys.path[0]) / "demo-acceptance.py"
        with tempfile.TemporaryDirectory() as test_dir:
            driver = Path(test_dir) / "demo.py"
            driver.write_text("import json\nprint(json.dumps({}, flush=True))\n")
            result = subprocess.run([sys.executable, "-B", str(script), "smoke", "--driver", str(driver)],
                                    capture_output=True, text=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("flush on print()", json.loads(result.stdout)["error"])


class PluginReceiptTest(unittest.TestCase):
    def test_rejects_duplicate_registration_in_current_startup(self):
        script = Path(sys.path[0]) / "build-plugin.sh"
        with tempfile.TemporaryDirectory() as test_dir:
            directory = Path(test_dir).resolve()
            plugin = directory / "libprobe.so"
            plugin.write_bytes(b"sample")
            executor = directory / "executor.log"
            loaded = f"[agent_core][INFO] bt plugin loaded: {plugin}\n"
            duplicate = "[agent_core][WARN] bt plugin register failed: ID [WaitForOdomStop] already registered\n"
            ready = "Agent executor ready\n"
            command = ["bash", str(script), "verify", test_dir, plugin.name, str(executor)]
            executor.write_text(loaded + duplicate + ready)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("already registered", result.stderr)
            executor.write_text(loaded + duplicate + ready + loaded + ready)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
