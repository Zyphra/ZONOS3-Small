"""Owned per-row kernels (embed, AttnRes, attention prep/gate, elementwise) and FA4 paged attention vs
torch oracles at the model's shapes."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Optional

import pytest
import torch
import torch.nn.functional as F

from conftest import assert_ulps

pytestmark = pytest.mark.gpu

D = 2560
H, KVH, HD = 32, 4, 128
PAGE = 128
EPS = 1e-5


def block_attnres_reference(
    completed_blocks: Optional[torch.Tensor],
    partial_block: torch.Tensor,
    query: torch.Tensor,
    norm_eps: float,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Copied from lingua apps/zonos/block_attnres_triton.py:33-56."""
    partial_source = partial_block.unsqueeze(0)
    sources = (
        partial_source
        if completed_blocks is None
        else torch.cat((completed_blocks, partial_source), dim=0)
    )
    keys = F.rms_norm(
        sources,
        (sources.shape[-1],),
        weight=None,
        eps=norm_eps,
    )
    logits = torch.sum(keys * query, dim=-1, dtype=torch.float32)
    weights = torch.softmax(logits, dim=0).to(dtype=sources.dtype)
    mixed = torch.sum(sources * weights.unsqueeze(-1), dim=0)
    return mixed, sources


def rope_table(length: int, theta: float = 10000.0) -> torch.Tensor:
    """Training's table: inv = (theta ** (arange(0, 128, 2) / 128)) ** -1, phases = outer(t, inv)."""
    inv = (theta ** (torch.arange(0, HD, 2, dtype=torch.float32) / HD)) ** -1
    phases = torch.outer(torch.arange(length, dtype=torch.float32), inv)
    return torch.stack([phases.cos(), phases.sin()], -1)


def rope_reference(x: torch.Tensor, cs: torch.Tensor) -> torch.Tensor:
    """x [..., HD] fp32, cs [..., HD/2, 2]; interleaved pairs."""
    x0, x1 = x[..., 0::2], x[..., 1::2]
    c, s = cs[..., 0], cs[..., 1]
    return torch.stack([x0 * c - x1 * s, x0 * s + x1 * c], -1).flatten(-2)


# ------------------------------------------------------------------------------------------- embed_norm
def test_embed_norm(device):
    from zonos3.kernels.embed import embed_norm

    g = torch.Generator(device=device).manual_seed(0)
    e0 = torch.randn(4098, D, device=device, generator=g).bfloat16()
    e1 = torch.randn(4098, D, device=device, generator=g).bfloat16()
    et = torch.randn(41089, D, device=device, generator=g).bfloat16()
    override = torch.randn(5, D, device=device, generator=g).bfloat16() * 3
    n = 37
    rows = torch.randint(0, 4098, (n, 11), device=device, generator=g)
    rows[:, 10] = torch.randint(0, 41089, (n,), device=device, generator=g)
    rows[0, :] = torch.tensor([4097] * 10 + [41088])  # pad ids
    rows[1, 10] = 41088
    out = torch.empty(n, D, device=device, dtype=torch.bfloat16)

    for oi in (torch.full((n,), -1, dtype=torch.int32), torch.tensor([-1, 4, -1, 0] * 9 + [2], dtype=torch.int32)):
        oi = oi.to(device)
        embed_norm(rows, e0, e1, et, override[:1] if (oi < 0).all() else override, oi, out)
        s = e0[rows[:, 0]].float() + e1[rows[:, 1]].float() + et[rows[:, 10]].float()
        m = oi >= 0
        s[m] = override[oi[m].long()].float()
        ref = s * torch.rsqrt(s.pow(2).mean(-1, keepdim=True) + EPS)
        assert_ulps(out, ref, 1)


