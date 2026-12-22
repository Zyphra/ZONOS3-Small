"""Fast LM (prefill, decode step, heads, snapshots, segments, graphs) against the stateless reference forward."""

from __future__ import annotations

import gc
from pathlib import Path

import pytest
import torch

from lm_fixture import SMALL, write_artifact
from zonos3 import prompt, safetensors
from zonos3.config import AUDIO, ASSISTANT, SYSTEM, TOKENS, USER
from zonos3.lm import AUDIO as K_AUDIO, TEXT as K_TEXT, LM, HeadRow, PrefillItem
from zonos3.sampling import TEXT_DEFAULT

pytestmark = pytest.mark.gpu
CFG = SMALL
CAP = CFG.loss_softcap


@pytest.fixture(scope="module")
def artifact(tmp_path_factory, device) -> Path:
    return write_artifact(tmp_path_factory.mktemp("small-lm"), experts=("q8", "bf16", "nvfp4"), quant_device=device)


def conversation(seed: int):
    """A TTS-like conversation: system/tts, one x=2 reference, user text, assistant, a closed span."""
    g = torch.Generator().manual_seed(seed)
    codes = lambda f: torch.randint(0, 4096, (f, 10), generator=g)  # noqa: E731
    text = lambda n: tuple(int(i) for i in torch.randint(4, 40964, (n,), generator=g))  # noqa: E731
    ops = [prompt.Text((SYSTEM, TOKENS["tts"], TOKENS["speaker:1"])), prompt.Text(text(5)),
           prompt.Text((AUDIO,)), prompt.Ctx(codes(9), 2), prompt.Text((USER,)), prompt.Text(text(7 + seed % 3)),
           prompt.Text((ASSISTANT, AUDIO)), prompt.Span(codes(6), closed=True)]
    rows = prompt.build_rows(ops)
    ref_rows = torch.randn(sum(s.rows for s in rows.ctx), CFG.dim, generator=g).bfloat16()
    return rows, ref_rows


def reference(artifact: Path, rows, ref_rows, precision="q8", device="cpu", dtype=torch.float32):
    from zonos3.reference import forward

    with safetensors.open(artifact / "lm_dense.safetensors") as d, \
            safetensors.open(artifact / f"lm_experts_{precision}.safetensors") as e:
        get = lambda n: d.read(n) if n in d else e.read(n)  # noqa: E731
        a, t = forward(get, CFG, rows, device, dtype=dtype, ref_rows=ref_rows.to(dtype))
        return a.float().cpu(), t.float().cpu()


def overrides(rows, ref_rows, lo, hi, device):
    idx = torch.cat([torch.arange(s.row, s.row + s.rows) for s in rows.ctx])
    m = (idx >= lo) & (idx < hi)
    if not bool(m.any()):
        return None, None
    return ref_rows[m].to(device), idx[m] - lo


def logits_of(lm: LM, hidden_rows: list[int]):
    """(audio [M,10,V], text [M,V]) softcapped fp32 logits of ``lm.hidden[hidden_rows]`` via the head graphs."""
    m = len(hidden_rows)
    rows = [HeadRow(slot=i, sampling=TEXT_DEFAULT, draws=[0.5] * 11, force=[-1] * 10, allow_eoa=[True] * 10)
            for i in range(m)]
    lm.heads.sample(K_AUDIO, hidden_rows, rows)
    audio = lm.heads.logits[K_AUDIO][:m].float().view(m, 10, -1).cpu()
    lm.heads.sample(K_TEXT, hidden_rows, [HeadRow(slot=i, sampling=TEXT_DEFAULT, draws=[0.5] * 11) for i in range(m)])
    text = lm.heads.logits[K_TEXT][:m].float().cpu()
    return CAP * torch.tanh(audio / CAP), CAP * torch.tanh(text / CAP)


