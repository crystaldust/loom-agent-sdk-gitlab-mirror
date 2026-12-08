"""Planar speed based on timestamped odometry, with explicit coverage."""

from bisect import bisect_right
import math


def planar_distance(a, b):
    return math.hypot(a["x"] - b["x"], a["y"] - b["y"])


def angle_delta(a, b):
    return abs(math.remainder(a - b, 2 * math.pi))


def with_position_speed(samples):
    """Preserve reported speed and cross-check it against consecutive planar poses."""
    checked = []
    for i, sample in enumerate(samples):
        speed = sample["speed"]
        if i and (elapsed := sample["t"] - samples[i - 1]["t"]) > 0:
            speed = max(speed, planar_distance(samples[i - 1], sample) / elapsed)
        checked.append({**sample, "speed": speed})
    return checked


def complete_window(samples, seconds):
    if not samples:
        return []
    times = [sample["t"] for sample in samples]
    index = bisect_right(times, times[-1] - seconds) - 1
    if index < 0:
        return []
    return samples[index:]


def max_speed(samples, seconds):
    if not complete_window(samples, seconds):
        return None
    times = [sample["t"] for sample in samples]
    peak = 0.0
    for index, sample in enumerate(samples):
        earlier = bisect_right(times, sample["t"] - seconds, hi=index) - 1
        if earlier >= 0:
            duration = sample["t"] - samples[earlier]["t"]
            peak = max(peak, planar_distance(samples[earlier], sample) / duration)
    return peak


def pose_mean(samples):
    pose = {key: sum(sample[key] for sample in samples) / len(samples)
            for key in ("x", "y", "z", "roll", "pitch")}
    pose["yaw"] = math.atan2(sum(math.sin(s["yaw"]) for s in samples),
                             sum(math.cos(s["yaw"]) for s in samples))
    return pose
