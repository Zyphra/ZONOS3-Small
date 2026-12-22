"""SuperBPE vs the `tokenizers` reference implementation of the training tokenizer."""

from __future__ import annotations

import os
import random
import time

import pytest

from zonos3.config import TOKENS
from zonos3.tokenizer import StreamDecoder, SuperBPE

TOKENIZER = os.environ.get("ZONOS3_TOKENIZER") or (
    "/data/groups/audio/gabriel/tokv2_sweep_20261030/tokenizers/superbpe_35000_40960/tokenizer.json")

FIXED = [
    "", " ", "Hello, world!", "The quick brown fox jumps over the lazy dog.",
    "¿Dónde está la biblioteca? Está allí, señor.",
    "我们今天去公园散步吧。", "今日はいい天気ですね！カタカナ、ひらがな。", "안녕하세요, 만나서 반갑습니다.",
    "مرحبا بكم في العالم", "नमस्ते दुनिया, आप कैसे हैं?", "Привет, мир!", "Γειά σου κόσμε",
    "emoji 😀👍🏽🇫🇷 family 👨‍👩‍👧‍👦", "1234567890 3.14159 1,000,000 2026-12-06 12:30",
    "wait... what?!?! --- *** ... ;;; ::", "a  b   c    d\t\te\n\nf\r\n", "   leading and trailing   ",
    "line one\nline two\n\n\nline five\n", "path/to/file.txt //// \\\\", "x<|endoftext|>y <|pad|> z<|endoftext|>",
    "<|endoftext|>", "tabs\tand\u00a0nbsp\u3000ideographic space\u2009thin", "[speaker:1] Hi [pause:0.5] there",
    "Ünïcödé ñ ç ß æ ø å", "ＦＵＬＬＷＩＤＴＨ １２３", "١٢٣ ٤٥٦ ۷۸۹ ०१२", "\u200b\u200d\ufeff zero width",
]


@pytest.fixture(scope="module")
def ours():
    return SuperBPE.load(TOKENIZER)


@pytest.fixture(scope="module")
def ref():
    tokenizers = pytest.importorskip("tokenizers")
    return tokenizers.Tokenizer.from_file(TOKENIZER)


def test_load_time():
    t = time.perf_counter()
    SuperBPE.load(TOKENIZER)
    assert time.perf_counter() - t < 1.0


@pytest.mark.parametrize("text", FIXED)
def test_fixed(ours, ref, text):
    assert ours.encode(text) == ref.encode(text, add_special_tokens=False).ids


def _random_strings(n, seed=0):
    rng = random.Random(seed)
    pools = [(0x20, 0x7F), (0xA0, 0x2FF), (0x370, 0x52F), (0x600, 0x6FF), (0x900, 0x97F), (0x2000, 0x206F),
             (0x3000, 0x30FF), (0x4E00, 0x9FFF), (0xAC00, 0xD7A3), (0xFF00, 0xFFEF), (0x1F300, 0x1FAFF),
             (0x10000, 0x110000), (0, 0x110000)]
    specials = [" ", "  ", "\n", "\t", "\r\n", "0", "123", ".", "...", "!?", "/", "<|endoftext|>", "'s", "-"]
    for _ in range(n):
        out = []
        for _ in range(rng.randint(0, 48)):
            if rng.random() < 0.25:
                out.append(rng.choice(specials))
                continue
            a, b = rng.choice(pools)
            cp = rng.randrange(a, b)
            out.append(chr(cp) if not 0xD800 <= cp < 0xE000 else "x")
        yield "".join(out)


def test_random(ours, ref):
    bad = [t for t in _random_strings(10_000) if ours.encode(t) != ref.encode(t, add_special_tokens=False).ids]
    assert not bad, f"{len(bad)} mismatches, first {bad[0]!r}"


@pytest.mark.parametrize("text", FIXED)
def test_decode_roundtrip(ours, text):
    assert ours.decode_bytes(ours.encode(text)) == text.encode()


def test_text_ids(ours):
    assert ours.text_ids("hi") == [i + 4 for i in ours.encode("hi")]
    ids = ours.chat_text_ids("[speaker:2]Yes [pause:0.2] no[pause:1.2s] [backchannel:speaker:3] [speaker 17]")
    # a pause under the smallest edge is not a token: its surface stays in the text that follows
    assert ids == (
        [TOKENS["speaker:2"]] + ours.text_ids("Yes [pause:0.2] no") + [TOKENS["pause:5"]] + ours.text_ids(" ")
        + [TOKENS["backchannel:3"]] + ours.text_ids(" [speaker 17]"))


def test_stream_decoder(ours):
    text = "日本語 😀 ok ñ"
    data = text.encode()
    dec = StreamDecoder(ours)
    out = "".join(dec.push_bytes(data[i:i + 1]) for i in range(len(data)))   # every multibyte char split
    assert out + dec.flush() == text
    dec = StreamDecoder(ours)
    out = "".join(dec.push(i) for i in ours.text_ids(text)) + dec.flush()
    assert out == text
    dec = StreamDecoder(ours)
    assert dec.push_bytes(b"a\xe6\x97") == "a" and dec.flush() == "\ufffd"
