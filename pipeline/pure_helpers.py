"""Pure-CPU, dependency-free pipeline helpers for sprite-motion-mcp.

Contains CLI parsing, path-safety checks, FK math, placement/pose validators,
decimation ratio math, and jury prompt/response/verdict helpers so they can
be unit-tested and fuzzed offline without Blender (bpy) or numpy.
"""

from __future__ import annotations

import json
import math
import os
import re
from urllib.parse import urlparse

_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_WINDOWS_RESERVED_RE = re.compile(
    r"^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)", re.IGNORECASE
)


def parse_cli_arg(argv: list[str], flag: str, default: str | None = None) -> str | None:
    """Return the value following `flag` in `argv`, or `default` if absent.

    Raises ValueError if `flag` is present without a following value.
    """
    if flag not in argv:
        return default
    idx = argv.index(flag)
    if idx + 1 >= len(argv):
        raise ValueError(f"missing value for {flag}")
    return argv[idx + 1]


def safe_output_stem(name: object, label: str = "name") -> str:
    """Validate an identifier used as a filename stem (no path traversal)."""
    if not isinstance(name, str) or not name:
        raise ValueError(f"{label} must be a non-empty string")
    if "\0" in name or "/" in name or "\\" in name or ".." in name:
        raise ValueError(f"{label} contains forbidden path characters")
    if not _SAFE_NAME_RE.match(name):
        raise ValueError(f"{label} must match {_SAFE_NAME_RE.pattern}")
    if _WINDOWS_RESERVED_RE.match(name):
        raise ValueError(f"{label} uses a reserved device name")
    return name


def resolve_roster_output_path(
    outdir: object, skeleton_name: object, suffix: str = "_placed.glb"
) -> str:
    """Resolve and confine a roster export path strictly inside `outdir`.

    Validates `skeleton_name` via `safe_output_stem`, rejects symlinks
    (including dangling symlinks) and directories at the output path, and
    verifies the canonical path stays directly inside `realpath(outdir)`.
    """
    if not isinstance(outdir, str) or not outdir or "\0" in outdir:
        raise ValueError("outdir must be a non-empty path without NUL bytes")
    name = safe_output_stem(skeleton_name, "skeleton")
    real_outdir = os.path.realpath(outdir)
    candidate = os.path.join(real_outdir, f"{name}{suffix}")
    if os.path.islink(candidate):
        raise ValueError(f"output path must not be a symlink: {candidate}")
    if os.path.isdir(candidate):
        raise ValueError(f"output path must not be a directory: {candidate}")
    real_candidate = os.path.realpath(candidate)
    try:
        common = os.path.commonpath([real_outdir, real_candidate])
    except ValueError as exc:
        raise ValueError(
            f"output path escapes output directory: {real_candidate}"
        ) from exc
    if (
        common != real_outdir
        or os.path.dirname(real_candidate) != real_outdir
        or real_candidate == real_outdir
    ):
        raise ValueError(f"output path escapes output directory: {real_candidate}")
    return real_candidate


def parse_weapons_cli(spec: str) -> dict[str, str]:
    """Parse `--weapons asset=path,asset2=path2` into a validated dict."""
    if not isinstance(spec, str):
        raise TypeError("weapons spec must be a string")
    if not spec.strip():
        return {}
    out: dict[str, str] = {}
    for entry in spec.split(","):
        if not entry:
            continue
        if "=" not in entry:
            raise ValueError(f"malformed weapon entry (expected key=path): {entry!r}")
        key, path = entry.split("=", 1)
        safe_key = safe_output_stem(key, "weapon asset")
        if not path or "\0" in path or "\r" in path or "\n" in path:
            raise ValueError(f"invalid path for weapon {safe_key!r}")
        out[safe_key] = path
    return out


