import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


CHECKPOINT_SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "hardware-skills"
    / "hardware-skill-development-loop"
    / "scripts"
    / "checkpoint.py"
)


class CheckpointMilestoneTest(unittest.TestCase):
    def run_cli(self, workspace: Path, *args: str) -> dict:
        proc = subprocess.run(
            [sys.executable, str(CHECKPOINT_SCRIPT), "--workspace", str(workspace), *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return json.loads(proc.stdout)

    def test_milestone_lifecycle_and_stale_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            src = ws / "src" / "plugin.cpp"
            cfg = ws / "sim" / "world.sdf"
            src.parent.mkdir(parents=True)
            cfg.parent.mkdir(parents=True)
            src.write_text("int v = 1;\n", encoding="utf-8")
            cfg.write_text("<sdf/>\n", encoding="utf-8")

            initial = self.run_cli(ws, "milestone", "status")
            self.assertFalse(initial["exists"])
            self.assertEqual(initial["completed"], [])
            self.assertEqual(initial["stale"], [])

            after_build = self.run_cli(
                ws,
                "milestone",
                "mark",
                "build_and_contract_ok",
                "--input",
                "src/plugin.cpp",
                "--note",
                "compiled libplugin.so",
            )
            self.assertTrue(after_build["exists"])
            self.assertEqual(after_build["completed"], ["build_and_contract_ok"])
            self.assertEqual(after_build["stale"], [])
            self.assertEqual(
                after_build["milestones"]["build_and_contract_ok"]["note"],
                "compiled libplugin.so",
            )

            after_audit = self.run_cli(
                ws,
                "milestone",
                "mark",
                "motion_audit_and_regression_ok",
                "--input",
                "src/plugin.cpp",
                "--input",
                "sim/world.sdf",
            )
            self.assertEqual(
                after_audit["completed"],
                ["build_and_contract_ok", "motion_audit_and_regression_ok"],
            )

            # Mutating world.sdf invalidates only motion_audit_and_regression_ok
            cfg.write_text("<sdf max_step='0.002'/>\n", encoding="utf-8")
            status_after_cfg_edit = self.run_cli(ws, "milestone", "status")
            self.assertEqual(status_after_cfg_edit["completed"], ["build_and_contract_ok"])
            self.assertEqual(status_after_cfg_edit["stale"], ["motion_audit_and_regression_ok"])
            self.assertEqual(
                status_after_cfg_edit["milestones"]["motion_audit_and_regression_ok"]["changed_inputs"],
                ["sim/world.sdf"],
            )

            cleared = self.run_cli(ws, "milestone", "clear")
            self.assertFalse(cleared["exists"])
            self.assertEqual(cleared["completed"], [])


if __name__ == "__main__":
    unittest.main()