# ------------------------------------------------------------------------------------------- AttnRes
def test_bank_store_mix_norm(device):
    from zonos3.kernels.attnres import bank_store, mix_norm

    g = torch.Generator(device=device).manual_seed(1)
    n, nb, nq = 6, 12, 97
    queries = torch.randn(nq, D, device=device, generator=g) * 0.05
    bank = torch.zeros(n, nb, D, device=device)
    logits = torch.zeros(n, nb, nq, device=device)
    blocks = [torch.randn(n, D, device=device, generator=g).mul(1 + b).bfloat16() for b in range(nb)]
    for b in range(nb):
        bank_store(blocks[b], bank, logits, queries, b)
    ref_bank = torch.stack([x.float() for x in blocks], 1)
    assert torch.equal(bank, ref_bank)
    ref_logits = torch.einsum("nbd,qd->nbq", F.rms_norm(ref_bank.double(), (D,), eps=EPS), queries.double())
    torch.testing.assert_close(logits.double(), ref_logits, rtol=1e-5, atol=1e-5 * float(ref_logits.abs().max()))

    gain = torch.rand(D, device=device, generator=g) + 0.5
    out = torch.empty(n, D, device=device, dtype=torch.bfloat16)
    rstd = torch.empty(n, device=device)
    cases = [(0, 0), (0, 96), (1, 3), (12, 96), (12, 0)]
    cases += [(int(c), int(q)) for c, q in zip(torch.randint(0, 13, (12,), generator=torch.Generator().manual_seed(2)),
                                              torch.randint(0, 97, (12,), generator=torch.Generator().manual_seed(3)))]
    for n_completed, q_index in cases:
        partial = torch.randn(n, D, device=device, generator=g).mul(4).bfloat16()
        with_rstd = q_index % 2 == 1
        mix_norm(partial, bank, logits, queries, q_index, n_completed, gain, out, rstd if with_rstd else None)
        ref = torch.stack([
            block_attnres_reference(ref_bank[r, :n_completed] if n_completed else None, partial[r].float(),
                                    queries[q_index], EPS)[0]
            for r in range(n)
        ])
        ref = F.rms_norm(ref, (D,), weight=gain, eps=EPS)
        assert_ulps(out, ref, 1)
        if with_rstd:
            ref_rstd = torch.rsqrt(out.float().pow(2).mean(-1) + EPS)
            torch.testing.assert_close(rstd, ref_rstd, rtol=1e-6, atol=0)


# ------------------------------------------------------------------------------------------- attention
def _pool(n_pages: int, device, g):
    pool_k = torch.randn(n_pages, PAGE, KVH, HD, device=device, generator=g).bfloat16()
    pool_v = torch.randn(n_pages, PAGE, KVH, HD, device=device, generator=g).bfloat16()
    return pool_k, pool_v


