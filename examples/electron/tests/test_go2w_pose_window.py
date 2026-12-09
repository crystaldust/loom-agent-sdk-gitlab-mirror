"""Regression tests for timestamped GO2-W acceptance sampling."""

import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] /
                       "hardware-skills/go2w-skill-development/scripts"))
from motion_readiness import motion_checks, motion_readiness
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


class MotionReadinessTest(unittest.TestCase):
    def report(self, *, drift=0.0, drop=(), now=14.0):
        poses = [{**sample(i / 20), "z": 0.31 + drift * i / 20,
                  "mode": 1, "wall": 10 + i / 20, "speed": 0.0}
                 for i in range(81) if i not in drop]
        return motion_checks(motion_readiness([(now - 3, 1), (now, 4)], poses, now, None))

    def test_blocks_slow_vertical_drift_when_horizontal_standing_passes(self):
        checks = self.report(drift=0.001)
        self.assertTrue(checks["standing_still"])
        self.assertFalse(checks["standing_height_stable"])
        self.assertTrue(all(self.report(drift=0.00001).values()))

    def test_requires_a_full_continuous_fresh_height_window(self):
        for drop in (range(25), range(38, 43)):
            with self.subTest(drop=drop):
                checks = self.report(drop=drop)
                self.assertTrue(checks["standing_still"])
                self.assertFalse(checks["standing_height_stable"])
        self.assertFalse(self.report(now=16.0)["standing_height_stable"])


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


class BuildAndReadyReceiptTest(unittest.TestCase):
    def test_build_records_real_failure_and_different_attempts(self):
        script_dir = Path(sys.path[0])
        with tempfile.TemporaryDirectory() as test_dir:
            directory = Path(test_dir).resolve()
            source, build, target = (directory / part for part in ("src", "build", "plugins"))
            source.mkdir()
            cmake = directory / "cmake"
            cmake.write_text('#!/bin/bash\n'
                             'if [[ $1 == -S ]]; then echo "$4" > "$4/configured"; exit 0; fi\n'
                             'if [[ $FAIL_BUILD == 1 ]]; then echo "error: unknown type" >&2; exit 7; fi\n'
                             'printf "sample ELF bytes" > "$TARGET/libtrial.so"\n')
            cmake.chmod(0o755)
            env = {**os.environ, "PATH": f"{directory}:{os.environ['PATH']}", "TARGET": str(target),
                   "QYWX_WORKSPACE": str(directory), "GO2W_BUILD_QUIET": "1", "FAIL_BUILD": "1"}
            command = ["bash", str(script_dir / "build-plugin.sh"), "build", str(source), str(build),
                       str(target), "libtrial.so"]
            failed = subprocess.run(command, env=env, capture_output=True, text=True)
            self.assertEqual(failed.returncode, 7, failed.stderr)
            failed_path, = (build / "receipts").glob("*/receipt.json")
            failed_receipt = json.loads(failed_path.read_text())
            self.assertEqual(failed_receipt["first_error"], "error: unknown type")
            self.assertIsNone(failed_receipt["artifact"])
            env["FAIL_BUILD"] = "0"
            env.pop("GO2W_BUILD_QUIET")
            passed = subprocess.run(command, env=env, capture_output=True, text=True)
            self.assertEqual(passed.returncode, 0, passed.stderr)
            first, second = sorted((build / "receipts").glob("*/receipt.json"))
            self.assertEqual(json.loads(first.read_text()), failed_receipt)
            self.assertIn("unknown type", Path(failed_receipt["logs"][-1]).read_text())
            artifact = json.loads(second.read_text())["artifact"]
            self.assertTrue(artifact["rebuilt"])
            self.assertEqual(len(artifact["sha256"]), 64)

    def test_ready_mode_emits_receipt_for_mismatched_executor(self):
        spec = importlib.util.spec_from_file_location("go2w_verify_suite", Path(sys.path[0]) / "verify-suite.py")
        suite = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(suite)
        with tempfile.TemporaryDirectory() as test_dir:
            root = Path(test_dir)
            options = suite.argparse.Namespace(setup=None, partition="test", restart=False,
                                               executor_log=str(root / "executor.log"), capabilities_dir=str(root / "new"))
            (root / "executor.log").write_text("Agent executor ready. capabilities_dir=/old\n")
            with patch.object(suite, "overlay_environment", return_value={}), patch.object(suite, "preflight"), patch("builtins.print"):
                self.assertEqual(suite.ready_receipt(options, {"capability": "trial"}, root, root), 1)
            record = json.loads((root / "readiness-receipt.json").read_text())
            self.assertFalse(record["ready"])
            self.assertIn("capabilities directory differs", record["error"])
            self.assertFalse((root / "progress.json").exists())


class MotionSummaryTest(unittest.TestCase):
    def test_diagnostics_end_at_terminal_and_do_not_merge_over_sample_gap(self):
        script = Path(sys.path[0]) / "motion-summary.py"
        with tempfile.TemporaryDirectory() as test_dir:
            trace_file = Path(test_dir) / "motion.json"
            samples = [
                {**sample(t), "z": .24 if z_low else .40, "speed": 0., "wall": 20 + t}
                for t, z_low in ((1, False), (1.1, True), (1.25, True), (1.6, True),
                                 (1.75, True), (1.94, True), (2.1, True), (2.25, True))
            ]
            trace_file.write_text(json.dumps({
                "samples": samples, "states": [{"sim": 1, "wall": 21}],
                "terminal": {"sim": 1.75, "wall": 21.75, "status": "Failed"},
            }))
            result = subprocess.check_output([sys.executable, "-B", str(script), str(trace_file)], text=True)
            report = json.loads(result)
            self.assertEqual(report["low"]["first_height_match_sim"], 1.1)
            self.assertEqual(report["timing"]["gaps"], 1)
            self.assertFalse(report["low"]["hold_reached"])
            self.assertEqual(report["low"]["longest_stable_window"]["end_sim"], 1.25)
            self.assertFalse(report["standing_after_low"]["hold_reached"])


if __name__ == "__main__":
    unittest.main()
