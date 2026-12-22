"""NVFP4 quantization, GPTQ, repacking, and fused sm_90a decode & grouped-prefill MoE kernels."""

from __future__ import annotations

import pytest
import torch
import torch.nn.functional as F

from conftest import assert_ulps
from zonos3.nvfp4 import (
    E2M1_MAGNITUDES,
    E2M1_THRESHOLDS,
    GROUP_SIZE,
    dequantize_nvfp4,
    e2m1_codes,
    e2m1_values,
    pack_codes,
    quantize_nvfp4,
    unpack_codes,
)
from zonos3.nvfp4_gptq import gated_activation, gptq_layer, gptq_nvfp4, moe_output, routed_tokens

LATENT, HIDDEN, EXPERTS, TOP_K = 640, 2560, 256, 8
E_TEST = 16


# ============================================================================================= CPU tests
def test_e2m1_codes_values_and_ties():
    mags = torch.tensor(E2M1_MAGNITUDES, dtype=torch.float32)
    signed = torch.cat([mags, -mags[1:]])
    codes = e2m1_codes(signed)
    assert torch.equal(e2m1_values(codes), signed)
    assert int(e2m1_codes(torch.tensor([-0.0]))[0]) == 0
    assert int(e2m1_codes(torch.tensor([100.0]))[0]) == 7
    assert int(e2m1_codes(torch.tensor([-100.0]))[0]) == 15

    # Round half to even at every midpoint threshold.
    for i, thr in enumerate(E2M1_THRESHOLDS):
        got = int(e2m1_codes(torch.tensor([thr]))[0])
        expected = i if i % 2 == 0 else i + 1
        assert got == expected, (thr, got, expected)

    raw = torch.randint(0, 16, (3, 5, 32), dtype=torch.uint8)
    assert torch.equal(unpack_codes(pack_codes(raw)), raw)


def test_quantize_dequantize_nvfp4():
    g = torch.Generator().manual_seed(0)
    w = torch.randn(4, 32, 64, generator=g) * 0.1
    w[2] = 0.0  # all-zero expert matrix
    w[1, 5] = 0.0  # all-zero row

    p_no, bs_no, gs_no = quantize_nvfp4(w, search=False)
    p_s, bs_s, gs_s = quantize_nvfp4(w, search=True)
    assert p_s.dtype == torch.uint8 and p_s.shape == (4, 32, 32)
    assert bs_s.dtype == torch.float8_e4m3fn and bs_s.shape == (4, 32, 4)
    assert gs_s.dtype == torch.float32 and gs_s.shape == (4,)
    assert torch.equal(gs_no, gs_s)
    assert (gs_s > 0).all()

    r_no = dequantize_nvfp4(p_no, bs_no, gs_no, torch.float32)
    r_s = dequantize_nvfp4(p_s, bs_s, gs_s, torch.float32)
    assert torch.equal(r_s[2], torch.zeros_like(r_s[2]))
    assert torch.equal(r_s[1, 5], torch.zeros_like(r_s[1, 5]))
    err_no = (r_no - w).square().sum().item()
    err_s = (r_s - w).square().sum().item()
    assert err_s <= err_no
    rel_rms = (err_s / w.square().sum().item()) ** 0.5
    assert rel_rms < 0.12


