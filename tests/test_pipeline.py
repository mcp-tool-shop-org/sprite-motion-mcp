"""Pure-CPU offline unit tests for pipeline/ modules (no Blender/GPU/network required)."""

from __future__ import annotations

import json
import math
import os
import sys
import tempfile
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


class TestRosterExportPathSafety(unittest.TestCase):
    """Offline unit tests for roster export path confinement and traversal rejection."""

    @staticmethod
    def _import_apply_placement():
        fake_bpy = types.ModuleType("bpy")
        fake_mathutils = types.ModuleType("mathutils")
        fake_mathutils.Vector = lambda v=(0, 0, 0): tuple(v)

        class _FakeMat:
            @staticmethod
            def Rotation(_rad, _size, _axis):
                return _FakeMat()

        fake_mathutils.Matrix = _FakeMat
        fake_numpy = types.ModuleType("numpy")
        return mock.patch.dict(
            sys.modules,
            {"bpy": fake_bpy, "mathutils": fake_mathutils, "numpy": fake_numpy},
        )

    def test_resolve_roster_output_path_rejects_traversal_and_reserved_names(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outdir = Path(tmp) / "out"
            outdir.mkdir()

            safe_path = pure_helpers.resolve_roster_output_path(str(outdir), "knight_01")
            self.assertEqual(
                safe_path,
                os.path.join(os.path.realpath(str(outdir)), "knight_01_placed.glb"),
            )

            bad_names = [
                "",
                None,
                "..",
                "../escape",
                "..\\escape",
                "a/../b",
                "/etc/passwd",
                "\\windows\\system32",
                "C:evil",
                "C:\\evil",
                "sub/char",
                "sub\\char",
                ".hidden",
                "bad\0name",
                "CON",
                "nul.hero",
                "LPT1.glb",
            ]
            for bad in bad_names:
                with self.subTest(bad=bad):
                    with self.assertRaises(ValueError):
                        pure_helpers.resolve_roster_output_path(str(outdir), bad)

            for bad_dir in ["", None, "bad\0dir"]:
                with self.subTest(bad_dir=bad_dir):
                    with self.assertRaises(ValueError):
                        pure_helpers.resolve_roster_output_path(bad_dir, "knight_01")

    def test_resolve_roster_output_path_rejects_symlinks_dirs_and_realpath_escape(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outdir = root / "out"
            outdir.mkdir()
            outside = root / "outside.glb"
            outside.write_bytes(b"glTF")

            # Reject existing directory at target output path.
            dir_collision = outdir / "dirchar_placed.glb"
            dir_collision.mkdir()
            with self.assertRaises(ValueError):
                pure_helpers.resolve_roster_output_path(str(outdir), "dirchar")

            # Exercise real OS symlinks (existing target + dangling target) when supported.
            for stem, target in [
                ("link_existing", outside),
                ("link_dangling", root / "nonexistent_outside.glb"),
            ]:
                link_path = outdir / f"{stem}_placed.glb"
                try:
                    os.symlink(str(target), str(link_path))
                except (OSError, NotImplementedError):
                    continue
                with self.subTest(symlink=stem):
                    with self.assertRaises(ValueError):
                        pure_helpers.resolve_roster_output_path(str(outdir), stem)

            # Deterministic symlink + realpath escape checks (always run on all OSes).
            with mock.patch(
                "os.path.islink",
                side_effect=lambda p: str(p).endswith("symchar_placed.glb"),
            ):
                with self.assertRaises(ValueError):
                    pure_helpers.resolve_roster_output_path(str(outdir), "symchar")

            real_outdir = os.path.realpath(str(outdir))
            escaped = os.path.realpath(str(outside))

            def _fake_realpath(p: str) -> str:
                if p == str(outdir):
                    return real_outdir
                return escaped

            with mock.patch("os.path.realpath", side_effect=_fake_realpath):
                with self.assertRaises(ValueError):
                    pure_helpers.resolve_roster_output_path(str(outdir), "escapechar")

            with mock.patch("os.path.commonpath", side_effect=ValueError("different drives")):
                with self.assertRaises(ValueError):
                    pure_helpers.resolve_roster_output_path(str(outdir), "drivechar")

    def test_apply_placement_roster_exports_safe_and_blocks_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outdir = root / "exports"
            char_glb = root / "hero_rigged.glb"
            char_glb.write_bytes(b"glTF")

            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps({"characters": {"hero_01": str(char_glb)}, "weapons": {}}),
                encoding="utf-8",
            )

            valid_placement = root / "valid_roster.json"
            valid_placement.write_text(
                json.dumps(
                    {
                        "format": "sprite-motion.placements",
                        "characters": [
                            {"skeleton": "hero_01", "weapons": []},
                            {"skeleton": "unmapped_02", "weapons": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            with self._import_apply_placement():
                if "apply_placement" in sys.modules:
                    del sys.modules["apply_placement"]
                import apply_placement

                exported: list[tuple[str, str]] = []

                def _fake_rig(glb, _block, _assets, out_file):
                    exported.append((glb, out_file))

                with mock.patch.object(apply_placement, "rig_character", side_effect=_fake_rig):
                    apply_placement.main(
                        [
                            "--placement",
                            str(valid_placement),
                            "--manifest",
                            str(manifest_path),
                            "--outdir",
                            str(outdir),
                        ]
                    )

                self.assertEqual(len(exported), 1)
                self.assertEqual(exported[0][0], str(char_glb))
                expected_out = os.path.join(
                    os.path.realpath(str(outdir)), "hero_01_placed.glb"
                )
                self.assertEqual(exported[0][1], expected_out)

                # Untrusted roster with path traversal must fail before rig_character.
                for bad_skel in ["../escape", "C:\\evil", "/etc/passwd", "sub/hero"]:
                    bad_placement = root / "bad_roster.json"
                    bad_placement.write_text(
                        json.dumps(
                            {
                                "format": "sprite-motion.placements",
                                "characters": [{"skeleton": bad_skel, "weapons": []}],
                            }
                        ),
                        encoding="utf-8",
                    )
                    exported.clear()
                    with self.subTest(bad_skel=bad_skel):
                        with mock.patch.object(
                            apply_placement, "rig_character", side_effect=_fake_rig
                        ):
                            with self.assertRaises(ValueError):
                                apply_placement.main(
                                    [
                                        "--placement",
                                        str(bad_placement),
                                        "--manifest",
                                        str(manifest_path),
                                        "--outdir",
                                        str(outdir),
                                    ]
                                )
                        self.assertEqual(exported, [])

                # Symlink at roster export target must fail before rig_character.
                exported.clear()
                with mock.patch(
                    "os.path.islink",
                    side_effect=lambda p: str(p).endswith("hero_01_placed.glb"),
                ):
                    with mock.patch.object(
                        apply_placement, "rig_character", side_effect=_fake_rig
                    ):
                        with self.assertRaises(ValueError):
                            apply_placement.main(
                                [
                                    "--placement",
                                    str(valid_placement),
                                    "--manifest",
                                    str(manifest_path),
                                    "--outdir",
                                    str(outdir),
                                ]
                            )
                self.assertEqual(exported, [])


if __name__ == "__main__":
    unittest.main()