def test_attn_prep(device):
    from zonos3.kernels.attention import attn_prep

    g = torch.Generator(device=device).manual_seed(4)
    slots_n, pages_per_slot, n_pages = 4, 4, 20
    perm = torch.randperm(n_pages, generator=torch.Generator().manual_seed(5))
    page_table = perm[: slots_n * pages_per_slot].view(slots_n, pages_per_slot).int().to(device)
    pool_k, pool_v = _pool(n_pages, device, g)
    keep_k, keep_v = pool_k.clone(), pool_v.clone()
    rope = rope_table(pages_per_slot * PAGE).to(device)
    pos = torch.tensor([0, 1, 127, 128, 300, 511, 5, 255, 256], dtype=torch.int32, device=device)
    slots = torch.tensor([0, 0, 1, 1, 2, 3, 3, 2, 0], dtype=torch.int32, device=device)
    n = pos.shape[0]
    raw = torch.randn(n, (H + 2 * KVH) * HD + H, device=device, generator=g).mul(2).bfloat16()
    temp_abs = torch.rand(H, device=device, generator=g) * 2 + 0.1
    q = torch.empty(n, H, HD, device=device, dtype=torch.bfloat16)
    gate = torch.empty(n, H, device=device)
    attn_prep(raw, temp_abs, rope, pos, slots, page_table, pool_k, pool_v, q, gate)

    r = raw.float()
    cs = rope[pos.long()][:, None]  # [n,1,64,2]
    rq = F.rms_norm(r[:, : H * HD].view(n, H, HD), (HD,), eps=1e-6) * temp_abs[:, None]
    rk = F.rms_norm(r[:, H * HD:(H + KVH) * HD].view(n, KVH, HD), (HD,), eps=1e-6)
    assert_ulps(q, rope_reference(rq, cs), 1)
    torch.testing.assert_close(gate, torch.sigmoid(r[:, -H:]), rtol=1e-6, atol=1e-7)

    page = page_table[slots.long(), (pos // PAGE).long()].long()
    off = (pos % PAGE).long()
    assert_ulps(pool_k[page, off], rope_reference(rk, cs), 1)
    assert torch.equal(pool_v[page, off], raw[:, (H + KVH) * HD:(H + 2 * KVH) * HD].view(n, KVH, HD))
    written = torch.zeros(n_pages, PAGE, dtype=torch.bool, device=device)
    written[page, off] = True
    assert torch.equal(pool_k[~written], keep_k[~written])
    assert torch.equal(pool_v[~written], keep_v[~written])


def test_head_gate(device):
    from zonos3.kernels.attention import head_gate

    g = torch.Generator(device=device).manual_seed(6)
    n = 11
    o = torch.randn(n, H, HD, device=device, generator=g).bfloat16()
    gate = torch.rand(n, H, device=device, generator=g)
    out = torch.empty(n, H * HD, device=device, dtype=torch.bfloat16)
    head_gate(o, gate, out)
    assert_ulps(out, (o.float() * gate[:, :, None]).flatten(1), 1)


def _sdpa(q, k, v):
    """q [Lq,32,128], k/v [Lk,4,128]; causal, last query aligned with the last key."""
    lq, lk = q.shape[0], k.shape[0]
    mask = torch.ones(lq, lk, dtype=torch.bool, device=q.device).tril(lk - lq)
    o = F.scaled_dot_product_attention(
        q.transpose(0, 1).float(),
        k.transpose(0, 1).float().repeat_interleave(H // KVH, 0),
        v.transpose(0, 1).float().repeat_interleave(H // KVH, 0),
        attn_mask=mask, scale=HD**-0.5,
    )
    return o.transpose(0, 1)


def _paged_sequences(lens, device, g):
    """Random K/V for sequences of ``lens`` rows in a shuffled pool; returns pool, table and dense rows."""
    max_pages = max(-(-n // PAGE) for n in lens)
    n_pages = sum(-(-n // PAGE) for n in lens) + 3
    pool_k, pool_v = _pool(n_pages, device, g)
    perm = torch.randperm(n_pages, generator=torch.Generator().manual_seed(7)).tolist()
    table = torch.zeros(len(lens), max_pages, dtype=torch.int32)
    for b, n in enumerate(lens):
        for p in range(-(-n // PAGE)):
            table[b, p] = perm.pop()
    table = table.to(device)
    dense = []
    for b, n in enumerate(lens):
        t = torch.arange(n, device=device)
        pages = table[b, t // PAGE].long()
        dense.append((pool_k[pages, t % PAGE], pool_v[pages, t % PAGE]))
    return pool_k, pool_v, table, dense


def test_attention_paged(device):
    from zonos3.kernels.attention import attention

    g = torch.Generator(device=device).manual_seed(8)
    lens = [1, 130, 300, 77, 256]
    pool_k, pool_v, table, dense = _paged_sequences(lens, device, g)
    seqused = torch.tensor(lens, dtype=torch.int32, device=device)

    q = torch.randn(len(lens), 1, H, HD, device=device, generator=g).bfloat16()
    out = attention(q, pool_k, pool_v, table, seqused)
    for b, (k, v) in enumerate(dense):
        torch.testing.assert_close(out[b].float(), _sdpa(q[b], k, v), rtol=2e-2, atol=2e-2)

    news = [1, 5, 40, 77, 129]
    qs = [torch.randn(m, H, HD, device=device, generator=g).bfloat16() for m in news]
    cu = torch.tensor([0, *torch.tensor(news).cumsum(0).tolist()], dtype=torch.int32, device=device)
    out = torch.empty(sum(news), H, HD, device=device, dtype=torch.bfloat16)
    attention(torch.cat(qs), pool_k, pool_v, table, seqused, cu_seqlens_q=cu, max_seqlen_q=max(news), out=out)
    for b, (k, v) in enumerate(dense):
        torch.testing.assert_close(out[cu[b]:cu[b + 1]].float(), _sdpa(qs[b], k, v), rtol=2e-2, atol=2e-2)


def test_attention_decode_graph(device):
    from zonos3.kernels.attention import attention

    g = torch.Generator(device=device).manual_seed(9)
    lens = [3, 200, 129]
    pool_k, pool_v, table, dense = _paged_sequences(lens, device, g)
    seqused = torch.tensor(lens, dtype=torch.int32, device=device)
    q = torch.randn(len(lens), 1, H, HD, device=device, generator=g).bfloat16()
    out = torch.empty_like(q)
    attention(q, pool_k, pool_v, table, seqused, out=out)  # compile + warm up
    torch.cuda.synchronize()
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        attention(q, pool_k, pool_v, table, seqused, out=out)
    # new queries, one more key row per sequence (the decode step wrote it), same graph
    q.copy_(torch.randn(q.shape, device=device, generator=g).bfloat16())
    seqused += 1
    lens = [n + 1 for n in lens]
    graph.replay()
    torch.cuda.synchronize()
    for b, n in enumerate(lens):
        t = torch.arange(n, device=device)
        pages = table[b, t // PAGE].long()
        ref = _sdpa(q[b], pool_k[pages, t % PAGE], pool_v[pages, t % PAGE])
        torch.testing.assert_close(out[b].float(), ref, rtol=2e-2, atol=2e-2)


# ------------------------------------------------------------------------------------------- elementwise
def test_pair_silu_mul(device):
    from zonos3.kernels.elementwise import pair_silu_mul

    g = torch.Generator(device=device).manual_seed(10)
    x = torch.randn(9, 10240, device=device, generator=g).mul(3).bfloat16()
    out = torch.empty(9, 5120, device=device, dtype=torch.bfloat16)
    pair_silu_mul(x, out)
    f = x.float()
    assert_ulps(out, f[:, 0::2] * F.silu(f[:, 1::2]), 1)


@pytest.mark.parametrize("dtype", [torch.bfloat16, torch.float32])
def test_gather_rows(device, dtype):
    from zonos3.kernels.elementwise import gather_rows

    src = torch.randn(16, D, device=device, generator=torch.Generator(device=device).manual_seed(12)).to(dtype)
    index = torch.tensor([15, 0, 7, 7, 3], dtype=torch.int32, device=device)
    out = torch.empty(5, D, device=device, dtype=dtype)
    gather_rows(src, index, out)
    assert torch.equal(out, src[index.long()])


# ------------------------------------------------------------------------------------------- graph chain
def test_graph_chain(device):
    """embed_norm → bank_store → mix_norm → linear captured in one CUDA graph replays to eager."""
    from zonos3.kernels.attnres import bank_store, mix_norm
    from zonos3.kernels.embed import embed_norm
    from zonos3.kernels.linear import linear

    g = torch.Generator(device=device).manual_seed(11)
    n = 3
    e0, e1 = (torch.randn(4098, D, device=device, generator=g).bfloat16() for _ in range(2))
    et = torch.randn(41089, D, device=device, generator=g).bfloat16()
    override = torch.randn(2, D, device=device, generator=g).bfloat16()
    queries = torch.randn(97, D, device=device, generator=g) * 0.05
    gain = torch.rand(D, device=device, generator=g) + 0.5
    w = torch.randn(896, D, device=device, generator=g).bfloat16() * D**-0.5
    rows = torch.randint(0, 4098, (n, 11), device=device, generator=g)
    oi = torch.tensor([-1, 1, -1], dtype=torch.int32, device=device)
    x = torch.empty(n, D, device=device, dtype=torch.bfloat16)
    bank = torch.zeros(n, 12, D, device=device)
    logits = torch.zeros(n, 12, 97, device=device)
    h = torch.empty_like(x)
    rstd = torch.empty(n, device=device)
    y = torch.empty(n, 896, device=device, dtype=torch.bfloat16)

    def chain():
        embed_norm(rows, e0, e1, et, override, oi, x)
        bank_store(x, bank, logits, queries, 0)
        mix_norm(x, bank, logits, queries, 1, 1, gain, h, rstd)
        linear(h, w, out=y)

    chain()
    torch.cuda.synchronize()
    eager = (y.clone(), h.clone(), rstd.clone(), logits.clone())
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        chain()
    for t in (y, h, rstd, logits, x, bank):
        t.zero_()
    graph.replay()
    torch.cuda.synchronize()
    for a, b in zip(eager, (y, h, rstd, logits)):
        assert torch.equal(a, b)


# ------------------------------------------------------------------------------------------- disk cache
_WARM = """
import torch
from zonos3.kernels import common
from zonos3.kernels.attention import _compile_gate, _compile_prep
from zonos3.kernels.attnres import _compile_mix, _compile_store
from zonos3.kernels.elementwise import _compile_gather_rows, _compile_pair_silu_mul
from zonos3.kernels.embed import _compile as _compile_embed
_compile_embed(2560)
_compile_store(2560, 12, 97)
_compile_mix(2560, 12, 97, True)
_compile_mix(2560, 12, 97, False)
_compile_prep(32, 4, 128, 128)
_compile_gate(32, 128)
_compile_pair_silu_mul(5120)
_compile_gather_rows(torch.bfloat16, 2560)
_compile_gather_rows(torch.float32, 2560)
print("".join(common.source_hash(m) for m in ("zonos3.kernels.attention", "zonos3.kernels.attnres",
                                               "zonos3.kernels.elementwise", "zonos3.kernels.embed")),
      common.compiles)
"""


def test_disk_cache(device):
    """A second process loads every kernel of these files from the disk cache without compiling."""
    root = Path(__file__).resolve().parent.parent
    env = {**os.environ, "PYTHONPATH": str(root)}

    def run():
        out = subprocess.run([sys.executable, "-c", _WARM], env=env, cwd=root, check=True,
                             capture_output=True, text=True).stdout.split()
        return out[-2], int(out[-1])

    # The cache key hashes the sources each kernel depends on: retry if one changed in between.
    for _ in range(3):
        (h1, _), (h2, compiles) = run(), run()
        if h1 == h2:
            break
    assert h1 == h2 and compiles == 0, (h1, h2, compiles)
