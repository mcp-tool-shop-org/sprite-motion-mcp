"""Atheris fuzz target for sprite-motion-mcp placement, CLI, and path helpers."""

from __future__ import annotations

import os
import sys

import atheris

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_PIPELINE = os.path.join(_ROOT, "pipeline")
if _PIPELINE not in sys.path:
    sys.path.insert(0, _PIPELINE)

with atheris.instrument_imports():
    from pure_helpers import (
        compute_decimate_ratio,
        normalize_role_delta_steps,
        parse_cli_arg,
        parse_weapons_cli,
        safe_output_stem,
        validate_v4_root_transform,
    )


def TestOneInput(data: bytes) -> None:
    fdp = atheris.FuzzedDataProvider(data)

    stem = fdp.ConsumeUnicodeNoSurrogates(48)
    try:
        ok_stem = safe_output_stem(stem)
        assert "/" not in ok_stem and "\\" not in ok_stem and ".." not in ok_stem
    except ValueError:
        pass

    weapons_spec = fdp.ConsumeUnicodeNoSurrogates(96)
    try:
        parsed_w = parse_weapons_cli(weapons_spec)
        assert isinstance(parsed_w, dict)
    except (ValueError, TypeError):
        pass

    argv_len = fdp.ConsumeIntInRange(0, 6)
    argv = [fdp.ConsumeUnicodeNoSurrogates(16) for _ in range(argv_len)]
    try:
        parse_cli_arg(argv, "--flag", "default")
    except ValueError:
        pass

    steps = []
    for _ in range(fdp.ConsumeIntInRange(0, 3)):
        steps.append(
            {
                "axis": [
                    fdp.ConsumeFloatInRange(-10.0, 10.0),
                    fdp.ConsumeFloatInRange(-10.0, 10.0),
                    fdp.ConsumeFloatInRange(-10.0, 10.0),
                ],
                "deg": fdp.ConsumeFloatInRange(-4000.0, 4000.0),
            }
        )
    try:
        normed = normalize_role_delta_steps(steps)
        assert len(normed) == len(steps)
    except (ValueError, TypeError):
        pass

    rt = {
        "position": [
            fdp.ConsumeFloatInRange(-100.0, 100.0),
            fdp.ConsumeFloatInRange(-100.0, 100.0),
            fdp.ConsumeFloatInRange(-100.0, 100.0),
        ],
        "quaternion": [
            fdp.ConsumeFloatInRange(-2.0, 2.0),
            fdp.ConsumeFloatInRange(-2.0, 2.0),
            fdp.ConsumeFloatInRange(-2.0, 2.0),
            fdp.ConsumeFloatInRange(-2.0, 2.0),
        ],
        "scale": fdp.ConsumeFloatInRange(-2.0, 5.0),
    }
    try:
        _, q, scale = validate_v4_root_transform(rt)
        assert scale > 0.0
        assert abs(sum(c * c for c in q) - 1.0) < 1e-4
    except (ValueError, TypeError):
        pass

    before = fdp.ConsumeIntInRange(-10, 500000)
    target = fdp.ConsumeIntInRange(-10, 500000)
    try:
        ratio = compute_decimate_ratio(before, target)
        assert 0.0 < ratio <= 1.0
    except ValueError:
        pass


if __name__ == "__main__":
    atheris.Setup(sys.argv, TestOneInput)
    atheris.Fuzz()