def run(lm: LM, slot: int, rows, ref_rows, prefill_rows: int):
    """Prefill ``prefill_rows`` rows, then decode the rest one by one; logits after every consumed row from the
    prefill's last row on."""
    dev = lm.first.device
    n = int(rows.tokens.shape[0])
    ov, ov_rows = overrides(rows, ref_rows, 0, prefill_rows, dev)
    lm.prefill([PrefillItem(slot, rows.tokens[:prefill_rows], ov, ov_rows, want=True)])
    a, t = logits_of(lm, [0])
    audio, text = [a[0]], [t[0]]
    for r in range(prefill_rows, n):
        lm.step_prepare([slot], rows.tokens[r:r + 1])
        lm.step(1)
        a, t = logits_of(lm, [0])
        audio.append(a[0])
        text.append(t[0])
    return torch.stack(audio), torch.stack(text)


def free():
    gc.collect()
    torch.cuda.empty_cache()


def rel(ours, ref) -> float:
    return float((ours - ref).norm() / ref.norm())


def assert_close_logits(ours, ref, max_rel: float, agree: float):
    """Relative Frobenius error and argmax agreement (bf16 activations through 8 random layers drift a few %)."""
    r = rel(ours, ref)
    match = (ours.argmax(-1) == ref.argmax(-1)).float().mean().item()
    assert r <= max_rel and match >= agree, (r, match)


def test_prefill_and_step_vs_reference(artifact, device):
    """The engine is at least as close to the fp32 reference as the same reference run in bf16."""
    rows, ref_rows = conversation(0)
    ref_a, ref_t = reference(artifact, rows, ref_rows)
    bf_a, bf_t = reference(artifact, rows, ref_rows, device=device, dtype=torch.bfloat16)
    free()
    lm = LM.load(artifact, [device], "q8", max_streams=4, kv_pages=8, max_prefill_rows=128)
    n = int(rows.tokens.shape[0])
    p = n - 12
    a, t = run(lm, 0, rows, ref_rows, p)
    for ours, bf, ref in ((a, bf_a[p - 1:], ref_a[p - 1:]), (t, bf_t[p - 1:], ref_t[p - 1:])):
        assert rel(ours, ref) <= max(rel(bf, ref), 0.03), (rel(ours, ref), rel(bf, ref))
        agree = (ours.argmax(-1) == ref.argmax(-1)).float().mean().item()
        agree_bf = (bf.argmax(-1) == ref.argmax(-1)).float().mean().item()
        assert agree >= agree_bf - 0.1, (agree, agree_bf)
    # all rows in one prefill: the last row agrees with the decoded path
    lm.release(0)
    ov, ov_rows = overrides(rows, ref_rows, 0, n, device)
    lm.prefill([PrefillItem(1, rows.tokens, ov, ov_rows, want=True)])
    a2, t2 = logits_of(lm, [0])
    # two bf16 paths (chunked delta rule + tensor-core GEMMs vs recurrent decode), each ~3 % from fp32
    assert_close_logits(a2[0], a[-1], 0.08, 0.8)
    assert_close_logits(t2[0], t[-1], 0.08, 0.0)
    del lm
    free()


def test_snapshot_restore_and_batch(artifact, device):
    lm = LM.load(artifact, [device], "q8", max_streams=4, kv_pages=8, max_prefill_rows=128)
    convs = [conversation(s) for s in range(3)]
    rows, ref_rows = convs[0]
    n = int(rows.tokens.shape[0])
    p = n - 6
    base_a, base_t = run(lm, 0, rows, ref_rows, p)
    lm.release(0)
    # snapshot after the prefill, restore into another slot, continue
    ov, ov_rows = overrides(rows, ref_rows, 0, p, device)
    lm.prefill([PrefillItem(2, rows.tokens[:p], ov, ov_rows, want=False)])
    snap = lm.snapshot(2)
    lm.release(2)
    lm.restore(3, snap)
    a, t = [], []
    for r in range(p, n):
        lm.step_prepare([3], rows.tokens[r:r + 1])
        lm.step(1)
        x, y = logits_of(lm, [0])
        a.append(x[0])
        t.append(y[0])
    assert torch.equal(torch.stack(a), base_a[1:]) and torch.equal(torch.stack(t), base_t[1:])
    lm.release(3)
    # batch of three different conversations in one prefill + steps: stream 0 matches its solo run
    items = []
    for slot, (rw, rr) in enumerate(convs):
        ov, ov_rows = overrides(rw, rr, 0, p, device)
        items.append(PrefillItem(slot, rw.tokens[:p], ov, ov_rows, want=True))
    lm.prefill(items)
    for r in range(p, n):
        lm.step_prepare([0, 1, 2], torch.cat([rw.tokens[r:r + 1] for rw, _ in convs]))
        lm.step(3)
    x, y = logits_of(lm, [0])
    assert_close_logits(x[0], base_a[-1], 0.08, 0.8)
    assert_close_logits(y[0], base_t[-1], 0.08, 0.0)
    del lm
    free()


