"""Training LM <-> Transformers ``zonos3_small`` (``Zonos3SmallForConditionalGeneration``) config and tensors.

:func:`hf_config` / :func:`training_model` translate between a training model dict (``params.json["model"]``) and
the HF ``config.json``; :func:`hf_tensors` maps training-name tensors to HF names and layouts, the exact inverse of
:class:`zonos3.convert.HfSource`. No Transformers import: the fork-side check is ``tools/check_hf_lm.py``.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping

import torch

from zonos3.config import BOS, TOKENS, ModelConfig

ARCHITECTURE = "Zonos3SmallForConditionalGeneration"
# Fork defaults the training dict cannot give (the trained model has no such hyperparameter, or it is hard-coded):
CONV_KERNEL = 4  # GDN causal conv width; DCP conv.weight is [C, 1, 4] and the engine hard-codes 4
QK_NORM_EPS = 1e-6  # training qknorm eps (zonos3.reference / kernels.attention use 1e-6)
CONTEXT_AUDIO_ID = 41087  # last chat-v1 control slot before the text pad; no training key (fork default)


def hf_config(model: dict) -> dict:
    """HF ``config.json`` dict for ``Zonos3SmallConfig`` from a training model dict."""
    cfg = ModelConfig.from_params(model)
    n = cfg.n_layers
    sizes = list(model.get("codebook_sizes") or [cfg.codebook_size] * cfg.n_codebooks)
    return {
        "architectures": [ARCHITECTURE],
        "model_type": "zonos3_small",
        "dtype": "bfloat16",
        "vocab_size": cfg.text_vocab + 1,
        "hidden_size": cfg.dim,
        "intermediate_size": cfg.ffn_hidden,
        "num_hidden_layers": n,
        "num_attention_heads": cfg.n_heads,
        "num_key_value_heads": cfg.n_kv_heads,
        "head_dim": cfg.head_dim,
        "hidden_act": "silu",
        "max_position_embeddings": cfg.max_seqlen,
        "initializer_range": model.get("init_base_std", 0.02),
        "rms_norm_eps": cfg.norm_eps,
        "qk_norm_eps": QK_NORM_EPS,
        "rope_parameters": {"rope_type": "default", "rope_theta": cfg.rope_theta},
        "attention_bias": False,
        "attention_dropout": 0.0,
        "tie_word_embeddings": False,
        "use_cache": True,
        "layer_types": ["linear_attention" if cfg.is_gdn(l) else "full_attention" for l in range(n)],
        "mlp_layer_types": ["sparse" if cfg.is_moe(l) else "dense" for l in range(n)],
        "linear_conv_kernel_dim": CONV_KERNEL,
        "linear_key_head_dim": cfg.gdn_head_dim,
        "linear_value_head_dim": cfg.gdn_head_dim,
        "linear_num_key_heads": cfg.gdn_qk_heads,
        "linear_num_value_heads": cfg.gdn_v_heads,
        "num_experts": cfg.moe_n_experts,
        "num_experts_per_tok": cfg.moe_router_topk,
        "moe_intermediate_size": cfg.expert_hidden,
        "moe_latent_size": cfg.routed_dim,
        "num_codebooks": cfg.n_codebooks,
        "codebook_size": cfg.codebook_size,
        "codebook_sizes": sizes,
        "context_codebooks": cfg.context_codebooks,
        "audio_eos_token_id": cfg.eoa_id,
        "audio_pad_token_id": cfg.audio_pad_id,
        "text_pad_token_id": cfg.text_pad,
        "pad_token_id": None,
        "bos_token_id": BOS,
        "eos_token_id": TOKENS["end"],
        "audio_start_token_id": TOKENS["audio"],
        "context_audio_token_id": CONTEXT_AUDIO_ID,
        "final_logit_softcapping": cfg.loss_softcap,
        "block_attnres_block_size": cfg.block_attnres_block_size,
        "embedding_norm": bool(model.get("embedding_norm", True)),
        "semantic_codebook_loss_weight": model.get("semantic_codebook_loss_weight", 3.0),
        "text_loss_weight": model.get("text_loss_weight", 12.0),
        "speaker_enabled": bool(model.get("speaker_enabled", False)),
        "speaker_embedding_size": model.get("speaker_embedding_dim", 256),
        "refcomp_x": cfg.refcomp_x,
        "refcomp_latent_dim": cfg.refcomp_latent_dim,
        "refcomp_encoder": model.get("refcomp_encoder", "transformer"),
        "refcomp_enc_dim": cfg.refcomp_enc_dim,
        "refcomp_enc_layers": cfg.refcomp_enc_layers,
        "refcomp_enc_head_dim": cfg.refcomp_enc_head_dim,
        "refcomp_enc_ffn": cfg.refcomp_enc_ffn,
        # engine-only: reference frames per prompt row and optional wave encoder (Transformers keeps unknown keys)
        "refcomp_x_tts": cfg.refcomp_x_tts,
        **({"refcomp_x_asr": cfg.refcomp_x_asr} if cfg.refcomp_x_asr is not None else {}),
        **({"wave_encoder": cfg.wave_encoder} if cfg.wave_encoder is not None else {}),
    }


def _multiplier(width: int, dim: int) -> tuple[float, int]:
    """``(multiplier, multiple_of)`` that ModelConfig rounds back to ``width``."""
    return width / dim, 64 if width % 64 == 0 else 1


def training_model(conf: dict) -> dict:
    """Training model dict from an HF ``zonos3_small`` ``config.json`` dict (inverse of :func:`hf_config`)."""
    if conf.get("model_type") != "zonos3_small":
        raise ValueError(f"model_type {conf.get('model_type')!r} is not 'zonos3_small'")
    n, D = conf["num_hidden_layers"], conf["hidden_size"]
    if conf["layer_types"] != ["full_attention" if (l + 1) % 4 == 0 else "linear_attention" for l in range(n)]:
        raise ValueError("layer_types are not the gdn3_global1 pattern")
    mlp = conf["mlp_layer_types"]
    start = mlp.index("sparse") if "sparse" in mlp else n
    if mlp != ["dense"] * start + ["sparse"] * (n - start):
        raise ValueError("mlp_layer_types must be dense layers followed by sparse layers")
    if conf["linear_key_head_dim"] != conf["linear_value_head_dim"] or conf.get("linear_conv_kernel_dim") != 4:
        raise ValueError("unsupported DeltaNet head dims or conv kernel")
    ffn_mult, ffn_of = _multiplier(conf["intermediate_size"], D)
    moe_mult, moe_of = _multiplier(conf["moe_intermediate_size"], D)
    rope = conf.get("rope_parameters") or {"rope_type": "default", "rope_theta": 10000.0}
    if rope.get("rope_type", "default") != "default":
        raise ValueError(f"unsupported rope_type {rope.get('rope_type')!r}")
    model = {
        "n_layers": n, "dim": D, "head_dim": conf["head_dim"], "n_heads": conf["num_attention_heads"],
        "n_kv_heads": conf["num_key_value_heads"],
        "ffn_dim_multiplier": ffn_mult, "multiple_of": ffn_of,
        "moe_ffn_dim_multiplier": moe_mult, "moe_multiple_of": moe_of,
        "norm_eps": conf["rms_norm_eps"], "rope_theta": rope["rope_theta"],
        "init_base_std": conf.get("initializer_range", 0.02), "max_seqlen": conf["max_position_embeddings"],
        "n_codebooks": conf["num_codebooks"], "codebook_size": conf["codebook_size"],
        "codebook_sizes": list(conf.get("codebook_sizes") or [conf["codebook_size"]] * conf["num_codebooks"]),
        "eoa_id": conf["audio_eos_token_id"], "audio_pad_id": conf["audio_pad_token_id"],
        "semantic_codebook_loss_weight": conf.get("semantic_codebook_loss_weight", 3.0),
        "text_loss_weight": conf.get("text_loss_weight", 12.0),
        "refcomp_x": conf["refcomp_x"], "refcomp_x_tts": conf.get("refcomp_x_tts", 2),
        "refcomp_x_asr": conf.get("refcomp_x_asr"),
        "refcomp_latent_dim": conf["refcomp_latent_dim"], "refcomp_encoder": conf.get("refcomp_encoder", "transformer"),
        "refcomp_enc_dim": conf["refcomp_enc_dim"], "refcomp_enc_layers": conf["refcomp_enc_layers"],
        "refcomp_enc_head_dim": conf["refcomp_enc_head_dim"], "refcomp_enc_ffn": conf.get("refcomp_enc_ffn", 0),
        "wave_encoder": conf.get("wave_encoder"),
        "context_codebooks": conf["context_codebooks"], "text_vocab": conf["text_pad_token_id"],
        "speaker_enabled": conf.get("speaker_enabled", False),
        "speaker_embedding_dim": conf.get("speaker_embedding_size", 256),
        "attention_pattern": "gdn3_global1", "qknorm": True, "residual_type": "block_attnres",
        "block_attnres_block_size": conf["block_attnres_block_size"],
        "embedding_norm": conf.get("embedding_norm", True),
        "moe_router_topk": conf["num_experts_per_tok"], "moe_n_experts": conf["num_experts"],
        "moe_alpha": conf["moe_latent_size"] / D, "moe_start_from_layer": start,
        "loss_softcap": conf["final_logit_softcapping"],
        "gdn_inner_dim": conf["linear_num_key_heads"] * conf["linear_key_head_dim"],
        "gdn_head_dim": conf["linear_key_head_dim"], "gdn_v_heads": conf["linear_num_value_heads"],
        "gdn_split_ab": True,
    }
    cfg = ModelConfig.from_params(model)
    got = (cfg.ffn_hidden, cfg.expert_hidden, cfg.routed_dim)
    want = (conf["intermediate_size"], conf["moe_intermediate_size"], conf["moe_latent_size"])
    if got != want:
        raise ValueError(f"(intermediate, moe_intermediate, latent) sizes {want} round to {got}")
    return model


def hf_tensors(source: Mapping[str, torch.Tensor], cfg: ModelConfig) -> Iterator[tuple[str, torch.Tensor]]:
    """``(HF name, tensor in hf_dtype(name))`` for every ``Zonos3SmallForConditionalGeneration`` state-dict tensor, from
    training names (``DcpSource`` naming); the exact inverse of :class:`zonos3.convert.HfSource`. Works on meta
    tensors."""
    for name, t in _hf_layout(source, cfg):
        yield name, t.to(hf_dtype(name))


def _hf_layout(source: Mapping[str, torch.Tensor], cfg: ModelConfig) -> Iterator[tuple[str, torch.Tensor]]:
    """HF names and layouts, in the source dtype."""
    def t(name: str) -> torch.Tensor:
        return source[name]

    cc = cfg.context_codebooks
    yield "model.depth_queries", t("block_attnres_queries")
    yield "model.embeddings.embed_audio_tokens.weight", torch.cat(
        [t(f"multi_embedder.embedders.{i}.weight") for i in range(cc)])
    yield "model.embeddings.embed_tokens.weight", t(f"multi_embedder.embedders.{cc}.weight")
    H = cfg.expert_hidden
    for l in range(cfg.n_layers):
        p, q = f"model.layers.{l}.", f"layers.{l}."
        a, f = q + "attention.", q + "feed_forward."
        yield p + "input_layernorm.weight", t(q + "attention_norm.weight")
        yield p + "post_attention_layernorm.weight", t(q + "ffn_norm.weight")
        if cfg.is_gdn(l):
            g = p + "linear_attn."
            w, ab = t(a + "in_proj.weight"), t(a + "ab_proj.weight")
            yield g + "in_proj_qkv.weight", w[:cfg.gdn_conv_dim]
            yield g + "in_proj_z.weight", w[cfg.gdn_conv_dim:]
            yield g + "in_proj_a.weight", ab[:cfg.gdn_v_heads]
            yield g + "in_proj_b.weight", ab[cfg.gdn_v_heads:]
            yield g + "conv1d.weight", t(a + "conv.weight")
            yield g + "norm.weight", t(a + "out_weight")
            yield g + "A_log", t(a + "A_log")
            yield g + "dt_bias", t(a + "dt_bias")
            yield g + "out_proj.weight", t(a + "wo.weight")
        else:
            s = p + "self_attn."
            kv = t(a + "wkv.weight")
            yield s + "q_proj.weight", t(a + "wq.weight")
            yield s + "k_proj.weight", kv[0]
            yield s + "v_proj.weight", kv[1]
            yield s + "o_proj.weight", t(a + "wo.weight")
            yield s + "g_proj.weight", t(a + "gater.weight")
            yield s + "temperature", t(a + "temp").reshape(-1)
        x = p + "mlp."
        if cfg.is_moe(l):
            yield x + "gate.weight", t(f + "router.router_linear.weight")
            yield x + "gate.norm.weight", t(f + "router.rmsnorm_eda.weight")
            yield x + "gate.balancing_biases", t(f + "router.balancing_biases")
            yield x + "fc1_latent_proj.weight", t(f + "latent_down.weight")
            w13 = t(f + "experts.w13")  # training rows: 2i = gate i, 2i+1 = up i
            yield x + "experts.gate_up_proj", torch.cat([w13[:, 0::2], w13[:, 1::2]], dim=1)  # [gate ; up]
            yield x + "experts.down_proj", t(f + "experts.w2")
            yield x + "fc2_latent_proj.weight", t(f + "latent_up.weight")
        else:
            w_in = t(f + "w_in.weight")  # [up ; gate]
            yield x + "gate_proj.weight", w_in[1]
            yield x + "up_proj.weight", w_in[0]
            yield x + "down_proj.weight", t(f + "w_out.weight")
    yield "model.norm.weight", t("out_norm.weight")
    for name in sorted(k for k in source if k.startswith("refcomp_")):
        yield "model." + name, t(name)
    yield "lm_head.weight", t("multi_output.weight")
    yield "text_lm_head.weight", t("multi_output_text.weight")


def training_shapes(cfg: ModelConfig) -> dict[str, tuple[int, ...]]:
    """Training state-dict names -> shapes (the ``DcpSource`` view, without the unused router ``ent_denom``)."""
    D, V, hd, cc = cfg.dim, cfg.audio_vocab, cfg.head_dim, cfg.context_codebooks
    shapes: dict[str, tuple[int, ...]] = {f"multi_embedder.embedders.{i}.weight": (V, D) for i in range(cc)}
    shapes |= {f"multi_embedder.embedders.{cc}.weight": (cfg.text_vocab + 1, D),
               "block_attnres_queries": (cfg.n_queries, D), "out_norm.weight": (D,),
               "multi_output.weight": (cfg.n_codebooks * V, D), "multi_output_text.weight": (cfg.text_vocab, D)}
    for l in range(cfg.n_layers):
        a, f = f"layers.{l}.attention.", f"layers.{l}.feed_forward."
        shapes[f"layers.{l}.attention_norm.weight"] = shapes[f"layers.{l}.ffn_norm.weight"] = (D,)
        if cfg.is_gdn(l):
            Hv, C = cfg.gdn_v_heads, cfg.gdn_conv_dim
            shapes |= {a + "in_proj.weight": (C + cfg.gdn_value_dim, D), a + "ab_proj.weight": (2 * Hv, D),
                       a + "conv.weight": (C, 1, CONV_KERNEL), a + "out_weight": (cfg.gdn_head_dim,),
                       a + "A_log": (Hv,), a + "dt_bias": (Hv,), a + "wo.weight": (D, cfg.gdn_value_dim)}
        else:
            nh, kv = cfg.n_heads, cfg.n_kv_heads
            shapes |= {a + "wq.weight": (nh * hd, D), a + "wkv.weight": (2, kv * hd, D), a + "gater.weight": (nh, D),
                       a + "temp": (1, nh, 1), a + "wo.weight": (D, nh * hd)}
        if cfg.is_moe(l):
            E, R, H = cfg.moe_n_experts, cfg.routed_dim, cfg.expert_hidden
            shapes |= {f + "router.router_linear.weight": (E, D), f + "router.rmsnorm_eda.weight": (D,),
                       f + "router.balancing_biases": (E,), f + "experts.w13": (E, 2 * H, R),
                       f + "experts.w2": (E, R, H), f + "latent_down.weight": (R, D), f + "latent_up.weight": (D, R)}
        else:
            shapes |= {f + "w_in.weight": (2, cfg.ffn_hidden, D), f + "w_out.weight": (D, cfg.ffn_hidden)}
    L, E_, X = cfg.refcomp_latent_dim, cfg.refcomp_enc_dim, cfg.refcomp_x
    r = "refcomp_transformer."
    shapes |= {"refcomp_projection.weight": (D, X * L), "refcomp_projection.bias": (D,), r + "in_norm.weight": (L,),
               r + "w_in.weight": (E_, L), r + "out_norm.weight": (E_,), r + "proj1.weight": (D, X * E_),
               r + "proj2.weight": (D, D)}
    for i in range(cfg.refcomp_enc_layers):
        b, Hr = f"{r}layers.{i}.", cfg.refcomp_enc_hidden
        shapes |= {b + "attention_norm.weight": (E_,), b + "wqkv.weight": (3 * E_, E_), b + "wo.weight": (E_, E_),
                   b + "temp": (1, E_ // cfg.refcomp_enc_head_dim, 1), b + "ffn_norm.weight": (E_,),
                   b + "w13.weight": (2 * Hr, E_), b + "w2.weight": (E_, Hr)}
    return shapes


def hf_shapes(cfg: ModelConfig) -> dict[str, tuple[int, ...]]:
    """HF name -> shape in :func:`hf_tensors` order (dtype: :func:`hf_dtype`), from ``cfg`` alone (meta tensors,
    no data)."""
    meta = {n: torch.empty(s, device="meta") for n, s in training_shapes(cfg).items()}
    return {n: tuple(t.shape) for n, t in hf_tensors(meta, cfg)}


# Tensors training and the artifact keep in fp32 (norms, GDN conv and gates, attention temperatures, depth queries,
# router norm and biases): stored F32 so they round-trip exactly; from_pretrained(dtype=torch.bfloat16) casts them.
_F32_SUFFIXES = ("model.depth_queries", "layernorm.weight", "model.norm.weight", "linear_attn.conv1d.weight",
                 "linear_attn.norm.weight", "linear_attn.A_log", "linear_attn.dt_bias", "self_attn.temperature",
                 "gate.norm.weight", "gate.balancing_biases")


def hf_dtype(name: str) -> torch.dtype:
    """Stored dtype of an HF tensor: F32 for the small tensors training keeps in fp32 (refcomp: norms, temperatures
    and the projection bias), BF16 for the matrices and embeddings."""
    if name.startswith("model.refcomp_"):
        return torch.float32 if name.endswith(("norm.weight", ".temp", ".bias")) else torch.bfloat16
    return torch.float32 if name.endswith(_F32_SUFFIXES) else torch.bfloat16
