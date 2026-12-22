"""reference.forward and its oracles vs the tiny training-model goldens (CPU, fp32)."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
import torch

from conftest import GOLDENS
from zonos3 import reference
from zonos3.config import ModelConfig

TINY = GOLDENS / "tiny"


@pytest.fixture(scope="module")
def tiny():
    from zonos3.convert import lm_tensors, refcomp_tensors

    cfg = ModelConfig.from_params(json.loads((TINY / "args.json").read_text()))
    sd = torch.load(TINY / "state_dict.pt", weights_only=True)
    deq = torch.load(TINY / "deq.pt", weights_only=True)
    weights = {}
    for experts in (("bf16",), ("q8",), ("nvfp4",)):
        for file, name, t in lm_tensors(sd, cfg, experts, matrix_dtype=torch.float32):
            weights.setdefault(experts[0], {})[name] = t
    for _, name, t in refcomp_tensors(sd, deq["state"], matrix_dtype=torch.float32):
        for w in weights.values():
            w[name] = t
    inputs = torch.load(TINY / "inputs.pt", weights_only=True)
    rows = SimpleNamespace(tokens=inputs["tokens"],
                           ctx=[SimpleNamespace(**s) for s in inputs["segments"]])
    gold = torch.load(TINY / "logits.pt", weights_only=True)
    return cfg, sd, weights, rows, inputs["cu_seqlens"], gold


def _diff(audio, text, gold):
    finite = torch.isfinite(gold["audio"])
    da = (audio - gold["audio"])[finite].abs().max().item()
    dt = (text - gold["text"]).abs().max().item()
    return da, dt


def test_forward_matches_training_golden(tiny):
    cfg, _, weights, rows, cu, gold = tiny
    audio, text = reference.forward(weights["bf16"], cfg, rows, "cpu", cu_seqlens=cu)
    da, dt = _diff(audio, text, gold)
    print(f"max abs diff audio {da:.3g} text {dt:.3g}")
    assert da <= 1e-3 and dt <= 1e-3


def test_forward_lazy_getter_per_document(tiny):
    """Lazy getter + one document at a time equals the packed forward."""
    cfg, _, weights, rows, cu, gold = tiny
    w = weights["bf16"]
    b = cu.tolist()
    for i, (lo, hi) in enumerate(zip(b[:-1], b[1:])):
        ctx = [SimpleNamespace(codes=s.codes, row=s.row - lo, rows=s.rows, x=s.x)
               for s in rows.ctx if lo <= s.row < hi]
        sub = SimpleNamespace(tokens=rows.tokens[lo:hi], ctx=ctx)
        audio, text = reference.forward(w.__getitem__, cfg, sub, "cpu")
        g = {"audio": gold["audio"][lo:hi], "text": gold["text"][lo:hi]}
        assert max(_diff(audio, text, g)) <= 1e-3, i


def test_forward_q8_close(tiny):
    cfg, _, weights, rows, cu, gold = tiny
    audio, text = reference.forward(weights["q8"], cfg, rows, "cpu", cu_seqlens=cu)
    da, dt = _diff(audio, text, gold)
    assert da <= 0.05 and dt <= 0.05


def test_forward_nvfp4_close(tiny):
    cfg, _, weights, rows, cu, gold = tiny
    audio, text = reference.forward(weights["nvfp4"], cfg, rows, "cpu", cu_seqlens=cu)
    da, dt = _diff(audio, text, gold)
    assert da <= 0.5 and dt <= 0.5


def test_gdn_layer_continuation(tiny):
    """Splitting a sequence and carrying (state, tail) equals one call."""
    cfg, _, weights, *_ = tiny
    l = 0
    w = {k: weights["bf16"][f"l{l}.{k}"] for k in ("gdn_in", "conv", "out_weight", "A_log", "dt_bias", "wo")}
    x = torch.randn(11, cfg.dim, generator=torch.Generator().manual_seed(0))
    full, s_full, t_full = reference.gdn_layer(x, w, cfg)
    for cut in (1, 2, 7):
        a, s, t = reference.gdn_layer(x[:cut], w, cfg)
        b, s2, t2 = reference.gdn_layer(x[cut:], w, cfg, s, t)
        torch.testing.assert_close(torch.cat((a, b)), full, rtol=1e-5, atol=1e-6)
        torch.testing.assert_close(s2, s_full, rtol=1e-5, atol=1e-6)
        torch.testing.assert_close(t2, t_full)


def test_oracles_vs_training_modules(tiny):
    """attnres_mix, moe routing and the refcomp rows against the training implementations' math."""
    cfg, sd, weights, rows, cu, _ = tiny
    g = torch.Generator().manual_seed(1)
    # attnres: softmax over rms-normalised sources
    bank, part, q = torch.randn(3, 5, cfg.dim, generator=g), torch.randn(5, cfg.dim, generator=g), \
        torch.randn(cfg.dim, generator=g)
    src = torch.cat((bank, part[None]))
    wts = torch.softmax((torch.nn.functional.rms_norm(src, (cfg.dim,), eps=1e-5) * q).sum(-1), 0)
    torch.testing.assert_close(reference.attnres_mix(bank, part, q), (wts[..., None] * src).sum(0))
    # MoE: unfused router of the state dict vs fused artifact rows
    l = 1
    x = torch.randn(6, cfg.dim, generator=g)
    p = f"layers.{l}.feed_forward."
    logits = torch.nn.functional.rms_norm(x, (cfg.dim,), sd[p + "router.rmsnorm_eda.weight"], 1e-5) \
        @ sd[p + "router.router_linear.weight"].t()
    ids = torch.topk(logits - sd[p + "router.balancing_biases"], cfg.moe_router_topk).indices
    raw = x @ weights["bf16"][f"l{l}.ffn_in"].t()
    w, ids2 = reference.route(raw, x, weights["bf16"][f"l{l}.router_bias"], cfg)
    assert torch.equal(ids, ids2)
    torch.testing.assert_close(w, torch.softmax(logits.gather(1, ids), -1), rtol=1e-5, atol=1e-6)
