"""A small LM artifact with the real layer widths (8 layers, few experts) built from random training-layout weights."""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

import torch

from zonos3 import safetensors
from zonos3.config import ModelConfig
from zonos3.convert import lm_tensors

SMALL = ModelConfig(n_layers=8, moe_n_experts=16)


def training_state_dict(cfg: ModelConfig = SMALL, seed: int = 0) -> dict[str, torch.Tensor]:
    """Random fp32 weights with the training model's names, scaled so activations and logits stay O(1..10)."""
    g = torch.Generator().manual_seed(seed)
    D, hd = cfg.dim, cfg.head_dim

    def mat(n, k, gain=1.0):
        return torch.randn(n, k, generator=g) * (gain / k ** 0.5)

    def gain(n, spread=0.1):
        return 1 + spread * torch.randn(n, generator=g)

    V = cfg.audio_vocab
    sd = {
        "multi_embedder.embedders.0.weight": torch.randn(V, D, generator=g),
        "multi_embedder.embedders.1.weight": torch.randn(V, D, generator=g),
        "multi_embedder.embedders.2.weight": torch.randn(cfg.text_vocab + 1, D, generator=g),
        "block_attnres_queries": torch.randn(cfg.n_queries, D, generator=g) * 0.05,
        "out_norm.weight": gain(D),
        "multi_output.weight": mat(cfg.n_codebooks * V, D, 4.0),
        "multi_output_text.weight": mat(cfg.text_vocab, D, 4.0),
    }
    for l in range(cfg.n_layers):
        p = f"layers.{l}."
        sd[p + "attention_norm.weight"], sd[p + "ffn_norm.weight"] = gain(D), gain(D)
        a = p + "attention."
        if cfg.is_gdn(l):
            qk, vd, hv = cfg.gdn_inner_dim, cfg.gdn_value_dim, cfg.gdn_v_heads
            sd.update({
                a + "in_proj.weight": mat(2 * qk + 2 * vd, D, 2.0), a + "ab_proj.weight": mat(2 * hv, D, 2.0),
                a + "conv.weight": torch.randn(2 * qk + vd, 1, 4, generator=g) * 0.5,
                a + "out_weight": gain(cfg.gdn_head_dim), a + "A_log": torch.randn(hv, generator=g) * 0.5,
                a + "dt_bias": torch.randn(hv, generator=g) * 0.5, a + "wo.weight": mat(D, vd),
            })
        else:
            sd.update({
                a + "wq.weight": mat(cfg.n_heads * hd, D), a + "wkv.weight": mat(2 * cfg.n_kv_heads * hd, D).view(
                    2, cfg.n_kv_heads * hd, D),
                a + "wo.weight": mat(D, cfg.n_heads * hd), a + "gater.weight": mat(cfg.n_heads, D, 2.0),
                a + "temp": 1 + 0.2 * torch.randn(1, cfg.n_heads, 1, generator=g),
            })
        f = p + "feed_forward."
        if cfg.is_moe(l):
            E, R, H = cfg.moe_n_experts, cfg.routed_dim, cfg.expert_hidden
            sd.update({
                f + "router.router_linear.weight": mat(E, D, 1.5), f + "router.rmsnorm_eda.weight": gain(D),
                f + "router.balancing_biases": torch.randn(E, generator=g) * 0.3,
                f + "experts.w13": torch.randn(E, 2 * H, R, generator=g) / R ** 0.5,
                f + "experts.w2": torch.randn(E, R, H, generator=g) / H ** 0.5,
                f + "latent_down.weight": mat(R, D), f + "latent_up.weight": mat(D, R),
            })
        else:
            sd.update({f + "w_in.weight": mat(2 * cfg.ffn_hidden, D).view(2, cfg.ffn_hidden, D),
                       f + "w_out.weight": mat(D, cfg.ffn_hidden)})
    return sd


def write_artifact(out: Path, cfg: ModelConfig = SMALL, seed: int = 0, experts=("q8", "bf16"),
                   quant_device: str | torch.device = "cpu") -> Path:
    """lm_dense / lm_experts_* + config.json in ``out`` (no refcomp, codec or tokenizer files)."""
    out.mkdir(parents=True, exist_ok=True)
    by_file: dict[str, list] = defaultdict(list)
    for file, name, tensor in lm_tensors(training_state_dict(cfg, seed), cfg, experts, quant_device=quant_device):
        by_file[file].append((name, tensor))
    for file, items in by_file.items():
        safetensors.write(out / file, items)
    (out / "config.json").write_text(json.dumps({"format": 1, "model": cfg.to_dict(), "experts": list(experts)}))
    return out
