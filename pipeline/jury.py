"""Cross-family CLOUD-VISION QA jury — the EXTERNAL_VERIFIER gate for sprite-motion-mcp.
Parameterized (no hardcoded characters). Refute-by-default, majority consensus to PASS, a designated
CANARY whose solo flag is a soft warning (not a hard fail). Optional bug-free REFERENCE image anchors
the check (GlitchBench arXiv:2312.05291: reference-anchored VLM QA stops false positives on dark/ornate
assets) — when given, the jury compares the test to the clean reference and flags only NEW defects.

Run: python jury.py --image <test>.png [--reference <clean>.png] --context "..." --intended "..."
       --checklist "..." [--models a:cloud,b:cloud,c:cloud] [--canary c:cloud] [--ollama http://127.0.0.1:11434]
Emits one JSON object: {"verdict":"PASS|FAIL|INCONCLUSIVE","passes":N,"of":M,"jurors":[...]}
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures as cf
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

_PIPELINE_DIR = os.path.dirname(os.path.abspath(__file__))
if _PIPELINE_DIR not in sys.path:
    sys.path.insert(0, _PIPELINE_DIR)

from pure_helpers import (
    build_jury_prompt,
    parse_juror_response,
    tally_jury_verdict,
    validate_ollama_url,
)


def b64(p: str | Path) -> str:
    return base64.b64encode(Path(p).read_bytes()).decode()


def prompt(
    context: str,
    checklist: str,
    has_ref: bool,
    intended: str = "",
) -> str:
    return build_jury_prompt(context, checklist, has_ref, intended)


def call_juror(
    model: str,
    *,
    image: str,
    reference: str,
    context: str,
    checklist: str,
    intended: str,
    ollama_chat_url: str,
) -> dict:
    if not Path(image).exists():
        return {"model": model, "pass": None, "issues": [], "error": "image missing"}
    has_ref = bool(reference and Path(reference).exists())
    imgs = ([b64(reference)] if has_ref else []) + [b64(image)]
    payload = {
        "model": model,
        "stream": False,
        "think": False,
        "messages": [
            {
                "role": "user",
                "content": build_jury_prompt(context, checklist, has_ref, intended),
                "images": imgs,
            }
        ],
    }
    try:
        req = urllib.request.Request(
            ollama_chat_url,
            json.dumps(payload).encode(),
            {"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=300) as resp:
            txt = json.loads(resp.read()).get("message", {}).get("content", "")
        return parse_juror_response(txt, model)
    except (urllib.error.URLError, json.JSONDecodeError, OSError, TimeoutError, ValueError) as e:
        return {"model": model, "pass": None, "issues": [], "error": str(e)[:200]}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--reference", default="")
    ap.add_argument("--context", required=True)
    ap.add_argument("--intended", default="")
    ap.add_argument("--checklist", required=True)
    ap.add_argument("--models", default="minimax-m3:cloud,kimi-k2.6:cloud,gemini-3-flash-preview:cloud")
    ap.add_argument("--canary", default="gemini-3-flash-preview:cloud")
    ap.add_argument("--ollama", default="http://127.0.0.1:11434")
    args = ap.parse_args(argv)
    jury = [m.strip() for m in args.models.split(",") if m.strip()]
    if not jury:
        print(json.dumps({"verdict": "INCONCLUSIVE", "passes": 0, "of": 0, "canary": args.canary, "jurors": []}))
        return 1
    ollama_chat_url = validate_ollama_url(args.ollama) + "/api/chat"
    with cf.ThreadPoolExecutor(max_workers=len(jury)) as ex:
        jurors = list(
            ex.map(
                lambda m: call_juror(
                    m,
                    image=args.image,
                    reference=args.reference,
                    context=args.context,
                    checklist=args.checklist,
                    intended=args.intended,
                    ollama_chat_url=ollama_chat_url,
                ),
                jury,
            )
        )
    summary = tally_jury_verdict(jurors, len(jury), args.canary)
    print(json.dumps(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
