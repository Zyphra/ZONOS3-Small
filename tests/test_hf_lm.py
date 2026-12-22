"""Training LM -> Transformers zonos3_small export: config and tensor round trips through ``HfSource`` (CPU)."""

from __future__ import annotations

import json
from dataclasses import fields

import torch
from torch.nn import functional as F

from zonos3 import safetensors as st
from zonos3.config import ModelConfig
from zonos3.convert import HfSource, lm_tensors
from zonos3.hf_lm import hf_config, hf_dtype, hf_shapes, hf_tensors, training_model, training_shapes

# 8 layers: GDN 0-2, 4-6; global attention 3, 7; dense FFN 0-1, MoE 2-7; 2 AttnRes blocks
TINY = {
    "n_layers": 8, "dim": 64, "head_dim": 16, "n_heads": 4, "n_kv_heads": 2, "ffn_dim_multiplier": 2.0,
    "multiple_of": 64, "moe_ffn_dim_multiplier": 1.0, "moe_multiple_of": 64, "norm_eps": 1e-5,
    "rope_theta": 10000.0, "max_seqlen": 256, "n_codebooks": 3, "codebook_size": 30,
    "codebook_sizes": [30, 30, 30], "eoa_id": 30, "audio_pad_id": 31, "context_codebooks": 2, "text_vocab": 41088,
    "block_attnres_block_size": 8, "moe_router_topk": 2, "moe_n_experts": 8, "moe_alpha": 0.25,
    "moe_start_from_layer": 2, "loss_softcap": 15.0, "gdn_inner_dim": 32, "gdn_head_dim": 16, "gdn_v_heads": 4,
    "refcomp_x": 2, "refcomp_x_tts": 2, "refcomp_latent_dim": 16, "refcomp_encoder": "transformer",
    "refcomp_enc_dim": 16, "refcomp_enc_layers": 2, "refcomp_enc_head_dim": 16, "refcomp_enc_ffn": 0,
    "attention_pattern": "gdn3_global1", "residual_type": "block_attnres", "gdn_split_ab": True,
    "embedding_norm": True, "speaker_enabled": False,
}

# Training names kept in fp32 (by the artifact, and by the export as F32): they round-trip exactly
FP32 = ("norm.weight", "rmsnorm_eda.weight", "temp", "conv.weight", "out_weight", "A_log", "dt_bias",
        "block_attnres_queries", "balancing_biases", "refcomp_projection.bias")


def test_config_round_trip():
    cfg = ModelConfig.from_params(TINY)
    back = training_model(json.loads(json.dumps(hf_config(TINY))))
    assert ModelConfig.from_params(back) == cfg
    assert {f.name: back[f.name] for f in fields(ModelConfig)} == cfg.to_dict()
    assert back["codebook_sizes"] == TINY["codebook_sizes"]
    conf = hf_config(TINY)
    assert conf["mlp_layer_types"] == ["dense"] * 2 + ["sparse"] * 6
    assert conf["layer_types"][3] == conf["layer_types"][7] == "full_attention"
    assert conf["layer_types"].count("linear_attention") == 6


def test_tensor_round_trip_through_hf_source(tmp_path):
    cfg = ModelConfig.from_params(TINY)
    g = torch.Generator().manual_seed(0)
    sd = {n: torch.randn(s, generator=g) for n, s in training_shapes(cfg).items()}
    out = list(hf_tensors(sd, cfg))
    assert {n: tuple(t.shape) for n, t in out} == hf_shapes(cfg)
    assert list(hf_shapes(cfg)) == [n for n, _ in out]
    assert all(t.dtype == hf_dtype(n) for n, t in out)
    st.write(tmp_path / "model.safetensors", [(n, t.contiguous()) for n, t in out])
    (tmp_path / "config.json").write_text(json.dumps(hf_config(TINY)))
    src = HfSource(tmp_path, cfg)
    assert set(src) == set(sd)
    for name, t in sd.items():
        got = src[name]
        assert got.shape == t.shape, name
        want = t if name.endswith(FP32) else t.bfloat16().float()
        assert torch.equal(got, want), name


def test_experts_follow_the_transformers_gate_up_convention():
    """Transformers runs an expert as ``down(up * silu(gate))`` with ``gate, up = (x @ gate_up_proj.T).chunk(2)``; the
    engine reads the artifact's ``w13`` as ``(up_i, gate_i)`` row pairs. Same weights must give the same output."""
    cfg = ModelConfig.from_params(TINY)
    g = torch.Generator().manual_seed(0)
    sd = {n: torch.randn(s, generator=g) for n, s in training_shapes(cfg).items()}
    hf = {n: t.float() for n, t in hf_tensors(sd, cfg)}
    art = {n: t.float() for _, n, t in lm_tensors(sd, cfg, ("bf16",))}
    x = torch.randn(5, cfg.routed_dim, generator=g)
    for l in (l for l in range(cfg.n_layers) if cfg.is_moe(l)):
        gate, up = (x @ hf[f"model.layers.{l}.mlp.experts.gate_up_proj"][1].T).chunk(2, dim=-1)
        want = (up * F.silu(gate)) @ hf[f"model.layers.{l}.mlp.experts.down_proj"][1].T
        h = x @ art[f"l{l}.w13"][1].T
        torch.testing.assert_close((h[:, 0::2] * F.silu(h[:, 1::2])) @ art[f"l{l}.w2"][1].T, want)
