"""``kernels.linear``: skinny and quack paths on every dense shape of the model vs fp32 matmul."""

from __future__ import annotations

import pytest
import torch

from conftest import assert_ulps

pytestmark = pytest.mark.gpu

# (N, K) of every dense GEMM of Zonos3-Small
SHAPES = [
    (9264, 2560), (2560, 3072), (5152, 2560), (2560, 4096), (896, 2560),
    (2560, 640), (10240, 2560), (2560, 5120), (40980, 2560), (41088, 2560),
]
SKINNY_ROWS = (1, 2, 16)
QUACK_ROWS = (17, 1024)


@pytest.fixture
def skinny_table():
    """Force the skinny kernel (its default per-shape config) for every shape at SKINNY_ROWS."""
    from zonos3.kernels import linear as L
    from zonos3.kernels.skinny_gemm import ShapeDynamicSkinnyGemm

    saved = dict(L.TUNING["gemm"])
    table = {}
    for n, k in SHAPES:
        table[f"{n}x{k}"] = {}
        for m in SKINNY_ROWS:
            c = ShapeDynamicSkinnyGemm._config(m, n, k)
            table[f"{n}x{k}"][str(m)] = ["skinny", c.block_size, c.outputs_per_block, c.k_unroll, c.vector_width]
    L.set_gemm_table(table)
    yield L
    L.set_gemm_table(saved)


@pytest.mark.parametrize("n,k", SHAPES, ids=[f"{n}x{k}" for n, k in SHAPES])
def test_linear_shapes(device, skinny_table, n, k):
    L = skinny_table
    g = torch.Generator(device=device).manual_seed(n + k)
    w = torch.randn(n, k, device=device, dtype=torch.bfloat16, generator=g) * k**-0.5
    for m in SKINNY_ROWS + QUACK_ROWS:
        assert (L.plan(m, n, k) is None) == (m in QUACK_ROWS and n % 8 == 0)  # N=40980: skinny chunks
        x = torch.randn(m, k, device=device, dtype=torch.bfloat16, generator=g)
        res = torch.randn(m, n, device=device, dtype=torch.bfloat16, generator=g)
        ref = x.float() @ w.float().T
        out = L.linear(x, w)
        assert_ulps(out, ref, 2)
        out.fill_(float("nan"))
        L.linear(x, w, residual=res, out=out)
        ref += res.float()
        assert_ulps(out, ref, 2)
        del x, res, ref, out
    del w
    torch.cuda.empty_cache()

