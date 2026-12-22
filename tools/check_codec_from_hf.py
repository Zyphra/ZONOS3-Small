"""Check ``zonos3.codec.from_hf`` against a native artifact and the training dequantizer blob (CPU).

    python tools/check_codec_from_hf.py --zac <ZAC-1-hf full_mr snapshot> --artifact <artifact dir> \
        --params <training params.json> --out <scratch dir>

Writes the three codec files into --out, then reports per file: name/dtype/shape/order and metadata equality with the
artifact, exact-equal tensor count and the max abs diff (worst tensors listed); the returned config pieces against the
artifact's config.json; the dequantizer against the training blob and the artifact's ``refcomp.safetensors`` ``deq.*``.
Exits non-zero on any structural mismatch.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch

from zonos3 import safetensors
from zonos3.codec.from_hf import codec_files, dequantizer_state
from zonos3.convert import read_params

FILES = ("codec_decoder.safetensors", "codec_encoder.safetensors", "teacher.safetensors")


def compare_state(label: str, ours: dict[str, torch.Tensor], ref: dict[str, torch.Tensor]) -> bool:
    ok = list(ours) == list(ref) and all(ours[n].dtype == ref[n].dtype and ours[n].shape == ref[n].shape for n in ref)
    diffs = {n: (ours[n].double() - ref[n].double()).abs().max().item() for n in ref if n in ours and ours[n].numel()}
    exact = sum(torch.equal(ours[n], ref[n]) for n in ref if n in ours)
    worst = sorted(diffs.items(), key=lambda kv: -kv[1])[:4]
    print(f"{label}: {len(ref)} tensors, names/order/dtypes/shapes {'OK' if ok else 'MISMATCH'}, {exact} exact, "
          f"max abs diff {max(diffs.values()):.3e}")
    for name, diff in worst:
        print(f"    {diff:.3e}  {name}  {ref[name].dtype}")
    if not ok:
        print("    missing", sorted(set(ref) - set(ours))[:5], "unexpected", sorted(set(ours) - set(ref))[:5])
    return ok


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zac", required=True)
    ap.add_argument("--artifact", required=True)
    ap.add_argument("--params", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    artifact, out = Path(args.artifact), Path(args.out)
    t = time.time()
    pieces = codec_files(args.zac, out)
    print(f"codec_files: {time.time() - t:.0f} s")
    ok = True
    for name in FILES:
        with safetensors.open(out / name) as a, safetensors.open(artifact / name) as b:
            same_meta = a.metadata == b.metadata
            print(f"{name}: metadata {'OK' if same_meta else f'MISMATCH {a.metadata} != {b.metadata}'}")
            ok &= same_meta
            ok &= compare_state(name, dict(a.iter()), dict(b.iter()))
    config = json.loads((artifact / "config.json").read_text())
    for key in ("codec", "dequantizer", "teacher"):
        diff = {k: (pieces[key].get(k), config[key].get(k)) for k in pieces[key].keys() | config[key].keys()
                if pieces[key].get(k) != config[key].get(k)}
        print(f"config[{key!r}]: {'OK' if not diff else f'differs {diff}'}")
        ok &= key == "teacher" or not diff
    shape, state = dequantizer_state(args.zac)
    blob = torch.load(read_params(args.params).dequantizer_path, map_location="cpu", weights_only=True)
    print(f"dequantizer shape vs blob: {'OK' if shape == blob['shape'] else 'MISMATCH'}; "
          f"vs artifact config: {'OK' if shape == config['dequantizer'] else 'MISMATCH'}")
    ok &= shape == blob["shape"] == config["dequantizer"]
    ok &= compare_state("dequantizer vs training blob", state, blob["state"])
    with safetensors.open(artifact / "refcomp.safetensors") as f:
        deq = {n.removeprefix("deq."): f.read(n) for n in f.keys() if n.startswith("deq.")}
    ok &= compare_state("dequantizer vs artifact refcomp deq.*", state, deq)
    print("PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