def _as_finite_float(val: object, label: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise TypeError(f"{label} must be numeric")
    f = float(val)
    if not math.isfinite(f):
        raise ValueError(f"{label} must be finite")
    return f


def normalize_axis(axis: object, label: str = "axis") -> tuple[float, float, float]:
    """Validate a 3D vector and return its unit tuple."""
    if not isinstance(axis, (list, tuple)) or len(axis) != 3:
        raise ValueError(f"{label} must be a 3-element sequence")
    x = _as_finite_float(axis[0], f"{label}[0]")
    y = _as_finite_float(axis[1], f"{label}[1]")
    z = _as_finite_float(axis[2], f"{label}[2]")
    norm = math.sqrt(x * x + y * y + z * z)
    if norm <= 1e-8 or not math.isfinite(norm):
        raise ValueError(f"{label} must have non-zero norm")
    return (x / norm, y / norm, z / norm)


def normalize_role_delta_steps(
    spec: object,
) -> list[tuple[tuple[float, float, float], float]]:
    """Normalize a role's rotation spec into validated `(unit_axis, deg)` steps."""
    if spec is None:
        return []
    seq = spec if isinstance(spec, list) else [spec]
    out: list[tuple[tuple[float, float, float], float]] = []
    for idx, step in enumerate(seq):
        if not isinstance(step, dict):
            raise TypeError(f"rotation step {idx} must be a dict")
        unit = normalize_axis(step.get("axis", [1, 0, 0]), f"step[{idx}].axis")
        deg = _as_finite_float(step.get("deg", 0), f"step[{idx}].deg")
        if abs(deg) > 3600.0:
            raise ValueError(f"step[{idx}].deg out of range [-3600, 3600]")
        out.append((unit, deg))
    return out


def rotation_matrix_3x3(
    axis: tuple[float, float, float] | list[float], deg: float
) -> list[list[float]]:
    """Compute a 3x3 Rodrigues rotation matrix for `deg` degrees about `axis`."""
    x, y, z = normalize_axis(axis)
    angle_deg = _as_finite_float(deg, "deg")
    t = math.radians(angle_deg)
    c = math.cos(t)
    s = math.sin(t)
    omc = 1.0 - c
    return [
        [c + x * x * omc, x * y * omc - z * s, x * z * omc + y * s],
        [y * x * omc + z * s, c + y * y * omc, y * z * omc - x * s],
        [z * x * omc - y * s, z * y * omc + x * s, c + z * z * omc],
    ]


def mat4_identity() -> list[list[float]]:
    return [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]


def mat4_affine(
    r3: list[list[float]], t: tuple[float, float, float]
) -> list[list[float]]:
    return [
        [r3[0][0], r3[0][1], r3[0][2], t[0]],
        [r3[1][0], r3[1][1], r3[1][2], t[1]],
        [r3[2][0], r3[2][1], r3[2][2], t[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def mat4_mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    return [
        [sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)]
        for i in range(4)
    ]


def mat4_vec3(m: list[list[float]], v: tuple[float, float, float]) -> tuple[float, float, float]:
    x = m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2] + m[0][3]
    y = m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2] + m[1][3]
    z = m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2] + m[2][3]
    return (x, y, z)


def mat4_pivot(
    r3: list[list[float]], point: tuple[float, float, float]
) -> list[list[float]]:
    """Affine rotation `r3` pivoted about world `point`."""
    px, py, pz = point
    rx = r3[0][0] * px + r3[0][1] * py + r3[0][2] * pz
    ry = r3[1][0] * px + r3[1][1] * py + r3[1][2] * pz
    rz = r3[2][0] * px + r3[2][1] * py + r3[2][2] * pz
    return mat4_affine(r3, (px - rx, py - ry, pz - rz))


def topo_sort_bones(bones_by_name: dict[str, dict]) -> list[str]:
    """Return bone names in parent-first order, rejecting cycles or missing parents."""
    order: list[str] = []
    state: dict[str, int] = {}  # 1 = visiting, 2 = visited

    def visit(name: str) -> None:
        st = state.get(name, 0)
        if st == 2:
            return
        if st == 1:
            raise ValueError(f"cycle detected in skeleton at bone {name!r}")
        state[name] = 1
        parent = bones_by_name[name].get("parent")
        if parent is not None:
            if parent not in bones_by_name:
                raise ValueError(f"bone {name!r} references missing parent {parent!r}")
            visit(parent)
        state[name] = 2
        order.append(name)

    for bname in bones_by_name:
        visit(bname)
    return order


