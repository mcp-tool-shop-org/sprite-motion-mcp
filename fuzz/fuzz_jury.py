"""Atheris fuzz target for sprite-motion-mcp jury response parsing and consensus logic."""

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
        build_jury_prompt,
        parse_juror_response,
        tally_jury_verdict,
        validate_ollama_url,
    )


def TestOneInput(data: bytes) -> None:
    fdp = atheris.FuzzedDataProvider(data)
    raw_txt = fdp.ConsumeUnicodeNoSurrogates(256)
    model = fdp.ConsumeUnicodeNoSurrogates(32) or "m1:cloud"
    parsed = parse_juror_response(raw_txt, model)
    assert isinstance(parsed, dict)
    assert isinstance(parsed.get("issues"), list)
    assert parsed.get("pass") in (True, False, None)

    n_jurors = fdp.ConsumeIntInRange(1, 5)
    jurors = []
    for i in range(n_jurors):
        choice = fdp.ConsumeIntInRange(0, 2)
        p_val = True if choice == 1 else (False if choice == 2 else None)
        jurors.append({"model": f"m{i}", "pass": p_val, "issues": []})
    verdict = tally_jury_verdict(jurors, n_jurors, "m0")
    assert verdict["verdict"] in ("PASS", "FAIL", "INCONCLUSIVE")
    assert 0 <= verdict["passes"] <= n_jurors

    context = fdp.ConsumeUnicodeNoSurrogates(48)
    checklist = fdp.ConsumeUnicodeNoSurrogates(48)
    intended = fdp.ConsumeUnicodeNoSurrogates(32)
    prompt = build_jury_prompt(context, checklist, fdp.ConsumeBool(), intended)
    assert isinstance(prompt, str) and len(prompt) > 0

    url_candidate = fdp.ConsumeUnicodeNoSurrogates(64)
    try:
        cleaned = validate_ollama_url(url_candidate)
        assert cleaned.startswith(("http://", "https://"))
    except ValueError:
        pass


if __name__ == "__main__":
    atheris.Setup(sys.argv, TestOneInput)
    atheris.Fuzz()
