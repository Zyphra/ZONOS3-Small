"""MoE kernels (router, dot-product and tensor-core expert paths) against fp32 torch oracles.

Expert weights use E = 64 experts (per-expert shapes of the real model: w13 [5120, 640], w2 [640, 2560]) so both
weight variants fit the shared-GPU memory budget; routing still spans the full 256-expert id space.
"""

from __future__ import annotations

import pytest
import torch
import torch.nn.functional as F

from conftest import assert_ulps

pytestmark = pytest.mark.gpu

LATENT, HIDDEN, EXPERTS, TOP_K = 640, 2560, 256, 8
E_TEST = 64


def _gen(device, seed):
    return torch.Generator(device=device).manual_seed(seed)


# ------------------------------------------------------------------------------------------- oracles
def ref_route(raw, rstd, bias):
    logits = raw[:, LATENT:].float() * rstd[:, None]
    sel = torch.sort(logits - bias, dim=1, descending=True, stable=True).indices[:, :TOP_K]
    return torch.softmax(logits.gather(1, sel), dim=1), sel


def dequant(w, s, e):
    return w[e].float() * (s[e][:, None] if s is not None else 1.0)


def ref_up(raw, ids, w13, s13):
    x = raw[:, :LATENT].float()
    flat = ids.flatten().long()
    act = torch.empty(flat.numel(), HIDDEN, device=raw.device)
    for e in flat.unique().tolist():
        r = (flat == e).nonzero().flatten()
        hh = x[r // TOP_K] @ dequant(w13, s13, e).T
        act[r] = hh[:, 0::2] * F.silu(hh[:, 1::2])
    return act


def ref_down(act, ids, w, w2, s2):
    flat = ids.flatten().long()
    yr = torch.empty(flat.numel(), LATENT, device=act.device)
    for e in flat.unique().tolist():
        r = (flat == e).nonzero().flatten()
        yr[r] = act[r].float() @ dequant(w2, s2, e).T
    return (yr.view(-1, TOP_K, LATENT) * w[..., None]).sum(1)


def ref_sort(ids, tiles_len):
    flat = ids.flatten().tolist()
    order = sorted(range(len(flat)), key=lambda r: (flat[r], r))
    tiles = []
    start = 0
    for e in range(EXPERTS):
        count = flat.count(e)
        for k in range(0, count, 64):
            tiles.append((e, start + k, min(64, count - k)))
        start += count
    tiles += [(0, 0, 0)] * (tiles_len - len(tiles))
    return order, tiles


# ------------------------------------------------------------------------------------------- fixtures
@pytest.fixture(scope="module", params=["q8", "bf16"])
def weights(request, device):
    g = _gen(device, 1)
    if request.param == "q8":
        w13 = torch.randint(-127, 128, (E_TEST, 2 * HIDDEN, LATENT), device=device, generator=g, dtype=torch.int8)
        w2 = torch.randint(-127, 128, (E_TEST, LATENT, HIDDEN), device=device, generator=g, dtype=torch.int8)
        s13 = torch.rand(E_TEST, 2 * HIDDEN, device=device, generator=g) * 1e-3 + 2e-4
        s2 = torch.rand(E_TEST, LATENT, device=device, generator=g) * 1e-3 + 2e-4
    else:
        w13 = torch.randn(E_TEST, 2 * HIDDEN, LATENT, device=device, generator=g, dtype=torch.bfloat16) * 0.05
        w2 = torch.randn(E_TEST, LATENT, HIDDEN, device=device, generator=g, dtype=torch.bfloat16) * 0.05
        s13 = s2 = None
    yield w13, s13, w2, s2
    del w13, w2
    torch.cuda.empty_cache()


@pytest.fixture(scope="module")
def ws(device):
    from zonos3.kernels.experts import ExpertWorkspace

    return ExpertWorkspace(1024, device)


def routing(n, device, seed):
    g = _gen(device, seed)
    raw = torch.randn(n, LATENT + EXPERTS, device=device, generator=g).bfloat16()
    ids = torch.argsort(torch.rand(n, E_TEST, device=device, generator=g), dim=1)[:, :TOP_K].int()
    w = torch.softmax(torch.randn(n, TOP_K, device=device, generator=g), dim=1)
    return raw, ids, w


# ------------------------------------------------------------------------------------------- router
@pytest.mark.parametrize("experts", [16, 256])
@pytest.mark.parametrize("n", [1, 7, 300])
def test_route_matches_topk(device, n, experts):
    from zonos3.kernels.router import route

    g = _gen(device, n + experts)
    raw = torch.randn(n, LATENT + experts, device=device, generator=g).bfloat16()
    rstd = torch.rand(n, device=device, generator=g) + 0.5
    bias = torch.randn(experts, device=device, generator=g) * 0.1
    w = torch.empty(n, TOP_K, device=device)
    ids = torch.empty(n, TOP_K, device=device, dtype=torch.int32)
    route(raw, rstd, bias, w, ids)
    logits = raw[:, LATENT:].float() * rstd[:, None]
    top = torch.topk(logits - bias, TOP_K, dim=1).indices
    assert torch.equal(ids.long(), top)
    torch.testing.assert_close(w, torch.softmax(logits.gather(1, top), dim=1), rtol=1e-6, atol=1e-7)


@pytest.mark.parametrize("experts", [16, 256])
def test_route_ties_lowest_index(device, experts):
    from zonos3.kernels.router import route

    n = 64
    g = _gen(device, 5)
    # Integer logits in a narrow range and no bias: every row has many exact ties, also across the top-8 cut.
    raw = torch.randint(-3, 4, (n, LATENT + experts), device=device, generator=g).bfloat16()
    rstd = torch.ones(n, device=device)
    bias = torch.zeros(experts, device=device)
    bias[::7] = 1.0  # biased ties: equal logit − bias from different logits
    raw[:, LATENT::7] += 1
    w = torch.empty(n, TOP_K, device=device)
    ids = torch.empty(n, TOP_K, device=device, dtype=torch.int32)
    route(raw, rstd, bias, w, ids)
    ref_w, ref_ids = ref_route(raw, rstd, bias)
    assert torch.equal(ids.long(), ref_ids)
    torch.testing.assert_close(w, ref_w, rtol=1e-6, atol=1e-7)


def test_route_strided_rows(device):
    """``raw`` as a column slice of a wider activation buffer (how the LM passes it)."""
    from zonos3.kernels.router import route

    n = 9
    g = _gen(device, 9)
    wide = torch.randn(n, 10240, device=device, generator=g).bfloat16()
    raw = wide[:, : LATENT + EXPERTS]
    rstd = torch.rand(n, device=device, generator=g) + 0.5
    bias = torch.randn(EXPERTS, device=device, generator=g) * 0.1
    w = torch.empty(n, TOP_K, device=device)
    ids = torch.empty(n, TOP_K, device=device, dtype=torch.int32)
    route(raw, rstd, bias, w, ids)
    ref_w, ref_ids = ref_route(raw, rstd, bias)
    assert torch.equal(ids.long(), ref_ids)
    torch.testing.assert_close(w, ref_w, rtol=1e-6, atol=1e-7)


# ------------------------------------------------------------------------------------------- sort_routes
@pytest.mark.parametrize(
    "n,experts", [(1, 256), (97, 256), (1024, 256), (300, 5), (1, 16), (97, 16), (1024, 16)]
)
def test_sort_routes(device, n, experts):
    from zonos3.kernels.experts import num_tiles
    from zonos3.kernels.experts_mma import sort_routes

    g = _gen(device, n + experts)
    ids = torch.randint(0, experts, (n, TOP_K), device=device, generator=g, dtype=torch.int32)
    t = num_tiles(n, TOP_K, experts)
    order = torch.full((TOP_K * n,), -1, device=device, dtype=torch.int32)
    te, ts, tr = (torch.full((t,), -7, device=device, dtype=torch.int32) for _ in range(3))
    sort_routes(ids, order, te, ts, tr)
    ref_order, ref_tiles = ref_sort(ids.cpu(), t)
    assert order.tolist() == ref_order
    assert list(zip(te.tolist(), ts.tolist(), tr.tolist())) == ref_tiles


# ------------------------------------------------------------------------------------------- expert paths
def run_fma(raw, ids, w, weights, act, y):
    from zonos3.kernels.experts import expert_down, expert_up

    w13, s13, w2, s2 = weights
    expert_up(raw, ids, w13, s13, act)
    expert_down(act, ids, w, w2, s2, y)


def run_mma(raw, ids, w, weights, act, y, ws):
    from zonos3.kernels.experts import num_tiles
    from zonos3.kernels.experts_mma import expert_down_mma, expert_up_mma, route_sum, sort_routes

    w13, s13, w2, s2 = weights
    n = raw.shape[0]
    t = num_tiles(n)
    te, ts, tr = ws.tile_expert[:t], ws.tile_start[:t], ws.tile_rows[:t]
    order, yr = ws.order[: TOP_K * n], ws.yr[: TOP_K * n]
    sort_routes(ids, order, te, ts, tr)
    expert_up_mma(raw, order, te, ts, tr, w13, s13, act)
    expert_down_mma(act, order, te, ts, tr, w, w2, s2, yr)
    route_sum(yr, y)


@pytest.mark.parametrize("n", [1, 16, 96, 97, 1024])
def test_expert_paths(device, weights, ws, n):
    w13, s13, w2, s2 = weights
    raw, ids, w = routing(n, device, seed=n)
    act_ref = ref_up(raw, ids, w13, s13)

    act_f = torch.empty(TOP_K * n, HIDDEN, device=device, dtype=torch.bfloat16)
    act_m = torch.empty_like(act_f)
    y_f = torch.empty(n, LATENT, device=device, dtype=torch.bfloat16)
    y_m = torch.empty_like(y_f)
    run_fma(raw, ids, w, weights, act_f, y_f)
    run_mma(raw, ids, w, weights, act_m, y_m, ws)

    assert_ulps(act_f, act_ref, 1)
    assert_ulps(act_m, act_ref, 1)
    assert_ulps(act_f, act_m, 1)
    # Each down kernel against the oracle on its own (bf16) intermediate, then both down kernels on the same one.
    assert_ulps(y_f, ref_down(act_f, ids, w, w2, s2), 1)
    assert_ulps(y_m, ref_down(act_m, ids, w, w2, s2), 1)
    from zonos3.kernels.experts import expert_down

    y_fm = torch.empty_like(y_f)
    expert_down(act_m, ids, w, w2, s2, y_fm)
    assert_ulps(y_fm, y_m, 1)


@pytest.mark.parametrize("experts", [16, 256])
@pytest.mark.parametrize("n", [4, 200])
def test_expert_ffn_graph(device, weights, n, experts):
    """``expert_ffn`` (route + either path) vs the oracle, eager and replayed from a CUDA graph; ``raw`` is a
    column slice of a wider buffer as in the LM."""
    from zonos3.kernels.experts import ExpertWorkspace, expert_ffn

    w13, s13, w2, s2 = weights
    if experts < E_TEST:
        w13, w2 = w13[:experts], w2[:experts]
        s13, s2 = (None, None) if s13 is None else (s13[:experts], s2[:experts])
    ws = ExpertWorkspace(256, device, hidden=HIDDEN, latent=LATENT, top_k=TOP_K, experts=experts)
    g = _gen(device, 11 + n)
    wide = torch.randn(n, 10240, device=device, generator=g).bfloat16()
    raw = wide[:, : LATENT + experts]
    rstd = torch.rand(n, device=device, generator=g) + 0.5
    bias = torch.randn(experts, device=device, generator=g) * 0.1
    bias[E_TEST:] = 1e4  # only the experts that have test weights are ever selected
    rw, rids = ref_route(raw, rstd, bias)
    act_ref = ref_up(raw, rids.int(), w13, s13)

    for fma_rows in (0, 1 << 20):
        y = torch.empty(n, LATENT, device=device, dtype=torch.bfloat16)
        expert_ffn(raw, rstd, bias, w13, s13, w2, s2, ws, y, fma_rows=fma_rows)
        assert torch.equal(ws.ids[:n].long(), rids)
        torch.testing.assert_close(ws.w[:n], rw, rtol=1e-6, atol=1e-7)
        act = ws.act[: TOP_K * n]
        assert_ulps(act, act_ref, 1)
        assert_ulps(y, ref_down(act, rids.int(), rw, w2, s2), 1)

        y_graph = torch.zeros_like(y)
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            expert_ffn(raw, rstd, bias, w13, s13, w2, s2, ws, y_graph, fma_rows=fma_rows)
        torch.cuda.current_stream().wait_stream(stream)
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph):
            expert_ffn(raw, rstd, bias, w13, s13, w2, s2, ws, y_graph, fma_rows=fma_rows)
        y_graph.zero_()
        graph.replay()
        torch.cuda.synchronize()
        assert torch.equal(y_graph, y)