def solve_fk(
    bones_by_name: dict[str, dict],
    pose: dict[str, list[tuple[tuple[float, float, float] | list[float], float]]],
) -> tuple[dict[str, tuple[float, float, float]], dict[str, tuple[float, float, float]]]:
    """Pure-Python forward kinematics solver matching `posesolve.solve`."""
    order = topo_sort_bones(bones_by_name)
    acc: dict[str, list[list[float]]] = {}
    heads: dict[str, tuple[float, float, float]] = {}
    tails: dict[str, tuple[float, float, float]] = {}
    for name in order:
        bone = bones_by_name[name]
        parent = bone.get("parent")
        cur = [row[:] for row in acc[parent]] if parent is not None else mat4_identity()
        raw_head = bone.get("head")
        raw_tail = bone.get("tail")
        if not isinstance(raw_head, (list, tuple)) or len(raw_head) != 3:
            raise ValueError(f"bone {name!r} missing 3D head")
        if not isinstance(raw_tail, (list, tuple)) or len(raw_tail) != 3:
            raise ValueError(f"bone {name!r} missing 3D tail")
        rest_head = (
            _as_finite_float(raw_head[0], f"{name}.head[0]"),
            _as_finite_float(raw_head[1], f"{name}.head[1]"),
            _as_finite_float(raw_head[2], f"{name}.head[2]"),
        )
        rest_tail = (
            _as_finite_float(raw_tail[0], f"{name}.tail[0]"),
            _as_finite_float(raw_tail[1], f"{name}.tail[1]"),
            _as_finite_float(raw_tail[2], f"{name}.tail[2]"),
        )
        piv = mat4_vec3(cur, rest_head)
        for axis, deg in pose.get(name, []):
            delta = mat4_pivot(rotation_matrix_3x3(axis, deg), piv)
            cur = mat4_mul(delta, cur)
        acc[name] = cur
        heads[name] = mat4_vec3(cur, rest_head)
        tails[name] = mat4_vec3(cur, rest_tail)
    return heads, tails


def validate_v4_root_transform(
    rt: object,
) -> tuple[tuple[float, float, float], tuple[float, float, float, float], float]:
    """Validate a v4 weapon `rootTransform` dict -> `(position, unit_quat_xyzw, scale)`."""
    if not isinstance(rt, dict):
        raise TypeError("rootTransform must be a dict")
    pos = rt.get("position")
    quat = rt.get("quaternion")
    if not isinstance(pos, (list, tuple)) or len(pos) != 3:
        raise ValueError("rootTransform.position must be a 3-element list")
    if not isinstance(quat, (list, tuple)) or len(quat) != 4:
        raise ValueError("rootTransform.quaternion must be a 4-element list")
    p = (
        _as_finite_float(pos[0], "position[0]"),
        _as_finite_float(pos[1], "position[1]"),
        _as_finite_float(pos[2], "position[2]"),
    )
    qx = _as_finite_float(quat[0], "quaternion[0]")
    qy = _as_finite_float(quat[1], "quaternion[1]")
    qz = _as_finite_float(quat[2], "quaternion[2]")
    qw = _as_finite_float(quat[3], "quaternion[3]")
    qnorm = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if qnorm <= 1e-8 or not math.isfinite(qnorm):
        raise ValueError("rootTransform.quaternion must have non-zero norm")
    scale = _as_finite_float(rt.get("scale", 1.0), "rootTransform.scale")
    if scale <= 0.0:
        raise ValueError("rootTransform.scale must be > 0")
    return p, (qx / qnorm, qy / qnorm, qz / qnorm, qw / qnorm), scale


def compute_decimate_ratio(before_tris: int, target_tris: int) -> float:
    """Compute a safe decimation collapse ratio in (0, 1]."""
    if isinstance(target_tris, bool) or not isinstance(target_tris, int) or target_tris < 1:
        raise ValueError("target_tris must be a positive integer")
    if isinstance(before_tris, bool) or not isinstance(before_tris, int) or before_tris < 0:
        raise ValueError("before_tris must be a non-negative integer")
    return min(1.0, max(1e-4, target_tris / max(1, before_tris)))


