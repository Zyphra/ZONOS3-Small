"""Prompt rows vs goldens built by the training code (tools/make_prompt_goldens.py)."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
import torch

from zonos3.config import ASSISTANT, AUDIO, END, EOS, TOKENS, USER
from zonos3.program import EOA, AudioOnce, Finished, Mode, TurnsTTS, text_row
from zonos3.prompt import (INSTRUCTION_TOKENS, SPEAKER_LABEL_INSTRUCTION, ChatTurn, Ctx, HistoryTurn, PromptTooLong,
                           Reference, Span, Text, asr, asr_instructions, build_rows, chat, drop_enclosing_quote,
                           drop_short_pauses, generate, raw_audio, raw_text, translate, tts)
from zonos3.tokenizer import SuperBPE

GOLDENS = Path(__file__).parent / "goldens" / "prompt"
TOKENIZER = os.environ.get("ZONOS3_TOKENIZER") or (
    "/data/groups/audio/gabriel/tokv2_sweep_20261030/tokenizers/superbpe_35000_40960/tokenizer.json")


@pytest.fixture(scope="module")
def tok():
    return SuperBPE.load(TOKENIZER)


def golden(name):
    return torch.load(GOLDENS / f"{name}.pt", weights_only=True)


def check(ops, g, answer=()):
    """Our rows of the whole conversation (+ ⟨end⟩) minus encode's dropped final row equal the golden."""
    rows = build_rows(list(ops) + list(answer) + [Text((END,))])
    assert torch.equal(rows.tokens[:-1], g["tokens"])
    assert len(rows.ctx) == len(g["contexts"])
    for seg, (codes, n, row, x) in zip(rows.ctx, g["contexts"]):
        assert torch.equal(seg.codes.long(), codes.long()) and (seg.rows, seg.row, seg.x) == (n, row, x)


def refs(g):
    codes = [c for c, _, _, x in g["contexts"] if x == 2]
    return [Reference(c, t) for c, (t, _) in zip(codes, g["inputs"]["refs"])]


def test_tts_refs(tok):
    g = golden("tts_refs")
    c = g["inputs"]
    p = tts(tok, c["text"], voices=refs(g), instructions=c["instructions"])   # its [pause:0.5] turns pause mode on
    assert p.cut == 2 + 4 * 1 + 3   # system+tts, pauses, speaker:1, transcript, audio, ctx, speaker:2, audio, ctx
    check(p.ops, g, [Span(g["gens"][0])])


def test_tts_history(tok):
    g = golden("tts_history")
    c = g["inputs"]
    hist = [HistoryTurn(t, k, g["gens"][0] if n else None) for t, k, n in c["history"]]
    p = tts(tok, c["text"], voices=refs(g), pauses=True, history=hist)
    check(p.ops, g, [Span(g["gens"][1])])


def test_tts_speakers_by_appearance(tok):
    """Speakers are renumbered by first appearance (history, then tags) with the voices listed in that order, so the
    voice the request gives [speaker:k] is the one listed where the model uses it."""
    a, b = (Reference(torch.randint(0, 1024, (30, 10)), t) for t in ("Voice A.", "Voice B."))
    got = tts(tok, "[speaker:1] Hi. [speaker:2] Hello.", voices=[a, b], history=[HistoryTurn("Earlier.", 2)])
    want = tts(tok, "[speaker:2] Hi. [speaker:1] Hello.", voices=[b, a], history=[HistoryTurn("Earlier.", 1)])
    assert torch.equal(build_rows(got.ops).tokens, build_rows(want.ops).tokens)
    one = tts(tok, "[speaker:2] Hi.", voices=[a, b])
    assert torch.equal(build_rows(one.ops).tokens, build_rows(tts(tok, "[speaker:1] Hi.", voices=[b, a]).ops).tokens)


def text_column(prompt) -> list[int]:
    return build_rows(prompt.ops).tokens[:, -1].tolist()


def test_tts_pause_tags_switch_pause_mode(tok):
    """Training wrote [pause:x] only in pause mode (⟨pauses⟩), so a pause tag switches it on."""
    tagged = tts(tok, "Wait for it.[pause:2] Now.")
    assert text_column(tagged) == text_column(tts(tok, "Wait for it.[pause:2] Now.", pauses=True))
    assert TOKENS["pauses"] in text_column(tagged)
    assert TOKENS["pauses"] not in text_column(tts(tok, "Wait for it. Now."))


def test_drop_short_pauses():
    assert drop_short_pauses("Okay [pause:0.2] go [pause:0.5] now") == "Okay go [pause:0.5] now"
    assert drop_short_pauses("No  tags.") == "No  tags."


def test_drop_enclosing_quote():
    assert drop_enclosing_quote("“这并不是告别。”") == "这并不是告别。"
    assert drop_enclosing_quote("« Bonjour à tous »") == "Bonjour à tous"
    assert drop_enclosing_quote("„Guten Tag“") == "Guten Tag"
    assert drop_enclosing_quote("“文明”一词来自拉丁语。") == "文明”一词来自拉丁语。"   # the closing mark is not at the end
    assert drop_enclosing_quote('"Hi," she said.') == 'Hi," she said.'
    assert drop_enclosing_quote("[speaker:1]“Hi.”") == "[speaker:1]“Hi.”"
    assert drop_enclosing_quote("“") == ""


