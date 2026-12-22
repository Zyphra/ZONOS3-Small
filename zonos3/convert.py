"""Checkpoint converter: training DCP or Transformers checkpoint -> zonos3 artifact directory.

    python -m zonos3.convert --checkpoint <dir> --out <dir> [--params params.json] [--experts q8|bf16|both]
                             [--codec-release R] [--zac DIR|REPO] [--only lm|codec|all] [--resume]

``--checkpoint`` is either a training step directory (torch DCP: ``.metadata``, ``__N_0.distcp``, ``params.json``)
or a Transformers checkpoint (``config.json`` with ``model_type == "zonos3_small"`` and
``model.safetensors[.index.json]``, e.g. from :mod:`zonos3.export_hf`). Both are read as one mapping of training
state-dict names (``model.`` prefix stripped) to fp32 tensors; :func:`lm_tensors` and :func:`refcomp_tensors` map
those names to the artifact's names, fusions and dtypes. A Transformers checkpoint without ``--params`` is
self-contained: the model comes from its ``config.json``, the tokenizer from its ``tokenizer.json``, the dequantizer
and codec from the ZAC-1 Transformers checkpoint (``--zac``, default ``Zyphra/ZAC-1-hf`` at revision ``full_mr``)
instead of a codec release.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import queue
import re
import shutil
import sys
import threading
import time
import warnings
from collections.abc import Callable, Iterator, Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import torch

from zonos3 import safetensors as st
from zonos3.config import ModelConfig

log = logging.getLogger("zonos3.convert")

FORMAT = 1
DENSE = "lm_dense.safetensors"
EXPERTS = {
    "q8": "lm_experts_q8.safetensors",
    "bf16": "lm_experts_bf16.safetensors",
    "nvfp4": "lm_experts_nvfp4.safetensors",
}
NVFP4_EXPERTS_PER_PASS = 32
REFCOMP = "refcomp.safetensors"
WAVE_ENCODER = "wave_encoder.safetensors"
TOKENIZER = "tokenizer.json"
CODEC_FILES = {"decoder": "codec_decoder.safetensors", "encoder": "codec_encoder.safetensors",
               "teacher": "teacher.safetensors"}
DEFAULT_RELEASE = "/data/groups/audio/gabriel/hf_release_zonos3mini_20261020"
_F32 = torch.float32


# ============================================================================================ LM mapping
@dataclass(frozen=True)
class Item:
    """One artifact tensor: ``make(*fp32 sources)`` returns it in ``dtype``/``shape``."""

    file: str
    name: str
    dtype: torch.dtype
    shape: tuple[int, ...]
    sources: tuple[str, ...]
    make: Callable[..., torch.Tensor]


def _cast(dtype: torch.dtype) -> Callable[[torch.Tensor], torch.Tensor]:
    return lambda t: t.to(dtype)


def quantize_rows(w: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    """Symmetric per-output-row int8: ``s = max|w|/127`` (0 -> 1), ``q = round(w/s).clamp(-127, 127)``."""
    s = row_scales(w)
    q = torch.div(w, s.unsqueeze(-1)).round_().clamp_(-127, 127).to(torch.int8)
    return q, s


def row_scales(w: torch.Tensor) -> torch.Tensor:
    s = w.abs().amax(-1).div_(127.0)
    return s.masked_fill_(s == 0, 1.0)


def _padding_checked(name: str, row: int, dtype: torch.dtype) -> Callable[[torch.Tensor], torch.Tensor]:
    def make(t: torch.Tensor) -> torch.Tensor:
        if row < t.shape[0] and bool(t[row].any()):
            log.warning("%s: padding row %d is non-zero (norm %.4g); stored values kept", name, row,
                        float(t[row].norm()))
        return t.to(dtype)
    return make


def _quantize_nvfp4_chunked(
    w: torch.Tensor, device: str | torch.device = "cpu"
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Quantize an expert weight [E, rows, cols] to NVFP4 in expert slices to bound memory."""
    from zonos3.nvfp4 import quantize_nvfp4

    packed_parts: list[torch.Tensor] = []
    scale_parts: list[torch.Tensor] = []
    global_parts: list[torch.Tensor] = []
    for start in range(0, w.shape[0], NVFP4_EXPERTS_PER_PASS):
        part = w[start : start + NVFP4_EXPERTS_PER_PASS].to(device)
        p, bs, gs = quantize_nvfp4(part)
        packed_parts.append(p.cpu())
        scale_parts.append(bs.cpu())
        global_parts.append(gs.cpu())
    return torch.cat(packed_parts), torch.cat(scale_parts), torch.cat(global_parts)


def _split_to_up_gate(t: torch.Tensor) -> torch.Tensor:
    """``[E, 2H, ...]`` in ``[gate ; up]`` order -> ``(up_i, gate_i)`` interleaved row order."""
    E, H2 = t.shape[:2]
    H = H2 // 2
    return torch.stack([t[:, H:], t[:, :H]], dim=2).reshape(E, H2, *t.shape[2:])


def _training_w13_to_split(w13: torch.Tensor) -> torch.Tensor:
    """Training ``experts.w13`` ``(gate_i, up_i)`` -> ``[gate ; up]`` order expected by GPTQ."""
    return torch.cat([w13[:, 0::2], w13[:, 1::2]], dim=1)


