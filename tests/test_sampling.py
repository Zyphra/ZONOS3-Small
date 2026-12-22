"""``sample`` / ``recent_push`` kernels and the host side in ``zonos3.sampling``.

The oracle is a torch transcription of vLLM-Omni's Zonos3 sampler (``apply_repetition_penalty`` and ``sample_codes``
of ``vllm_omni/model_executor/models/zonos3/sampling.py`` with the masking of ``zonos3_talker.py``), with the draw
replaced by the same inverse CDF on a given uniform and the candidate set capped at 128 (``kernels/sample.py``).
"""

from __future__ import annotations

import pytest
import torch

from zonos3.kernels.sample import AUDIO, TEXT, recent_push, sample
from zonos3.sampling import (
    AUDIO_DEFAULT, DRAWS, TEXT_DEFAULT, SamplerInputs, Sampling, Uniforms, pack_mask_bits,
)

pytestmark = pytest.mark.gpu

EOA, PAD = 4096, 4097


# ------------------------------------------------------------------------------------------------ oracle
def apply_repetition_penalty(logits, repetition_window, repetition_penalty):
    """Copied from vLLM-Omni ``zonos3/sampling.py``."""
    counts = torch.zeros_like(logits, dtype=torch.int32)
    counts.scatter_add_(-1, repetition_window.clamp(min=0), (repetition_window >= 0).to(torch.int32))
    penalty = repetition_penalty[:, None, None]
    penalized = torch.where(logits > 0, logits / penalty, logits * penalty)
    return torch.where(counts > 0, penalized, logits)


def oracle(logits, u, temperature, top_k, top_p, penalty, recent, allow_eoa, force, masks=None):
    m, c, v = logits.shape
    x = 15.0 * torch.tanh(logits.float() / 15.0)
    if c == AUDIO.columns:
        x[:, :, PAD:] = float("-inf")
        x[:, :, EOA] = torch.where(allow_eoa.bool(), x[:, :, EOA], float("-inf"))
        windows = recent.long().transpose(1, 2)  # [M, 6, 96]
        windows = windows.masked_fill(windows >= EOA, -1)
        windows = torch.cat([windows, torch.full((m, c - 6, windows.shape[2]), -1, device=x.device)], 1)
        x = apply_repetition_penalty(x, windows, penalty)
    elif masks is not None:
        x = x.masked_fill(~masks[:, None, :], float("-inf"))
    greedy = x.argmax(-1)
    scaled = x / temperature.clamp(min=1e-8)[:, None, None]
    values, indices = torch.sort(scaled, dim=-1, descending=True, stable=True)
    values, indices = values[..., :128], indices[..., :128]
    k = torch.where(top_k <= 0, 128, top_k.clamp(max=128))
    kept = torch.arange(128, device=x.device) < k[:, None, None]
    probs = torch.softmax(values.masked_fill(~kept, float("-inf")), dim=-1)
    before = probs.cumsum(-1) - probs
    probs = probs.masked_fill(before > top_p[:, None, None], 0.0)
    emptied = probs.sum(-1, keepdim=True) <= 0
    probs[..., :1] = torch.where(emptied, 1.0, probs[..., :1])
    target = u * probs.sum(-1)
    hit = (probs.cumsum(-1) > target[..., None]) & (probs > 0)
    pos = torch.arange(128, device=x.device)
    first = torch.where(hit, pos, 128).amin(-1)
    last = torch.where(probs > 0, pos, -1).amax(-1)
    choice = torch.where(first < 128, first, last)
    sampled = indices.gather(-1, choice[..., None])[..., 0]
    out = torch.where((temperature <= 0)[:, None], greedy, sampled)
    return torch.where(force >= 0, force, out)


