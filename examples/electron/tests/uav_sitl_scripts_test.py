"""Regression probes for the offline tool. No ROS, Docker or developer credentials."""
import json
from math import cos, pi, sin
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPTS = Path(__file__).resolve().parents[1] / "hardware-skills/aerostack2-sitl-development/scripts"


def frame(i, x, y, z):
    return (f'header {{\n  stamp {{\n    sec: {i // 10}\n    nsec: {i % 10 * 100000000}\n  }}\n}}\n'
            f'pose {{\n  name: "x500_0"\n  position {{\n    x: {x}\n    y: {y}\n    z: {z}\n  }}\n}}\n')


class TestEvidence(unittest.TestCase):
    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data))

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.task = dict(mission_id="case", steps=[dict(step_id="check")])
        self.write("requested.json", self.task)
        self.write("qywx-request.json", self.task)
        self.write("flight-result.json", dict(passed=True))
        self.write("telemetry.jsonl", dict(landed_state=2, fcu=dict(armed=True, connected=True)))
        self.frames = []
        for i in range(81):
            phase = min(1., max(0., (i-20)/40))
            self.frames.append(frame(i, .5*(cos(phase*2*pi)-1), .5*sin(phase*2*pi),
                                     min(.5, max(0., (i-10)/20)) + phase))
        self.result = dict(mission_id="case", submission=dict(accepted=True, mission_id="case"),
                           states=[dict(status="Succeeded")], step_ids=["check"], passed=True,
                           start_truth_bytes=len("".join(self.frames[:8])), truth_age_s=.05)
        self.store_trace()

    def store_trace(self):
        body = "".join(self.frames)
        (self.root / "ground-truth.log").write_text(body + frame(81, 5, 0, 0))
        self.result["terminal_truth_bytes"] = len(body.encode())

    def check(self, success, *options):
        self.write("qywx-result.json", self.result)
        proc = subprocess.run([sys.executable, SCRIPTS / "recheck-evidence.py", self.root,
                               "--end", "airborne", "--min-turn-deg", "270", "--min-rise-m", ".3",
                               "--max-diameter-m", ".15", *options], text=True, capture_output=True)
        report = json.loads(proc.stdout)
        self.assertEqual(proc.returncode, 0 if success else 1, report)
        self.assertIs(report["passed"], success)
        return report

    def test_discard_shutdown_tail_and_reuse_same_recording(self):
        first = self.check(True, "--radius-m", ".4", ".6")
        self.assertAlmostEqual(first["metrics"]["fit_radius_m"], .5)
        second = self.check(False, "--radius-m", ".8", "1")
        self.assertEqual(first["sha256"], second["sha256"])

    def test_rejected_with_old_success_and_wrong_mission(self):
        self.result["submission"]["accepted"] = False
        self.check(False)
        self.result["submission"] = dict(accepted=True, mission_id="other")
        self.check(False)

    def test_wrong_step_or_stale_position(self):
        self.result["step_ids"] = ["unexpected"]
        self.check(False)
        self.result["step_ids"] = ["check"]
        self.result["truth_age_s"] = 10
        self.check(False)

    def test_oscillating_path_must_not_accumulate_turns(self):
        for i in range(20, 61):
            theta = pi * (1 - abs(i - 40) / 20)
            self.frames[i] = frame(i, .5*(cos(theta)-1), .5*sin(theta), .5 + (i-20)/40)
        self.store_trace()
        self.assertFalse(self.check(False)["checks"]["net_turn"])

    def test_motion_inside_final_window_not_just_last_point(self):
        self.frames[76] = frame(76, .4, 0, 1.5)
        self.store_trace()
        self.assertFalse(self.check(False)["checks"]["final_diameter_m"])

    def test_clock_reset_missing_samples_and_truncation(self):
        self.frames[22] = self.frames[15]
        self.store_trace()
        self.check(False)
        del self.frames[20:26]
        self.store_trace()
        self.check(False)
        self.result["terminal_truth_bytes"] = 10**8
        self.check(False)

    def test_guard_against_non_sitl_execution(self):
        proc = subprocess.run(["bash", SCRIPTS / "run-sitl-case.sh", self.root, "test.json"],
                              env={"PATH": "/usr/bin:/bin"}, capture_output=True)
        self.assertEqual(proc.returncode, 2)
        self.assertIn(b"Isolated SITL", proc.stderr)


if __name__ == "__main__":
    unittest.main()
