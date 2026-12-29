"""Generation programs: AudioSpan EOA rule, TextOnce, StreamedTTS rows vs the streamed-layout goldens."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
import torch

from zonos3.config import END, EOS, TOKENS
from zonos3.program import (EOA, AudioOnce, Finished, Frames, Mode, TextDelta, TextOnce, text_mask,
                            text_row)
from zonos3.prompt import Reference, build_rows, shear, tts_stream
from zonos3.tokenizer import SuperBPE

GOLDENS = Path(__file__).parent / "goldens" / "prompt"
TOKENIZER = os.environ.get("ZONOS3_TOKENIZER") or (
    "/data/groups/audio/gabriel/tokv2_sweep_20261030/tokenizers/superbpe_35000_40960/tokenizer.json")


@pytest.fixture(scope="module")
def tok():
    return SuperBPE.load(TOKENIZER)


def run_audio(prog, script):
    """Feed scripted rows with the controls applied as the sampler does (`force` overrides, EOA only where allowed).
    Returns (frames, events, every fed row incl. the last sampled one, the controls seen)."""
    frames, events, fed, controls = [], [], [], []
    for i in range(10_000):
        if prog.mode is not Mode.AUDIO:
            break
        force, allow = prog.audio_controls()
        controls.append((force.clone(), allow.clone()))
        scripted = script(i)
        assert not ((scripted == EOA) & ~allow & (force < 0)).any(), "script samples EOA where the sampler may not"
        row = torch.where(force >= 0, force, scripted)
        fed.append(row)
        ev = prog.on_audio(row)
        events += ev
        frames += [e.codes for e in ev if isinstance(e, Frames)]
    frames = torch.cat(frames) if frames else torch.zeros(0, 10, dtype=torch.int16)
    return frames, events, torch.stack(fed), controls


def random_rows(n, seed=0):
    g = torch.Generator().manual_seed(seed)
    return torch.randint(0, 4096, (n, 10), generator=g)


def test_eoa_codebook0():
    codes = random_rows(30)
    noise = random_rows(60, 9)                              # free codes where a codebook has not started / has ended
    noise[30, 0] = EOA                                      # codebook 0 ends at frame 30

    def script(i):
        row = noise[i].clone()
        row[:] = torch.where(i - torch.arange(10) < 30, codes[(i - torch.arange(10)).clamp(0, 29), torch.arange(10)],
                             row)
        return row
    prog = AudioOnce(max_frames=100)
    frames, events, fed, controls = run_audio(prog, script)
    # First two frames emit early with unarrived codebooks masked as -1 (partial-frame first chunk);
    # every emitted codebook matches `codes`, and all subsequent frames are complete.
    valid = frames >= 0
    assert torch.equal(frames.long()[valid], codes[valid])
    assert valid[2:].all()
    assert events[-1] == Finished("stop") and prog.mode is Mode.DONE
    assert prog.sampled_rows == 30 + 10                     # completes after row end + 9
    # nothing is forced: every fed row is the sampled row, the free codes before/after each codebook included
    assert torch.equal(fed, torch.stack([script(i) for i in range(40)]))
    assert all((f < 0).all() for f, _ in controls)
    assert len(prog.pending) == 39                          # every row but the last is fed back
    assert torch.equal(prog.pending[0][:10], fed[0]) and int(prog.pending[0][10]) == 41088
    assert controls[0][1].tolist() == [False] * 10          # frame 0 never ends
    assert controls[3][1].tolist() == [True] * 3 + [False] * 7   # codebook c may end once its frame is >= 1


def test_eoa_in_any_codebook():
    """The first row holding an EOA ends the audio at j - (its highest codebook with EOA); later EOAs change nothing."""
    for seed, max_frames in ((1, 100), (2, 3), (3, 17)):
        prog = AudioOnce(max_frames=max_frames)
        noise = random_rows(200, seed)
        noise[12, 1] = EOA
        noise[12, 4] = EOA                                  # ends frame 12 - 4 = 8
        noise[14, 0] = EOA                                  # too late to matter
        frames, events, fed, controls = run_audio(prog, lambda i: noise[i])
        end = 8 if max_frames > 12 else max_frames
        assert len(frames) == end and len(fed) == end + 10    # complete after row end + 9
        expected = fed[torch.arange(end)[:, None] + torch.arange(10), torch.arange(10)]
        valid = frames >= 0
        assert torch.equal(frames.long()[valid], expected[valid])
        assert valid[2:].all()
        assert events[-1] == Finished("length" if max_frames <= 12 else "stop")
        for j, (_, allow) in enumerate(controls):
            assert allow.tolist() == [j - c >= 1 for c in range(10)]


def test_forced_prefix():
    prefix = random_rows(5, 2)
    prog = AudioOnce(max_frames=6, prefix=prefix)
    frames, events, fed, controls = run_audio(prog, lambda i: random_rows(1, 100 + i)[0])
    # row j = F0 + i holds the prefix's code while a codebook's frame is < F0, the sampled code otherwise; frames
    # start at F0; row j = F0 + max_frames forces EOA in codebook 0 -> "length"
    assert len(frames) == 6 and events[-1] == Finished("length")
    for i, row in enumerate(fed):
        for c in range(10):
            if 0 <= 5 + i - c < 5:
                assert int(row[c]) == int(prefix[5 + i - c, c])
    expected = fed[torch.arange(6)[:, None] + torch.arange(10), torch.arange(10)]
    valid = frames >= 0
    assert torch.equal(frames.long()[valid], expected[valid])
    assert valid[2:].all()
    assert int(fed[6, 0]) == EOA
    assert not controls[0][1][1:].any()                     # no EOA inside the prefix


def test_max_frames():
    prog = AudioOnce(max_frames=4)
    frames, events, _, _ = run_audio(prog, lambda i: random_rows(1, 50 + i)[0])
    assert len(frames) == 4 and prog.sampled_rows == 14
    assert events[-1] == Finished("length")


def test_text_once(tok):
    text = "héllo wörld, 日本"
    ids = tok.text_ids(text)
    prog = TextOnce(tok, "PLAIN")
    assert prog.text_controls() == ("PLAIN", -1)
    events = []
    for i in ids + [TOKENS["speaker:2"], TOKENS["pause:3"], END]:
        events += prog.on_text(i)
    out = "".join(e.text for e in events if isinstance(e, TextDelta))
    assert out == text + "[speaker:2][pause:0.65]"
    assert events[-1] == Finished("stop") and prog.mode is Mode.DONE
    assert torch.equal(prog.pending[0], text_row(ids[0]))
    prog = TextOnce(tok, "RAW", stop_id=EOS, max_tokens=3)
    events = sum((prog.on_text(i) for i in tok.text_ids("one two three four")[:3]), [])
    assert events[-1] == Finished("length") and prog.mode is Mode.DONE


def test_masks():
    plain, tr, raw = text_mask("PLAIN"), text_mask("TRANSCRIPT"), text_mask("RAW")
    assert plain[END] and not plain[EOS] and not plain[TOKENS["speaker:1"]] and plain[1000]
    assert tr[TOKENS["speaker:16"]] and tr[TOKENS["backchannel:3"]] and tr[TOKENS["pause:10"]] and tr[END]
    assert raw[EOS] and not raw[END] and not raw[TOKENS["pauses"]] and not raw[4]


def drive_stream(prog, rows, script_spans, during):
    """Run a StreamedTTS: drain pending into `rows`, sample scripted span rows, call `during[k]()` after the k-th
    sampled row. Returns the last sampled row."""
    k, span_i, j, last = 0, 0, 0, None
    while True:
        mode = prog.mode
        if mode in (Mode.WAIT, Mode.DONE):
            return mode, last
        while prog.pending:
            rows.append(prog.pending.popleft())
        force, _ = prog.audio_controls()
        r = script_spans[span_i][j]
        assert torch.equal(torch.where(force >= 0, force, r[:10]), r[:10])   # the layout's forced codes agree
        last = r
        span = prog.span
        prog.on_audio(r[:10])
        j += 1
        if prog.span is not span:
            span_i, j = span_i + 1, 0
        if k in during:
            during[k]()
        k += 1


def test_streamed_tts(tok):
    g = torch.load(GOLDENS / "tts_stream.pt", weights_only=True)
    c = g["inputs"]
    p = tts_stream(tok, [Reference(g["contexts"][0][0], c["refs"][0][0])], c["instructions"], speaker=1)
    prog = p.program
    rows = list(build_rows(p.ops).tokens)
    assert prog.mode is Mode.WAIT
    prog.feed("Hello there my")                            # 2 complete words: not yet a first chunk
    assert prog.mode is Mode.WAIT
    prog.feed(" friend ")
    spans = [shear(s, closed=True) for s in g["gens"]]
    mode, last = drive_stream(prog, rows, spans, {3: lambda: prog.feed("how are you "),
                                                  30: lambda: (prog.feed("today"), prog.end())})
    assert mode is Mode.DONE
    seq = torch.stack(rows + [torch.cat([last[:10], torch.tensor([41088])])])
    assert torch.equal(seq, g["tokens"])


def test_streamed_tts_empty_final(tok):
    g = torch.load(GOLDENS / "tts_stream_empty_final.pt", weights_only=True)
    p = tts_stream(tok)
    prog = p.program
    rows = list(build_rows(p.ops).tokens)
    prog.feed("One two three four ")
    spans = [shear(s, closed=True) for s in g["gens"]]
    mode, _ = drive_stream(prog, rows, spans, {2: lambda: prog.feed("five six ")})
    assert mode is Mode.WAIT and len(prog.pending) == 1     # the last span row waits for more text
    rows.append(prog.pending[0])
    seq = torch.stack(rows)
    assert torch.equal(seq, g["tokens"][:len(seq)])
    assert g["tokens"][len(seq):, 10].tolist() == [TOKENS["more"], TOKENS["eot"]]
    prog.end()
    assert prog.mode is Mode.DONE and prog.finish_reason == "stop"


def test_stream_end_without_text(tok):
    prog = tts_stream(tok).program
    assert prog.mode is Mode.WAIT
    prog.end()
    assert prog.mode is Mode.DONE and not prog.pending


def test_stream_short_ended_first_chunk(tok):
    prog = tts_stream(tok).program
    prog.feed("Hi")
    assert prog.mode is Mode.WAIT
    prog.end()
    assert prog.mode is Mode.AUDIO
    ids = [int(r[10]) for r in prog.pending]
    assert ids == [TOKENS["user"], *tok.chat_text_ids("Hi"), TOKENS["eot"], TOKENS["assistant"], TOKENS["audio"]]


def test_streamed_tts_normalizes_each_chunk(tok):
    from zonos3 import textnorm

    prog = tts_stream(tok, normalize=lambda t: textnorm.normalize(t, "en")).program
    prog.feed("It costs $5 now ")
    assert prog.mode is Mode.AUDIO
    ids = [int(r[10]) for r in prog.pending]
    assert ids == [TOKENS["user"], *tok.chat_text_ids("It costs five dollars now"), TOKENS["assistant"],
                   TOKENS["audio"]]
