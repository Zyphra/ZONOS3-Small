"""Guidance twins, the guided sampler, text log-probabilities, lookahead and streamed transcription (CPU)."""

from __future__ import annotations

import math
import os
from pathlib import Path

import pytest
import torch

from test_sampling import audio_case, oracle
from zonos3.config import TOKENS
from zonos3.program import (AUDIO_PAD, EOA, TEXT_PAD, ContextChunk, Finished, Mode, StreamedASR, TextDelta, text_mask)
from zonos3.prompt import (Reference, asr_stream, build_rows, guidance_scales, has_tags, tts_guided, tts_stream,
                           tts_stream_guided, without_tags)
from zonos3.sampling import Sampling, guided_logits, sample_audio_row, softcap, text_logprobs
from zonos3.tokenizer import SuperBPE, token_bytes

TOKENIZER = os.environ.get(
    "ZONOS3_TOKENIZER",
    "/data/groups/audio/gabriel/tokv2_sweep_20261030/tokenizers/superbpe_35000_40960/tokenizer.json")
pytestmark = pytest.mark.skipif(not Path(TOKENIZER).is_file(), reason="tokenizer file not found")


@pytest.fixture(scope="module")
def tok():
    return SuperBPE.load(TOKENIZER)


def text_ids(rows) -> list[int]:
    return [int(r[10]) for r in rows]


def voice(frames: int = 30) -> Reference:
    return Reference(torch.zeros(frames, 10, dtype=torch.int16), "A sample.")


# ------------------------------------------------------------------------------------------------ twins
def test_without_tags():
    assert without_tags("[laughs] Oh no [sighs] , really? [pause:1.5] [speaker:2] Yes [whispering].") == \
        "Oh no, really? [pause:1.5] [speaker:2] Yes."
    assert has_tags("Hi [laughs]") and not has_tags("[speaker:1] Hi [pause:2]") and not has_tags("plain")


def test_guidance_scales():
    assert guidance_scales(None, 1.0, 2.5) == {"tag": 2.5}
    assert list(guidance_scales(2, 3, 4)) == ["reference", "instruction", "tag"]
    for bad in (0.5, 5.5):
        with pytest.raises(ValueError):
            guidance_scales(bad)


def test_twins_drop_one_condition_each(tok):
    text = "Well [laughs] that went fine."
    scales = {"reference": 2.0, "instruction": 3.0, "tag": 1.5}
    full, twins = tts_guided(tok, text, [voice()], "A calm voice.", scales=scales)
    assert [(t.condition, t.scale) for t in twins] == list(scales.items())
    plain = tts_guided(tok, text, [voice()], "A calm voice.")
    assert not plain[1] and torch.equal(build_rows(plain[0].ops).tokens, build_rows(full.ops).tokens)
    by = {t.condition: t for t in twins}
    rows = {name: build_rows(t.ops) for name, t in by.items()}
    want = {
        "reference": tts_guided(tok, text, [], "A calm voice.")[0],
        "instruction": tts_guided(tok, text, [voice()], None)[0],
        "tag": tts_guided(tok, "Well that went fine.", [voice()], "A calm voice.")[0],
    }
    for name, prompt in want.items():
        assert torch.equal(rows[name].tokens, build_rows(prompt.ops).tokens), name
    assert not rows["reference"].ctx and len(rows["instruction"].ctx) == 1
    # every twin's span has the request's frame budget, so they end on the same row
    assert {t.program.max_rows for t in twins} == {full.program.max_rows}


def test_twins_only_for_conditions_present(tok):
    scales = {"reference": 2.0, "instruction": 2.0, "tag": 2.0}
    assert tts_guided(tok, "Plain text.", scales=scales)[1] == []
    assert [t.condition for t in tts_guided(tok, "Plain text.", [voice()], scales=scales)[1]] == ["reference"]
    assert tts_guided(tok, "[laughs]", scales={"tag": 2.0})[1] == []          # nothing would be left to say


def test_twins_keep_speaker_turns(tok):
    text = "[speaker:1] Hi [laughs] there. [pause:1] [speaker:2] Hello."
    full, twins = tts_guided(tok, text, [voice(), voice()], scales={"reference": 2.0, "tag": 2.0})
    assert len(twins) == 2 and all(type(t.program) is type(full.program) for t in twins)
    assert tts_guided(tok, "[speaker:1] [laughs] [speaker:2] Hello. [pause:1]", scales={"tag": 2.0})[1] == []


