"""Fork-side parity of ``zonos3.hf_lm``: the Transformers model built from ``hf_config`` (meta device) has exactly the
names and shapes ``hf_shapes`` declares; optionally the training shapes match a DCP and the export matches a Hub repo.

    PYTHONPATH=. <fork venv>/bin/python tools/check_hf_lm.py --artifact <artifact dir> [--dcp <step dir>] [--hub <repo>]
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))
from zonos3.config import ModelConfig  # noqa: E402
from zonos3.hf_lm import hf_config, hf_dtype, hf_shapes, training_shapes  # noqa: E402


def diff(label: str, want: dict, got: dict) -> int:
    bad = [f"  only in {label[0]}: {k} {want[k]}" for k in want if k not in got]
    bad += [f"  only in {label[1]}: {k} {got[k]}" for k in got if k not in want]
    bad += [f"  differs: {k} {want[k]} != {got[k]}" for k in want if k in got and want[k] != got[k]]
    print(f"{label[0]} vs {label[1]}: {len(want)} / {len(got)} entries, {len(bad)} mismatches")
    print("\n".join(bad[:50]))
    return len(bad)


def fork_shapes(model: dict) -> dict:
    from transformers import Zonos3SmallConfig, Zonos3SmallForConditionalGeneration
    with torch.device("meta"):
        m = Zonos3SmallForConditionalGeneration(Zonos3SmallConfig(**hf_config(model)))
    return {k: (tuple(v.shape), v.dtype) for k, v in m.state_dict().items()}


def check_fork(name: str, model: dict) -> int:
    ours = {k: (s, torch.bfloat16) for k, s in hf_shapes(ModelConfig.from_params(model)).items()}
    fork = {k: (s, torch.bfloat16) for k, (s, _) in fork_shapes(model).items()}  # fork params default to fp32
    return diff((f"hf_shapes[{name}]", f"fork[{name}]"), ours, fork)


def hub(repo: str, model: dict) -> int:
    from huggingface_hub import get_safetensors_metadata, hf_hub_download
    conf = json.loads(Path(hf_hub_download(repo, "config.json")).read_text())
    ours = hf_config(model)
    n = diff(("hf_config[235400]", f"{repo}/config.json"), ours, conf)
    meta = get_safetensors_metadata(repo)
    hub_shapes = {k: (tuple(i.shape), i.dtype) for f in meta.files_metadata.values() for k, i in f.tensors.items()}
    names = {torch.bfloat16: "BF16", torch.float32: "F32"}
    mine = {k: (s, names[hf_dtype(k)]) for k, s in hf_shapes(ModelConfig.from_params(model)).items()}
    return n + diff(("hf_shapes[235400]", f"{repo} shards"), mine, hub_shapes)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--artifact", required=True)
    ap.add_argument("--dcp")
    ap.add_argument("--hub")
    args = ap.parse_args()
    model = json.loads((Path(args.artifact) / "config.json").read_text())["model"]
    from test_hf_lm import TINY
    bad = check_fork("tiny", TINY) + check_fork("235400", model)
    if args.dcp:
        from zonos3.convert import DcpSource
        dcp = {k: tuple(v.size) for k, v in DcpSource(args.dcp)._meta.items() if not k.endswith("ent_denom")}
        bad += diff(("training_shapes[235400]", "dcp"), training_shapes(ModelConfig.from_params(model)), dcp)
    if args.hub:
        bad += hub(args.hub, model)
    print("OK" if not bad else f"{bad} mismatches")


if __name__ == "__main__":
    main()
