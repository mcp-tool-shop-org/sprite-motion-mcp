"""POSE SOLVER (pure CPU, no Blender) — replicate the upgraded apply_role_pose FK
(per-bone sequence of WORLD-axis deltas, each pivoting about the bone's CURRENT posed head,
parent-first, children rigidly follow), then grid-search arm angles to land the hands at a
target so we author a believable GUARD stance numerically before spending render cycles.

Frame: Blender Z-up world (== this rig's armature space, arm.matrix_world=I, probe-confirmed).
+X=char-right  +Z=up  -Y=forward (char faces -Y).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys

_PIPELINE_DIR = os.path.dirname(os.path.abspath(__file__))
if _PIPELINE_DIR not in sys.path:
    sys.path.insert(0, _PIPELINE_DIR)

from pure_helpers import (
    mat4_affine,
    mat4_pivot,
    rotation_matrix_3x3,
    solve_fk,
    topo_sort_bones,
)

# role -> bone
DEFAULT_ROLE_MAP = {
    "upperArm.R": "bone_7",
    "foreArm.R": "bone_8",
    "hand.R": "bone_9",
    "upperArm.L": "bone_20",
    "foreArm.L": "bone_21",
    "hand.L": "bone_22",
    "shoulder.R": "bone_6",
    "shoulder.L": "bone_19",
    "spine": "bone_1",
    "chest": "bone_3",
}


def rot(axis: list[float] | tuple[float, float, float], deg: float) -> list[list[float]]:
    """Return a 3x3 rotation matrix for `deg` degrees around `axis`."""
    return rotation_matrix_3x3(axis, deg)


def aff(
    r3: list[list[float]] | None = None,
    t: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> list[list[float]]:
    if r3 is None:
        r3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    return mat4_affine(r3, t)


def pivot(r3: list[list[float]], p: tuple[float, float, float]) -> list[list[float]]:
    """Rotate by `r3` about world point `p`."""
    return mat4_pivot(r3, p)


def solve(
    bones_by_name: dict[str, dict],
    pose: dict[str, list[tuple[tuple[float, float, float] | list[float], float]]],
) -> tuple[dict[str, tuple[float, float, float]], dict[str, tuple[float, float, float]]]:
    """pose: {bone: [(axis,deg),...]}. Returns posed head/tail dicts (world)."""
    return solve_fk(bones_by_name, pose)


def handpos(
    bones_by_name: dict[str, dict],
    pose: dict,
    side: str,
    role_map: dict[str, str] | None = None,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    rm = role_map or DEFAULT_ROLE_MAP
    heads, tails = solve_fk(bones_by_name, pose)
    return tails[rm[f"hand.{side}"]], heads[rm[f"foreArm.{side}"]]


def search(
    bones_by_name: dict[str, dict],
    side: str,
    target: tuple[float, float, float],
    spine_deg: int = -6,
    role_map: dict[str, str] | None = None,
):
    """Grid-search one arm (upperArm [X then Y], foreArm [X then Y]) toward `target`."""
    rm = role_map or DEFAULT_ROLE_MAP
    base = {rm["spine"]: [([1, 0, 0], spine_deg)]}
    ua = rm[f"upperArm.{side}"]
    fa = rm[f"foreArm.{side}"]
    best = None
    xs_ua = range(-50, 21, 5)
    ys_ua = range(-40, 41, 10)
    xs_fa = range(-70, 1, 5)
    ys_fa = range(-40, 41, 20)
    tx, ty, tz = target
    for ax_ua in xs_ua:
        for ay_ua in ys_ua:
            for ax_fa in xs_fa:
                for ay_fa in ys_fa:
                    pose = dict(base)
                    pose[ua] = [([1, 0, 0], ax_ua), ([0, 1, 0], ay_ua)]
                    pose[fa] = [([1, 0, 0], ax_fa), ([0, 1, 0], ay_fa)]
                    hand, elbow = handpos(bones_by_name, pose, side, rm)
                    dx, dy, dz = hand[0] - tx, hand[1] - ty, hand[2] - tz
                    d = math.sqrt(dx * dx + dy * dy + dz * dz)
                    pen = max(0.0, elbow[2] - hand[2]) * 0.5 + max(0.0, abs(elbow[0]) - 0.26) * 1.0
                    score = d + pen
                    if best is None or score < best[0]:
                        best = (score, d, ax_ua, ay_ua, ax_fa, ay_fa, hand, elbow)
    return best


def load_skeleton(path: str) -> dict[str, dict]:
    with open(path, encoding="utf-8") as fh:
        sk = json.load(fh)
    bones = {b["name"]: b for b in sk["bones"]}
    topo_sort_bones(bones)
    return bones


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skeleton", default=os.environ.get("SPRITE_MOTION_SKELETON", ""))
    args = ap.parse_args(argv)
    if not args.skeleton:
        print("[error] --skeleton <skeleton.json> or SPRITE_MOTION_SKELETON is required", file=sys.stderr)
        return 1
    bones = load_skeleton(args.skeleton)
    tr = (0.09, -0.13, 0.26)
    tl = (-0.09, -0.13, 0.26)
    for side, tgt in [("R", tr), ("L", tl)]:
        res = search(bones, side, tgt)
        if res is None:
            continue
        _, d, axu, ayu, axf, ayf, hand, elbow = res
        print(f"\n[{side}] target={tgt}  best dist={d:.3f}")
        print(f"  upperArm.{side}: X{axu:+d} then Y{ayu:+d}   foreArm.{side}: X{axf:+d} then Y{ayf:+d}")
        print(f"  -> hand={[round(v, 3) for v in hand]} elbow={[round(v, 3) for v in elbow]}")
    print("\nSOLVE DONE")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