def test_streamed_twins_follow_the_request(tok):
    full, twins = tts_stream_guided(tok, [voice()], "A calm voice.", lookahead=1,
                                    scales={"reference": 2.0, "tag": 2.0})
    lead, (ref, tag) = full.program, [t.program for t in twins]
    assert ref.mode is Mode.WAIT and tag.mode is Mode.WAIT
    lead.feed("Well [laughs] that went fine today ")
    assert tag.mode is Mode.WAIT                             # a twin takes no chunk of its own
    assert lead.mode is Mode.AUDIO and ref.mode is Mode.AUDIO and tag.mode is Mode.AUDIO
    ahead = [TOKENS["ahead"], *tok.chat_text_ids(" today")]
    tail = [TOKENS["assistant"], TOKENS["audio"]]
    said = "Well [laughs] that went fine"
    assert text_ids(lead.pending) == [TOKENS["user"], *tok.chat_text_ids(said), *ahead, *tail]
    assert text_ids(ref.pending) == text_ids(lead.pending)
    assert text_ids(tag.pending) == [TOKENS["user"], *tok.chat_text_ids("Well that went fine"), *ahead, *tail]
    assert lead.span.max_frames == ref.span.max_frames == tag.span.max_frames


# ------------------------------------------------------------------------------------------------ sampler
def test_sample_audio_row_matches_the_kernel_oracle():
    gen = torch.Generator().manual_seed(3)
    args = audio_case("cpu", gen, 16)
    ref = oracle(**args)
    for i in range(16):
        s = Sampling(temperature=float(args["temperature"][i]), top_k=int(args["top_k"][i]),
                     top_p=float(args["top_p"][i]), repetition_penalty=float(args["penalty"][i]))
        row = sample_audio_row(softcap(args["logits"][i]), s, args["u"][i].tolist(), args["force"][i].tolist(),
                               args["allow_eoa"][i].bool().tolist(), args["recent"][i])
        assert torch.equal(row, ref[i]), i


def test_guided_logits():
    gen = torch.Generator().manual_seed(5)
    logits = (torch.randn(3, 10, 4098, generator=gen) * 6).bfloat16()
    capped = softcap(logits)
    assert torch.equal(guided_logits(logits[:1], []), capped[0])
    assert torch.equal(guided_logits(logits, [1.0, 1.0]), capped[0])          # scale 1: off
    want = capped[0] + 1.5 * (capped[0] - capped[1]) + 0.5 * (capped[0] - capped[2])
    assert torch.allclose(guided_logits(logits, [2.5, 1.5]), want, atol=1e-5)
    assert torch.equal(guided_logits(torch.stack([logits[0], logits[0]]), [4.0]), capped[0])   # a twin that agrees


def test_text_logprobs():
    gen = torch.Generator().manual_seed(7)
    logits = (torch.randn(2, 41088, generator=gen) * 4).bfloat16()
    masks = torch.stack([text_mask("PLAIN"), text_mask("RAW")])
    picked, top, ids = text_logprobs(logits, masks, [int(softcap(logits[0]).masked_fill(~masks[0], -1e9).argmax()), 7], 5)
    for r in range(2):
        logp = torch.log_softmax(softcap(logits[r]).masked_fill(~masks[r], float("-inf")), -1)
        assert math.isclose(math.exp(torch.logsumexp(logp, 0)), 1.0, rel_tol=1e-5)
        assert ids[r] == logp.topk(5).indices.tolist() and top[r] == sorted(top[r], reverse=True)
        assert all(masks[r][i] for i in ids[r])
    assert picked[0] == top[0][0]
    assert text_logprobs(logits, None, [1, 2], 0)[1:] == ([[], []], [[], []])


def test_token_bytes(tok):
    ids = tok.chat_text_ids(" héllo wörld")
    assert b"".join(token_bytes(tok, i) for i in ids).decode() == " héllo wörld"
    assert token_bytes(tok, TOKENS["end"]) == b""


