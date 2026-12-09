"""Evaluate a GO2-W startup window using fresh simulation samples."""

from pose_window import complete_window, with_position_speed
from strict_stand_probe import SETTLE_S, continuous, stopped_tail


HEIGHT_WINDOW_S = 3.0
MAX_HEIGHT_SPAN_M = 0.0025


def motion_readiness(clocks, poses, now, stop_wall_s):
    if len(clocks) >= 2:
        elapsed = clocks[-1][0] - clocks[0][0]
        rtf = (clocks[-1][1] - clocks[0][1]) / elapsed if elapsed >= 2 and now - clocks[-1][0] <= 1 else None
    else:
        elapsed, rtf = 0.0, None
    fresh = bool(poses) and now - poses[-1]["wall"] <= 1
    samples = list(poses) if fresh else []
    quiet = stopped_tail(with_position_speed(samples))
    height_window = complete_window(samples, HEIGHT_WINDOW_S)
    heights = [sample["z"] for sample in height_window] if (
        continuous(height_window) and all(sample["mode"] == 1 for sample in height_window)
    ) else []
    span = max(heights) - min(heights) if heights else None
    estimated_wait = rtf * stop_wall_s if rtf is not None and stop_wall_s is not None else None
    return {
        "rtf": rtf, "clock_wall_s": elapsed, "standing_quiet_sim_s": quiet,
        "standing_height_span_m": span, "standing_height_window_sim_s": HEIGHT_WINDOW_S,
        "standing_height_limit_m": MAX_HEIGHT_SPAN_M,
        "stop_wall_s": stop_wall_s, "estimated_wait_sim_s": estimated_wait,
        "stop_budget_warning": estimated_wait is not None and estimated_wait < SETTLE_S * 1.5,
    }


def motion_checks(motion):
    span = motion["standing_height_span_m"]
    return {
        "rtf_measured": motion["rtf"] is not None and motion["rtf"] > 0,
        "standing_still": motion["standing_quiet_sim_s"] + 1e-9 >= SETTLE_S,
        "standing_height_stable": span is not None and span <= MAX_HEIGHT_SPAN_M,
    }
