import tempfile
import unittest
from pathlib import Path

from pipeline.batch_character import build


class BatchTests(unittest.TestCase):
    def test_only_complete_outputs_replace_an_earlier_character(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            views = root / "hero_views"
            posed = root / "hero_guard.glb"
            argv = ["--char", "hero.glb", "--placement", "pose.json", "--tag", "hero",
                    "--posed", str(posed), "--views-dir", str(views)]

            def pose(args):
                Path(args[args.index("--out") + 1]).write_bytes(b"posed")

            def render(args):
                self.assertEqual(Path(args[args.index("--glb") + 1]).read_bytes(), b"posed")
                folder = Path(args[args.index("--out") + 1])
                for i in range(8):
                    (folder / f"hero_{i}.png").write_bytes(b"new")
                (folder / "_hero_strip.png").touch()

            build(argv, pose, render)
            self.assertEqual(posed.read_bytes(), b"posed")
            self.assertEqual((views / "hero_0.png").read_bytes(), b"new")
            self.assertEqual(len(list(views.iterdir())), 9)
            with self.assertRaisesRegex(RuntimeError, "incomplete"):
                build(argv, pose, lambda args: None)
            with self.assertRaisesRegex(RuntimeError, "missing posed"):
                build(argv, lambda args: None, render)
            self.assertEqual((views / "hero_0.png").read_bytes(), b"new")
            self.assertEqual(list(root.glob(".batch-*")), [])