# ------------------------------------------------------------------------------------------------ lookahead
def test_lookahead_rows(tok):
    prog = tts_stream(tok, lookahead=2).program
    prog.feed("One two three four ")                          # 3 words to speak need 5 buffered
    assert prog.mode is Mode.WAIT
    prog.feed("five six ")
    assert prog.mode is Mode.AUDIO
    assert text_ids(prog.pending) == [TOKENS["user"], *tok.chat_text_ids("One two three four"), TOKENS["ahead"],
                                      *tok.chat_text_ids(" five six"), TOKENS["assistant"], TOKENS["audio"]]
    prog.pending.clear()
    prog.span = None
    prog.feed("seven eight ")                                 # the previewed words open the next chunk
    assert prog.mode is Mode.AUDIO
    assert text_ids(prog.pending) == [TOKENS["more"], *tok.chat_text_ids(" five six"), TOKENS["ahead"],
                                      *tok.chat_text_ids(" seven eight"), TOKENS["audio"]]
    prog.pending.clear()
    prog.span = None
    prog.end()                                                # the chunk that ends the text has no preview
    assert prog.mode is Mode.AUDIO
    assert text_ids(prog.pending) == [TOKENS["more"], *tok.chat_text_ids(" seven eight"), TOKENS["eot"],
                                      TOKENS["audio"]]


def test_lookahead_chunk_voices_its_preview(tok):
    prog = tts_stream(tok, lookahead=3).program
    prog.feed("One two three four five six ")
    assert prog.mode is Mode.AUDIO                             # speaks "One two three", previews "four five six"
    prog.pending.clear()
    prog.span = None
    prog.feed("seven eight ")                                  # 5 buffered: holding 3 back would leave 2 of the 3
    assert prog.mode is Mode.WAIT
    prog.feed("nine ")
    assert prog.mode is Mode.AUDIO
    assert text_ids(prog.pending) == [TOKENS["more"], *tok.chat_text_ids(" four five six"), TOKENS["ahead"],
                                      *tok.chat_text_ids(" seven eight nine"), TOKENS["audio"]]


def test_lookahead_range(tok):
    with pytest.raises(ValueError):
        tts_stream(tok, lookahead=4)
    assert tts_stream(tok).program.lookahead == 0


# ------------------------------------------------------------------------------------------------ streamed ASR
def latents(frames: int) -> torch.Tensor:
    return torch.zeros(frames, 4, dtype=torch.float32)


def take(prog) -> list:
    rows = list(prog.pending)
    prog.pending.clear()
    return rows


def flat(rows) -> list[int]:
    return [int((r[0] if isinstance(r, tuple) else r)[10]) for r in rows]


def write(prog, text_tokens: list[int]) -> list:
    events = []
    for t in text_tokens:
        assert prog.mode is Mode.TEXT
        events += prog.on_text(t)
    return events


def test_streamed_asr_layout(tok):
    """``chat_format._interleaved``: ⟨audio⟩ ctx ⟨assistant⟩ text ⟨more⟩ ⟨audio⟩ ctx ⟨eot⟩ text ⟨end⟩."""
    p = asr_stream(tok, x_user=8)
    assert build_rows(p.ops).tokens[:, 10].tolist() == [TOKENS["system"], TOKENS["asr"], TOKENS["stream"],
                                                        TOKENS["user"]]
    prog = p.program
    assert prog.mode is Mode.WAIT and prog.text_controls() == ("STREAM", -1)
    prog.feed(latents(20))
    assert prog.mode is Mode.TEXT
    rows = take(prog)
    assert flat(rows) == [TOKENS["audio"], TEXT_PAD, TEXT_PAD, TEXT_PAD, TOKENS["assistant"]]
    chunks = [r for r in rows if isinstance(r, tuple)]
    assert [i for _, _, i in chunks] == [0, 1, 2] and chunks[0][1].row_count == 3 and chunks[0][1].x == 8
    assert all(int(v) == AUDIO_PAD for r, _, _ in chunks for v in r[:10])
    hello = tok.chat_text_ids("Hello")
    heard = write(prog, hello + [TOKENS["more"]])
    assert flat(take(prog)) == hello and prog.mode is Mode.WAIT      # ⟨more⟩ is fed with the next chunk
    prog.feed(latents(8), final=True)
    assert prog.mode is Mode.TEXT
    assert flat(take(prog)) == [TOKENS["more"], TOKENS["audio"], TEXT_PAD, TOKENS["eot"]]
    with pytest.raises(RuntimeError):
        prog.feed(latents(8))
    events = write(prog, tok.chat_text_ids(" there") + [TOKENS["end"]])
    assert isinstance(events[-1], Finished) and events[-1].reason == "stop" and prog.mode is Mode.DONE
    assert "".join(e.text for e in heard + events if isinstance(e, TextDelta)) == "Hello there"


