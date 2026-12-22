"""GDN mixer kernels (decode step, prefill pipeline) against the exact fp32 recurrence."""

from __future__ import annotations

import pytest
import torch
import torch.nn.functional as F

from conftest import assert_ulps

pytestmark = pytest.mark.gpu

H, HV, D = 12, 24, 128
QK, VD = H * D, HV * D
CONV = 2 * QK + VD
MIXED = CONV + VD + 2 * HV


# ----------------------------------------------------------------------------- oracle


def _l2norm(x, eps=1e-6):
    return x * torch.rsqrt((x * x).sum(-1, keepdim=True) + eps)


def gdn_reference(mixed, pos0, ring, state, w):
    """Exact fp32 GDN mixer core for one sequence continuing at position ``pos0``.

    Math of ``lingua/apps/zonos/cpu_reference.py:gdn_reference_core`` (state ``[HV, K, V]``, value head ``h``
    reads key head ``h // 2``), with the causal convolution's history taken from ``ring`` (``[4, 6144]``,
    entry ``p & 3`` = input at position ``p``; positions < 0 are zero). Returns the pre-``wo`` output
    ``[T, 3072]`` fp32, the final state and the ring after storing every row (both new tensors).
    """
    T = mixed.shape[0]
    x = mixed.float()
    hist = torch.stack([
        ring[(pos0 - 3 + j) & 3].float() if pos0 - 3 + j >= 0 else torch.zeros(CONV, device=x.device)
        for j in range(3)
    ])
    seg = torch.cat([hist, x[:, :CONV]]).t().unsqueeze(0)  # [1, C, T+3]
    conv = F.silu(F.conv1d(seg, w["conv_w"].unsqueeze(1), groups=CONV)[0].t())  # [T, C]
    q, k, v = conv.split([QK, QK, VD], dim=-1)
    q = _l2norm(q.reshape(T, H, D)).repeat_interleave(HV // H, 1)
    k = _l2norm(k.reshape(T, H, D)).repeat_interleave(HV // H, 1)
    v = v.reshape(T, HV, D)
    a, b = x[:, CONV + VD:CONV + VD + HV], x[:, CONV + VD + HV:]
    beta = torch.sigmoid(b)
    g = -w["A_log"].exp() * F.softplus(a + w["dt_bias"])
    s = state.clone()
    rows = []
    for t in range(T):
        s = s * g[t].exp()[:, None, None]
        v_new = (v[t] - torch.einsum("hkv,hk->hv", s, k[t])) * beta[t][:, None]
        s = s + torch.einsum("hk,hv->hkv", k[t], v_new)
        rows.append(torch.einsum("hkv,hk->hv", s, q[t]) * D**-0.5)
    o = torch.stack(rows)
    o = o * torch.rsqrt(o.pow(2).mean(-1, keepdim=True) + 1e-5) * w["out_weight"]
    z = x[:, CONV:CONV + VD].reshape(T, HV, D)
    out = (o * F.silu(z)).reshape(T, VD)
    new_ring = ring.clone()
    for t in range(T):
        new_ring[(pos0 + t) & 3] = mixed[t, :CONV]
    return out, s, new_ring


# ----------------------------------------------------------------------------- fixtures


def _weights(device, seed=0):
    g = torch.Generator(device="cpu").manual_seed(seed)
    w = {
        "conv_w": torch.randn(CONV, 4, generator=g) * 0.5,
        "A_log": torch.log(torch.empty(HV).uniform_(1.0, 16.0, generator=g)),
        "dt_bias": torch.log(torch.expm1(torch.empty(HV).uniform_(1e-3, 0.1, generator=g))),
        "out_weight": 1.0 + 0.1 * torch.randn(D, generator=g),
    }
    return {n: t.to(device) for n, t in w.items()}


def _mixed(rows, device, gen):
    m = torch.randn(rows, MIXED, generator=gen, device=device)
    m[:, CONV + VD:] *= 2.0  # a, b: decays from ~1 to fast
    return m.bfloat16()


def _rel(x, ref):
    return float((x.float() - ref.float()).norm() / ref.float().norm())


def _vmajor(s):  # oracle [.., K, V] <-> kernel [.., V, K]
    return s.transpose(-1, -2)


# ----------------------------------------------------------------------------- tests


def test_gdn_step_recurrence(device):
    from zonos3.kernels.gdn import gdn_step

    gen = torch.Generator(device=device).manual_seed(1)
    w = _weights(device)
    S = 5
    slots = [3, 0, 4]
    pos0 = [0, 5, 130]  # a fresh sequence and two continuing ones (distinct ring phases)
    state = torch.randn(S, HV, D, D, generator=gen, device=device) * 0.1
    state[3] = 0  # the fresh sequence starts from zero state
    ring = torch.randn(S, 4, CONV, generator=gen, device=device).bfloat16()
    steps = 64
    mixed = _mixed(steps * len(slots), device, gen).view(steps, len(slots), MIXED)

    refs = []
    for i, s in enumerate(slots):
        refs.append(gdn_reference(mixed[:, i], pos0[i], ring[s], _vmajor(state[s]), w))

    out = torch.empty(len(slots), VD, device=device, dtype=torch.bfloat16)
    slot_t = torch.tensor(slots, dtype=torch.int32, device=device)
    st, rg = state.clone(), ring.clone()
    for t in range(steps):
        pos_t = torch.tensor([p + t for p in pos0], dtype=torch.int32, device=device)
        gdn_step(mixed[t].contiguous(), pos_t, slot_t, w["conv_w"], rg, w["A_log"], w["dt_bias"], st,
                 w["out_weight"], out)
        for i in range(len(slots)):
            assert_ulps(out[i], refs[i][0][t], 1)
    for i, s in enumerate(slots):
        ref_s = _vmajor(refs[i][1])
        torch.testing.assert_close(st[s], ref_s, rtol=1e-4, atol=1e-6 * float(ref_s.abs().max()))
        assert torch.equal(rg[s], refs[i][2])
    untouched = [1, 2]
    assert torch.equal(st[untouched], state[untouched])
    assert torch.equal(rg[untouched], ring[untouched])


def _prefill(mixed, seqs, w, state, ring):
    """Run the prefill pipeline over packed sequences ``seqs = [(slot, pos0, length)]``."""
    from zonos3.kernels.delta_rule import delta_rule_prefill_dsl_sm90
    from zonos3.kernels.gdn import gdn_norm_gate, gdn_prefill_prep, gdn_ring_update

    device = mixed.device
    n = mixed.shape[0]
    row_slot, row_pos, row_start, row_end, cu = [], [], [], [], [0]
    for slot, p0, length in seqs:
        row_slot += [slot] * length
        row_pos += list(range(p0, p0 + length))
        row_start += [p0] * length
        row_end += [p0 + length] * length
        cu.append(cu[-1] + length)
    i32 = lambda xs: torch.tensor(xs, dtype=torch.int32, device=device)  # noqa: E731
    row_slot, row_pos, row_start, row_end = map(i32, (row_slot, row_pos, row_start, row_end))
    q = torch.empty(n, H, D, device=device, dtype=torch.bfloat16)
    k = torch.empty_like(q)
    v = torch.empty(n, HV, D, device=device, dtype=torch.bfloat16)
    alpha = torch.empty(n, HV, device=device)
    beta = torch.empty_like(alpha)
    o = torch.empty_like(v)
    out = torch.empty(n, VD, device=device, dtype=torch.bfloat16)
    gdn_prefill_prep(mixed, row_slot, row_pos, row_start, w["conv_w"], ring, w["A_log"], w["dt_bias"],
                     q, k, v, alpha, beta)
    delta_rule_prefill_dsl_sm90(o, state, q, k, v, state, alpha, beta,
                                torch.tensor(cu, dtype=torch.int64, device=device), D**-0.5,
                                state_indices=i32([s for s, _, _ in seqs]))
    gdn_ring_update(mixed, row_slot, row_pos, row_end, ring)
    gdn_norm_gate(o, mixed, w["out_weight"], out)
    return out


def test_gdn_prefill_pipeline(device):
    from zonos3.kernels.gdn import gdn_step

    gen = torch.Generator(device=device).manual_seed(2)
    w = _weights(device, seed=1)
    S = 5
    seqs = [(2, 0, 1), (0, 0, 2), (3, 40, 70), (1, 0, 300)]  # slot 3 continues from saved state and ring
    state = torch.zeros(S, HV, D, D, device=device)
    ring = torch.zeros(S, 4, CONV, device=device, dtype=torch.bfloat16)
    state[3] = torch.randn(HV, D, D, generator=gen, device=device) * 0.1
    ring[3] = torch.randn(4, CONV, generator=gen, device=device).bfloat16()
    state[4] = 1.0  # unused slot: must stay untouched
    ring[4] = 1.0
    extra = 5  # decode rows after the prefill of slot 3's sequence
    total = sum(n for _, _, n in seqs)
    mixed = _mixed(total + extra, device, gen)
    prefill_rows, tail = mixed[:total], mixed[total:]

    st, rg = state.clone(), ring.clone()
    out = _prefill(prefill_rows, seqs, w, st, rg)
    row = 0
    for slot, p0, length in seqs:
        ref_o, ref_s, ref_r = gdn_reference(prefill_rows[row:row + length], p0, ring[slot],
                                            _vmajor(state[slot]), w)
        assert _rel(out[row:row + length], ref_o) < 5e-3
        assert _rel(st[slot], _vmajor(ref_s)) < 5e-3
        end = p0 + length
        for p in range(end - 4, end):  # the last three inputs stored, the entry before them untouched
            e = p & 3
            assert torch.equal(rg[slot, e], ref_r[e] if p >= end - 3 and p >= p0 else ring[slot, e])
        row += length
    assert torch.equal(st[4], state[4]) and torch.equal(rg[4], ring[4])

    # gdn_step continuing after the prefill equals gdn_step over the whole sequence.
    slot, p0, length = seqs[2]
    lo = sum(n for _, _, n in seqs[:2])
    seq_rows = torch.cat([prefill_rows[lo:lo + length], tail])
    st_b, rg_b = state.clone(), ring.clone()
    slot_t = torch.tensor([slot], dtype=torch.int32, device=device)
    o1 = torch.empty(1, VD, device=device, dtype=torch.bfloat16)
    outs_a, outs_b = [], []
    for t in range(length + extra):
        pos_t = torch.tensor([p0 + t], dtype=torch.int32, device=device)
        if t >= length:
            gdn_step(seq_rows[t:t + 1], pos_t, slot_t, w["conv_w"], rg, w["A_log"], w["dt_bias"], st,
                     w["out_weight"], o1)
            outs_a.append(o1.clone())
        gdn_step(seq_rows[t:t + 1], pos_t, slot_t, w["conv_w"], rg_b, w["A_log"], w["dt_bias"], st_b,
                 w["out_weight"], o1)
        if t >= length:
            outs_b.append(o1.clone())
    assert _rel(torch.cat(outs_a), torch.cat(outs_b)) < 5e-3
    assert _rel(st[slot], st_b[slot]) < 5e-3
    assert torch.equal(rg[slot], rg_b[slot])


def test_gdn_step_graph_replay(device):
    from zonos3.kernels.gdn import gdn_step

    gen = torch.Generator(device=device).manual_seed(3)
    w = _weights(device, seed=2)
    S, B = 4, 3
    state = torch.randn(S, HV, D, D, generator=gen, device=device) * 0.1
    ring = torch.randn(S, 4, CONV, generator=gen, device=device).bfloat16()
    mixed = _mixed(B, device, gen)
    pos = torch.tensor([7, 2, 300], dtype=torch.int32, device=device)
    slots = torch.tensor([2, 0, 3], dtype=torch.int32, device=device)
    out = torch.empty(B, VD, device=device, dtype=torch.bfloat16)

    st, rg = state.clone(), ring.clone()
    gdn_step(mixed, pos, slots, w["conv_w"], rg, w["A_log"], w["dt_bias"], st, w["out_weight"], out)
    eager = (out.clone(), st.clone(), rg.clone())

    st.copy_(state)
    rg.copy_(ring)
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        gdn_step(mixed, pos, slots, w["conv_w"], rg, w["A_log"], w["dt_bias"], st, w["out_weight"], out)
    st.copy_(state)
    rg.copy_(ring)
    out.zero_()
    graph.replay()
    torch.cuda.synchronize()
    assert torch.equal(out, eager[0])
    assert torch.equal(st, eager[1])
    assert torch.equal(rg, eager[2])