# ------------------------------------------------------------------------------------------------ helpers
def audio_case(dev, gen, m, *, scale=4.0, ties=False):
    v = AUDIO.vocab
    if ties:
        logits = torch.randint(-3, 4, (m, 10, v), generator=gen).float()
    else:
        logits = torch.randn(m, 10, v, generator=gen) * scale
    recent = torch.randint(0, 4096, (m, 96, 6), generator=gen, dtype=torch.int32)
    recent[:, ::7] = -1
    recent[:, 1::11] = EOA                                  # stored codes >= 4096 are ignored
    recent[:, 10:20] = recent[:, 30:40]                     # repeated ids: penalised once
    # make some window ids the best (positive) and some the worst (negative) logits of their codebook
    for b in range(m):
        for cb in range(6):
            ids = recent[b, 40:60, cb].long().clamp(min=0)
            logits[b, cb, ids[:10]] = 9.0 + torch.rand(10, generator=gen)
            logits[b, cb, ids[10:]] = -2.0 - torch.rand(10, generator=gen)
    logits[:, :, PAD] = 30.0                                # never sampled
    logits[:, 3, EOA] = 30.0                                # sampled only where allowed
    temps = torch.tensor([0.0, 0.75, 1.0, 1.5, 0.3, 1e-9, 0.75, 2.0])
    top_ks = torch.tensor([0, 80, 1, 5, 128, 300, 80, 0], dtype=torch.int32)
    top_ps = torch.tensor([1.0, 0.69, 0.1, 0.0, 0.95, 1.0, 0.69, 0.5])
    pens = torch.tensor([2.4, 1.0, 2.4, 1.3, 0.7, 2.4, 2.4, 1.0])
    pick = torch.arange(m) % 8
    allow = torch.randint(0, 2, (m, 10), generator=gen, dtype=torch.uint8)
    force = torch.where(torch.rand(m, 10, generator=gen) < 0.1, torch.randint(0, 4097, (m, 10), generator=gen), -1)
    u = torch.rand(m, 10, generator=gen)
    args = dict(logits=logits.bfloat16(), u=u, temperature=temps[pick], top_k=top_ks[pick], top_p=top_ps[pick],
                penalty=pens[pick], recent=recent, allow_eoa=allow, force=force)
    return {k: t.to(dev) for k, t in args.items()}


def run_kernel(args, mask_bits, mask_id, recent_slots=None):
    m, c, _ = args["logits"].shape
    out = torch.full((m, c), -7, dtype=torch.int64, device=args["logits"].device)
    sample(args["logits"], args["u"], args["temperature"], args["top_k"], args["top_p"], args["penalty"],
           args["recent"], args["allow_eoa"], args["force"], mask_bits, mask_id, out, recent_slots=recent_slots)
    return out


