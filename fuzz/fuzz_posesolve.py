"""Atheris fuzz target for sprite-motion-mcp pure-CPU FK pose solver."""

from __future__ import annotations

import math
import os
import sys

import atheris

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_PIPELINE = os.path.join(_ROOT, "pipeline")
if _PIPELINE not in sys.path:
    sys.path.insert(0, _PIPELINE)

with atheris.instrument_imports():
    from pure_helpers import rotation_matrix_3x3, solve_fk, topo_sort_bones


def TestOneInput(data: bytes) -> None:
    fdp = atheris.FuzzedDataProvider(data)

    axis = [
        fdp.ConsumeFloatInRange(-5.0, 5.0),
        fdp.ConsumeFloatInRange(-5.0, 5.0),
        fdp.ConsumeFloatInRange(-5.0, 5.0),
    ]
    deg = fdp.ConsumeFloatInRange(-720.0, 720.0)
    try:
        r = rotation_matrix_3x3(axis, deg)
        for row in r:
            assert all(math.isfinite(x) for x in row)
    except (ValueError, TypeError):
        pass

    n_bones = fdp.ConsumeIntInRange(1, 5)
    names = [f"b{i}" for i in range(n_bones)]
    bones: dict[str, dict] = {}
    for idx, bname in enumerate(names):
        p_idx = fdp.ConsumeIntInRange(-1, n_bones - 1)
        parent = None if p_idx < 0 else names[p_idx]
        bones[bname] = {
            "name": bname,
            "parent": parent,
            "head": [0.0, 0.0, float(idx) * 0.2],
            "tail": [0.0, 0.0, float(idx) * 0.2 + 0.15],
        }

    try:
        order = topo_sort_bones(bones)
        assert len(order) == n_bones
    except ValueError:
        return

    pose = {}
    for bname in names:
        if fdp.ConsumeBool():
            pose[bname] = [(axis, deg)]
    try:
        heads, tails = solve_fk(bones, pose)
        for bname in names:
            assert all(math.isfinite(v) for v in heads[bname])
            assert all(math.isfinite(v) for v in tails[bname])
    except (ValueError, TypeError):
        pass


if __name__ == "__main__":
    atheris.Setup(sys.argv, TestOneInput)
    atheris.Fuzz()
