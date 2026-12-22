"""Verification 0: the CuTe DSL stack compiles and launches the reused kernels on this host."""

from __future__ import annotations

import pytest
import torch

from conftest import assert_ulps

pytestmark = pytest.mark.gpu


def test_skinny_gemm_and_graph(device):
    from zonos3.kernels.skinny_gemm import shape_dynamic_skinny_gemm

    g = torch.Generator(device=device).manual_seed(0)
    a = torch.randn(1, 2560, device=device, dtype=torch.bfloat16, generator=g)
    w = torch.randn(896, 2560, device=device, dtype=torch.bfloat16, generator=g) * 0.02
    ref = a.float() @ w.float().T
    out = shape_dynamic_skinny_gemm(a, w)
    assert_ulps(out, ref, 2)

    out_static = torch.empty_like(out)
    shape_dynamic_skinny_gemm(a, w, out=out_static)  # warm
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        shape_dynamic_skinny_gemm(a, w, out=out_static)
    a.copy_(torch.randn(1, 2560, device=device, dtype=torch.bfloat16, generator=g))
    graph.replay()
    torch.cuda.synchronize()
    assert_ulps(out_static, a.float() @ w.float().T, 2)


def test_quack_gemm(device):
    from quack.gemm_interface import gemm

    g = torch.Generator(device=device).manual_seed(1)
    a = torch.randn(64, 2560, device=device, dtype=torch.bfloat16, generator=g)
    w = torch.randn(9264, 2560, device=device, dtype=torch.bfloat16, generator=g) * 0.02
    out = gemm(a, w.mT, tuned=False)
    assert out.shape == (64, 9264)
    assert_ulps(out, a.float() @ w.float().T, 2)