def no_mask(dev, m, vocab):
    return (torch.zeros(1, -(-vocab // 32), dtype=torch.int32, device=dev),
            torch.full((m,), -1, dtype=torch.int32, device=dev))


# ------------------------------------------------------------------------------------------------ tests
@pytest.mark.parametrize("ties", [False, True])
def test_audio_matches_oracle(device, ties):
    gen = torch.Generator().manual_seed(1 + ties)
    total = 0
    for _ in range(12):
        args = audio_case(device, gen, 16, ties=ties)
        out = run_kernel(args, *no_mask(device, 16, AUDIO.vocab))
        ref = oracle(**args)
        assert torch.equal(out, ref), f"{int((out != ref).sum())} mismatches"
        sampled = args["force"] < 0
        assert not (out[sampled] == PAD).any()
        assert not ((out == EOA) & (args["allow_eoa"] == 0) & sampled).any()
        total += int(sampled.sum())
    assert total > 1500


def test_audio_eoa_and_pad(device):
    gen = torch.Generator().manual_seed(5)
    args = audio_case(device, gen, 8, scale=1.0)
    args["logits"].clamp_(-1.0, 1.0)
    args["top_p"][:] = 0.5                                  # EOA alone holds more than half of the mass
    args["logits"][:, :, EOA] = 40.0
    args["logits"][:, :, PAD] = 60.0
    args["temperature"][:] = 1.0
    args["force"][:] = -1
    args["allow_eoa"][:4] = 0
    args["allow_eoa"][4:] = 1
    out = run_kernel(args, *no_mask(device, 8, AUDIO.vocab))
    assert torch.equal(out, oracle(**args))
    assert (out[:4] != EOA).all() and (out[4:] == EOA).all() and (out != PAD).all()


def test_argmax_ties_lowest_index(device):
    logits = torch.zeros(2, 10, AUDIO.vocab, device=device)
    logits[:, :, 100] = 5.0
    logits[:, :, 50] = 5.0
    logits[:, :, 4000] = 5.0
    args = dict(logits=logits.bfloat16(), u=torch.rand(2, 10, device=device),
                temperature=torch.zeros(2, device=device), top_k=torch.zeros(2, dtype=torch.int32, device=device),
                top_p=torch.ones(2, device=device), penalty=torch.ones(2, device=device),
                recent=torch.full((2, 96, 6), -1, dtype=torch.int32, device=device),
                allow_eoa=torch.ones(2, 10, dtype=torch.uint8, device=device),
                force=torch.full((2, 10), -1, dtype=torch.int64, device=device))
    out = run_kernel(args, *no_mask(device, 2, AUDIO.vocab))
    assert (out == 50).all()
    args["recent"][:, 0, :] = 50                            # penalised (5 / 2.4) -> 100 is the max
    args["penalty"][:] = 2.4
    out = run_kernel(args, *no_mask(device, 2, AUDIO.vocab))
    assert (out[:, :6] == 100).all() and (out[:, 6:] == 50).all()


def test_text_matches_oracle(device):
    gen = torch.Generator().manual_seed(7)
    v = TEXT.vocab
    dense = torch.rand(v, generator=gen) < 0.9
    sparse = torch.zeros(v, dtype=torch.bool)
    sparse[torch.randperm(v, generator=gen)[:50]] = True    # fewer allowed ids than candidates
    masks = [dense, sparse, torch.ones(v, dtype=torch.bool)]
    mask_bits = pack_mask_bits(masks).to(device)
    m = 12
    for trial in range(6):
        logits = (torch.randn(m, 1, v, generator=gen) * 3).bfloat16()
        if trial % 2:
            logits = torch.randint(-2, 3, (m, 1, v), generator=gen).bfloat16()
        mask_id = torch.tensor([-1, 0, 1, 2] * 3, dtype=torch.int32)
        temps = torch.tensor([0.0, 0.7, 1.0, 1.3] * 3)
        top_k = torch.tensor([0, 0, 40, 1, 128, 7] * 2, dtype=torch.int32)
        top_p = torch.tensor([1.0, 0.9, 0.5, 1.0, 0.0, 0.8] * 2)
        force = torch.full((m, 1), -1, dtype=torch.int64)
        force[5, 0] = 123
        args = dict(logits=logits, u=torch.rand(m, 1, generator=gen), temperature=temps, top_k=top_k, top_p=top_p,
                    penalty=torch.full((m,), 2.4), recent=torch.zeros(1, 96, 6, dtype=torch.int32),
                    allow_eoa=torch.zeros(m, 1, dtype=torch.uint8), force=force)
        args = {k: t.to(device) for k, t in args.items()}
        out = run_kernel(args, mask_bits, mask_id.to(device))
        row_masks = torch.stack([masks[i] if i >= 0 else torch.ones(v, dtype=torch.bool) for i in mask_id.tolist()])
        ref = oracle(**args, masks=row_masks.to(device))
        assert torch.equal(out, ref), f"trial {trial}: {int((out != ref).sum())} mismatches"
        assert out[5, 0] == 123
        for i, mid in enumerate(mask_id.tolist()):
            if i != 5 and mid >= 0:
                assert masks[mid][int(out[i, 0])]


def test_recent_slots_and_push(device):
    gen = torch.Generator().manual_seed(11)
    args = audio_case(device, gen, 4)
    pool = torch.randint(-1, 4096, (9, 96, 6), generator=gen, dtype=torch.int32).to(device)
    slots = torch.tensor([7, 2, 0, 5], dtype=torch.int32, device=device)
    args["recent"] = pool[slots.long()].clone()
    direct = run_kernel(args, *no_mask(device, 4, AUDIO.vocab))
    pooled = run_kernel({**args, "recent": pool}, *no_mask(device, 4, AUDIO.vocab), recent_slots=slots)
    assert torch.equal(direct, pooled)

    rows = torch.randint(0, 4097, (4, 10), generator=gen).to(device)
    rows[0, 2] = EOA
    expect = pool.clone()
    for i, s in enumerate(slots.tolist()):
        new = torch.where(rows[i, :6] >= EOA, -1, rows[i, :6]).to(torch.int32)
        expect[s] = torch.cat([pool[s, 1:], new[None]])
    recent_push(pool, slots, rows)
    assert torch.equal(pool, expect)


def test_batch_independent(device):
    gen = torch.Generator().manual_seed(13)
    args = audio_case(device, gen, 8)
    batch = run_kernel(args, *no_mask(device, 8, AUDIO.vocab))
    for i in range(8):
        alone = run_kernel({k: t[i:i + 1] for k, t in args.items()}, *no_mask(device, 1, AUDIO.vocab))
        assert torch.equal(alone[0], batch[i])


def test_graph_replay_matches_eager(device):
    gen = torch.Generator().manual_seed(17)
    m, slots_total = 6, 8
    inputs = SamplerInputs("audio", 16, device)
    logits = torch.empty(m, 10, AUDIO.vocab, dtype=torch.bfloat16, device=device)
    pool = torch.full((slots_total, 96, 6), -1, dtype=torch.int32, device=device)
    mask_bits, _ = no_mask(device, m, AUDIO.vocab)
    out = torch.empty(m, 10, dtype=torch.int64, device=device)
    slots = [3, 0, 7, 5, 1, 6]
    streams = [Uniforms(100 + i) for i in range(m)]

    def fill(step):
        logits.copy_((torch.randn(m, 10, AUDIO.vocab, generator=gen) * 4).bfloat16())
        for i in range(m):
            force = [-1] * 10
            if step % 3 == i % 3:
                force[i] = 17
            inputs.set_audio(i, AUDIO_DEFAULT if i % 2 else Sampling(1.0, 0, 0.9, 1.5), streams[i].next()[:10],
                             force, [bool((step + i + c) % 2) for c in range(10)], slots[i])
        inputs.upload()

    def step():
        inputs.sample(logits, pool, mask_bits, out)
        recent_push(pool, inputs.slots[:m], out)

    fill(0)
    step()                                                  # compile outside the capture
    torch.cuda.synchronize()
    pool_start = pool.clone()
    graph = torch.cuda.CUDAGraph()
    with torch.cuda.graph(graph):
        step()
    pool.copy_(pool_start)

    eager_pool = pool_start.clone()
    for s in range(1, 6):
        fill(s)
        graph.replay()
        torch.cuda.synchronize()
        args = dict(logits=logits, u=inputs.u[:m], temperature=inputs.temperature[:m], top_k=inputs.top_k[:m],
                    top_p=inputs.top_p[:m], penalty=inputs.penalty[:m], recent=eager_pool,
                    allow_eoa=inputs.allow_eoa[:m], force=inputs.force[:m])
        eager = run_kernel(args, mask_bits, inputs.mask_id[:m], recent_slots=inputs.slots[:m])
        assert torch.equal(out, eager)
        ref = oracle(**{**args, "recent": eager_pool[inputs.slots[:m].long()]})
        assert torch.equal(out, ref)
        recent_push(eager_pool, inputs.slots[:m], eager)
        assert torch.equal(pool, eager_pool)
    assert (pool[slots, -5:, :] >= 0).any()


def test_sampler_inputs_fields(device):
    inputs = SamplerInputs("text", 4, device)
    inputs.set_text(2, Sampling(0.5, 7, 0.25, 1.0), 0.125, mask_id=1, force=-1)
    inputs.set_text(0, TEXT_DEFAULT, 0.5, force=99)
    inputs.upload()
    torch.cuda.synchronize()
    assert inputs.u.shape == (4, 1) and inputs.force.shape == (4, 1) and inputs.top_k.shape == (4,)
    assert inputs.temperature[[0, 2]].tolist() == [0.0, 0.5]
    assert inputs.top_k[2].item() == 7 and inputs.top_p[2].item() == 0.25 and inputs.u[2, 0].item() == 0.125
    assert inputs.mask_id[[0, 2]].tolist() == [-1, 1] and inputs.force[:, 0].tolist()[:3] == [99, 0, -1]
    with pytest.raises(RuntimeError):
        inputs.set_audio(0, AUDIO_DEFAULT, [0.0] * 10, [-1] * 10, [True] * 10, 0)


def test_pack_mask_bits():
    gen = torch.Generator().manual_seed(3)
    masks = [torch.rand(TEXT.vocab, generator=gen) < p for p in (0.1, 0.5, 0.99)] + [torch.ones(TEXT.vocab, dtype=torch.bool)]
    bits = pack_mask_bits(masks)
    assert bits.dtype == torch.uint32 and bits.shape == (4, TEXT.vocab // 32)
    words = bits.view(torch.int32).long() & 0xFFFFFFFF
    unpacked = ((words[:, :, None] >> torch.arange(32)) & 1).bool().flatten(1)[:, :TEXT.vocab]
    assert torch.equal(unpacked, torch.stack(masks))


def test_uniforms_reproducible():
    a, b, c = Uniforms(42), Uniforms(42), Uniforms(43)
    seq_a = [a.next() for _ in range(5)]
    assert seq_a == [b.next() for _ in range(5)]
    assert seq_a != [c.next() for _ in range(5)]
    assert all(len(d) == DRAWS == 11 and all(0.0 <= x < 1.0 for x in d) for d in seq_a)
    assert Uniforms.audio(seq_a[0]) == seq_a[0][:10] and Uniforms.text(seq_a[0]) == seq_a[0][10]
    assert Uniforms().seed != Uniforms().seed


def test_sampling_defaults():
    assert (AUDIO_DEFAULT.temperature, AUDIO_DEFAULT.top_k, AUDIO_DEFAULT.top_p,
            AUDIO_DEFAULT.repetition_penalty) == (0.75, 80, 0.69, 2.4)
    assert (TEXT_DEFAULT.temperature, TEXT_DEFAULT.top_k, TEXT_DEFAULT.top_p,
            TEXT_DEFAULT.repetition_penalty) == (0.0, 0, 1.0, 1.0)
    with pytest.raises(ValueError):
        Sampling(0.5, 10, 1.5)
