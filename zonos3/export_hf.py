"""Training checkpoint -> Transformers ``zonos3_small`` checkpoint directory: the format of the Hub repo's root,
loaded by ``Zonos3SmallForConditionalGeneration`` and ``AutoProcessor`` (Transformers with ZONOS3-Small support).

    python -m zonos3.export_hf --checkpoint <DCP step dir> --out <dir> [--params params.json] [--shard-gb 2]

Weights are bf16 (the router balancing biases F32), in ``save_pretrained``-style shards (``model-0000k-of-0000n``
and ``model.safetensors.index.json``). ``config.json`` comes from :func:`zonos3.hf_lm.hf_config`, the processor and
tokenizer files from :func:`zonos3.hf_processor.processor_files`. The codec is not part of it: the processor names
``Zyphra/ZAC-1-hf``. ``python -m zonos3.convert --checkpoint <out>`` turns the directory back into a zonos3 artifact.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from collections.abc import Iterator, Mapping
from itertools import islice
from pathlib import Path

import torch

from zonos3 import safetensors as st
from zonos3.config import ModelConfig
from zonos3.convert import DcpSource, open_source, sha256_file
from zonos3.hf_lm import hf_config, hf_dtype, hf_shapes, hf_tensors
from zonos3.hf_processor import CODEC, SPECIALS, processor_files

log = logging.getLogger("zonos3.export_hf")

TRANSFORMERS_VERSION = "5.24.0.dev0"  # the Transformers build with ZONOS3-Small, recorded as save_pretrained would
INDEX = "model.safetensors.index.json"


def _json(d: dict) -> bytes:
    return (json.dumps(d, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode()


class _Preloaded(Mapping):
    """A :class:`DcpSource` with its non-expert tensors loaded once: :func:`hf_tensors` alternates them with the
    expert layers, which ``DcpSource`` alone would reload every time."""

    def __init__(self, source: DcpSource):
        self.source = source
        self.dense = source.load([n for n in source if not DcpSource._EXPERT.match(n)])

    def __getitem__(self, name: str) -> torch.Tensor:
        return self.dense[name] if name in self.dense else self.source[name]

    def __iter__(self) -> Iterator[str]:
        return iter(self.source)

    def __len__(self) -> int:
        return len(self.source)


def shard_plan(sizes: Mapping[str, int], max_bytes: int) -> list[list[str]]:
    """Consecutive names (in ``sizes`` order) grouped into shards of at most ``max_bytes`` (a bigger tensor alone)."""
    shards: list[list[str]] = [[]]
    used = 0
    for name, n in sizes.items():
        if shards[-1] and used + n > max_bytes:
            shards.append([])
            used = 0
        shards[-1].append(name)
        used += n
    return shards


def generation_config(conf: dict) -> dict:
    """``generation_config.json``: stop on ⟨end⟩ or the tokenizer's EOS, as ``save_pretrained`` writes it."""
    return {"_from_model_config": True, "bos_token_id": conf["bos_token_id"],
            "eos_token_id": [conf["eos_token_id"], SPECIALS.index("<|zonos_eos|>")], "output_attentions": False,
            "output_hidden_states": False, "transformers_version": TRANSFORMERS_VERSION, "use_cache": True}


def export(checkpoint: str | os.PathLike, out: str | os.PathLike, params: str | None = None,
           shard_bytes: int = 2_000_000_000, codec: str = CODEC) -> Path:
    out_dir = Path(out)
    if out_dir.exists() and any(out_dir.iterdir()):
        raise SystemExit(f"{out_dir} is not empty")
    out_dir.mkdir(parents=True, exist_ok=True)
    source, par = open_source(checkpoint, params)
    if sha256_file(par.tokenizer_path) != par.tokenizer_sha256:
        raise SystemExit(f"{par.tokenizer_path}: sha256 does not match params")
    cfg = ModelConfig.from_params(par.model)
    conf = {**hf_config(par.model), "transformers_version": TRANSFORMERS_VERSION}
    shapes = hf_shapes(cfg)
    sizes = {n: torch.Size(s).numel() * hf_dtype(n).itemsize for n, s in shapes.items()}
    shards = shard_plan(sizes, shard_bytes)
    files = [f"model-{k + 1:05d}-of-{len(shards):05d}.safetensors" for k in range(len(shards))]
    t = time.time()
    if isinstance(source, DcpSource):
        source = _Preloaded(source)
        log.info("loaded the non-expert tensors in %.0f s", time.time() - t)
    tensors = hf_tensors(source, cfg)
    for k, (names, file) in enumerate(zip(shards, files)):
        declared = {n: st.Declared(hf_dtype(n), shapes[n]) for n in names}
        st.write(out_dir / file, islice(tensors, len(names)), {"format": "pt"}, declared=declared)
        log.info("wrote %s (%d/%d, %.0f s)", file, k + 1, len(files), time.time() - t)
    index = {"metadata": {"total_size": sum(sizes.values())},
             "weight_map": {n: f for names, f in zip(shards, files) for n in names}}
    if par.wave_encoder_path is not None:
        from zonos3.wave_encoder import WAVE_ENCODER, export_wave_encoder
        import shutil
        dest = out_dir / WAVE_ENCODER
        if str(par.wave_encoder_path).endswith(".safetensors"):
            shutil.copyfile(par.wave_encoder_path, dest)
        else:
            export_wave_encoder(par.wave_encoder_path, par.wave_encoder_config, dest, step=par.step)
        log.info("wrote %s (%.2f GB)", WAVE_ENCODER, dest.stat().st_size / 1e9)
    blobs = {INDEX: _json(index), "config.json": _json(conf), "generation_config.json": _json(generation_config(conf)),
             **processor_files(Path(par.tokenizer_path).read_bytes(), codec, refcomp_x_asr=cfg.refcomp_x_asr)}
    for name, data in blobs.items():
        (out_dir / name).write_bytes(data)
    log.info("export finished in %.0f s: %d shards, %.1f GB", time.time() - t, len(files),
             index["metadata"]["total_size"] / 1e9)
    return out_dir


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="python -m zonos3.export_hf", description=__doc__.split("\n\n")[0])
    ap.add_argument("--checkpoint", required=True, help="training DCP step directory")
    ap.add_argument("--params", help="params.json (default <checkpoint>/params.json)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--shard-gb", type=float, default=2.0, help="maximum shard size in GB")
    ap.add_argument("--codec", default=CODEC, help="the processor's audio tokenizer (repo id or path)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(message)s")
    export(args.checkpoint, args.out, args.params, int(args.shard_gb * 1e9), args.codec)


if __name__ == "__main__":
    main()
