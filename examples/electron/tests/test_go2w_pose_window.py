"""Regression tests for timestamped GO2-W acceptance sampling."""

import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] /
                       "hardware-skills/go2w-skill-development/scripts"))
from pose_window import angle_delta, complete_window, max_speed, pose_mean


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


if __name__ == "__main__":
    unittest.main()