def test_streamed_asr_end_after_a_chunk(tok):
    prog = asr_stream(tok).program
    prog.feed(latents(16))
    assert prog.mode is Mode.TEXT
    take(prog)
    write(prog, tok.chat_text_ids("Hi") + [TOKENS["more"]])
    take(prog)
    assert prog.mode is Mode.WAIT
    prog.end()                                                 # the trained ending of audio that just stops
    assert prog.mode is Mode.TEXT and flat(take(prog)) == [TOKENS["more"], TOKENS["eot"]]
    events = write(prog, [TOKENS["end"]])
    assert isinstance(events[-1], Finished) and prog.mode is Mode.DONE


def test_streamed_asr_without_audio(tok):
    prog = asr_stream(tok).program
    prog.end()
    assert prog.mode is Mode.DONE and not prog.pending


def test_streamed_asr_chunk_budget(tok):
    prog = asr_stream(tok).program
    prog.feed(latents(15))                                     # 1 s: 64 + 12 tokens
    assert prog.mode is Mode.TEXT
    take(prog)
    word = tok.chat_text_ids(" a")[0]
    write(prog, [word] * 76)
    assert prog.mode is Mode.WAIT and len(take(prog)) == 76


def test_stream_mask_allows_more_only_there():
    assert text_mask("STREAM")[TOKENS["more"]] and text_mask("STREAM")[TOKENS["end"]]
    assert not text_mask("PLAIN")[TOKENS["more"]]
    assert torch.equal(text_mask("STREAM") ^ text_mask("PLAIN"),
                       torch.nn.functional.one_hot(torch.tensor(TOKENS["more"]), 41088).bool())


def test_context_chunk():
    assert ContextChunk(latents(17), 8).row_count == 3
    with pytest.raises(ValueError):
        ContextChunk(latents(0), 8)


def test_sample_audio_batch_matches_single():
    """Batched guided audio sampling matches per-request ``sample_audio_row`` across mixed sampling configs."""
    from zonos3.sampling import Sampling, sample_audio_batch, sample_audio_row

    g = torch.Generator().manual_seed(123)
    b = 8
    logits = torch.randn(b, 10, 4098, generator=g) * 6.0
    samplings = [
        Sampling(temperature=0.75, top_k=80, top_p=0.5, repetition_penalty=2.4),
        Sampling(temperature=0.0, top_k=0, top_p=1.0, repetition_penalty=1.0),
        Sampling(temperature=1.2, top_k=0, top_p=0.8, repetition_penalty=1.5),
        Sampling(temperature=0.5, top_k=10, top_p=0.9, repetition_penalty=2.0),
        Sampling(temperature=0.75, top_k=80, top_p=0.5, repetition_penalty=2.4),
        Sampling(temperature=0.0, top_k=80, top_p=0.5, repetition_penalty=2.4),
        Sampling(temperature=0.9, top_k=128, top_p=1.0, repetition_penalty=1.0),
        Sampling(temperature=0.3, top_k=5, top_p=0.2, repetition_penalty=3.0),
    ]
    us = [torch.rand(10, generator=g).tolist() for _ in range(b)]
    forces = [[-1] * 10 if i % 2 == 0 else [42, -1, -1, 7, -1, -1, -1, -1, -1, 99] for i in range(b)]
    allow_eoas = [[(c + i) % 2 == 0 for c in range(10)] for i in range(b)]
    recents = torch.randint(-1, 4096, (b, 96, 6), generator=g, dtype=torch.int32)

    batched = sample_audio_batch(logits, samplings, us, forces, allow_eoas, recents)
    singles = torch.stack([
        sample_audio_row(logits[i], samplings[i], us[i], forces[i], allow_eoas[i], recents[i])
        for i in range(b)
    ])
    assert torch.equal(batched, singles)
    # All-greedy fast path
    greedy_samplings = [Sampling(temperature=0.0, top_k=0, top_p=1.0, repetition_penalty=2.4) for _ in range(b)]
    assert torch.equal(
        sample_audio_batch(logits, greedy_samplings, us, forces, allow_eoas, recents),
        torch.stack([sample_audio_row(logits[i], greedy_samplings[i], us[i], forces[i], allow_eoas[i], recents[i])
                     for i in range(b)]),
    )