def _paged(k_rows: list[torch.Tensor], page: int, n_pages: int, device):
    """Scatter per-sequence K rows [L,4,128] into a shuffled page pool."""
    pool = torch.zeros(n_pages, page, 4, 128, device=device, dtype=torch.bfloat16)
    perm = torch.randperm(n_pages, generator=torch.Generator().manual_seed(3)).tolist()
    max_pages = max((r.shape[0] + page - 1) // page for r in k_rows)
    table = torch.zeros(len(k_rows), max_pages, dtype=torch.int32)
    for b, r in enumerate(k_rows):
        for p in range((r.shape[0] + page - 1) // page):
            pid = perm.pop()
            table[b, p] = pid
            chunk = r[p * page:(p + 1) * page]
            pool[pid, : chunk.shape[0]] = chunk
    return pool, table.to(device)


def _sdpa(q, k, v):
    """q [Lq,32,128], k/v [Lk,4,128]; causal aligned at the end."""
    lq, lk = q.shape[0], k.shape[0]
    mask = torch.ones(lq, lk, dtype=torch.bool, device=q.device).tril(lk - lq)
    o = torch.nn.functional.scaled_dot_product_attention(
        q.transpose(0, 1).float(),
        k.transpose(0, 1).float().repeat_interleave(8, 0),
        v.transpose(0, 1).float().repeat_interleave(8, 0),
        attn_mask=mask,
        scale=128**-0.5,
    )
    return o.transpose(0, 1)


def test_flash_attn_paged(device):
    from flash_attn.cute.interface import _flash_attn_fwd

    torch.manual_seed(2)
    lens = [1, 130, 300, 77]
    news = [1, 5, 40, 77]  # new query rows per sequence (varlen); decode uses 1
    ks = [torch.randn(n, 4, 128, device=device, dtype=torch.bfloat16) for n in lens]
    vs = [torch.randn(n, 4, 128, device=device, dtype=torch.bfloat16) for n in lens]
    pool_k, table = _paged(ks, 128, 16, device)
    pool_v, _ = _paged(vs, 128, 16, device)
    seqused = torch.tensor(lens, dtype=torch.int32, device=device)

    q = torch.randn(len(lens), 1, 32, 128, device=device, dtype=torch.bfloat16)
    out = _flash_attn_fwd(q, pool_k, pool_v, seqused_k=seqused, page_table=table,
                          softmax_scale=128**-0.5, causal=True, pack_gqa=True)[0]
    for b in range(len(lens)):
        torch.testing.assert_close(out[b].float(), _sdpa(q[b], ks[b], vs[b]), rtol=2e-2, atol=2e-2)

    qs = [torch.randn(n, 32, 128, device=device, dtype=torch.bfloat16) for n in news]
    cu = torch.tensor([0] + list(torch.tensor(news).cumsum(0)), dtype=torch.int32, device=device)
    out = _flash_attn_fwd(torch.cat(qs), pool_k, pool_v, cu_seqlens_q=cu, seqused_k=seqused,
                          page_table=table, max_seqlen_q=max(news), softmax_scale=128**-0.5,
                          causal=True, pack_gqa=True)[0]
    for b in range(len(lens)):
        torch.testing.assert_close(out[cu[b]:cu[b + 1]].float(), _sdpa(qs[b], ks[b], vs[b]),
                                   rtol=2e-2, atol=2e-2)


def delta_rule_reference(q, k, v, alpha, beta, state, scale):
    """Exact recurrence; q,k [T,H,D], v [T,HV,D], alpha/beta [T,HV], state [HV,V,K] (updated in place)."""
    t_len, hv = v.shape[0], v.shape[1]
    group = hv // q.shape[1]
    out = torch.empty(t_len, hv, v.shape[2], dtype=torch.float32, device=v.device)
    for t in range(t_len):
        kh = k[t].float().repeat_interleave(group, 0)
        qh = q[t].float().repeat_interleave(group, 0)
        s = state * alpha[t][:, None, None]
        pred = torch.einsum("hvk,hk->hv", s, kh)
        vn = (v[t].float() - pred) * beta[t][:, None]
        s = s + vn[:, :, None] * kh[:, None, :]
        state.copy_(s)
        out[t] = torch.einsum("hvk,hk->hv", s, qh) * scale
    return out


def test_delta_rule_pool(device):
    from zonos3.kernels.delta_rule import delta_rule_prefill_dsl_sm90

    torch.manual_seed(4)
    lens = [1, 70, 300]
    total = sum(lens)
    q = torch.nn.functional.normalize(torch.randn(total, 12, 128, device=device), dim=-1).bfloat16()
    k = torch.nn.functional.normalize(torch.randn(total, 12, 128, device=device), dim=-1).bfloat16()
    v = torch.randn(total, 24, 128, device=device).bfloat16()
    alpha = torch.rand(total, 24, device=device) * 0.2 + 0.8
    beta = torch.rand(total, 24, device=device)
    pool = torch.randn(6, 24, 128, 128, device=device) * 0.1
    slots = torch.tensor([4, 1, 3], dtype=torch.int32, device=device)
    cu = torch.tensor([0, 1, 71, 371], dtype=torch.int64, device=device)
    ref_pool = pool.clone()
    o = torch.empty_like(v)
    delta_rule_prefill_dsl_sm90(o, pool, q, k, v, pool, alpha, beta, cu, 128**-0.5, state_indices=slots)
    # The chunked kernel feeds the state to bf16 tensor-core MMAs, so it carries bf16 operand
    # rounding (relative error ~3e-3 already at T=1); compare relative Frobenius errors.
    for i in range(len(lens)):
        s = slice(int(cu[i]), int(cu[i + 1]))
        st = ref_pool[slots[i]].clone()
        ref = delta_rule_reference(q[s], k[s], v[s], alpha[s], beta[s], st, 128**-0.5)
        assert float((o[s].float() - ref).norm() / ref.norm()) < 5e-3
        assert float((pool[slots[i]] - st).norm() / st.norm()) < 5e-3
    untouched = [0, 2, 5]
    torch.testing.assert_close(pool[untouched], ref_pool[untouched], rtol=0, atol=0)
