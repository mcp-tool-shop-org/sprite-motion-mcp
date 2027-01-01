"""One background Blender process per character. Each stage resets its own scene."""

import argparse
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


def build(argv, pose, render):
    parser = argparse.ArgumentParser()
    parser.add_argument("--char", required=True)
    parser.add_argument("--placement", required=True)
    parser.add_argument("--posed", required=True, type=Path)
    parser.add_argument("--views-dir", required=True, type=Path)
    parser.add_argument("--tag", required=True)
    args = parser.parse_args(argv)
    tag = args.tag
    if not tag or any(c in tag for c in "/\\:") or tag in (".", ".."):
        parser.error("invalid character name")
    # A previous attempt must never supply a missing file for this jury.
    with TemporaryDirectory(dir=args.posed.parent, prefix=".batch-") as scratch:
        work = Path(scratch)
        mesh = work / "posed.glb"
        pose(["--char", args.char, "--placement", args.placement, "--out", str(mesh)])
        if not mesh.is_file():
            raise RuntimeError("missing posed mesh")
        render(["--glb", str(mesh), "--out", scratch, "--views", "8", "--size", "768", "--tag", tag])
        views = [work / f"{tag}_{i}.png" for i in range(8)] + [work / f"_{tag}_strip.png"]
        if not all(view.is_file() for view in views):
            raise RuntimeError("incomplete turntable")
        args.views_dir.mkdir(exist_ok=True)
        os.replace(mesh, args.posed)
        for view in views:
            os.replace(view, args.views_dir / view.name)
    print("BATCH CHARACTER READY", flush=True)


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import apply_placement
    import turntable

    build(sys.argv[sys.argv.index("--") + 1:], apply_placement.main, turntable.main)
