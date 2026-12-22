"""Transformers processor files: the training tokenizer survives the round trip bit for bit."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from zonos3.config import TOKENS
from zonos3.hf_processor import CONTEXT_AUDIO, TEXT_PAD, processor_files, training_tokenizer

TOKENIZER = Path(os.environ.get("ZONOS3_TOKENIZER") or (
    "/data/groups/audio/sofian/zonos3-artifacts/z3final-235400/tokenizer.json"))


@pytest.fixture(scope="module")
def raw() -> bytes:
    if not TOKENIZER.is_file():
        pytest.skip(f"no training tokenizer at {TOKENIZER}")
    return TOKENIZER.read_bytes()


def test_round_trip_is_bit_exact(raw, tmp_path):
    for name, data in processor_files(raw).items():
        (tmp_path / name).write_bytes(data)
    assert training_tokenizer(tmp_path) == raw


def test_vocabulary_layout(raw):
    files = processor_files(raw, codec="org/codec")
    vocab = json.loads(files["tokenizer.json"])["model"]["vocab"]
    train = json.loads(raw)["model"]["vocab"]
    assert len(vocab) == TEXT_PAD + 1 and all(vocab[k] == v + 4 for k, v in train.items())
    assert all(vocab[f"⟨{name}⟩"] == i for name, i in TOKENS.items())
    assert vocab["⟨context_audio⟩"] == CONTEXT_AUDIO and vocab["<|zonos_text_pad|>"] == TEXT_PAD
    assert vocab["<|zonos_bos|>"] == 2 and vocab["<|zonos_eos|>"] == 3
    codec = json.loads(files["processor_config.json"])["audio_tokenizer"]
    assert codec == {"audio_tokenizer_class": "ZacModel", "audio_tokenizer_name_or_path": "org/codec"}
