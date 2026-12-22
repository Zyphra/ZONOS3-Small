"""Full-model parity: the fast LM on a converted checkpoint against the training model's fp32 goldens.

Runs only with ``Z3_ARTIFACT`` (converted artifact) and ``Z3_GOLDENS`` (``tools/make_goldens.py`` full mode for the
same step) set. Each golden conversation is prefilled through its last reference row (prefill path, reference rows
from ``refcomp_rows``), then decoded row by row (graph path); logits after every row are compared with the goldens
at distribution level: bf16 activations through 48 layers flip near-tied router choices, so exact logits differ.
"""

from __future__ import annotations

import gc
import os
from pathlib import Path

import pytest
import torch

from zonos3 import prompt, safetensors
from zonos3.lm import AUDIO as K_AUDIO, TEXT as K_TEXT, LM, HeadRow, PrefillItem
from zonos3.refcomp import refcomp_rows
from zonos3.sampling import TEXT_DEFAULT

ARTIFACT, GOLDENS = os.environ.get("Z3_ARTIFACT"), os.environ.get("Z3_GOLDENS")
pytestmark = [pytest.mark.gpu,
              pytest.mark.skipif(not (ARTIFACT and GOLDENS), reason="set Z3_ARTIFACT and Z3_GOLDENS")]
PAD_AUDIO, PAD_TEXT = 4097, 41088


def logits_of(lm: LM, cap: float):
    row = HeadRow(slot=0, sampling=TEXT_DEFAULT, draws=[0.5] * 11, force=[-1] * 10, allow_eoa=[True] * 10)
    lm.heads.sample(K_AUDIO, [0], [row])
    audio = lm.heads.logits[K_AUDIO][:1].float().view(10, -1).cpu()
    lm.heads.sample(K_TEXT, [0], [HeadRow(slot=0, sampling=TEXT_DEFAULT, draws=[0.5] * 11)])
    text = lm.heads.logits[K_TEXT][0].float().cpu()
    return cap * torch.tanh(audio / cap), cap * torch.tanh(text / cap)


def engine_logits(lm: LM, conv: dict, refcomp: dict):
    tokens = conv["tokens"]
    ctx = [prompt.CtxSeg(c["codes"], c["row"], c["rows"], c["x"]) for c in conv["ctx"]]
    dev = lm.first.device
    first = max((s.row + s.rows for s in ctx), default=1)
    ov = ov_rows = None
    if ctx:
        ov = refcomp_rows(refcomp, [(s.codes, s.x) for s in ctx], lm.cfg, dev, rope=lm.first.rope)
        ov_rows = torch.cat([torch.arange(s.row, s.row + s.rows) for s in ctx])
    lm.prefill([PrefillItem(0, tokens[:first], ov, ov_rows, want=True)])
    audio, text = [], []
    for r in range(first, tokens.shape[0] + 1):
        a, t = logits_of(lm, lm.cfg.loss_softcap)
        audio.append(a)
        text.append(t)
        if r < tokens.shape[0]:
            lm.step_prepare([0], tokens[r:r + 1])
            lm.step(1)
    lm.release(0)
    return first - 1, torch.stack(audio), torch.stack(text)


@pytest.fixture(scope="module")
def goldens():
    g = Path(GOLDENS)
    return torch.load(g / "inputs.pt", weights_only=False), torch.load(g / "logits.pt", weights_only=False)


@pytest.mark.parametrize("precision,devices", [("q8", (0,)), ("q8", (0, 1)), ("bf16", (0, 1))])
def test_engine_matches_goldens(goldens, precision, devices):
    if torch.cuda.device_count() < len(devices):
        pytest.skip(f"needs {len(devices)} GPUs")
    inputs, gold = goldens
    art = Path(ARTIFACT)
    lm = LM.load(art, devices, precision, max_streams=2, kv_pages=64)
    with safetensors.open(art / "refcomp.safetensors") as f:
        refcomp = {k: f.read(k).to(lm.first.device) for k in f.keys()}
    cu = inputs["cu_seqlens"].tolist()
    text_hit = text_n = audio_hit = audio_n = sure_hit = sure_n = 0
    kl_sum = 0.0
    for c, conv in enumerate(inputs["conversations"]):
        lo = cu[c]
        start, audio, text = engine_logits(lm, conv, refcomp)
        n = conv["tokens"].shape[0]
        ga = gold["audio"][lo + start:lo + n].float()
        gt = gold["text"][lo + start:lo + n].float()
        # targets: the next row's tokens (the last row has none)
        nxt = conv["tokens"][start + 1:n]
        audio, text, ga, gt = audio[:-1], text[:-1], ga[:-1], gt[:-1]
        tmask = nxt[:, 10] != PAD_TEXT
        text_hit += int((text.argmax(-1) == gt.argmax(-1))[tmask].sum())
        text_n += int(tmask.sum())
        amask = nxt[:, :10] != PAD_AUDIO                                     # [R, 10] rows that predict a code
        V = ga.shape[-1]
        pg = torch.log_softmax(ga, -1)
        po = torch.log_softmax(audio[..., :V], -1)
        pe = pg.exp()
        kl = torch.where(pe > 0, pe * (pg - po), 0.0).sum(-1)               # KL(gold || ours) [R, 10]
        kl_sum += float(kl[amask].sum())
        hit = audio[..., :V].argmax(-1) == ga.argmax(-1)
        audio_hit += int(hit[amask].sum())
        audio_n += int(amask.sum())
        sure = amask & (pe.amax(-1) >= 0.5)                                 # the golden is confident
        sure_hit += int(hit[sure].sum())
        sure_n += int(sure.sum())
    del lm
    gc.collect()
    torch.cuda.empty_cache()
    text_agree, kl_mean = text_hit / text_n, kl_sum / audio_n
    print(f"{precision} {devices}: text argmax {text_agree:.4f} over {text_n} rows; audio mean KL {kl_mean:.4f} nats, "
          f"argmax {audio_hit / audio_n:.4f} over {audio_n} code positions, {sure_hit / sure_n:.4f} over the "
          f"{sure_n} with golden top-1 probability >= 0.5")
    # residual codebooks are near-flat, so plain argmax flips on ties: gate on KL and on the confident positions
    assert text_agree >= 0.97
    assert kl_mean <= 0.05 and sure_hit / sure_n >= 0.97