def test_graphs_and_segments(artifact, device):
    rows, ref_rows = conversation(1)
    n = int(rows.tokens.shape[0])
    p = n - 4
    lm = LM.load(artifact, [device], "q8", max_streams=2, kv_pages=8, max_prefill_rows=128)
    eager = run(lm, 0, rows, ref_rows, p)
    lm.release(0)
    lm.capture()
    lm.heads.capture()
    graphed = run(lm, 1, rows, ref_rows, p)
    assert torch.equal(eager[0], graphed[0]) and torch.equal(eager[1], graphed[1])
    del lm
    free()
    split = LM.load(artifact, [device, device], "q8", max_streams=2, kv_pages=8, max_prefill_rows=128)
    assert len(split.segments) == 2
    two = run(split, 0, rows, ref_rows, p)
    assert torch.equal(eager[0], two[0]) and torch.equal(eager[1], two[1])
    del split
    free()
    if torch.cuda.device_count() >= 2 and device == torch.device("cuda", 0):
        # two real devices: weights streamed to the second one, graphs captured on its own stream, heads on it
        cross = LM.load(artifact, [device, torch.device("cuda", 1)], "q8", max_streams=2, kv_pages=8,
                        max_prefill_rows=128)
        cross.capture()
        cross.heads.capture()
        two = run(cross, 0, rows, ref_rows, p)
        assert torch.equal(eager[0], two[0]) and torch.equal(eager[1], two[1])
        del cross
        free()


def test_nvfp4_prefill_step_and_graphs(artifact, device):
    """NVFP4 LM: small prefill (<=64, fused latent_up), grouped prefill (>=72), decode steps, and CUDA graphs."""
    rows, ref_rows = conversation(2)
    ref_a, ref_t = reference(artifact, rows, ref_rows, precision="nvfp4")
    bf_a, bf_t = reference(artifact, rows, ref_rows, precision="nvfp4", device=device, dtype=torch.bfloat16)
    free()

    lm = LM.load(artifact, [device], "nvfp4", max_streams=4, kv_pages=8, max_prefill_rows=128)
    n = int(rows.tokens.shape[0])
    p = n - 8
    eager_a, eager_t = run(lm, 0, rows, ref_rows, p)
    for ours, bf, ref in ((eager_a, bf_a[p - 1:], ref_a[p - 1:]), (eager_t, bf_t[p - 1:], ref_t[p - 1:])):
        assert rel(ours, ref) <= max(rel(bf, ref), 0.04), (rel(ours, ref), rel(bf, ref))
    lm.release(0)

    # CUDA graphs (covers both default and small-batch nvfp4_moe builds).
    lm.capture()
    lm.heads.capture()
    graphed_a, graphed_t = run(lm, 1, rows, ref_rows, p)
    assert torch.equal(eager_a, graphed_a) and torch.equal(eager_t, graphed_t)
    lm.release(1)

    # Grouped prefill path (>= 72 rows).
    g = torch.Generator().manual_seed(9)
    long_ops = [prompt.Text((SYSTEM, TOKENS["tts"])),
                prompt.Text(tuple(int(i) for i in torch.randint(4, 40964, (80,), generator=g)))]
    long_rows = prompt.build_rows(long_ops)
    long_ref_a, long_ref_t = reference(artifact, long_rows, torch.empty(0, CFG.dim), precision="nvfp4")
    lm.prefill([PrefillItem(0, long_rows.tokens, want=True)])
    la, lt = logits_of(lm, [0])
    assert_close_logits(la[0], long_ref_a[-1], 0.08, 0.8)
    assert_close_logits(lt[0], long_ref_t[-1], 0.08, 0.0)
    del lm
    free()
