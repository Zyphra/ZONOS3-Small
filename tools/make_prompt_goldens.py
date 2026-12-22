"""Prompt-layout goldens from the training code (`apps/zonos/chat_format.py`, `gom_jabbar.py`).

Every layout is built with `chat_format.ChatSpec` builders and `chat_format.encode` (raw audio / raw text with
`gom_jabbar._encode_example` / `_text_ids`), text ids from the training tokenizer path (`text_tokenization.payload_ids`),
codes from a deterministic fake loader. Saved per layout: `tokens` (encode's rows: the final ⟨end⟩ row dropped),
`contexts` [(codes, rows, row, x)], `gens` (codes of each generated span, in order) and `inputs` (the texts).

    python tools/make_prompt_goldens.py --lingua /data/groups/audio/gabriel/zonos3_code_work/chatformat/lingua
"""

from __future__ import annotations

import argparse
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import torch

TOKENIZER = "/data/groups/audio/gabriel/tokv2_sweep_20261030/tokenizers/superbpe_35000_40960/tokenizer.json"
SHA256 = "f0f1e9302ab55ce285973fa7a6da08ac993a64900bdf7156e4eb685add8b3705"

# Inputs shared with tests/test_prompt.py (stored in each golden too).
CASES = {
    "tts_refs": dict(text="Hello there, this is a test of [pause:0.5] the voice.",
                     refs=[(" Reference one transcript.", 31), (None, 20)], instructions=["A calm, warm voice."],
                     pauses=True, gen=45),
    "tts_history": dict(text="[speaker:2]And now the answer [pause:0.2] here.", refs=[(None, 17)], pauses=True,
                        history=[("First turn text.", 1, None), ("Second turn, spoken.", 2, 12)], gen=23),
    "tts_stream": dict(refs=[("Ref words.", 9)], instructions=["Speak quickly."], speaker=1,
                       chunks=["Hello there my friend", "how are you", "today"], gens=[14, 9, 5], empty_final=False),
    "tts_stream_empty_final": dict(refs=[], speaker=None, chunks=["One two three four", "five six"], gens=[11, 7],
                                   empty_final=True),
    "asr": dict(frames=37, pauses=True, instructions=["Label each speaker turn as [speaker:k].",
                                                      "Earlier in this recording: “so we went home”"],
                answer="[speaker:1] Yes,[pause:0.65] we did. [backchannel:speaker:2] Right."),
    "translate": dict(frames=29, language="Spanish", answer="Hola, ¿cómo estás?"),
    "chat_qa": dict(task="chat", turns=[("audio_first", 33, "What is the speaker saying?", "They greet you."),
                                        ("text_only", 0, "Is it formal?", "No, it is casual.")]),
    "caption_question_first": dict(task="caption", turns=[("question_first", 18, "Describe the audio.",
                                                           "A dog barks twice.")]),
    "spoken_chat": dict(task="chat", turns=[("audio_only", 25, None, "Sure, here it is."),
                                            ("audio_only", 16, None, "Goodbye!")]),
    "generate": dict(prompt="  Rain on a tin roof, distant thunder. ", gen=26),
    "raw_audio": dict(gen=21),
    "raw_text": dict(text="The quick brown fox, 123 jumps!\nNew line 日本語."),
}