def test_tts_speaker_turns_in_pause_mode(tok):
    """Pause tags in speaker-labelled text: one exchange per turn (training's per-turn split), the next turn's rows
    written after each turn's audio."""
    a, b = (Reference(torch.randint(0, 1024, (30, 10)), t) for t in ("Voice A.", "Voice B."))
    p = tts(tok, "[speaker:1] Hi there.[pause:1] Okay. [speaker:2] Hello.", voices=[a, b])
    first = [USER, TOKENS["speaker:1"], *tok.chat_text_ids("Hi there.[pause:1] Okay."), ASSISTANT, AUDIO]
    assert text_column(p)[-len(first):] == first and TOKENS["pauses"] in text_column(p)
    assert isinstance(p.program, TurnsTTS)
    eoa = torch.full((10,), EOA)
    for _ in range(10):
        events = p.program.on_audio(eoa)
    second = [END, USER, TOKENS["speaker:2"], *tok.chat_text_ids("Hello."), ASSISTANT, AUDIO]
    assert all(torch.equal(r, text_row(t)) for r, t in zip(list(p.program.pending)[-len(second):], second))
    assert p.program.mode is Mode.AUDIO and not any(isinstance(e, Finished) for e in events)
    for _ in range(10):
        events = p.program.on_audio(eoa)
    assert p.program.mode is Mode.DONE and events[-1] == Finished("stop")
    # without pause mode speaker-labelled text stays one turn; with it the text must open with a speaker tag
    assert isinstance(tts(tok, "[speaker:1] Hi. [speaker:2] Hello.", voices=[a, b]).program, AudioOnce)
    with pytest.raises(ValueError):
        tts(tok, "Intro. [speaker:2] Hi.[pause:1] there", voices=[a, b])


def test_asr_instructions_order_and_budget(tok):
    """Training order (speaker labels, the request's instructions, earlier text) within 256 tokens; the earlier text
    keeps the most recent whole words, or characters of unspaced text."""
    earlier = " ".join(f"word{i}" for i in range(400))
    got = asr_instructions(tok, ["Transcribe verbatim."], speaker_labels=True, context=earlier)
    assert got[:2] == [SPEAKER_LABEL_INSTRUCTION, "Transcribe verbatim."]
    tail = got[2].removeprefix("Earlier in this recording: \u201c").removesuffix("\u201d").split()
    assert tail == earlier.split()[-len(tail):] and len(tail) > 50
    assert sum(len(tok.chat_text_ids(" " + t)) for t in got) <= INSTRUCTION_TOKENS
    zh = asr_instructions(tok, context="这是一个很长的句子。" * 200)
    assert zh[0].endswith("很长的句子。\u201d") and len(tok.chat_text_ids(" " + zh[0])) <= INSTRUCTION_TOKENS
    with pytest.raises(ValueError):
        asr_instructions(tok, speaker_labels=True, pauses=True)
    with pytest.raises(ValueError):
        asr_instructions(tok, ["word " * 400])


def test_chat_system_prompt(tok):
    """A system prompt is text right after ⟨system⟩⟨chat⟩ (training's qa_system), for task chat only."""
    turns = [ChatTurn("user", ("Hi.",))]
    plain = text_column(chat(tok, turns))
    k = plain.index(TOKENS["chat"]) + 1
    assert text_column(chat(tok, turns, system="Be brief.")) == plain[:k] + tok.chat_text_ids(" Be brief.") + plain[k:]
    with pytest.raises(ValueError):
        chat(tok, turns, task="caption", system="Be brief.")


def test_asr(tok):
    g = golden("asr")
    c = g["inputs"]
    p = asr(tok, g["contexts"][0][0], instructions=c["instructions"], pauses=True)
    check(p.ops, g, [Text(tuple(tok.chat_text_ids(c["answer"].strip())))])
    assert p.program.mask == "TRANSCRIPT"


def test_translate(tok):
    g = golden("translate")
    c = g["inputs"]
    p = translate(tok, g["contexts"][0][0], c["language"])
    check(p.ops, g, [Text(tuple(tok.chat_text_ids(c["answer"])))])


@pytest.mark.parametrize("name", ["chat_qa", "caption_question_first", "spoken_chat"])
def test_chat(tok, name):
    g = golden(name)
    c = g["inputs"]
    ctx = iter(g["contexts"])
    turns = []
    for how, _n, question, answer in c["turns"]:
        if how == "audio_first":
            parts = (next(ctx)[0], question)
        elif how == "question_first":
            parts = (question, next(ctx)[0])
        elif how == "audio_only":
            parts = (next(ctx)[0],)
        else:
            parts = (question,)
        turns += [ChatTurn("user", parts), ChatTurn("assistant", (answer,))]
    p = chat(tok, turns[:-1], task=c["task"])
    check(p.ops, g, [Text(tuple(tok.chat_text_ids(c["turns"][-1][3].strip())))])
    assert p.program.mask == "PLAIN"


def test_generate(tok):
    g = golden("generate")
    p = generate(tok, g["inputs"]["prompt"])
    check(p.ops, g, [Span(g["gens"][0])])


def test_raw_audio():
    g = golden("raw_audio")
    codes = g["gens"][0]
    p = raw_audio(None)
    assert torch.equal(build_rows(p.ops + [Span(codes)]).tokens[:-1], g["tokens"])
    # a forced prefix = the open shear: rows 0..F0-1 of the span
    p = raw_audio(codes[:5])
    assert torch.equal(build_rows(p.ops).tokens, g["tokens"][:2 + 5])
    assert p.program.prefix_frames == 5


def test_raw_text(tok):
    g = golden("raw_text")
    p = raw_text(tok, g["inputs"]["text"])
    assert torch.equal(build_rows(p.ops + [Text((EOS,))]).tokens, g["tokens"])


def test_too_long():
    with pytest.raises(PromptTooLong):
        build_rows([Ctx(torch.zeros(16385 * 2, 10, dtype=torch.long), 2)])
    assert len(build_rows([Ctx(torch.zeros(16384 * 2, 10, dtype=torch.long), 2)]).tokens) == 16384
