"""Transformers export: a training DCP -> ``zonos3.export_hf`` -> a sharded Transformers checkpoint that reads back
exactly and converts self-contained (CPU)."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import pytest
import torch
from test_convert import write_dcp
from test_hf_lm import FP32, TINY

from zonos3 import convert
from zonos3 import safetensors as st
from zonos3.config import ModelConfig
from zonos3.export_hf import INDEX, export, shard_plan
from zonos3.hf_lm import hf_shapes, training_shapes
from zonos3.hf_processor import training_tokenizer

TOKENIZER = Path(os.environ.get("ZONOS3_TOKENIZER") or (
    "/data/groups/audio/sofian/zonos3-artifacts/z3final-235400/tokenizer.json"))


def test_shard_plan_keeps_order_and_isolates_big_tensors():
    assert shard_plan({"a": 4, "b": 4, "c": 10, "d": 1}, 8) == [["a", "b"], ["c"], ["d"]]


def test_dcp_export_reads_back_exactly(tmp_path):
    if not TOKENIZER.exists():
        pytest.skip(f"no training tokenizer at {TOKENIZER}")
    cfg = ModelConfig.from_params(TINY)
    g = torch.Generator().manual_seed(0)
    sd = {n: torch.randn(s, generator=g) for n, s in training_shapes(cfg).items()}
    params = {"name": "tiny-run", "model": TINY,
              "data": {"text_tokenizer_path": str(TOKENIZER),
                       "text_tokenizer_sha256": hashlib.sha256(TOKENIZER.read_bytes()).hexdigest(),
                       "refcomp_dequantizer_path": "", "codec": "tiny_codec"}}
    out = export(write_dcp(tmp_path, sd, params), tmp_path / "hf", shard_bytes=1 << 20)
    weight_map = json.loads((out / INDEX).read_text())["weight_map"]
    shapes = hf_shapes(cfg)
    assert set(weight_map) == set(shapes)
    files = sorted(set(weight_map.values()))
    assert len(files) > 1 and all(f.endswith(f"-of-{len(files):05d}.safetensors") for f in files)
    for f in files:
        with st.open(out / f) as r:
            assert list(r.keys()) == [n for n in shapes if weight_map[n] == f]
    source, par = convert.open_source(out, None)  # self-contained: model dict from config.json
    assert ModelConfig.from_params(par.model) == cfg and par.codec is None and par.step is None
    for name, t in sd.items():
        want = t if name.endswith(FP32) else t.bfloat16().float()
        assert torch.equal(source[name], want), name
    assert training_tokenizer(out) == TOKENIZER.read_bytes()
    conf = json.loads((out / "config.json").read_text())
    assert json.loads((out / "generation_config.json").read_text())["eos_token_id"] == [conf["eos_token_id"], 3]
