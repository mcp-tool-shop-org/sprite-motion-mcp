"""Pure-CPU offline unit tests for pipeline/ modules (no Blender/GPU/network required)."""

from __future__ import annotations

import json
import math
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

_ROOT = Path(__file__).resolve().parent.parent
_PIPELINE = _ROOT / "pipeline"
if str(_PIPELINE) not in sys.path:
    sys.path.insert(0, str(_PIPELINE))

import jury
import posesolve
import pure_helpers


class TestPureHelpers(unittest.TestCase):
    def test_parse_cli_arg(self) -> None:
        argv = ["--in", "a.glb", "--target", "40000"]
        self.assertEqual(pure_helpers.parse_cli_arg(argv, "--in"), "a.glb")
        self.assertEqual(pure_helpers.parse_cli_arg(argv, "--target"), "40000")
        self.assertEqual(pure_helpers.parse_cli_arg(argv, "--missing", "fallback"), "fallback")
        with self.assertRaises(ValueError):
            pure_helpers.parse_cli_arg(["--in"], "--in")

    def test_safe_output_stem_and_weapons_cli(self) -> None:
        self.assertEqual(pure_helpers.safe_output_stem("blackguard_01"), "blackguard_01")
        for bad in ["", "../evil", "..\\evil", "a/b", ".dot", "bad\0"]:
            with self.assertRaises(ValueError):
                pure_helpers.safe_output_stem(bad)

        weapons = pure_helpers.parse_weapons_cli("halberd=/tmp/h.glb,shield=/tmp/s.glb")
        self.assertEqual(weapons, {"halberd": "/tmp/h.glb", "shield": "/tmp/s.glb"})
        self.assertEqual(pure_helpers.parse_weapons_cli(""), {})
        for bad_spec in ["halberd", "halberd=", "=path.glb", "../bad=/tmp/x.glb"]:
            with self.assertRaises(ValueError):
                pure_helpers.parse_weapons_cli(bad_spec)

    def test_normalize_role_delta_steps_and_v4_transform(self) -> None:
        steps = pure_helpers.normalize_role_delta_steps({"axis": [3, 0, 0], "deg": -45})
        self.assertEqual(len(steps), 1)
        self.assertAlmostEqual(steps[0][0][0], 1.0)
        self.assertEqual(steps[0][1], -45.0)

        with self.assertRaises(ValueError):
            pure_helpers.normalize_role_delta_steps({"axis": [0, 0, 0], "deg": 10})
        with self.assertRaises(ValueError):
            pure_helpers.normalize_role_delta_steps({"axis": [1, 0, 0], "deg": math.nan})

        pos, quat, scale = pure_helpers.validate_v4_root_transform(
            {"position": [1, 2, 3], "quaternion": [0, 0, 0, 2], "scale": 1.5}
        )
        self.assertEqual(pos, (1.0, 2.0, 3.0))
        self.assertAlmostEqual(quat[3], 1.0)
        self.assertEqual(scale, 1.5)
        with self.assertRaises(ValueError):
            pure_helpers.validate_v4_root_transform(
                {"position": [0, 0, 0], "quaternion": [0, 0, 0, 0], "scale": 1.0}
            )
        with self.assertRaises(ValueError):
            pure_helpers.validate_v4_root_transform(
                {"position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 0.0}
            )

    def test_compute_decimate_ratio(self) -> None:
        self.assertAlmostEqual(pure_helpers.compute_decimate_ratio(100000, 50000), 0.5)
        self.assertAlmostEqual(pure_helpers.compute_decimate_ratio(1000, 50000), 1.0)
        with self.assertRaises(ValueError):
            pure_helpers.compute_decimate_ratio(1000, 0)
        with self.assertRaises(ValueError):
            pure_helpers.compute_decimate_ratio(-1, 1000)


class TestJuryHelpers(unittest.TestCase):
    def test_validate_ollama_url_blocks_non_http_schemes(self) -> None:
        self.assertEqual(pure_helpers.validate_ollama_url("http://127.0.0.1:11434/"), "http://127.0.0.1:11434")
        self.assertEqual(pure_helpers.validate_ollama_url("https://api.example.com"), "https://api.example.com")
        for bad in ["file:///etc/passwd", "ftp://host", "http://bad host", ""]:
            with self.assertRaises(ValueError):
                pure_helpers.validate_ollama_url(bad)

    def test_parse_juror_response_fixes_string_false_and_nested_braces(self) -> None:
        # Previously bool("false") was True and multiple brace groups broke parsing.
        res_ok = pure_helpers.parse_juror_response(
            'preamble {ignored} {"pass": false, "issues": ["torn shoulder"]}',
            "m1",
        )
        self.assertEqual(res_ok, {"model": "m1", "pass": False, "issues": ["torn shoulder"]})

        res_str_bool = pure_helpers.parse_juror_response('{"pass": "false", "issues": []}', "m1")
        self.assertIsNone(res_str_bool["pass"])

        res_str_issue = pure_helpers.parse_juror_response('{"pass": false, "issues": "floating weapon"}', "m1")
        self.assertEqual(res_str_issue["issues"], ["floating weapon"])

    def test_tally_jury_verdict_and_prompt(self) -> None:
        p = jury.prompt("knight", "torn geometry", True, "dark steel")
        self.assertIn("VERIFIED-CLEAN reference", p)
        self.assertIn("dark steel", p)

        v_pass = pure_helpers.tally_jury_verdict(
            [
                {"model": "a", "pass": True, "issues": []},
                {"model": "b", "pass": True, "issues": []},
                {"model": "canary", "pass": False, "issues": ["minor"]},
            ],
            3,
            "canary",
        )
        self.assertEqual(v_pass["verdict"], "PASS")
        self.assertEqual(v_pass["passes"], 2)

        v_fail = pure_helpers.tally_jury_verdict(
            [
                {"model": "a", "pass": False, "issues": ["hole"]},
                {"model": "b", "pass": False, "issues": ["hole"]},
                {"model": "canary", "pass": True, "issues": []},
            ],
            3,
            "canary",
        )
        self.assertEqual(v_fail["verdict"], "FAIL")

        v_inc = pure_helpers.tally_jury_verdict(
            [
                {"model": "a", "pass": True, "issues": []},
                {"model": "b", "pass": None, "issues": []},
                {"model": "canary", "pass": None, "issues": []},
            ],
            3,
            "canary",
        )
        self.assertEqual(v_inc["verdict"], "INCONCLUSIVE")


class TestPoseSolver(unittest.TestCase):
    def _sample_skeleton(self) -> dict[str, dict]:
        return {
            "bone_0": {"name": "bone_0", "parent": None, "head": [0.0, 0.0, 0.0], "tail": [0.0, 0.0, 0.5]},
            "bone_1": {"name": "bone_1", "parent": "bone_0", "head": [0.0, 0.0, 0.5], "tail": [0.0, 0.0, 1.0]},
            "bone_7": {"name": "bone_7", "parent": "bone_1", "head": [0.2, 0.0, 1.0], "tail": [0.5, 0.0, 1.0]},
            "bone_8": {"name": "bone_8", "parent": "bone_7", "head": [0.5, 0.0, 1.0], "tail": [0.8, 0.0, 1.0]},
            "bone_9": {"name": "bone_9", "parent": "bone_8", "head": [0.8, 0.0, 1.0], "tail": [0.9, 0.0, 1.0]},
        }

    def test_fk_rotation_and_parent_propagation(self) -> None:
        sk = self._sample_skeleton()
        # Rotate upperArm (bone_7) +90 deg around Z -> tail moves from (+0.5,0,1) to (+0.2,+0.3,1)
        heads, tails = posesolve.solve(sk, {"bone_7": [([0, 0, 1], 90)]})
        self.assertAlmostEqual(heads["bone_7"][0], 0.2, places=5)
        self.assertAlmostEqual(tails["bone_7"][0], 0.2, places=5)
        self.assertAlmostEqual(tails["bone_7"][1], 0.3, places=5)
        # Child bone_8 rigidly follows parent rotation
        self.assertAlmostEqual(tails["bone_8"][0], 0.2, places=5)
        self.assertAlmostEqual(tails["bone_8"][1], 0.6, places=5)

    def test_zero_axis_and_cycle_rejection(self) -> None:
        with self.assertRaises(ValueError):
            posesolve.rot([0, 0, 0], 45)
        cyclic = {
            "a": {"name": "a", "parent": "b", "head": [0, 0, 0], "tail": [0, 0, 1]},
            "b": {"name": "b", "parent": "a", "head": [0, 0, 1], "tail": [0, 0, 2]},
        }
        with self.assertRaises(ValueError):
            pure_helpers.topo_sort_bones(cyclic)


class TestBundledPosesAndMockedBlenderImport(unittest.TestCase):
    def test_all_bundled_poses_pass_python_normalization(self) -> None:
        pose_files = sorted((_ROOT / "poses").glob("*.json"))
        self.assertGreaterEqual(len(pose_files), 6)
        for pf in pose_files:
            data = json.loads(pf.read_text(encoding="utf-8"))
            for role, spec in data["roleRotations"].items():
                steps = pure_helpers.normalize_role_delta_steps(spec)
                self.assertGreater(len(steps), 0, f"{pf.name}:{role} empty")

    def test_apply_placement_imports_with_mocked_bpy(self) -> None:
        fake_bpy = types.ModuleType("bpy")
        fake_mathutils = types.ModuleType("mathutils")
        fake_mathutils.Vector = lambda v=(0, 0, 0): tuple(v)

        class _FakeMat:
            @staticmethod
            def Rotation(_rad, _size, _axis):
                return _FakeMat()

        fake_mathutils.Matrix = _FakeMat
        fake_numpy = types.ModuleType("numpy")

        with mock.patch.dict(
            sys.modules,
            {"bpy": fake_bpy, "mathutils": fake_mathutils, "numpy": fake_numpy},
        ):
            if "apply_placement" in sys.modules:
                del sys.modules["apply_placement"]
            import apply_placement

            steps = apply_placement._role_delta_steps([{"axis": [0, 2, 0], "deg": 30}])
            self.assertEqual(len(steps), 1)
            self.assertAlmostEqual(steps[0][0][1], 1.0)
            self.assertEqual(steps[0][1], 30.0)


if __name__ == "__main__":
    unittest.main()