def validate_ollama_url(url: object) -> str:
    """Ensure the Ollama endpoint uses http:// or https:// with a valid host."""
    if not isinstance(url, str) or not url.strip():
        raise ValueError("ollama URL must be a non-empty string")
    if any(ch.isspace() for ch in url):
        raise ValueError("ollama URL must not contain whitespace")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("ollama URL must use http or https with a host")
    return url.rstrip("/")


def build_jury_prompt(
    context: str, checklist: str, has_ref: bool, intended: str = ""
) -> str:
    """Build the VLM jury prompt (reference-anchored or refute-by-default)."""
    intended_clause = (
        f"\nINTENDED design features (NEVER flag these as defects): {intended}."
        if intended
        else ""
    )
    if has_ref:
        return (
            "You are a precise 3D game-asset QA reviewer comparing TWO renders of the SAME character.\n"
            "IMAGE 1 is a VERIFIED-CLEAN reference render (a human confirmed it has NO geometry defects).\n"
            "IMAGE 2 is the TEST render — the same character, only the POSE differs.\n"
            f"Asset: {context}.{intended_clause}\n"
            f"Flag ONLY genuine NEW geometry defects in IMAGE 2 that are NOT in IMAGE 1, specifically: {checklist}. "
            "If IMAGE 2 is the same build quality as the clean reference and only the pose differs, return pass:true. "
            "Anything present in BOTH images is intended. Do NOT flag the 3D/CGI look or the grey background.\n"
            'Respond with STRICT JSON only: {"pass": true|false, "issues": ["short NEW defect", ...]}. JSON only.'
        )
    return (
        "You are a STRICT 3D game-asset QA reviewer. REFUTE BY DEFAULT: assume the asset is DEFECTIVE "
        "unless it is clearly clean.\n"
        f"INTENDED asset: {context}.{intended_clause}\n"
        f"Report ONLY genuine defects, especially: {checklist}.\n"
        "This is a 3D render (NOT anime, NOT a photo) on a plain grey background — do NOT flag 'CGI/3D look', "
        "'not painterly', 'low detail', or the grey background; those are intended.\n"
        'Respond with STRICT JSON only: {"pass": true|false, "issues": ["short defect", ...]}. JSON only.'
    )


def parse_juror_response(txt: str, model: str) -> dict:
    """Extract a juror verdict object from raw model text without misparsing non-bools."""
    if not isinstance(txt, str):
        return {"model": model, "pass": None, "issues": [], "raw": ""}
    decoder = json.JSONDecoder()
    candidates: list[dict] = []
    idx = 0
    while True:
        pos = txt.find("{", idx)
        if pos < 0:
            break
        try:
            obj, end = decoder.raw_decode(txt, pos)
            if isinstance(obj, dict):
                candidates.append(obj)
            idx = max(pos + 1, end)
        except json.JSONDecodeError:
            idx = pos + 1

    chosen = None
    for obj in reversed(candidates):
        if isinstance(obj.get("pass"), bool):
            chosen = obj
            break
    if chosen is None:
        return {"model": model, "pass": None, "issues": [], "raw": txt[:200]}

    raw_issues = chosen.get("issues")
    if isinstance(raw_issues, list):
        issues = [str(item) for item in raw_issues if item is not None]
    elif isinstance(raw_issues, str) and raw_issues.strip():
        issues = [raw_issues]
    else:
        issues = []

    return {"model": model, "pass": chosen["pass"], "issues": issues}


def tally_jury_verdict(jurors: list[dict], jury_size: int, canary: str) -> dict:
    """Compute consensus verdict from individual juror results."""
    total = max(1, jury_size)
    threshold = (total // 2) + 1
    passes = sum(1 for r in jurors if r.get("pass") is True)
    decided = [r for r in jurors if r.get("pass") is not None]
    fails = sum(1 for r in decided if r.get("pass") is False)
    if passes >= threshold:
        verdict = "PASS"
    elif fails >= threshold or (len(decided) == total and passes < threshold):
        verdict = "FAIL"
    else:
        verdict = "INCONCLUSIVE"
    return {
        "verdict": verdict,
        "passes": passes,
        "of": total,
        "canary": canary,
        "jurors": jurors,
    }
