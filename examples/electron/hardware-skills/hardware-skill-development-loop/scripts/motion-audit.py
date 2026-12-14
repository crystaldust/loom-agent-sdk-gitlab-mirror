#!/usr/bin/env python3
"""Cross-platform 6-DOF motion quality auditor for headless hardware simulations.

Supports two modes:
1. Live ROS 2 wrapper (samples Odometry at ~50Hz across pre-task idle, task command,
   and post-task settle windows):
     python3 motion-audit.py --odom-topic /ns/gazebo/odom --cmd "<task_cmd>" --out /tmp/trace.jsonl
2. Offline JSONL trace audit (pure Python, no ROS imports required):
     python3 motion-audit.py --trace /tmp/trace.jsonl

Each JSONL sample line has keys:
  {"t": float, "phase": "idle"|"active"|"post", "x": float, "y": float, "z": float,
   "roll_deg": float, "pitch_deg": float, "yaw_deg": float, "speed_mps": float}
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import time


def quat_to_rpy_deg(qx: float, qy: float, qz: float, qw: float) -> tuple[float, float, float]:
    sinr_cosp = 2.0 * (qw * qx + qy * qz)
    cosr_cosp = 1.0 - 2.0 * (qx * qx + qy * qy)
    roll = math.degrees(math.atan2(sinr_cosp, cosr_cosp))

    sinp = 2.0 * (qw * qy - qz * qx)
    pitch = math.degrees(math.copysign(math.pi / 2.0, sinp) if abs(sinp) >= 1.0 else math.asin(sinp))

    siny_cosp = 2.0 * (qw * qz + qx * qy)
    cosy_cosp = 1.0 - 2.0 * (qy * qy + qz * qz)
    yaw = math.degrees(math.atan2(siny_cosp, cosy_cosp))
    return roll, pitch, yaw


def wrap_deg(angle: float) -> float:
    while angle > 180.0:
        angle -= 360.0
    while angle < -180.0:
        angle += 360.0
    return angle


def analyze_samples(
    samples: list[dict],
    *,
    expect_3d_z: bool = False,
    max_idle_drift_m: float = 0.030,
    max_post_drift_m: float = 0.030,
    max_terminal_speed_mps: float = 0.040,
    max_tilt_peak_deg: float = 5.0,
    max_tilt_end_deg: float = 1.6,
    max_cross_track_m: float = 0.080,
    max_yaw_excursion_deg: float = 5.0,
    straight_line_check: bool = True,
) -> dict:
    warnings: list[str] = []
    if len(samples) < 5:
        return {
            "ok": False,
            "sample_count": len(samples),
            "warnings": ["insufficient_samples: fewer than 5 odometry messages received; check topic name and QoS"],
            "metrics": {},
        }

    idle = [s for s in samples if s.get("phase") == "idle"]
    active = [s for s in samples if s.get("phase") == "active"] or samples
    post = [s for s in samples if s.get("phase") == "post"]

    z_vals = [float(s.get("z", 0.0)) for s in samples]
    z_span = max(z_vals) - min(z_vals)
    z_all_zero = all(abs(z) < 1e-6 for z in z_vals)
    if z_all_zero and expect_3d_z:
        warnings.append(
            "z_odom_flat_zero: odometry z is identically 0.0m (2D planar publisher); enable 3D odometry output if vertical posture/altitude is relevant"
        )

    idle_drift_m = 0.0
    idle_yaw_drift_deg = 0.0
    if len(idle) >= 2:
        idle_drift_m = math.hypot(idle[-1]["x"] - idle[0]["x"], idle[-1]["y"] - idle[0]["y"])
        idle_yaw_drift_deg = abs(wrap_deg(idle[-1]["yaw_deg"] - idle[0]["yaw_deg"]))
        if idle_drift_m > max_idle_drift_m or idle_yaw_drift_deg > 2.5:
            warnings.append(
                f"excessive_idle_drift: stationary robot drifted {idle_drift_m * 1000:.1f}mm / {idle_yaw_drift_deg:.2f}deg before task — inspect simulator physics <max_step_size>, contact stiffness, or zero-velocity hold"
            )

    post_drift_m = 0.0
    terminal_speed_mps = float(samples[-1].get("speed_mps", 0.0))
    if len(post) >= 2:
        post_drift_m = math.hypot(post[-1]["x"] - post[0]["x"], post[-1]["y"] - post[0]["y"])
        terminal_speed_mps = max(float(post[-1].get("speed_mps", 0.0)), post_drift_m / max(post[-1]["t"] - post[0]["t"], 1e-3))
        if post_drift_m > max_post_drift_m or terminal_speed_mps > max_terminal_speed_mps:
            warnings.append(
                f"unsettled_terminal_state: post-task drift {post_drift_m * 1000:.1f}mm (speed {terminal_speed_mps:.3f}m/s) — add closed-loop zero-velocity settle wait before final posture transition or task exit"
            )

    pitches = [float(s.get("pitch_deg", 0.0)) for s in samples]
    rolls = [float(s.get("roll_deg", 0.0)) for s in samples]
    base_pitch = statistics.mean(float(s.get("pitch_deg", 0.0)) for s in idle) if idle else 0.0
    base_roll = statistics.mean(float(s.get("roll_deg", 0.0)) for s in idle) if idle else 0.0
    pitch_peak_deg = max(pitches, key=abs)
    roll_peak_deg = max(rolls, key=abs)
    pitch_delta_peak_deg = max((p - base_pitch for p in pitches), key=abs)
    roll_delta_peak_deg = max((r - base_roll for r in rolls), key=abs)
    pitch_end_deg = pitches[-1]
    roll_end_deg = rolls[-1]
    pitch_delta_end_deg = pitch_end_deg - base_pitch
    roll_delta_end_deg = roll_end_deg - base_roll

    if abs(pitch_delta_peak_deg) > max_tilt_peak_deg or abs(roll_delta_peak_deg) > max_tilt_peak_deg:
        warnings.append(
            f"attitude_impulse_peak: delta pitch={pitch_delta_peak_deg:+.2f}deg (raw {pitch_peak_deg:+.2f}deg), delta roll={roll_delta_peak_deg:+.2f}deg exceeded {max_tilt_peak_deg:.1f}deg from idle baseline — ramp posture/actuator changes in small closed-loop increments instead of single-step jumps"
        )
    if abs(pitch_delta_end_deg) > max_tilt_end_deg or abs(roll_delta_end_deg) > max_tilt_end_deg:
        warnings.append(
            f"residual_terminal_tilt: final delta pitch={pitch_delta_end_deg:+.2f}deg (raw {pitch_end_deg:+.2f}deg), delta roll={roll_delta_end_deg:+.2f}deg exceeded {max_tilt_end_deg:.1f}deg from idle baseline — check posture restoration ramp and contact equilibrium"
        )

    # High-frequency vertical/planar second-difference chatter estimate (in mm)
    hf_jitter_vals: list[float] = []
    for i in range(1, len(active) - 1):
        dt1 = active[i]["t"] - active[i - 1]["t"]
        dt2 = active[i + 1]["t"] - active[i]["t"]
        if 0.005 <= dt1 <= 0.15 and 0.005 <= dt2 <= 0.15:
            ddx = active[i + 1]["x"] - 2.0 * active[i]["x"] + active[i - 1]["x"]
            ddy = active[i + 1]["y"] - 2.0 * active[i]["y"] + active[i - 1]["y"]
            ddz = active[i + 1]["z"] - 2.0 * active[i]["z"] + active[i - 1]["z"]
            hf_jitter_vals.append(math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) * 1000.0)
    hf_jitter_rms_mm = math.sqrt(statistics.mean(v * v for v in hf_jitter_vals)) if hf_jitter_vals else 0.0

    # Displacement & straight-line cross-track / yaw excursion relative to active start
    x0, y0, yaw0 = active[0]["x"], active[0]["y"], active[0]["yaw_deg"]
    x1, y1 = active[-1]["x"], active[-1]["y"]
    net_xy_m = math.hypot(x1 - x0, y1 - y0)
    yaw_excursion_deg = max(abs(wrap_deg(s["yaw_deg"] - yaw0)) for s in active)

    cross_track_max_m = 0.0
    if net_xy_m > 0.15:
        ux, uy = (x1 - x0) / net_xy_m, (y1 - y0) / net_xy_m
        for s in active:
            dx, dy = s["x"] - x0, s["y"] - y0
            perp = abs(dx * (-uy) + dy * ux)
            if perp > cross_track_max_m:
                cross_track_max_m = perp

    if straight_line_check and net_xy_m > 0.25:
        if cross_track_max_m > max_cross_track_m or yaw_excursion_deg > max_yaw_excursion_deg:
            warnings.append(
                f"lateral_swerve_or_heading_drift: cross_track_max={cross_track_max_m * 1000:.1f}mm, yaw_excursion={yaw_excursion_deg:.2f}deg — for straight-ahead motion, lock initial heading yaw0 with closed-loop linear control instead of curvature steering"
            )

    metrics = {
        "sim_span_s": round(samples[-1]["t"] - samples[0]["t"], 3),
        "net_xy_displacement_m": round(net_xy_m, 4),
        "start_xyz_m": [round(active[0]["x"], 4), round(active[0]["y"], 4), round(active[0]["z"], 4)],
        "end_xyz_m": [round(samples[-1]["x"], 4), round(samples[-1]["y"], 4), round(samples[-1]["z"], 4)],
        "z_min_m": round(min(z_vals), 4),
        "z_max_m": round(max(z_vals), 4),
        "z_span_m": round(z_span, 4),
        "z_all_zero": z_all_zero,
        "idle_drift_mm": round(idle_drift_m * 1000.0, 2),
        "post_drift_mm": round(post_drift_m * 1000.0, 2),
        "terminal_speed_mps": round(terminal_speed_mps, 4),
        "cross_track_max_mm": round(cross_track_max_m * 1000.0, 2),
        "yaw_excursion_deg": round(yaw_excursion_deg, 2),
        "pitch_peak_deg": round(pitch_peak_deg, 2),
        "pitch_end_deg": round(pitch_end_deg, 2),
        "roll_peak_deg": round(roll_peak_deg, 2),
        "roll_end_deg": round(roll_end_deg, 2),
        "hf_jitter_rms_mm": round(hf_jitter_rms_mm, 3),
    }
    return {
        "ok": len(warnings) == 0,
        "sample_count": len(samples),
        "warnings": warnings,
        "metrics": metrics,
    }


def run_live_ros_audit(args: argparse.Namespace) -> tuple[list[dict], int]:
    import rclpy
    from rclpy.node import Node
    from rclpy.qos import qos_profile_sensor_data
    from nav_msgs.msg import Odometry

    rclpy.init()
    node = Node("loom_motion_auditor")
    samples: list[dict] = []
    phase = "idle"
    t_origin: float | None = None

    def on_odom(msg: Odometry) -> None:
        nonlocal t_origin
        stamp = msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9
        if stamp <= 0.0:
            stamp = time.monotonic()
        if t_origin is None:
            t_origin = stamp
        p = msg.pose.pose.position
        q = msg.pose.pose.orientation
        v = msg.twist.twist.linear
        roll, pitch, yaw = quat_to_rpy_deg(q.x, q.y, q.z, q.w)
        speed = math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
        samples.append({
            "t": round(stamp - t_origin, 4),
            "phase": phase,
            "x": round(p.x, 5),
            "y": round(p.y, 5),
            "z": round(p.z, 5),
            "roll_deg": round(roll, 3),
            "pitch_deg": round(pitch, 3),
            "yaw_deg": round(yaw, 3),
            "speed_mps": round(speed, 4),
        })

    node.create_subscription(Odometry, args.odom_topic, on_odom, qos_profile_sensor_data)

    # Wait for first odometry message
    wait_deadline = time.monotonic() + args.topic_timeout_sec
    while time.monotonic() < wait_deadline and not samples:
        rclpy.spin_once(node, timeout_sec=0.05)
    if not samples:
        rclpy.shutdown()
        return [], 3

    # 1) Pre-task idle window
    idle_end = time.monotonic() + args.idle_sec
    while time.monotonic() < idle_end:
        rclpy.spin_once(node, timeout_sec=0.02)

    # 2) Active task command window
    cmd_rc = 0
    if args.cmd:
        phase = "active"
        proc = subprocess.Popen(["bash", "-c", args.cmd])
        start_cmd = time.monotonic()
        while proc.poll() is None:
            if time.monotonic() - start_cmd > args.cmd_timeout_sec:
                proc.terminate()
                time.sleep(1.0)
                proc.kill()
                cmd_rc = 124
                break
            rclpy.spin_once(node, timeout_sec=0.02)
        if cmd_rc == 0:
            cmd_rc = proc.returncode or 0

    # 3) Post-task settle window
    phase = "post"
    post_end = time.monotonic() + args.post_sec
    while time.monotonic() < post_end:
        rclpy.spin_once(node, timeout_sec=0.02)

    rclpy.shutdown()
    return samples, cmd_rc


def main() -> int:
    parser = argparse.ArgumentParser(description="6-DOF headless simulation motion quality auditor")
    parser.add_argument("--odom-topic", help="ROS 2 nav_msgs/msg/Odometry ground-truth topic")
    parser.add_argument("--cmd", help="Shell command that triggers and waits for the task under test")
    parser.add_argument("--trace", help="Existing JSONL trace file for offline analysis")
    parser.add_argument("--out", help="Optional path to save recorded JSONL samples")
    parser.add_argument("--idle-sec", type=float, default=2.5, help="Pre-task stationary observation seconds")
    parser.add_argument("--post-sec", type=float, default=2.0, help="Post-task settle observation seconds")
    parser.add_argument("--topic-timeout-sec", type=float, default=15.0)
    parser.add_argument("--cmd-timeout-sec", type=float, default=120.0)
    parser.add_argument("--expect-3d-z", action="store_true", help="Flag warning if odometry z is identically 0.0")
    parser.add_argument("--curved-path", action="store_true", help="Disable straight-line cross-track/yaw warning")
    parser.add_argument("--max-idle-drift-m", type=float, default=0.030)
    parser.add_argument("--max-post-drift-m", type=float, default=0.030)
    parser.add_argument("--max-tilt-peak-deg", type=float, default=5.0)
    parser.add_argument("--max-tilt-end-deg", type=float, default=1.6)
    parser.add_argument("--strict", action="store_true", help="Exit with code 2 when motion quality warnings exist")
    args = parser.parse_args()

    if not args.trace and not args.odom_topic:
        parser.error("Provide either --odom-topic (live ROS 2) or --trace (offline JSONL)")

    cmd_rc = 0
    if args.trace:
        raw_lines = Path(args.trace).read_text(encoding="utf-8").splitlines()
        samples = [json.loads(line) for line in raw_lines if line.strip()]
    else:
        samples, cmd_rc = run_live_ros_audit(args)
        if args.out and samples:
            out_path = Path(args.out)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(
                "".join(json.dumps(s, ensure_ascii=False) + "\n" for s in samples),
                encoding="utf-8",
            )

    report = analyze_samples(
        samples,
        expect_3d_z=args.expect_3d_z,
        max_idle_drift_m=args.max_idle_drift_m,
        max_post_drift_m=args.max_post_drift_m,
        max_tilt_peak_deg=args.max_tilt_peak_deg,
        max_tilt_end_deg=args.max_tilt_end_deg,
        straight_line_check=not args.curved_path,
    )
    report["cmd_exit_code"] = cmd_rc
    if cmd_rc != 0:
        report["ok"] = False
        report["warnings"].insert(0, f"task_command_failed: --cmd exited with status {cmd_rc}")

    print(json.dumps(report, ensure_ascii=False, indent=2))
    if cmd_rc != 0:
        return cmd_rc
    if args.strict and not report["ok"]:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
