"""Deterministic offline corpus + PRNG fuzz runner for fuzz/fuzz_*.py."""

from __future__ import annotations

import importlib
import math
import random
import struct
import sys
import types
import unittest
from contextlib import contextmanager
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))


class _ShimFuzzedDataProvider:
    """Minimal deterministic FuzzedDataProvider compatible with Atheris API."""

    def __init__(self, data: bytes) -> None:
        self._data = data
        self._pos = 0

    def _take(self, n: int) -> bytes:
        if self._pos >= len(self._data):
            return b"\x00" * n
        chunk = self._data[self._pos : self._pos + n]
        self._pos += len(chunk)
        if len(chunk) < n:
            chunk = chunk + b"\x00" * (n - len(chunk))
        return chunk

    def ConsumeBool(self) -> bool:
        return bool(self._take(1)[0] & 1)

    def ConsumeIntInRange(self, low: int, high: int) -> int:
        if low >= high:
            return low
        raw = int.from_bytes(self._take(4), "little", signed=False)
        return low + (raw % (high - low + 1))

    def ConsumeFloatInRange(self, low: float, high: float) -> float:
        raw = int.from_bytes(self._take(4), "little", signed=False)
        frac = raw / 0xFFFFFFFF
        val = low + frac * (high - low)
        return val if math.isfinite(val) else low

    def ConsumeUnicodeNoSurrogates(self, max_len: int) -> str:
        if max_len <= 0:
            return ""
        n = self.ConsumeIntInRange(0, max_len)
        raw = self._take(n)
        return raw.decode("utf-8", errors="replace")


@contextmanager
def _ensure_atheris_module():
    try:
        import atheris  # noqa: F401

        yield
        return
    except ImportError:
        pass

    shim = types.ModuleType("atheris")
    shim.FuzzedDataProvider = _ShimFuzzedDataProvider

    @contextmanager
    def _instrument_imports():
        yield

    shim.instrument_imports = _instrument_imports
    shim.Setup = lambda *_args, **_kwargs: None
    shim.Fuzz = lambda *_args, **_kwargs: None

    prev = sys.modules.get("atheris")
    sys.modules["atheris"] = shim
    try:
        yield
    finally:
        if prev is None:
            sys.modules.pop("atheris", None)
        else:
            sys.modules["atheris"] = prev


def _corpus_inputs() -> list[bytes]:
    seeds = [
        b"",
        b"\x00" * 64,
        b"\xff" * 64,
        b'{"pass": "false", "issues": "bad"}',
        b'{"pass": false, "issues": ["a", null]}',
        b"../escape/../../etc/passwd\x00",
        b"halberd=/tmp/h.glb,shield=/tmp/s.glb",
        b"http://127.0.0.1:11434",
        b"file:///etc/passwd",
        struct.pack("<4f", 0.0, 0.0, 0.0, 1.0),
    ]
    rng = random.Random(20261208)
    for _ in range(150):
        length = rng.randint(1, 256)
        seeds.append(bytes(rng.getrandbits(8) for _ in range(length)))
    return seeds


class TestFuzzCorpus(unittest.TestCase):
    def test_all_atheris_targets_run_cleanly_over_corpus(self) -> None:
        corpus = _corpus_inputs()
        with _ensure_atheris_module():
            for mod_name in ("fuzz.fuzz_jury", "fuzz.fuzz_placement", "fuzz.fuzz_posesolve"):
                if mod_name in sys.modules:
                    mod = importlib.reload(sys.modules[mod_name])
                else:
                    mod = importlib.import_module(mod_name)
                for sample in corpus:
                    mod.TestOneInput(sample)


if __name__ == "__main__":
    unittest.main()
