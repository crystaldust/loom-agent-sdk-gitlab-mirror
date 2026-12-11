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


class TestOfflineContractChecker(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.stubs = self.root / "ros_stubs"
        (self.stubs / "agent_interfaces").mkdir(parents=True)
        (self.stubs / "rclpy.py").write_text(
            "def init(args=None): pass\n"
            "def try_shutdown(): pass\n"
            "class _Node:\n"
            "    def destroy_node(self): pass\n"
            "def create_node(name): return _Node()\n"
        )
        (self.stubs / "agent_interfaces/__init__.py").write_text("")
        (self.stubs / "agent_interfaces/srv.py").write_text(
            "class ExecuteTask:\n"
            "    class Request:\n"
            "        def __init__(self, request_json=''): self.request_json = request_json\n"
            "    class Response:\n"
            "        def __init__(self): self.response_json = ''\n"
            "class ListCapabilities:\n"
            "    class Request: pass\n"
            "    class Response:\n"
            "        def __init__(self):\n"
            "            self.capability_ids = []\n"
            "            self.manifest_json = ''\n"
        )

        self.uav = self.root / "uav_qywx"
        self.aero = self.uav / "sim/aerostack2"
        self.top_cap = self.uav / "capabilities_uav"
        self.aero.mkdir(parents=True)
        self.top_cap.mkdir(parents=True)

        (self.aero / "flight.py").write_text(
            "class Flight:\n"
            "    def __init__(self, node, out):\n"
            "        self.track = (out / 'telemetry.jsonl').open('w')\n"
        )
        (self.aero / "three-step-mission.json").write_text(json.dumps({
            "mission_id": "legacy-3",
            "agent_id": "uav1",
            "steps": [
                {"step_id": "s1", "capability_id": "takeoff", "params": {"takeoff_alt_m": 1.5}},
                {"step_id": "s2", "capability_id": "goto_waypoints", "params": {"auto_takeoff": False}},
                {"step_id": "s3", "capability_id": "return", "params": {"auto_takeoff": False}},
            ],
        }))
        self.write_fixture(extra_manifest_param=False, include_runtime_manifest=True, reject_negative=True)

    def write_fixture(self, *, extra_manifest_param, include_runtime_manifest, reject_negative):
        spiral_params = {
            "pre_alt_m": {"type": "number", "default": 0.5, "required": True},
            "radius_m": {"type": "number", "default": 0.4, "required": True},
        }
        if extra_manifest_param:
            spiral_params["motion_backend"] = {"type": "string", "default": "px4"}
        base_caps = [
            {"id": "takeoff", "params": {}},
            {"id": "goto_waypoints", "params": {}},
            {"id": "return", "params": {}},
        ]
        top_manifest = {"capabilities": [*base_caps, {"id": "spiral_takeoff", "params": spiral_params}]}
        run_manifest = {"capabilities": [*base_caps, *([{"id": "spiral_takeoff", "params": spiral_params}] if include_runtime_manifest else [])]}
        (self.top_cap / "capabilities_manifest.json").write_text(json.dumps(top_manifest))
        (self.aero / "capabilities_manifest.json").write_text(json.dumps(run_manifest))

        guard = "if any(isinstance(v, (int, float)) and v <= 0 for v in params.values()): raise ValueError('must be > 0')" if reject_negative else "pass"
        (self.aero / "qywx-executor.py").write_text(
            "import json\nfrom pathlib import Path\nfrom flight import Flight\n"
            "class Executor:\n"
            "    def __init__(self, node, output, agent):\n"
            "        self.flight = Flight(node, output)\n"
            "        self.manifest = (Path(__file__).parent / 'capabilities_manifest.json').read_text()\n"
            "    def list_capabilities(self, _req, res):\n"
            "        res.capability_ids = ['goto_waypoints', 'return', 'spiral_takeoff', 'takeoff']\n"
            "        res.manifest_json = self.manifest\n"
            "        return res\n"
            "    def execute(self, req, res):\n"
            "        body = json.loads(req.request_json)\n"
            "        steps = body.get('steps', [])\n"
            "        try:\n"
            "            if len(steps) == 1 and steps[0].get('capability_id') == 'spiral_takeoff':\n"
            "                params = steps[0].get('params', {})\n"
            "                if set(params) - {'pre_alt_m', 'radius_m'}: raise ValueError('Unsupported param')\n"
            f"                {guard}\n"
            "            elif [s.get('capability_id') for s in steps] != ['takeoff', 'goto_waypoints', 'return']:\n"
            "                raise ValueError('bad steps')\n"
            "        except ValueError as e:\n"
            "            res.response_json = json.dumps({'accepted': False, 'status': 'Rejected', 'error': str(e)})\n"
            "            return res\n"
            "        res.response_json = json.dumps({'accepted': True, 'status': 'Accepted'})\n"
            "        return res\n"
        )

    def run_checker(self):
        env = {"PATH": "/usr/bin:/bin", "PYTHONPATH": str(self.stubs)}
        return subprocess.run(
            [sys.executable, "-B", SCRIPTS / "check-contract.py", "spiral_takeoff", "--workdir", self.aero],
            env=env, text=True, capture_output=True,
        )

    def test_accepts_valid_contract_and_rejects_common_bare_agent_bugs(self):
        ok = self.run_checker()
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertTrue(json.loads(ok.stdout)["ok"])

        # Bug A-01/A-02/A-05: runtime sim/aerostack2 manifest missing new capability
        self.write_fixture(extra_manifest_param=False, include_runtime_manifest=False, reject_negative=True)
        missing = self.run_checker()
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("runtime sim/aerostack2 manifest", missing.stderr)

        # Bug A-04: manifest declares a default parameter rejected by executor allowlist
        self.write_fixture(extra_manifest_param=True, include_runtime_manifest=True, reject_negative=True)
        mismatch = self.run_checker()
        self.assertNotEqual(mismatch.returncode, 0)
        self.assertIn("REJECTED its own manifest default parameters", mismatch.stderr)

        # Bug: negative radius accepted instead of rejected
        self.write_fixture(extra_manifest_param=False, include_runtime_manifest=True, reject_negative=False)
        neg = self.run_checker()
        self.assertNotEqual(neg.returncode, 0)
        self.assertIn("ACCEPTED negative parameter", neg.stderr)


if __name__ == "__main__":
    unittest.main()