def test_gptq_layer_cpu():
    g = torch.Generator().manual_seed(7)
    E, R, H = 4, 32, 32
    gate_up = torch.randn(E, 2 * H, R, generator=g) / (R**0.5)
    down = torch.randn(E, R, H, generator=g) / (H**0.5)

    proj = torch.randn(8, R, generator=g)

    def make_capture(n_tokens: int):
        # Correlated inputs from a shared low-rank distribution so GPTQ generalizes to held-out tokens.
        base = torch.randn(n_tokens, 8, generator=g)
        x = base @ proj + 0.05 * torch.randn(n_tokens, R, generator=g)
        ids = torch.randint(0, E - 1, (n_tokens, 2), generator=g)  # leave expert E-1 unused
        weights = torch.softmax(torch.randn(n_tokens, 2, generator=g), dim=-1)
        return {"x": x, "ids": ids, "weights": weights}

    fit = make_capture(256)
    held = make_capture(128)
    cast_up, cast_down, stats = gptq_layer(gate_up, down, fit, held, "cpu")
    assert cast_up["packed"].shape == (E, 2 * H, R // 2)
    assert cast_down["packed"].shape == (E, R, H // 2)
    assert stats["held_relative_output_error_gptq"] < stats["held_relative_output_error_plain"]
    # Standalone gptq_nvfp4 with zero Hessian falls back cleanly via diagonal damping.
    zero_h = torch.zeros(E, R, R)
    p, bs, gs = gptq_nvfp4(gate_up, zero_h, 0.1)
    assert dequantize_nvfp4(p, bs, gs, torch.float32).isfinite().all()


# ============================================================================================= GPU tests
def _gen(device, seed):
    return torch.Generator(device=device).manual_seed(seed)


def _assert_moe_close(out: torch.Tensor, ref: torch.Tensor, max_rel: float = 5e-3):
    """Two chained bf16 MMAs (gate/up -> bf16 act -> down) have ~2.3e-3 theoretical bf16 rounding RMS."""
    diff = out.float() - ref.float()
    rel = float(diff.norm() / ref.float().norm().clamp_min(1e-12))
    max_abs = float(diff.abs().max())
    bound = 2 * max_rel * float(ref.float().abs().max()) + 1e-3
    assert rel <= max_rel and max_abs <= bound, f"rel={rel:.5f} (>{max_rel}), max_abs={max_abs:.5f} (>{bound:.5f})"


def _ref_moe(x, ids, w, w13_deq, w2_deq):
    """Exact fp32 oracle for split [gate ; up] w13_deq [E, 2H, R] and w2_deq [E, R, H]."""
    flat_ids = ids.flatten().long()
    flat_tok = torch.arange(x.shape[0], device=x.device).repeat_interleave(TOP_K)
    out = torch.zeros(x.shape[0], LATENT, dtype=torch.float32, device=x.device)
    for e in flat_ids.unique().tolist():
        sel = flat_ids == e
        tok = flat_tok[sel]
        h = x[tok].float() @ w13_deq[e].float().T
        act = (F.silu(h[:, :HIDDEN]) * h[:, HIDDEN:]).to(torch.bfloat16).float()
        y = act @ w2_deq[e].float().T
        out.index_add_(0, tok, y * w.flatten()[sel, None])
    return out


def _routing(n, device, seed):
    g = _gen(device, seed)
    x = torch.randn(n, LATENT, device=device, generator=g, dtype=torch.bfloat16)
    ids = torch.argsort(torch.rand(n, E_TEST, device=device, generator=g), dim=1)[:, :TOP_K].to(torch.int32)
    w = torch.softmax(torch.randn(n, TOP_K, device=device, generator=g), dim=1)
    return x, ids, w


@pytest.fixture(scope="module")
def nvfp4_layer(device):
    from zonos3.kernels.nvfp4_moe import prepare_nvfp4_moe_weights
    from zonos3.kernels.nvfp4_moe_prefill import nvfp4_moe_prefill_workspace

    g = _gen(device, 42)
    w13 = torch.randn(E_TEST, 2 * HIDDEN, LATENT, device=device, generator=g) * 0.05
    w2 = torch.randn(E_TEST, LATENT, HIDDEN, device=device, generator=g) * 0.05
    p13, bs13, gs13 = quantize_nvfp4(w13)
    p2, bs2, gs2 = quantize_nvfp4(w2)
    prepared = prepare_nvfp4_moe_weights(p13, bs13, gs13, p2, bs2, gs2, device=device)
    nvfp4_moe_prefill_workspace(device)
    w13_deq = dequantize_nvfp4(p13, bs13, gs13, torch.float32)
    w2_deq = dequantize_nvfp4(p2, bs2, gs2, torch.float32)
    yield prepared, (p13, bs13, gs13, p2, bs2, gs2), (w13_deq, w2_deq)
    del prepared, w13_deq, w2_deq
    torch.cuda.empty_cache()


@pytest.mark.gpu
def test_dequantize_experts_and_interleaved_repack(device, nvfp4_layer):
    from zonos3.kernels.nvfp4_moe import nvfp4_moe_extension, prepare_nvfp4_moe_weights

    prepared, (p13, bs13, gs13, p2, bs2, gs2), (w13_deq, w2_deq) = nvfp4_layer
    ext = nvfp4_moe_extension(False)
    experts = torch.arange(E_TEST, dtype=torch.int32, device=device)
    got13 = torch.empty(w13_deq.shape, dtype=torch.bfloat16, device=device)
    got2 = torch.empty(w2_deq.shape, dtype=torch.bfloat16, device=device)
    ext.dequantize_experts(prepared["blob"], prepared["gate_up_scale"], prepared["down_scale"], experts, got13, got2)
    assert_ulps(got13, w13_deq, 1)
    assert_ulps(got2, w2_deq, 1)

    # Interleaved (up_i, gate_i) artifact layout produces the exact same repacked blob.
    p13_ig = torch.stack([p13[:, HIDDEN:], p13[:, :HIDDEN]], dim=2).reshape_as(p13)
    bs13_ig = torch.stack([bs13[:, HIDDEN:], bs13[:, :HIDDEN]], dim=2).reshape_as(bs13)
    prepared_ig = prepare_nvfp4_moe_weights(p13_ig, bs13_ig, gs13, p2, bs2, gs2, device=device,
                                            interleaved_up_gate=True)
    assert torch.equal(prepared_ig["blob"], prepared["blob"])


@pytest.mark.gpu
@pytest.mark.parametrize("n", [1, 4, 8, 16, 64])
def test_nvfp4_moe_decode_and_fused_latent_up(device, nvfp4_layer, n):
    from zonos3.kernels.nvfp4_moe import SMALL_BATCH_MAX_TOKENS, nvfp4_moe_forward

    prepared, _, (w13_deq, w2_deq) = nvfp4_layer
    x, ids, w = _routing(n, device, seed=100 + n)
    ref = _ref_moe(x, ids, w, w13_deq, w2_deq)

    out = torch.empty_like(x)
    nvfp4_moe_forward(x, ids, w, prepared, out=out)
    _assert_moe_close(out, ref)

    # Small-batch build is bitwise equal to default build for T <= 8.
    if n <= SMALL_BATCH_MAX_TOKENS:
        out_default = nvfp4_moe_forward(x, ids, w, prepared, small_batch=False)
        out_small = nvfp4_moe_forward(x, ids, w, prepared, small_batch=True)
        assert torch.equal(out_default, out_small)

    # Fused latent_up + residual matches separate bf16 linear + residual add.
    g = _gen(device, 200 + n)
    latent_up = torch.randn(2560, LATENT, device=device, generator=g, dtype=torch.bfloat16) * 0.05
    residual = torch.randn(n, 2560, device=device, generator=g, dtype=torch.bfloat16)
    fused_out = torch.empty(n, 2560, device=device, dtype=torch.bfloat16)
    nvfp4_moe_forward(x, ids, w, prepared, latent_up_weight=latent_up, residual=residual, out=fused_out)
    ref_up = (out.float() @ latent_up.float().T).to(torch.bfloat16).float() + residual.float()
    assert_ulps(fused_out, ref_up, 2, floor=2.0**-9 * float(ref_up.abs().max()))

    # CUDA graph capture and replay is bitwise deterministic.
    graphed = torch.zeros_like(fused_out)
    stream = torch.cuda.Stream()
    stream.wait_stream(torch.cuda.current_stream())
    with torch.cuda.stream(stream):
        nvfp4_moe_forward(x, ids, w, prepared, latent_up_weight=latent_up, residual=residual, out=graphed)
    torch.cuda.current_stream().wait_stream(stream)
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        nvfp4_moe_forward(x, ids, w, prepared, latent_up_weight=latent_up, residual=residual, out=graphed)
    graphed.zero_()
    graph.replay()
    torch.cuda.synchronize()
    assert torch.equal(graphed, fused_out)


@pytest.mark.gpu
@pytest.mark.parametrize("n", [72, 128, 300])
def test_nvfp4_moe_grouped_prefill(device, nvfp4_layer, n):
    from zonos3.kernels.nvfp4_moe_prefill import nvfp4_moe_grouped_prefill

    prepared, _, (w13_deq, w2_deq) = nvfp4_layer
    x, ids, w = _routing(n, device, seed=300 + n)
    ref = _ref_moe(x, ids, w, w13_deq, w2_deq)

    out = torch.empty_like(x)
    nvfp4_moe_grouped_prefill(x, ids, w, prepared, out=out)
    _assert_moe_close(out, ref)

    # Also matches the chunked decode kernel within 1 bf16 ULP.
    if n == 72:
        from zonos3.kernels.nvfp4_moe import nvfp4_moe_prefill

        chunked = nvfp4_moe_prefill(x, ids, w, prepared, method="chunked")
        assert_ulps(out, chunked, 1)

    # CUDA graph capture and replay.
    graphed = torch.zeros_like(out)
    stream = torch.cuda.Stream()
    stream.wait_stream(torch.cuda.current_stream())
    with torch.cuda.stream(stream):
        nvfp4_moe_grouped_prefill(x, ids, w, prepared, out=graphed)
    torch.cuda.current_stream().wait_stream(stream)
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        nvfp4_moe_grouped_prefill(x, ids, w, prepared, out=graphed)
    graphed.zero_()
    graph.replay()
    torch.cuda.synchronize()
    assert torch.equal(graphed, out)


@pytest.mark.gpu
@pytest.mark.parametrize("n", [4, 16, 68, 120])
def test_nvfp4_expert_ffn_end_to_end(device, nvfp4_layer, n):
    from zonos3.kernels.experts import ExpertWorkspace, nvfp4_expert_ffn

    prepared, _, (w13_deq, w2_deq) = nvfp4_layer
    ws = ExpertWorkspace(256, device, hidden=HIDDEN, latent=LATENT, top_k=TOP_K, experts=E_TEST)
    g = _gen(device, 400 + n)
    wide = torch.randn(n, 2048, device=device, generator=g, dtype=torch.bfloat16)
    raw = wide[:, : LATENT + E_TEST]
    rstd = torch.rand(n, device=device, generator=g) + 0.5
    bias = torch.randn(E_TEST, device=device, generator=g) * 0.1

    logits = raw[:, LATENT:].float() * rstd[:, None]
    rids = torch.sort(logits - bias, dim=1, descending=True, stable=True).indices[:, :TOP_K]
    rw = torch.softmax(logits.gather(1, rids), dim=1)
    ref = _ref_moe(raw[:, :LATENT], rids.int(), rw, w13_deq, w2_deq)

    y = torch.empty(n, LATENT, device=device, dtype=torch.bfloat16)
    nvfp4_expert_ffn(raw, rstd, bias, prepared, ws, y)
    _assert_moe_close(y, ref)
