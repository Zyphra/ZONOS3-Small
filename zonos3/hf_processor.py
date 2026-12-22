"""Processor files of the Transformers `zonos3_small` format, built from and back to the training `tokenizer.json`.

The Transformers tokenizer holds the training vocabulary shifted by `BPE_OFFSET` behind four specials (pad, unk,
BOS=2, EOS=3), then the 124 chat-v1 controls `⟨name⟩` at 40964-41087 and the text padding at 41088. The processor
(`Zonos3SmallProcessor`) nests the ZAC-1 feature extractor and names the codec repo it loads as `audio_tokenizer`.
The files follow the layout of `Zyphra-staging/ZONOS3-Small-0000046200-bf16`.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from .config import BOS, BPE_OFFSET, EOS, ID_NAMES

CODEC = "Zyphra/ZAC-1-hf"
CHAT_BASE = 40964
CONTEXT_AUDIO = 41087
TEXT_PAD = 41088
SPECIALS = ("<|zonos_pad|>", "<|zonos_unk|>", "<|zonos_bos|>", "<|zonos_eos|>")
TEXT_PAD_TOKEN = "<|zonos_text_pad|>"
# ZAC-1's `preprocessor_config.json` (the same on the Hub revisions `main` and `full_mr`)
FEATURE_EXTRACTOR = {
    "feature_extractor_type": "ZacFeatureExtractor", "feature_size": 1, "hop_length": 2940,
    "lane_context_frames": 150, "lane_frames": 300, "max_seconds": 600.0, "min_seconds": 0.5,
    "padding_side": "right", "padding_value": 0.0, "return_attention_mask": True, "sampling_rate": 44100,
}
PROCESSOR = {
    "audio_eos_token_id": 4096, "audio_pad_token_id": 4097, "codebook_size": 4096, "num_codebooks": 10,
    "processor_class": "Zonos3SmallProcessor", "refcomp_latent_dim": 1024, "refcomp_x": 8, "refcomp_x_tts": 2,
    "text_pad_token_id": TEXT_PAD,
}
TOKENIZER_CONFIG = {
    "backend": "tokenizers", "bos_token": SPECIALS[BOS], "clean_up_tokenization_spaces": False,
    "eos_token": SPECIALS[EOS], "model_max_length": 16384, "pad_token": SPECIALS[0], "padding_side": "left",
    "processor_class": "Zonos3SmallProcessor", "tokenizer_class": "TokenizersBackend", "unk_token": SPECIALS[1],
}
# The chat-v1 template of the Transformers fork (`tests/fixtures/zonos3_small/chat_template.jinja`)
CHAT_TEMPLATE = """\
{#- ZONOS3 chat format v1. Template variables: task ('tts', 'asr', 'generate', 'caption' or 'chat', the
default), pauses (TTS/ASR pause marking) and stream (the streamed TTS/ASR protocol). System and user audio become
⟨audio⟩⟨context_audio⟩, assistant audio (discrete `audio_codes`) becomes ⟨audio⟩<|zonos_text_pad|>; the processor
expands both placeholders. -#}
{%- set chat_task = task if task is defined else 'chat' -%}
{%- set mark_pauses = pauses is defined and pauses -%}
{%- if chat_task not in ['tts', 'asr', 'generate', 'caption', 'chat'] -%}
    {{- raise_exception("The task must be 'tts', 'asr', 'generate', 'caption' or 'chat'.") -}}
{%- endif -%}
{%- if mark_pauses and chat_task not in ['tts', 'asr'] -%}
    {{- raise_exception("Pause marking is a 'tts' or 'asr' control.") -}}
{%- endif -%}
{%- if add_generation_prompt and messages and messages[-1]['role'] == 'assistant' -%}
    {{- raise_exception("An assistant generation prompt must follow a system or user message.") -}}
{%- endif -%}
{{- '⟨system⟩⟨' ~ chat_task ~ '⟩' -}}
{%- if stream is defined and stream -%}
    {{- '⟨stream⟩' -}}
{%- endif -%}
{%- if mark_pauses -%}
    {{- '⟨pauses⟩' -}}
{%- endif -%}
{%- for message in messages -%}
    {%- set role = message['role'] -%}
    {%- if role not in ['system', 'user', 'assistant'] or (role == 'system' and not loop.first) -%}
        {{- raise_exception('Only an initial system message and user/assistant turns are supported.') -}}
    {%- endif -%}
    {%- if role != 'system' -%}
        {{- '⟨' ~ role ~ '⟩' -}}
    {%- endif -%}
    {%- if message['content'] is string -%}
        {%- set content = [{'type': 'text', 'text': message['content']}] -%}
    {%- else -%}
        {%- set content = message['content'] -%}
    {%- endif -%}
    {%- for block in content -%}
        {%- if block['type'] == 'text' -%}
            {%- if role == 'user' and chat_task == 'tts' -%}
                {{- block['text'] -}}
            {%- elif role == 'assistant' -%}
                {{- block['text'] | trim -}}
            {%- else -%}
                {#- Descriptions, instructions and questions are spaced from what precedes them, unless they start
                with a speaker label. -#}
                {%- set text = block['text'] | trim -%}
                {%- if text.startswith('[backchannel:') -%}
                    {%- set label = text[13:] -%}
                {%- elif text.startswith('[') -%}
                    {%- set label = text[1:] -%}
                {%- else -%}
                    {%- set label = '' -%}
                {%- endif -%}
                {%- set number = label[8:] if label[:8] in ['speaker:', 'speaker '] else '' -%}
                {%- set speaker_led = (number[:1].isdigit() and number[1:2] == ']') or (number[:2].isdigit() and number[2:3] == ']') -%}
                {%- if text and not speaker_led -%}
                    {{- ' ' -}}
                {%- endif -%}
                {{- text -}}
            {%- endif -%}
        {%- elif block['type'] == 'audio' -%}
            {%- if role == 'assistant' -%}
                {%- if 'audio' in block or 'path' in block or 'url' in block -%}
                    {{- raise_exception('Assistant audio must be given as audio_codes [frames, num_codebooks].') -}}
                {%- endif -%}
                {{- '⟨audio⟩<|zonos_text_pad|>' -}}
            {%- else -%}
                {%- if 'audio_codes' in block -%}
                    {{- raise_exception('System and user audio is context audio; audio_codes are for assistant audio.') -}}
                {%- endif -%}
                {{- '⟨audio⟩⟨context_audio⟩' -}}
            {%- endif -%}
        {%- else -%}
            {{- raise_exception('Chat content blocks are text or audio.') -}}
        {%- endif -%}
    {%- endfor -%}
    {%- if role == 'assistant' -%}
        {{- '⟨end⟩' -}}
    {%- endif -%}
{%- endfor -%}
{%- if add_generation_prompt -%}
    {{- '⟨assistant⟩' -}}
    {%- if chat_task in ['tts', 'generate'] -%}
        {{- '⟨audio⟩' -}}
    {%- endif -%}
{%- endif -%}
"""


def control_tokens() -> list[str]:
    """The chat-v1 control tokens in id order from `CHAT_BASE`: named ones, `⟨reserved_i⟩` and `⟨context_audio⟩`."""
    names = {**ID_NAMES, CONTEXT_AUDIO: "context_audio"}
    return [f"⟨{names.get(CHAT_BASE + i, f'reserved_{i}')}⟩" for i in range(TEXT_PAD - CHAT_BASE)]


def _added(i: int, content: str) -> dict:
    return {"id": i, "content": content, "single_word": False, "lstrip": False, "rstrip": False, "normalized": False,
            "special": True}


def _dump(d: dict) -> bytes:
    """`tokenizers`' pretty serialization (`Tokenizer.save(pretty=True)`)."""
    return json.dumps(d, indent=2, ensure_ascii=False).encode()


def _config(d: dict) -> bytes:
    """Transformers' config serialization (`to_json_string`)."""
    return (json.dumps(d, indent=2, sort_keys=True) + "\n").encode()


def processor_files(tokenizer_json: bytes, codec: str = CODEC, *, refcomp_x_asr: int | None = None) -> dict[str, bytes]:
    """The processor and tokenizer files of a Transformers checkpoint directory, from the training `tokenizer.json`;
    `codec` is the Hub repo of the ZAC-1 audio tokenizer (its default revision is loaded)."""
    d = json.loads(tokenizer_json)
    model = d["model"]
    if model.get("type") != "BPE" or len(model["vocab"]) != CHAT_BASE - BPE_OFFSET or d.get("post_processor"):
        raise ValueError("not the training SuperBPE tokenizer.json")
    tail = [*enumerate(control_tokens(), CHAT_BASE), (TEXT_PAD, TEXT_PAD_TOKEN)]
    vocab = dict(zip(SPECIALS, range(BPE_OFFSET)))
    vocab.update((k, v + BPE_OFFSET) for k, v in model["vocab"].items())
    vocab.update((k, i) for i, k in tail)
    added = [_added(i, k) for i, k in enumerate(SPECIALS)]
    added += [{**a, "id": a["id"] + BPE_OFFSET} for a in d["added_tokens"]]
    added += [_added(i, k) for i, k in tail]
    bos, eos = (SPECIALS[i] for i in (BOS, EOS))
    post = {"type": "TemplateProcessing",
            "single": [{"SpecialToken": {"id": bos, "type_id": 0}}, {"Sequence": {"id": "A", "type_id": 0}},
                       {"SpecialToken": {"id": eos, "type_id": 0}}],
            "pair": [{"Sequence": {"id": "A", "type_id": 0}}, {"Sequence": {"id": "B", "type_id": 1}}],
            "special_tokens": {t: {"id": t, "ids": [i], "tokens": [t]} for i, t in ((BOS, bos), (EOS, eos))}}
    hf = {**d, "added_tokens": added, "post_processor": post, "model": {**model, "vocab": vocab}}
    processor = {**PROCESSOR, **({"refcomp_x_asr": int(refcomp_x_asr)} if refcomp_x_asr is not None else {}),
                 "feature_extractor": FEATURE_EXTRACTOR,
                 "audio_tokenizer": {"audio_tokenizer_class": "ZacModel", "audio_tokenizer_name_or_path": codec}}
    return {
        "chat_template.jinja": CHAT_TEMPLATE.encode(),
        "processor_config.json": _config(processor),
        "tokenizer.json": _dump(hf),
        "tokenizer_config.json": _config(TOKENIZER_CONFIG),
    }


def training_tokenizer(hf_dir: str | os.PathLike) -> bytes:
    """The training `tokenizer.json` bytes of a Transformers checkpoint directory: payload ids shifted back by
    `BPE_OFFSET`, without the specials, controls, padding and post-processor (the inverse of `processor_files`)."""
    d = json.loads((Path(hf_dir) / "tokenizer.json").read_bytes())
    model = d["model"]
    names = {v: k for k, v in model["vocab"].items()}
    if [names.get(i) for i in range(BPE_OFFSET)] != list(SPECIALS) or names.get(TEXT_PAD) != TEXT_PAD_TOKEN:
        raise ValueError(f"{hf_dir}: not a zonos3_small tokenizer.json")
    payload = range(BPE_OFFSET, CHAT_BASE)
    vocab = {names[i]: i - BPE_OFFSET for i in payload}
    added = [{**a, "id": a["id"] - BPE_OFFSET} for a in d["added_tokens"] if a["id"] in payload]
    return _dump({**d, "added_tokens": added, "post_processor": None, "model": {**model, "vocab": vocab}})


__all__ = ["CODEC", "CHAT_TEMPLATE", "control_tokens", "processor_files", "training_tokenizer"]
