"""Shared wall-clock and Gazebo helpers for the GO2-W diagnostics."""
import math
import os
import subprocess
import tempfile
import time

import rclpy


def wait_for(node, predicate, timeout):
    """Spin until the predicate returns a value, using wall time for the deadline."""
    deadline = time.monotonic() + timeout
    while True:
        result = predicate()
        if result:
            return result
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        rclpy.spin_once(node, timeout_sec=min(0.1, remaining))


def stamp(value):
    return value.sec + value.nanosec / 1e9


def sample_pose(msg):
    p, q = msg.pose.pose.position, msg.pose.pose.orientation
    v, w = msg.twist.twist.linear, msg.twist.twist.angular
    return {
        "t": stamp(msg.header.stamp), "x": p.x, "y": p.y, "z": p.z,
        "roll": math.atan2(2 * (q.w * q.x + q.y * q.z), 1 - 2 * (q.x*q.x + q.y*q.y)),
        "pitch": math.asin(max(-1.0, min(1.0, 2 * (q.w*q.y - q.z*q.x)))),
        "yaw": math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y*q.y + q.z*q.z)),
        "speed": math.hypot(v.x, v.y), "wz": w.z,
    }


def gz_service(service, request_type, reply_type, payload=""):
    cmd = ["gz", "service", "-s", service, "--reqtype", request_type,
           "--reptype", reply_type, "--timeout", "2500", "--req", payload]
    # Some imported containers don't give CLI clients a writable Gazebo home.
    with tempfile.TemporaryDirectory(prefix="go2w-gz-") as home:
        try:
            result = subprocess.run(cmd, env={**os.environ, "HOME": home},
                                    capture_output=True, text=True, timeout=5)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError(f"{service}: Gazebo service timed out") from exc
    if result.returncode != 0:
        raise RuntimeError(f"{service}: {(result.stderr or result.stdout).strip()}")
    return result.stdout