def fake_codes(offset: int, length: int) -> np.ndarray:
    g = torch.Generator().manual_seed(1000 + offset)
    return torch.randint(0, 4096, (length, 10), generator=g).numpy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lingua", required=True)
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[1] / "tests/goldens/prompt"))
    args = ap.parse_args()
    sys.path.insert(0, args.lingua)
    # gom_jabbar imports the training dataloader stack (torchdata, lmdb, ...) at module level; encode only needs
    # _shear / get_vocab_size / _text_ids. Absent third-party modules become empty stubs.
    import importlib.abc
    import importlib.machinery

    class _Stub(types.ModuleType):
        __path__: list = []

        def __getattr__(self, attr):
            if attr.startswith("__"):
                raise AttributeError(attr)
            return type(attr, (), {})

    class _StubFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
        """Last on sys.meta_path: reached only for modules no other finder resolves."""

        def find_spec(self, fullname, path, target=None):
            if fullname.split(".")[0] in ("apps", "lingua"):
                return None
            return importlib.machinery.ModuleSpec(fullname, self, is_package=True)

        def create_module(self, spec):
            return _Stub(spec.name)

        def exec_module(self, module):
            pass

    sys.meta_path.append(_StubFinder())
    from apps.zonos import chat_format as cf
    from apps.zonos import gom_jabbar as gj
    from apps.zonos.chat_format import ChatSpec, Part

    cfg = SimpleNamespace(n_codebooks=10, audio_pad=4097, eoa=4096, codebook_sizes=[4096] * 10, codebook_size=4096,
                          chat_format="v1", text_tokenizer="superbpe", text_tokenizer_path=TOKENIZER,
                          text_tokenizer_sha256=SHA256, text_tokenizer_vocab_size=40960, text_ntp=False)
    ids = lambda t: cf.chat_text_ids(t, cfg)  # noqa: E731
    offset = iter(range(0, 10**6, 7))

    def part(n):
        return [Part(None, next(offset), n)]

    def load(parts):
        return np.concatenate([fake_codes(p.offset, p.length) for p in parts])

    def refs(spec, rs):
        for k, (transcript, n) in enumerate(rs, 1):
            spec.tok(f"speaker:{k}", "system")
            if transcript:
                spec.text(ids(" " + transcript), "system", "reference_transcript")
            spec.tok("audio", "system")
            spec.ctx(part(n), 2, "system", "reference")

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for name, c in CASES.items():
        gens = []

        def gen(spec, n):
            p = part(n)
            gens.append(torch.from_numpy(load(p)))
            spec.gen(p, "assistant", "target")

        spec = ChatSpec(name)
        if name.startswith("tts"):
            spec.tok("system", "system")
            spec.tok("tts", "system")
            if "chunks" in c:
                spec.tok("stream", "system")
            if c.get("pauses"):
                spec.tok("pauses", "system")
            refs(spec, c["refs"])
            for t in c.get("instructions", ()):
                spec.text(ids(" " + t), "system", "description")
            for text, k, n in c.get("history", ()):
                spec.tok("user", "history")
                spec.tok(f"speaker:{k}", "history")
                spec.text(ids(text), "history", "history_text")
                if n:
                    spec.tok("assistant", "history", trained=True)
                    spec.tok("audio", "history")
                    gen(spec, n)
                    spec.tok("end", "history")
            if "chunks" in c:                                  # chat_format._stream
                n = len(c["chunks"])
                for ci, chunk in enumerate(c["chunks"]):
                    last = ci == n - 1
                    if ci == 0:
                        spec.tok("user", "user")
                        if c["speaker"] is not None:
                            spec.tok(f"speaker:{c['speaker']}", "user")
                    spec.text(ids(chunk if ci == 0 else " " + chunk), "user", "chunk")
                    if last and not c["empty_final"]:
                        spec.tok("eot", "user")
                    if ci == 0:
                        spec.tok("assistant", "assistant", trained=True)
                    spec.tok("audio", "assistant")
                    gen(spec, c["gens"][ci])
                    if last:
                        if c["empty_final"]:
                            spec.tok("more", "assistant")
                            spec.tok("eot", "assistant", trained=True)
                        spec.tok("end", "assistant")
                    else:
                        spec.tok("more", "assistant")
            else:
                spec.tok("user", "user")
                spec.text(ids(c["text"]), "user", "words")
                spec.tok("assistant", "assistant", trained=True)
                spec.tok("audio", "assistant")
                gen(spec, c["gen"])
                spec.tok("end", "assistant")
        elif name in ("asr", "translate"):
            spec.tok("system", "system")
            spec.tok("asr", "system")
            if c.get("pauses"):
                spec.tok("pauses", "system")
            instr = c.get("instructions") or [f"Translate the speech into {c['language']}."]
            for t in instr:
                spec.text(ids(" " + t), "system", "instruction")
            spec.tok("user", "user")
            spec.tok("audio", "user")
            spec.ctx(part(c["frames"]), 8, "user", "user_audio")
            spec.tok("assistant", "assistant", trained=True)
            spec.text(ids(c["answer"].strip()), "assistant", "transcript", trained=True)
            spec.tok("end", "assistant")
        elif "turns" in c:                                     # plan_qa / plan_spoken
            spec.tok("system", "system")
            spec.tok(c["task"], "system")
            for how, n, question, answer in c["turns"]:
                spec.tok("user", "user")
                if how in ("audio_first", "audio_only"):
                    spec.tok("audio", "user")
                    spec.ctx(part(n), 8, "user", "user_audio")
                if question is not None:
                    spec.text(ids(" " + question.strip()), "user", "question")
                if how == "question_first":
                    spec.tok("audio", "user")
                    spec.ctx(part(n), 8, "user", "user_audio")
                spec.tok("assistant", "assistant", trained=True)
                spec.text(ids(answer.strip()), "assistant", "answer", trained=True)
                spec.tok("end", "assistant")
        elif name == "generate":
            spec.tok("system", "system")
            spec.tok("generate", "system")
            spec.text(ids(" " + c["prompt"].strip()), "system", "description")
            spec.tok("assistant", "assistant", trained=True)
            spec.tok("audio", "assistant")
            gen(spec, c["gen"])
            spec.tok("end", "assistant")
        if name == "raw_audio":
            codes = fake_codes(next(offset), c["gen"])
            gens.append(torch.from_numpy(codes))
            tokens, _ = gj._encode_example(codes, "", cfg)
            contexts = []
        elif name == "raw_text":
            text_ids = gj._text_ids(c["text"], cfg)
            tokens = torch.full((len(text_ids), 11), 4097, dtype=torch.long)
            tokens[:, 10] = text_ids
            contexts = []
        else:
            tokens, _, contexts = cf.encode(spec, cfg, load)
        torch.save(dict(inputs=c, tokens=tokens.clone(),
                        contexts=[(torch.from_numpy(np.asarray(k)), rows, row, x) for k, rows, row, x in contexts],
                        gens=gens), out / f"{name}.pt")
        print(f"{name}: {tuple(tokens.shape)}")


if __name__ == "__main__":
    main()