def lm_plan(
    cfg: ModelConfig,
    experts: tuple[str, ...] = ("q8",),
    matrix_dtype: torch.dtype = torch.bfloat16,
    *,
    quant_device: str | torch.device = "cpu",
    calibration: str | os.PathLike | None = None,
    holdout_every: int = 10,
) -> list[Item]:
    """Every LM artifact tensor in file order: the dense file first, then per MoE layer the expert tensors
    (consecutive items share their source, so one expert layer is resident at a time)."""
    for e in experts:
        if e not in EXPERTS:
            raise ValueError(f"unknown expert precision {e!r}")
    if calibration is not None and "nvfp4" not in experts:
        raise ValueError("--calibration requires 'nvfp4' in experts")
    D, M = cfg.dim, matrix_dtype
    items: list[Item] = []

    def add(name, dtype, shape, sources, make=None, file=DENSE):
        items.append(Item(file, name, dtype, tuple(shape), tuple(sources), make or _cast(dtype)))

    V, T = cfg.audio_vocab, cfg.text_vocab + 1
    add("emb.audio0", M, (V, D), ["multi_embedder.embedders.0.weight"], _padding_checked("emb.audio0", V - 1, M))
    add("emb.audio1", M, (V, D), ["multi_embedder.embedders.1.weight"], _padding_checked("emb.audio1", V - 1, M))
    add("emb.text", M, (T, D), ["multi_embedder.embedders.2.weight"], _padding_checked("emb.text", T - 1, M))
    add("queries", _F32, (cfg.n_queries, D), ["block_attnres_queries"])
    add("out_norm", _F32, (D,), ["out_norm.weight"])
    add("head.audio", M, (cfg.n_codebooks * V, D), ["multi_output.weight"])
    add("head.text", M, (cfg.text_vocab, D), ["multi_output_text.weight"])
    hd, nh, kv = cfg.head_dim, cfg.n_heads, cfg.n_kv_heads
    for l in range(cfg.n_layers):
        p, a, f = f"l{l}.", f"layers.{l}.attention.", f"layers.{l}.feed_forward."
        add(p + "attn_norm", _F32, (D,), [f"layers.{l}.attention_norm.weight"])
        if cfg.is_gdn(l):
            add(p + "gdn_in", M, (cfg.gdn_in_dim, D), [a + "in_proj.weight", a + "ab_proj.weight"],
                lambda w, ab: torch.cat([w, ab]).to(M))
            C = cfg.gdn_conv_dim
            add(p + "conv", _F32, (C, 4), [a + "conv.weight"], lambda w, C=C: w.reshape(C, -1).to(_F32))
            add(p + "out_weight", _F32, (cfg.gdn_head_dim,), [a + "out_weight"])
            add(p + "A_log", _F32, (cfg.gdn_v_heads,), [a + "A_log"])
            add(p + "dt_bias", _F32, (cfg.gdn_v_heads,), [a + "dt_bias"])
            add(p + "wo", M, (D, cfg.gdn_value_dim), [a + "wo.weight"])
        else:
            add(p + "attn_in", M, (cfg.attn_in_dim, D), [a + "wq.weight", a + "wkv.weight", a + "gater.weight"],
                lambda q, kv_, g: torch.cat([q, kv_.reshape(-1, D), g]).to(M))
            add(p + "temp_abs", _F32, (nh,), [a + "temp"], lambda t: t.abs().reshape(-1).to(_F32))
            add(p + "wo", M, (D, nh * hd), [a + "wo.weight"])
        add(p + "ffn_norm", _F32, (D,), [f"layers.{l}.ffn_norm.weight"])
        if cfg.is_moe(l):
            R, E = cfg.routed_dim, cfg.moe_n_experts
            add(p + "ffn_in", M, (cfg.moe_in_dim, D),
                [f + "latent_down.weight", f + "router.router_linear.weight", f + "router.rmsnorm_eda.weight"],
                lambda down, router, g: torch.cat([down, router * g[None, :]]).to(M))
            add(p + "router_bias", _F32, (E,), [f + "router.balancing_biases"])
            add(p + "latent_up", M, (D, R), [f + "latent_up.weight"])
        else:
            H = cfg.ffn_hidden
            # rows interleaved as (u_i, g_i): row 2i = w_in[0] row i (u), row 2i+1 = w_in[1] row i (gate)
            add(p + "ffn_in", M, (2 * H, D), [f + "w_in.weight"], lambda w: w.transpose(0, 1).reshape(-1, D).to(M))
            add(p + "ffn_out", M, (D, H), [f + "w_out.weight"])
    for l in range(cfg.n_layers):
        if not cfg.is_moe(l):
            continue
        p, f = f"l{l}.", f"layers.{l}.feed_forward.experts."
        E, R, H = cfg.moe_n_experts, cfg.routed_dim, cfg.expert_hidden
        for w, shape in (("w13", (E, 2 * H, R)), ("w2", (E, R, H))):
            pairs = _up_gate_pairs if w == "w13" else (lambda t: t)
            if "q8" in experts:
                add(f"{p}{w}.q", torch.int8, shape, [f + w], lambda t, pr=pairs: quantize_rows(pr(t))[0],
                    EXPERTS["q8"])
                add(f"{p}{w}.s", _F32, shape[:2], [f + w], lambda t, pr=pairs: row_scales(pr(t)), EXPERTS["q8"])
            if "bf16" in experts:
                add(f"{p}{w}", M, shape, [f + w], lambda t, pr=pairs: pr(t).to(M), file=EXPERTS["bf16"])
            if "nvfp4" in experts and calibration is None:
                from zonos3.nvfp4 import GROUP_SIZE

                cache: dict[int, tuple[torch.Tensor, torch.Tensor, torch.Tensor]] = {}

                def _quant_nvfp4(t: torch.Tensor, pr=pairs, _c=cache, _dev=quant_device):
                    key = id(t)
                    if key not in _c:
                        _c.clear()
                        _c[key] = _quantize_nvfp4_chunked(pr(t), _dev)
                    return _c[key]

                add(f"{p}{w}.packed", torch.uint8, (shape[0], shape[1], shape[2] // 2), [f + w],
                    lambda t, q=_quant_nvfp4: q(t)[0], EXPERTS["nvfp4"])
                add(f"{p}{w}.block_scale", torch.float8_e4m3fn, (shape[0], shape[1], shape[2] // GROUP_SIZE), [f + w],
                    lambda t, q=_quant_nvfp4: q(t)[1], EXPERTS["nvfp4"])
                add(f"{p}{w}.global_scale", _F32, (shape[0],), [f + w],
                    lambda t, q=_quant_nvfp4: q(t)[2], EXPERTS["nvfp4"])
        if "nvfp4" in experts and calibration is not None:
            from zonos3.nvfp4 import GROUP_SIZE

            layer_cache: dict[tuple[int, int], tuple[dict[str, torch.Tensor], dict[str, torch.Tensor]]] = {}

            def _gptq(w13: torch.Tensor, w2: torch.Tensor, layer=l, _c=layer_cache, _cal=calibration,
                      _he=holdout_every, _dev=quant_device):
                key = (id(w13), id(w2))
                if key not in _c:
                    from zonos3.nvfp4_gptq import gptq_layer, load_calibration

                    _c.clear()
                    fit, held = load_calibration(_cal, layer, _he)
                    cast_up, cast_down, stats = gptq_layer(_training_w13_to_split(w13), w2, fit, held, _dev)
                    cast_up = {
                        "packed": _split_to_up_gate(cast_up["packed"]),
                        "block_scale": _split_to_up_gate(cast_up["block_scale"]),
                        "global_scale": cast_up["global_scale"],
                    }
                    log.info("layer %d GPTQ: held error %.5f -> %.5f (gptq experts %d/%d)", layer,
                             stats["held_relative_output_error_plain"], stats["held_relative_output_error_gptq"],
                             stats["gate_up_experts_gptq"], stats["down_experts_gptq"])
                    _c[key] = (cast_up, cast_down)
                return _c[key]

            srcs = [f + "w13", f + "w2"]
            for idx, (w, shape) in enumerate((("w13", (E, 2 * H, R)), ("w2", (E, R, H)))):
                add(f"{p}{w}.packed", torch.uint8, (shape[0], shape[1], shape[2] // 2), srcs,
                    lambda w13, w2, g=_gptq, i=idx: g(w13, w2)[i]["packed"], EXPERTS["nvfp4"])
                add(f"{p}{w}.block_scale", torch.float8_e4m3fn, (shape[0], shape[1], shape[2] // GROUP_SIZE), srcs,
                    lambda w13, w2, g=_gptq, i=idx: g(w13, w2)[i]["block_scale"], EXPERTS["nvfp4"])
                add(f"{p}{w}.global_scale", _F32, (shape[0],), srcs,
                    lambda w13, w2, g=_gptq, i=idx: g(w13, w2)[i]["global_scale"], EXPERTS["nvfp4"])
    return items


def _lookup(state_dict: Mapping[str, torch.Tensor], name: str) -> torch.Tensor:
    t = state_dict[name] if name in state_dict else state_dict["model." + name]
    return t.detach().to("cpu", _F32)


def _produce(state_dict: Mapping[str, torch.Tensor], items: list[Item]) -> Iterator[tuple[str, str, torch.Tensor]]:
    last: tuple[tuple[str, ...], list[torch.Tensor]] | None = None
    for it in items:
        if last is None or last[0] != it.sources:
            last = None  # drop the previous sources before fetching the next ones
            last = (it.sources, [_lookup(state_dict, n) for n in it.sources])
        t = it.make(*last[1])
        if t.dtype != it.dtype or tuple(t.shape) != it.shape:
            raise ValueError(f"{it.name}: produced {t.dtype}{tuple(t.shape)}, expected {it.dtype}{it.shape}")
        yield it.file, it.name, t


def lm_tensors(
    state_dict: Mapping[str, torch.Tensor],
    cfg: ModelConfig,
    experts: tuple[str, ...] = ("q8",),
    matrix_dtype: torch.dtype = torch.bfloat16,
    *,
    quant_device: str | torch.device = "cpu",
    calibration: str | os.PathLike | None = None,
    holdout_every: int = 10,
) -> Iterator[tuple[str, str, torch.Tensor]]:
    """``(file, name, tensor)`` for every LM artifact tensor, from training state-dict names (with or without
    the ``model.`` prefix). Fusions are computed in fp32, then cast once."""
    return _produce(state_dict, lm_plan(cfg, experts, matrix_dtype, quant_device=quant_device,
                                        calibration=calibration, holdout_every=holdout_every))


def refcomp_tensors(state_dict: Mapping[str, torch.Tensor], deq_state: Mapping[str, torch.Tensor],
                    matrix_dtype: torch.dtype = torch.bfloat16) -> Iterator[tuple[str, str, torch.Tensor]]:
    """``refcomp.safetensors``: ``proj.{weight,bias}`` (refcomp_projection), ``enc.<suffix>`` for every
    ``refcomp_transformer.<suffix>`` (2-D matrices in ``matrix_dtype``, the rest F32), ``deq.<key>`` for the
    dequantizer state (floating tensors F32)."""
    yield REFCOMP, "proj.weight", _lookup(state_dict, "refcomp_projection.weight").to(matrix_dtype)
    yield REFCOMP, "proj.bias", _lookup(state_dict, "refcomp_projection.bias")
    prefixes = ("refcomp_transformer.", "model.refcomp_transformer.")
    for key in sorted(k for k in state_dict if k.startswith(prefixes)):
        t = _lookup(state_dict, key)
        yield REFCOMP, "enc." + key.split("refcomp_transformer.", 1)[1], t.to(matrix_dtype) if t.dim() == 2 else t
    for key, t in deq_state.items():
        yield REFCOMP, "deq." + key, t.detach().cpu().float() if t.is_floating_point() else t.detach().cpu()


# ============================================================================================ sources
@dataclass(frozen=True)
class Params:
    """What the converter needs from a ``params.json`` (training layout or serving layout). The tokenizer,
    dequantizer and codec fields are None for a self-contained Transformers checkpoint."""

    model: dict
    name: str
    step: int | None
    tokenizer_path: str | None
    tokenizer_sha256: str | None
    dequantizer_path: str | None
    codec: str | None
    wave_encoder_path: str | None = None
    wave_encoder_config: str | None = None


def read_params(path: str | os.PathLike) -> Params:
    path = Path(path)
    p = json.loads(path.read_text())
    model = dict(p["model"])
    model.setdefault("refcomp_x_tts", 2)
    if "data" in p:  # training run layout
        d = p["data"]
        if d.get("refcomp_x_tts"):
            model["refcomp_x_tts"] = int(d["refcomp_x_tts"])
        if d.get("refcomp_x_asr"):
            model["refcomp_x_asr"] = int(d["refcomp_x_asr"])
        step = int(path.parent.name) if path.parent.name.isdigit() else p.get("steps")
        we = p.get("wave_encoder") or {}
        we_path = we_cfg = None
        if we.get("enabled"):
            for cand in (path.parent / "wave_encoder.pt", path.parent / WAVE_ENCODER):
                if cand.is_file():
                    we_path = str(cand)
                    break
            if we_path is None:
                raise FileNotFoundError(f"{path.parent}: wave_encoder is enabled in params.json but wave_encoder.pt "
                                        f"is missing")
            we_cfg = we.get("config")
            model["wave_encoder"] = WAVE_ENCODER
        return Params(model, p.get("name", ""), step, d["text_tokenizer_path"], d["text_tokenizer_sha256"],
                      d["refcomp_dequantizer_path"], d["codec"], we_path, we_cfg)
    # serving layout: paths relative to the params file
    spec, src = model["text_tokenizer_spec"], p.get("source", {})
    we_file = model.get("wave_encoder")
    we_path = str(path.parent / we_file) if we_file else None
    if we_file:
        model["wave_encoder"] = WAVE_ENCODER
    return Params(model, src.get("run", path.parent.name), src.get("step"), str(path.parent / spec["path"]),
                  spec["sha256"], str(path.parent / model["refcomp_dequantizer"]), model["codec"], we_path, None)


class DcpSource(Mapping):
    """Training names -> fp32 tensors of a torch DCP step directory. Non-expert tensors are loaded in one
    ``dcp.load`` call; expert tensors one layer (``w13`` + ``w2``) at a time."""

    _EXPERT = re.compile(r"layers\.(\d+)\.feed_forward\.experts\.")

    def __init__(self, path: str | os.PathLike):
        from torch.distributed.checkpoint import FileSystemReader
        self.path = os.fspath(path)
        meta = FileSystemReader(self.path).read_metadata().state_dict_metadata
        self._meta = {k[6:]: v for k, v in meta.items() if k.startswith("model.") and hasattr(v, "size")}
        self._cache: dict[str, torch.Tensor] = {}

    def __iter__(self):
        return iter(self._meta)

    def __len__(self):
        return len(self._meta)

    def __contains__(self, name) -> bool:
        return name in self._meta

    def __getitem__(self, name: str) -> torch.Tensor:
        if name not in self._meta:
            raise KeyError(name)
        if name not in self._cache:
            m = self._EXPERT.match(name)
            if m:
                prefix = m.group(0)
                group = tuple(k for k in self._meta if k.startswith(prefix))
            else:
                group = tuple(k for k in self._meta if not self._EXPERT.match(k))
            self._cache = {}
            self._cache = self.load(group)
        return self._cache[name]

    def load(self, names) -> dict[str, torch.Tensor]:
        import torch.distributed.checkpoint as dcp
        sd = {"model": {n: torch.empty(tuple(self._meta[n].size), dtype=self._meta[n].properties.dtype)
                        for n in names}}
        t = time.time()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            dcp.load(sd, checkpoint_id=self.path, no_dist=True)
        log.info("dcp: loaded %d tensors in %.1f s", len(sd["model"]), time.time() - t)
        return {n: v.float() for n, v in sd["model"].items()}


class HfSource(Mapping):
    """Training names -> fp32 tensors of an HF ``zonos3_small`` export (layouts verified against the training
    checkpoint by ``tools/check_hf_mapping.py``)."""

    def __init__(self, path: str | os.PathLike, cfg: ModelConfig):
        self.path = Path(path)
        conf = json.loads((self.path / "config.json").read_text())
        if conf.get("model_type") != "zonos3_small":
            raise ValueError(f"{self.path}: model_type {conf.get('model_type')!r} is not 'zonos3_small'")
        for hf, ours in (("hidden_size", cfg.dim), ("num_hidden_layers", cfg.n_layers),
                         ("num_experts", cfg.moe_n_experts), ("linear_num_value_heads", cfg.gdn_v_heads)):
            if hf in conf and conf[hf] != ours:
                raise ValueError(f"HF config {hf}={conf[hf]} disagrees with params ({ours})")
        self.cfg = cfg
        index = self.path / "model.safetensors.index.json"
        if index.exists():
            self._where = json.loads(index.read_text())["weight_map"]
        else:
            with st.open(self.path / "model.safetensors") as f:
                self._where = {k: "model.safetensors" for k in f.keys()}
        self._files: dict[str, st.File] = {}
        self._names = self._training_names()

    def hf(self, name: str) -> torch.Tensor:
        """An HF tensor by its HF name, as fp32."""
        fname = self._where[name]
        if fname not in self._files:
            self._files[fname] = st.open(self.path / fname)
        return self._files[fname].read(name).float()

    def _training_names(self) -> list[str]:
        cfg = self.cfg
        names = ["block_attnres_queries", "multi_embedder.embedders.0.weight", "multi_embedder.embedders.1.weight",
                 "multi_embedder.embedders.2.weight", "out_norm.weight", "multi_output.weight",
                 "multi_output_text.weight"]
        for l in range(cfg.n_layers):
            p = f"layers.{l}."
            names += [p + "attention_norm.weight", p + "ffn_norm.weight"]
            a = p + "attention."
            if cfg.is_gdn(l):
                names += [a + s for s in ("in_proj.weight", "ab_proj.weight", "conv.weight", "out_weight", "A_log",
                                          "dt_bias", "wo.weight")]
            else:
                names += [a + s for s in ("wq.weight", "wkv.weight", "gater.weight", "temp", "wo.weight")]
            f = p + "feed_forward."
            if cfg.is_moe(l):
                names += [f + s for s in ("router.router_linear.weight", "router.rmsnorm_eda.weight",
                                          "router.balancing_biases", "experts.w13", "experts.w2",
                                          "latent_down.weight", "latent_up.weight")]
            else:
                names += [f + "w_in.weight", f + "w_out.weight"]
        names += [k[len("model."):] for k in self._where if k.startswith("model.refcomp_")]
        return names

    def __iter__(self):
        return iter(self._names)

    def __len__(self):
        return len(self._names)

    def __contains__(self, name) -> bool:
        return name in self._names

    def __getitem__(self, name: str) -> torch.Tensor:
        if name not in self._names:
            raise KeyError(name)
        h, V = self.hf, self.cfg.audio_vocab
        top = {
            "block_attnres_queries": lambda: h("model.depth_queries"),
            "multi_embedder.embedders.0.weight": lambda: h("model.embeddings.embed_audio_tokens.weight")[:V],
            "multi_embedder.embedders.1.weight": lambda: h("model.embeddings.embed_audio_tokens.weight")[V:2 * V],
            "multi_embedder.embedders.2.weight": lambda: h("model.embeddings.embed_tokens.weight"),
            "out_norm.weight": lambda: h("model.norm.weight"),
            "multi_output.weight": lambda: h("lm_head.weight"),
            "multi_output_text.weight": lambda: h("text_lm_head.weight"),
        }
        if name in top:
            return top[name]()
        if name.startswith("refcomp_"):
            return h("model." + name)
        m = re.fullmatch(r"layers\.(\d+)\.(.+)", name)
        l, rest = int(m.group(1)), m.group(2)
        p = f"model.layers.{l}."
        g, s, x = p + "linear_attn.", p + "self_attn.", p + "mlp."
        H = self.cfg.expert_hidden
        table: dict[str, Callable[[], torch.Tensor]] = {
            "attention_norm.weight": lambda: h(p + "input_layernorm.weight"),
            "ffn_norm.weight": lambda: h(p + "post_attention_layernorm.weight"),
            # GDN: in_proj = [q | k | v] (in_proj_qkv, contiguous) ++ z; ab_proj = [a | b]
            "attention.in_proj.weight": lambda: torch.cat([h(g + "in_proj_qkv.weight"), h(g + "in_proj_z.weight")]),
            "attention.ab_proj.weight": lambda: torch.cat([h(g + "in_proj_a.weight"), h(g + "in_proj_b.weight")]),
            "attention.conv.weight": lambda: h(g + "conv1d.weight"),
            "attention.out_weight": lambda: h(g + "norm.weight"),
            "attention.A_log": lambda: h(g + "A_log"),
            "attention.dt_bias": lambda: h(g + "dt_bias"),
            "attention.wo.weight": (lambda: h(g + "out_proj.weight")) if self.cfg.is_gdn(l)
            else (lambda: h(s + "o_proj.weight")),
            # attention: q/k rows in the training (interleaved-pair RoPE) order; wkv = [k ; v]
            "attention.wq.weight": lambda: h(s + "q_proj.weight"),
            "attention.wkv.weight": lambda: torch.stack([h(s + "k_proj.weight"), h(s + "v_proj.weight")]),
            "attention.gater.weight": lambda: h(s + "g_proj.weight"),
            "attention.temp": lambda: h(s + "temperature").reshape(1, -1, 1),
            # dense FFN: w_in[0] = up (u), w_in[1] = gate
            "feed_forward.w_in.weight": lambda: torch.stack([h(x + "up_proj.weight"), h(x + "gate_proj.weight")]),
            "feed_forward.w_out.weight": lambda: h(x + "down_proj.weight"),
            "feed_forward.router.router_linear.weight": lambda: h(x + "gate.weight"),
            "feed_forward.router.rmsnorm_eda.weight": lambda: h(x + "gate.norm.weight"),
            "feed_forward.router.balancing_biases": lambda: h(x + "gate.balancing_biases"),
            "feed_forward.latent_down.weight": lambda: h(x + "fc1_latent_proj.weight"),
            "feed_forward.latent_up.weight": lambda: h(x + "fc2_latent_proj.weight"),
            # experts: gate_up_proj = [gate ; up] -> the training w13 row order (gate at 2i, up at 2i+1; _up_gate_pairs)
            "feed_forward.experts.w13": lambda: _interleave_halves(h(x + "experts.gate_up_proj"), H),
            "feed_forward.experts.w2": lambda: h(x + "experts.down_proj"),
        }
        return table[rest]()


def _up_gate_pairs(w13: torch.Tensor) -> torch.Tensor:
    """Training ``experts.w13`` [E, 2H, R] -> artifact rows ``(up_i, gate_i)``.

    The trained forward (SonicMoE ``_swiglu``: ``g = x[..., ::2]``, ``u = x[..., 1::2]``;
    ``apps/zonos/expert_fused.py``: ``gate = w13[e][0::2]``, ``up = w13[e][1::2]``) reads the GATE at row 2i and UP at
    row 2i+1; the checkpoint's init comment and ``cpu_reference._experts_forward`` have them the other way round. The
    artifact stores row 2i = up i, row 2i+1 = gate i, the order the expert kernels and ``reference.moe_layer`` consume.
    """
    E, H2, R = w13.shape
    return w13.view(E, H2 // 2, 2, R).flip(2).reshape(E, H2, R)


def _interleave_halves(gu: torch.Tensor, H: int) -> torch.Tensor:
    """Transformers ``gate_up_proj`` ``[E, 2H, R]`` (``[gate ; up]``, split by ``chunk(2)``) -> the training
    ``experts.w13`` row order: row ``2i`` = gate row ``i``, row ``2i+1`` = up row ``i``. (The 46200 staging export
    stores the halves the other way round; the Transformers model does not read it correctly.)"""
    E, _, R = gu.shape
    return torch.stack([gu[:, :H], gu[:, H:]], dim=2).reshape(E, 2 * H, R)


def open_source(checkpoint: str | os.PathLike, params: str | os.PathLike | None) -> tuple[Mapping, Params]:
    ckpt = Path(checkpoint)
    if (ckpt / ".metadata").exists():
        par = read_params(params or ckpt / "params.json")
        if par.step is None and ckpt.name.isdigit():
            par = Params(**{**par.__dict__, "step": int(ckpt.name)})
        return DcpSource(ckpt), par
    if (ckpt / "config.json").exists():
        if params is None:
            from zonos3.hf_lm import training_model
            conf = json.loads((ckpt / "config.json").read_text())
            model = training_model(conf)
            we_file = conf.get("wave_encoder")
            we_path = str(ckpt / we_file) if we_file and (ckpt / we_file).is_file() else None
            par = Params(model, ckpt.name, None, None, None, None, None, we_path, None)
        else:
            par = read_params(params)
            if par.step is None:
                m = re.match(r"(\d+)", ckpt.name)
                par = Params(**{**par.__dict__, "step": int(m.group(1)) if m else None})
        return HfSource(ckpt, ModelConfig.from_params(par.model)), par
    raise SystemExit(f"{ckpt}: neither a DCP step directory (.metadata) nor a Transformers checkpoint (config.json)")


# ============================================================================================ output
def sha256_file(path: str | os.PathLike) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(64 << 20):
            h.update(chunk)
    return h.hexdigest()


class Manifest:
    """``manifest.json``: ``{file: {"bytes", "sha256"}}``, rewritten after every completed file."""

    def __init__(self, out: Path):
        self.path = out / "manifest.json"
        self.entries: dict[str, dict] = json.loads(self.path.read_text()) if self.path.exists() else {}
        self._lock = threading.Lock()

    def record(self, name: str) -> None:
        p = self.path.parent / name
        entry = {"bytes": p.stat().st_size, "sha256": sha256_file(p)}
        with self._lock:
            self.entries[name] = entry
            tmp = self.path.with_suffix(".partial")
            tmp.write_text(json.dumps(dict(sorted(self.entries.items())), indent=1) + "\n")
            os.replace(tmp, self.path)
        log.info("wrote %s (%.2f GB)", name, entry["bytes"] / 1e9)

    def valid(self, names: list[str]) -> dict[str, bool]:
        """Whether each file exists with the recorded size and sha256 (hashed in parallel)."""
        def ok(name: str) -> bool:
            e, p = self.entries.get(name), self.path.parent / name
            return bool(e) and p.exists() and p.stat().st_size == e["bytes"] and sha256_file(p) == e["sha256"]
        with ThreadPoolExecutor(max(1, len(names))) as ex:
            return dict(zip(names, ex.map(ok, names)))


class _Writers:
    """One streaming ``safetensors.write`` thread per file, fed in declared order through bounded queues."""

    def __init__(self, out: Path, declared: dict[str, dict[str, st.Declared]], manifest: Manifest):
        self.errors: list[BaseException] = []
        self.queues = {f: queue.Queue(maxsize=2) for f in declared}
        self.threads = [threading.Thread(target=self._run, args=(out, f, d, manifest), daemon=True)
                        for f, d in declared.items()]
        for t in self.threads:
            t.start()

    def _run(self, out: Path, file: str, declared: dict[str, st.Declared], manifest: Manifest) -> None:
        q, closed = self.queues[file], False

        def items():  # exactly the declared tensors, so the file completes as soon as its last one arrives
            nonlocal closed
            for _ in range(len(declared)):
                x = q.get()
                if x is None:
                    closed = True
                    return
                yield x

        try:
            st.write(out / file, items(), {"format": f"zonos3-{FORMAT}"}, declared=declared)
            manifest.record(file)
        except BaseException as e:  # noqa: BLE001 - re-raised by put()/close()
            self.errors.append(e)
        while not closed:  # keep consuming until close(), so the producer never blocks on a dead writer
            closed = q.get() is None

    def put(self, file: str, name: str, tensor: torch.Tensor) -> None:
        if self.errors:
            raise self.errors[0]
        self.queues[file].put((name, tensor))

    def close(self) -> None:
        for q in self.queues.values():
            q.put(None)
        for t in self.threads:
            t.join()
        if self.errors:
            raise self.errors[0]


def write_lm(source: Mapping, cfg: ModelConfig, out: Path, files: set[str], experts: tuple[str, ...],
             manifest: Manifest, *, quant_device: str | torch.device = "cpu",
             calibration: str | os.PathLike | None = None, holdout_every: int = 10) -> None:
    """Stream the LM files in ``files`` (dense, expert files) from ``source``."""
    items = [it for it in lm_plan(cfg, experts, quant_device=quant_device, calibration=calibration,
                                  holdout_every=holdout_every) if it.file in files]
    if not items:
        return
    declared: dict[str, dict[str, st.Declared]] = {}
    for it in items:
        declared.setdefault(it.file, {})[it.name] = st.Declared(it.dtype, it.shape)
    writers = _Writers(out, declared, manifest)
    logged = {it.name.split(".")[0]: it.name for it in items if it.file != DENSE}
    logged = set(logged.values()) | {next((it.name for it in reversed(items) if it.file == DENSE), "")}
    t, done = time.time(), 0
    try:
        for file, name, tensor in _produce(source, items):
            writers.put(file, name, tensor)
            done += 1
            if name in logged:
                log.info("produced %s (%d/%d tensors, %.0f s)", name, done, len(items), time.time() - t)
    finally:
        writers.close()


def write_refcomp(source: Mapping, deq_state: Mapping[str, torch.Tensor], out: Path, manifest: Manifest) -> None:
    st.write(out / REFCOMP, ((n, t) for _, n, t in refcomp_tensors(source, deq_state)),
             {"format": f"zonos3-{FORMAT}"})
    manifest.record(REFCOMP)


def write_wave_encoder(par: Params, out: Path, manifest: Manifest) -> None:
    assert par.wave_encoder_path is not None
    dest = out / WAVE_ENCODER
    if str(par.wave_encoder_path).endswith(".safetensors"):
        shutil.copyfile(par.wave_encoder_path, dest)
    else:
        from zonos3.wave_encoder import export_wave_encoder

        export_wave_encoder(par.wave_encoder_path, par.wave_encoder_config, dest, step=par.step)
    manifest.record(WAVE_ENCODER)


def copy_tokenizer(params: Params, out: Path, manifest: Manifest) -> None:
    got = sha256_file(params.tokenizer_path)
    if got != params.tokenizer_sha256:
        raise SystemExit(f"{params.tokenizer_path}: sha256 {got} != expected {params.tokenizer_sha256}")
    shutil.copyfile(params.tokenizer_path, out / TOKENIZER)
    manifest.record(TOKENIZER)


def codec_entry(release: Path, codec: str) -> dict:
    registry = json.loads((release / "registries" / "codec_registry.json").read_text())
    for entry in registry.values():
        if entry.get("codec") == codec:
            return entry
    raise SystemExit(f"{release}: codec {codec!r} not in registries/codec_registry.json")


def write_codec(release: Path, entry: dict, out: Path, manifest: Manifest, valid: dict[str, bool]) -> None:
    gen = release / "autoencoder" / "generator.pt"
    got = sha256_file(gen)
    if got != entry["checkpoint_sha256"]:
        raise SystemExit(f"{gen}: sha256 {got} != registry {entry['checkpoint_sha256']}")
    if not valid.get(CODEC_FILES["decoder"]):
        from zonos3.codec.export import export_decoder
        export_decoder(release, out, codec_name=entry["codec"], device="cpu", verify_checksum=False)
        manifest.record(CODEC_FILES["decoder"])
    if not valid.get(CODEC_FILES["encoder"]):
        from zonos3.codec.export_encoder import export_encoder
        export_encoder(release, out)
        manifest.record(CODEC_FILES["encoder"])
    if not valid.get(CODEC_FILES["teacher"]):
        from zonos3.codec.export_encoder import export_teacher
        export_teacher(release, out)
        manifest.record(CODEC_FILES["teacher"])


def zac_checkpoint(zac: str | os.PathLike | None = None, revision: str | None = None) -> Path:
    """Local directory of a ZAC-1 Transformers codec checkpoint: ``zac`` itself if it is a directory, else a download
    of the Hub repo ``zac`` (default ``Zyphra/ZAC-1-hf``) at ``revision`` (default ``full_mr``, the engine's
    decoder)."""
    from zonos3.codec.from_hf import WEIGHTS, ZAC_REPO, ZAC_REVISION
    if zac is not None and Path(zac).is_dir():
        return Path(zac)
    from huggingface_hub import snapshot_download
    return Path(snapshot_download(str(zac or ZAC_REPO), revision=revision or ZAC_REVISION,
                                  allow_patterns=["config.json", WEIGHTS]))


def write_zac_codec(zac_dir: Path, out: Path, manifest: Manifest, valid: dict[str, bool]) -> dict:
    """The codec files from a ZAC-1 Transformers checkpoint; returns their ``config.json`` pieces."""
    from zonos3.codec.from_hf import codec_config, codec_files
    if all(valid.get(f) for f in CODEC_FILES.values()):
        return codec_config(zac_dir)
    pieces = codec_files(zac_dir, out)
    for f in CODEC_FILES.values():
        manifest.record(f)
    return pieces


def convert(checkpoint: str | os.PathLike, out: str | os.PathLike, params: str | None = None,
            experts: tuple[str, ...] = ("q8",), codec_release: str = DEFAULT_RELEASE, only: str = "all",
            resume: bool = False, zac: str | os.PathLike | None = None, zac_revision: str | None = None,
            *, quant_device: str | torch.device = "cpu", calibration: str | os.PathLike | None = None,
            holdout_every: int = 10) -> Path:
    out_dir = Path(out)
    if out_dir.exists() and any(out_dir.iterdir()) and not resume:
        raise SystemExit(f"{out_dir} is not empty (use --resume to continue a conversion)")
    out_dir.mkdir(parents=True, exist_ok=True)
    source, par = open_source(checkpoint, params)
    cfg = ModelConfig.from_params(par.model)
    if par.codec is None:  # self-contained Transformers checkpoint: dequantizer and codec from ZAC-1
        from zonos3.codec.from_hf import CODEC_NAME, HEADROOM_DB, dequantizer_state
        zac_dir = zac_checkpoint(zac, zac_revision)
        codec = {"name": CODEC_NAME, "headroom_db": HEADROOM_DB}
    else:
        release = Path(codec_release)
        entry = codec_entry(release, par.codec)
        codec = {"name": par.codec, "headroom_db": float(entry["decoder"]["headroom_db"])}
    manifest = Manifest(out_dir)
    config_path = out_dir / "config.json"
    config = json.loads(config_path.read_text()) if resume and config_path.exists() else {}
    wanted: list[str] = []
    if only in ("lm", "all"):
        wanted += [DENSE, *(EXPERTS[e] for e in experts), REFCOMP, TOKENIZER]
        if par.wave_encoder_path is not None:
            wanted.append(WAVE_ENCODER)
    if only in ("codec", "all"):
        wanted += list(CODEC_FILES.values())
    valid = manifest.valid(wanted) if resume else {}
    for name, ok in valid.items():
        if ok:
            log.info("resume: %s already complete", name)
    t = time.time()
    if only in ("lm", "all"):
        if par.dequantizer_path is None:
            config["dequantizer"], deq_state = dequantizer_state(zac_dir)
        else:
            blob = torch.load(par.dequantizer_path, map_location="cpu", weights_only=True)
            config["dequantizer"], deq_state = blob["shape"], blob["state"]
        if not valid.get(REFCOMP):  # before the experts: a DCP source then reads its non-expert tensors once
            write_refcomp(source, deq_state, out_dir, manifest)
        todo = {f for f in (DENSE, *(EXPERTS[e] for e in experts)) if not valid.get(f)}
        write_lm(source, cfg, out_dir, todo, experts, manifest, quant_device=quant_device, calibration=calibration,
                 holdout_every=holdout_every)
        if par.wave_encoder_path is not None and not valid.get(WAVE_ENCODER):
            write_wave_encoder(par, out_dir, manifest)
        if not valid.get(TOKENIZER):
            if par.tokenizer_path is None:
                from zonos3.hf_processor import training_tokenizer
                (out_dir / TOKENIZER).write_bytes(training_tokenizer(checkpoint))
                manifest.record(TOKENIZER)
            else:
                copy_tokenizer(par, out_dir, manifest)
        config["experts"] = sorted(set(config.get("experts", [])) | set(experts))
    if only in ("codec", "all"):
        if par.codec is None:
            config["teacher"] = write_zac_codec(zac_dir, out_dir, manifest, valid)["teacher"]
        else:
            write_codec(release, entry, out_dir, manifest, valid)
            config["teacher"] = json.loads((release / "autoencoder" / "teacher" / "config.json").read_text())
    config.update({"format": FORMAT, "name": par.name, "step": par.step, "model": par.model, "codec": codec})
    config.setdefault("experts", [])
    tmp = config_path.with_suffix(".partial")
    tmp.write_text(json.dumps(config, indent=1) + "\n")
    os.replace(tmp, config_path)
    log.info("conversion finished in %.0f s", time.time() - t)
    return out_dir


def artifact_cache() -> Path:
    """Where converted Transformers checkpoints live: ``$ZONOS3_CACHE/artifacts`` (default ``~/.cache/zonos3``)."""
    return Path(os.environ.get("ZONOS3_CACHE") or Path.home() / ".cache" / "zonos3").expanduser() / "artifacts"


def from_transformers(checkpoint: str | os.PathLike, precision: str = "q8", zac: str | os.PathLike | None = None,
                      zac_revision: str | None = None) -> Path:
    """The zonos3 artifact of a self-contained Transformers checkpoint, converted on first use into
    :func:`artifact_cache` and reused while the checkpoint's files (path, sizes, mtimes) and the codec stay the same.
    Concurrent callers wait on a lock; an interrupted conversion resumes."""
    import fcntl
    ckpt = Path(checkpoint).resolve()
    files = [(p.name, p.stat().st_size, p.stat().st_mtime_ns) for p in sorted(ckpt.iterdir()) if p.is_file()]
    key = hashlib.sha256(json.dumps([str(ckpt), files, precision, str(zac), zac_revision]).encode()).hexdigest()
    out = artifact_cache() / f"{ckpt.name[:40]}-{precision}-{key[:16]}"
    if (out / "config.json").exists():
        return out
    if not (out / "config.json").exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        with open(out.parent / f"{out.name}.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if not (out / "config.json").exists():
                log.info("converting the Transformers checkpoint %s into %s (first use only)", ckpt, out)
                qdev = "cuda" if precision == "nvfp4" and torch.cuda.is_available() else "cpu"
                convert(ckpt, out, experts=(precision,), resume=True, zac=zac, zac_revision=zac_revision,
                        quant_device=qdev)
    return out



def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="python -m zonos3.convert", description=__doc__.split("\n\n")[0])
    ap.add_argument("--checkpoint", required=True, help="training DCP step directory or Transformers checkpoint")
    ap.add_argument("--params", help="params.json (default <checkpoint>/params.json for a DCP; a Transformers "
                                     "checkpoint without it is self-contained)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--experts", choices=("q8", "bf16", "nvfp4", "both", "all"), default="q8")
    ap.add_argument("--codec-release", default=DEFAULT_RELEASE)
    ap.add_argument("--zac", help="ZAC-1 Transformers codec directory or Hub repo, for a self-contained Transformers "
                                  "checkpoint (default Zyphra/ZAC-1-hf)")
    ap.add_argument("--zac-revision", help="revision of a --zac Hub repo (default full_mr)")
    ap.add_argument("--only", choices=("lm", "codec", "all"), default="all")
    ap.add_argument("--resume", action="store_true", help="keep files whose manifest entry matches")
    ap.add_argument("--device", default=None, help="device for NVFP4 quantization (default cuda if available else cpu)")
    ap.add_argument("--calibration", help="directory of captured MoE inputs; casts NVFP4 experts with GPTQ")
    ap.add_argument("--holdout-every", type=int, default=10,
                    help="every n-th calibration capture is held out to measure GPTQ output error")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(message)s")
    if args.experts == "both":
        experts = ("q8", "bf16")
    elif args.experts == "all":
        experts = ("q8", "bf16", "nvfp4")
    else:
        experts = (args.experts,)
    qdev = args.device or ("cuda" if "nvfp4" in experts and torch.cuda.is_available() else "cpu")
    convert(args.checkpoint, args.out, args.params, experts, args.codec_release, args.only, args.resume, args.zac,
            args.zac_revision, quant_device=qdev, calibration=args.calibration, holdout_every=args.holdout_every)


if __name__ == "__main__":
    main()
