# ZONOS3-Small

<div align="center">
  <a href="https://www.zyphra.com/our-work/zonos3-small" target="_blank">
    <img src="https://img.shields.io/badge/Blog-Read%20Blog-0A66C2?style=for-the-badge" alt="Blog">
  </a>
  <a href="https://huggingface.co/Zyphra/ZONOS3-Small" target="_blank">
    <img src="https://img.shields.io/badge/Hugging%20Face-Weights-FFD21E?style=for-the-badge&logo=huggingface&logoColor=black" alt="Hugging Face">
  </a>
  <a href="https://platform.zyphra.com/" target="_blank">
    <img src="https://img.shields.io/badge/Zyphra%20Cloud-Inference%20API-5B46F6?style=for-the-badge" alt="Zyphra Inference Cloud">
  </a>
  <a href="https://huggingface.co/datasets/Zyphra/ZONOS3-dataset" target="_blank">
    <img src="https://img.shields.io/badge/Dataset-ZONOS3--dataset-FFD21E?style=for-the-badge&logo=huggingface&logoColor=black" alt="Dataset">
  </a>
  <a href="https://discord.gg/gTW9JwST8q" target="_blank">
    <img src="https://img.shields.io/badge/Discord-Join%20Community-7289DA?style=for-the-badge&logo=discord&logoColor=white" alt="Discord">
  </a>
  <a href="LICENSES/Apache-2.0.txt" target="_blank">
    <img src="https://img.shields.io/badge/License-Apache%202.0-2EA44F?style=for-the-badge" alt="Apache 2.0">
  </a>
</div>

Inference engine, OpenAI-compatible server, Python library, and web studio for **ZONOS3-Small** — Zyphra's open-weight Mixture-of-Experts (MoE) audio-language model with **61 billion total parameters and 3.9 billion active**. Built on a 48-layer hybrid Gated DeltaNet + global attention latent-MoE backbone paired with the 15 fps, 10-codebook **ZAC 1** audio codec, ZONOS3-Small handles text-to-speech (TTS), automatic speech recognition (ASR), and general audio understanding (Omni) in a single model, running on NVIDIA Hopper with custom CuTe DSL (`sm_90a`) kernels and continuous batching.

**Weights:** [Zyphra/ZONOS3-Small](https://huggingface.co/Zyphra/ZONOS3-Small) (downloaded automatically on first run) · **Hosted API:** [Zyphra Inference Cloud](https://platform.zyphra.com/) · **Blog:** [ZONOS3-Small Release Post](https://www.zyphra.com/our-work/zonos3-small) · **Dataset:** [Zyphra/ZONOS3-dataset](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset) · **License:** [Apache 2.0](LICENSES/Apache-2.0.txt)

> **Note:** ZONOS3-Small is designed as a server-class model. For browsers, phones, and laptops, **ZONOS3-Mini** and its WebGPU and GGML runtimes remain the recommended choice.

## Capabilities

- **Text-to-speech, voice cloning & voice design** — zero-shot cloning from one or several reference clips (1–240 s total), registered persistent voices, **voice design from a written description** (e.g., *"Whispering, close to the mic asmr speaker"*), acoustic/studio quality steering via `instructions`, and streaming output
- **Freeform expressive tags, pronunciation & pauses** — natural-language inline delivery, pronunciation, and scene tags (such as `[laughs]`, `[dog barking in the background]`, `[nvidia pronounced en vi dee uh]`, `[seething and growling with rage]`, `[clears throat and pauses]`), non-speech sound events such as `[laughs]`, `[sighs]` or `[breath]`, timed `[pause:x]` gaps, classifier-free guidance toward the voice, the instructions and the tags, and optional spoken-form normalization across 43 languages via [zyphra-textnorm](https://github.com/Zyphra/zyphra-textnorm)
- **Incremental-text TTS** — feed text piece by piece over WebSocket or Python (e.g., from an LLM); audio begins once 3 words arrive while preserving prosody across chunks
- **Multi-speaker & full scene generation** — multiple reference voices or inline character/environment descriptions addressed with `[speaker:1]`, `[speaker:2]`, ... and up to 16 turns of dialogue history
- **Prompt-controlled & descriptive ASR / translation** — speech-to-text across 100+ languages (streaming, speaker labels, pause markers, windowed transcription for clips >300 s), custom output formatting via `instructions` (including descriptive ASR wrapping speaker, delivery, emotion, breaths, and background sounds in `[square brackets]`, language-switch tags, or structured YAML/JSON), and speech translation into 195 languages
- **Audio understanding (Omni) & captioning** — multi-turn chat combining audio and text inputs for freeform audio, speaker, and recording-environment descriptions, audio QA, and audio captioning; the model also supports structured outputs and OpenAI-format audio tool use
- **Sound generation & continuation** — text-to-audio sound generation, raw audio continuation, and raw text completion

## Requirements

| Component | Requirement |
|---|---|
| **GPU** | **1× NVIDIA H100 80 GB** for `q8` (~73 GiB VRAM, 8-bit experts) or `nvfp4` (~40 GiB VRAM, 4-bit NVFP4 experts); **2× H100 80 GB** for full `bf16` mode |
| **Driver** | NVIDIA driver 570+ (CUDA 12.8 compatible; no CUDA toolkit required) |
| **OS & Python** | Linux x86-64, Python 3.12+ |
| **Disk** | ~40 GiB for `nvfp4` weights, ~65 GiB for `q8` weights, ~120 GiB for `bf16` weights |

> Only the weight files needed for the chosen `--precision` are downloaded from Hugging Face.

## Installation

```bash
git clone https://github.com/Zyphra/ZONOS3-Small.git
cd ZONOS3-Small
```

Using [uv](https://docs.astral.sh/uv/) (recommended — uses the PyTorch CUDA 12.8 index configured in `pyproject.toml`):

```bash
uv venv --python 3.12
source .venv/bin/activate
uv pip install -e ".[server]"
```

Using `pip`:

```bash
pip install -e ".[server]" --extra-index-url https://download.pytorch.org/whl/cu128
```

### Optional extras

| Extra | Purpose |
|---|---|
| `server` | `zonos3-serve` HTTP/WebSocket server and compressed audio formats (`mp3`, `opus`, `aac`, `flac`, plus `decode_any`) |
| `convert` | `python -m zonos3.convert` when exporting the codec from a codec release (`transformers`, `numpy`) |
| `dev` | Test suite (`pytest`, `tokenizers`, `httpx`) |
| `oracle` | Regenerating golden test files from reference code |

On first startup, the engine compiles its CuTe DSL kernels and caches them in `~/.cache/zonos3/cute` (override with `QUACK_CACHE_DIR`). Subsequent starts load from cache.

## Quick Start

Start the server directly with [uv](https://docs.astral.sh/uv/) — no manual clone or install needed (downloads `Zyphra/ZONOS3-Small` in `q8` precision automatically):

```bash
uvx --python 3.12 \
  --index https://download.pytorch.org/whl/cu128 \
  --index-strategy unsafe-best-match \
  --from "zonos3[server] @ git+https://github.com/Zyphra/ZONOS3-Small" \
  zonos3-serve
```

*(The index flags pull `torch==2.11.0+cu128` from PyTorch's CUDA 12.8 index instead of PyPI's CUDA 13.0 build, since `uvx` does not read `[tool.uv.sources]` from a remote repo. If you already cloned the repo, run `uv run --python 3.12 --extra server zonos3-serve` instead — or `zonos3-serve` inside an activated virtualenv.)*

Wait until `GET /health` returns `{"status":"ok"}`, then synthesize speech:

```bash
curl -s http://localhost:8000/v1/audio/speech \
  -H 'content-type: application/json' \
  -d '{"input": "The quick brown fox jumps over the lazy dog.", "response_format": "wav"}' \
  -o out.wav
```

Or use the OpenAI Python SDK (note the default `--model-id` is `zyphra/ZONOS3-Small`):

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="not-needed")
with client.audio.speech.with_streaming_response.create(
    model="zyphra/ZONOS3-Small",
    voice="default",
    input="The quick brown fox jumps over the lazy dog.",
    response_format="wav",
) as resp:
    resp.stream_to_file("out.wav")
```

## Server & API

Run via `zonos3-serve` or `python -m zonos3.serve`:

```bash
# Default: 8-bit experts on GPU 0 (one replica per GPU when listing multiple)
zonos3-serve --devices 0 --port 8000

# Single-GPU 4-bit NVFP4 experts (lower VRAM, higher concurrency)
zonos3-serve --devices 0 --precision nvfp4 --port 8000

# Two-GPU data-parallel replicas (q8)
zonos3-serve --devices 0,1 --port 8000

# Two-GPU full bf16 (one replica split across both GPUs)
zonos3-serve --devices 0,1 --precision bf16 --port 8000

# Local converted artifact directory or specific Hugging Face revision
zonos3-serve --artifact /path/to/artifact --port 8000
zonos3-serve --artifact Zyphra/ZONOS3-Small --revision main --port 8000
```

`GET /health` returns HTTP `503` while loading, compiling, or draining on `SIGTERM`, and `200` with `{"status":"ok"}` once ready (including `"build"` when `--build` is set). Once kernels are cached, loading and warmup take roughly 45 seconds.

A Hugging Face repo like `Zyphra/ZONOS3-Small` holds the native artifact in its `zonos3/` folder (and the Transformers checkpoint at the root); only the files required for `--precision` (`q8`, `nvfp4`, or `bf16`) are downloaded. A Transformers checkpoint without a `zonos3/` folder (local or on the Hub) is converted once on CPU into `~/.cache/zonos3/artifacts` (override with `ZONOS3_CACHE`) and loaded from there.

### CLI flags

| Flag | Default | Description |
|---|---|---|
| `--artifact` | `Zyphra/ZONOS3-Small` | Native artifact directory, Transformers checkpoint directory, or Hugging Face repo ID |
| `--revision` | none | Hugging Face branch, tag, or commit (when `--artifact` is a repo ID) |
| `--devices` | `0` | Comma-separated CUDA device indices (e.g., `0,1`) |
| `--precision` | `q8` | `q8` (1 GPU per replica), `nvfp4` (1 GPU per replica), or `bf16` (2 GPUs per replica) |
| `--host`, `--port` | `0.0.0.0`, `8000` | Listen address |
| `--voices-dir` | `voices` | Directory for storing registered voices |
| `--api-keys-file` | none | File with one `client:key` (or bare `key`) per line; also reads comma-separated `ZONOS3_API_KEYS` |
| `--client-max-concurrency` | `0` | Max in-flight requests per client (`0` = unlimited; `429` above limit) |
| `--max-voices-per-client` | `0` | Max registered voices per client and in the shared catalog (`0` = unlimited) |
| `--max-streams` | `16` | Max concurrent requests per replica |
| `--max-queue` | `64` | Max queued requests before returning `429` |
| `--kv-pages` | `1024` | Attention KV-cache pages of 128 positions per replica |
| `--codec-device` | last LM GPU | CUDA device used by the audio decoder |
| `--model-id` | `zyphra/ZONOS3-Small` | Model ID accepted in requests (when supplied) and returned by `/v1/models` |
| `--build` | `$ZONOS3_BUILD` | Build identifier reported by `/health` |
| `--drain-timeout` | `30` | Seconds to wait for in-flight requests on `SIGTERM`/`SIGINT` |
| `--log-level` | `INFO` | Logging verbosity |

### Authentication & voice isolation

When API keys are configured, every route except `GET /health` requires `Authorization: Bearer <key>`.

- A `client:key` entry scopes uploaded voices to that client. Named clients can also use the shared voice catalog (entries marked `"shared": true` in listings), with private voices taking precedence on name collisions.
- The `admin` client and bare keys (or all callers when auth is disabled) manage the shared voice catalog.

### Endpoints

| Route | Purpose |
|---|---|
| `POST /v1/audio/speech` | Text-to-speech (streamed by default) |
| `GET`, `POST /v1/audio/voices` | List or register voices |
| `DELETE /v1/audio/voices/{name}` | Delete a registered voice |
| `POST /v1/audio/transcriptions` | Speech-to-text |
| `POST /v1/audio/translations` | Speech-to-text translation |
| `POST /v1/chat/completions` | Chat with text and audio inputs (text output) |
| `POST /v1/completions` | Raw text completion |
| `POST /v1/audio/generations` | Sound generation from a text prompt |
| `POST /v1/audio/continuations` | Raw audio continuation of an uploaded clip |
| `WS /v1/audio/speech/stream` | Streaming TTS from incremental text |
| `WS /v1/audio/transcriptions/stream` | Transcription of audio that arrives in pieces |
| `GET /health`, `GET /metrics`, `GET /v1/models` | Readiness, Prometheus metrics, and model listing |

Every generation route accepts optional sampling fields: `temperature`, `top_p`, `top_k`, `repetition_penalty`, `seed`, and `max_new_tokens`.

### Text-to-speech & voice cloning

Register a voice once (its encoded reference is cached), then synthesize with it:

```bash
curl -s http://localhost:8000/v1/audio/voices \
  -F name=alice \
  -F consent=yes \
  -F audio_sample=@ref.wav \
  -F ref_text="Transcript of ref.wav, optional."

curl -s http://localhost:8000/v1/audio/speech \
  -H 'content-type: application/json' \
  -d '{"input": "The quick brown fox jumps over the lazy dog.", "voice": "alice", "response_format": "wav"}' \
  -o out.wav
```

Key request options on `POST /v1/audio/speech`:

- **Voices**: `voice` accepts a registered name or `"default"` (no reference). Use `ref_audio` (base64 or `data:` URL, with optional `ref_text`) for one-off cloning without registering. Use `references` (up to 16 `{audio | voice, text}` items, up to 240 s total) for multi-speaker speech addressed as `[speaker:k]` in `input`.
- **Voice design, instructions & history**: `instructions` steers voice design from text (e.g., `"Whispering, close to the mic asmr speaker"`), delivery style, or recording quality (e.g., `"Close miked delivery at full bandwidth in a professional recording studio"`). `history` accepts up to 16 `{text, speaker, audio?}` prior dialogue turns (`audio` as base64 or `data:` URL).
- **Audio formats & sample rates**: `response_format` supports `mp3` (default for HTTP), `opus`, `aac`, `flac`, `wav`, and `pcm` (16-bit signed little-endian mono). Default sample rates are `24000` Hz for `pcm`, `48000` Hz for `opus`, and `44100` Hz for all other formats; override with `sample_rate` (`8000`–`48000`). Note: `speed` is not supported and must remain `1.0`.
- **Streaming & usage**: `stream` defaults to `true`. Set `stream_format: "sse"` for `speech.audio.delta` / `speech.audio.done` events (usage is reported in `speech.audio.done`). With `"stream": false`, usage is returned in the `x-usage-input-tokens`, `x-usage-output-tokens`, `x-usage-total-tokens`, and `x-finish-reason` response headers.
- **Text normalization**: Pass `language` (an ISO code like `de`, locale like `pt-BR`, or English name like `German`; 43 languages supported) to normalize `input` and `history` to spoken form via `zyphra-textnorm` (e.g., `"It costs $5.32."` → `"It costs five dollars thirty two cents."`). Omit `language` or pass `"auto"` to speak text as typed. Enclosing quotation marks around the input are stripped automatically.
- **Pause tags**: Insert `[pause:x]` (seconds) for timed gaps. Tags shorter than `0.35` s are dropped. Any tag ≥ `0.35` s enables pause mode automatically, or pass `pauses: true` explicitly; realized pauses are typically shorter than the written duration. With multiple speakers, paused input must open with a `[speaker:k]` tag, and each speaker turn is generated as its own exchange.
- **Expressive, pronunciation & non-speech tags**: Insert bracketed directions inline—both freeform delivery/pronunciation/scene cues (e.g., `[dog barking in the background]`, `[nvidia pronounced en vi dee uh]`, `[seething and growling with rage]`, `[clears throat and pauses]`) and non-speech events such as `[laughs]`, `[Laughter]`, `[sighs]`, `[breath]`, `[gasps]`, `[coughs]` or `[clears throat]`. A square-bracket tag reaches the model exactly as typed: the training text holds each event in many spellings, so none is respelled. Angle-bracket and full-width spellings take their bracket form (`<laugh>` → `[Laughter]`), and markup such as `**bold**` or `<b>` is stripped. Parenthesized `(laughs)` and `*sighs*` are kept as spoken text.
- **Guidance**: `reference_cfg`, `instruction_cfg` and `tag_cfg` (each `1`–`5`, default `1` = off) are classifier-free guidance scales toward the reference voices, the `instructions`, and the expressive bracket tags of `input`. For each scale above `1` whose condition the request has, the request also runs without that condition, and every audio frame is drawn from `full + (scale − 1) · (full − without)`. Each active scale takes one more of the server's `--max-streams` slots for the length of the request, so a request with all three costs as much as four.

Voice design and inline tags example:

```bash
curl -s http://localhost:8000/v1/audio/speech \
  -H 'content-type: application/json' \
  -d '{
    "instructions": "Whispering, close to the mic asmr speaker",
    "input": "[soft inhale] The map ends here. [short pause] Beyond that ridge, we are going to have to find our own way.",
    "response_format": "wav"
  }' \
  -o designed.wav
```

### Transcription & translation

```bash
curl -s http://localhost:8000/v1/audio/transcriptions -F file=@speech.wav
curl -s http://localhost:8000/v1/audio/transcriptions -F file=@meeting.mp3 -F speaker_labels=true -F stream=true
curl -s http://localhost:8000/v1/audio/transcriptions -F file=@speech.wav -F pauses=true   # marks gaps as [pause:x]
curl -s http://localhost:8000/v1/audio/transcriptions -F file=@speech.wav \
  -F 'instructions=Transcribe every word in the original language and wrap descriptions of who is speaking, delivery, emotion, breaths, and background sounds in [square brackets]'
curl -s http://localhost:8000/v1/audio/translations -F file=@speech.wav -F language=French
```

`speaker_labels` and `pauses` are mutually exclusive (`400` if both are set). Optional `instructions` (which can steer descriptive tagging, language-switch markers, or structured formats like YAML/JSON) and `prompt` (preceding text context) share a 256-token budget: an over-long `prompt` is truncated to its most recent tokens, while over-long `instructions` return `400`.

#### Streaming transcription over WebSocket

Connect to `WS /v1/audio/transcriptions/stream` to transcribe audio while it is still arriving. The model is given the audio `chunk_seconds` at a time and writes the text of each chunk before it needs the next one.

| Client message | Description |
|---|---|
| `{"type": "session.config", "sample_rate": 16000, "chunk_seconds": 2.0, ...}` | Required first message (may be resent between recordings). `sample_rate` (default `16000`) is that of the audio you send; `chunk_seconds` (default `2.0`, `0.5`–`10`; training used `0.5`–`3`) is how much audio the model reads at a time. Also `instructions`, `max_seconds` (default 300) and sampling fields. |
| binary frame | The recording as 16-bit signed little-endian mono PCM, cut anywhere. |
| `{"type": "input.done"}` | Ends the recording; keeps the connection open. |
| `{"type": "session.close"}` | Cancels any active transcription and closes the session. |

The server responds with `session.configured`, then `transcript.text.delta` events as text is written, `transcript.text.done` (with the whole `text`, `usage` and `finish_reason`) and `session.done`. Streaming transcripts are plain text: speaker labels, pause marks and `prompt` context are not available here.

### Chat & audio captioning

Send text and `input_audio` content parts to `POST /v1/chat/completions` (set `task: "caption"` for audio captioning; responses are text-only — use `/v1/audio/speech` for audio output). Leading text-only `system` or `developer` messages are accepted as the system prompt (up to 4096 tokens, `task: "chat"` only).

```bash
{ printf '{"max_tokens": 200, "messages": [{"role": "user", "content": [{"type": "input_audio", "input_audio": {"format": "wav", "data": "'
  base64 -w0 clip.wav
  printf '"}}, {"type": "text", "text": "What is happening in this recording?"}]}]}'
} | curl -s http://localhost:8000/v1/chat/completions -H 'content-type: application/json' --data-binary @-
```

Set `logprobs: true` to get the log-probability of every generated token in `choices[0].logprobs.content`, and `top_logprobs` (`0`–`100`) for that many of the likeliest tokens at each position. They are computed at temperature 1 over the tokens an answer may contain, whatever the sampling settings; streamed, each chunk carries the entries of its tokens.

### Sound generation, audio & text continuation

```bash
# Sound generation
curl -s http://localhost:8000/v1/audio/generations \
  -H 'content-type: application/json' \
  -d '{"prompt": "Rain falling on a tin roof.", "max_seconds": 8, "response_format": "wav"}' \
  -o rain.wav

# Audio continuation (returns only the newly generated audio)
curl -s http://localhost:8000/v1/audio/continuations \
  -F file=@clip.wav -F max_seconds=10 -F response_format=wav \
  -o continued.wav

# Text completion
curl -s http://localhost:8000/v1/completions \
  -H 'content-type: application/json' \
  -d '{"prompt": "The capital of France is", "max_tokens": 20}'
```

### Streaming TTS over WebSocket

Connect to `WS /v1/audio/speech/stream` to synthesize speech from text that arrives incrementally. Clients send JSON text frames; the server replies with JSON events and binary audio frames. A single connection can serve multiple utterances.

| Client message | Description |
|---|---|
| `{"type": "session.config", "voice": "alice", "response_format": "pcm", ...}` | Required first message (may be resent between utterances). Defaults to `pcm` (s16le, 24 kHz mono). Supports `voice`, `references`, `ref_audio`, `ref_text`, `instructions`, `language`, `pauses`, `sample_rate`, `max_seconds`, `lookahead`, `reference_cfg`, `instruction_cfg`, `tag_cfg`, and sampling fields. |
| `{"type": "input.text", "text": "..."}` | Appends text to the current utterance. |
| `{"type": "input.done"}` | Finalizes the current utterance; keeps the connection open. |
| `{"type": "session.close"}` | Cancels any active utterance and closes the session. |

The server responds with `session.configured`, followed per utterance by `audio.start`, binary audio frames, `audio.done` (with `usage` and `finish_reason`), and `session.done`. Audio starts once 4 words arrive (3 plus the lookahead).

`lookahead` (`0`–`3` words, default `1`) lets the model see the next words before it voices a piece of text: each piece is spoken without its last `lookahead` words, which are shown to the model as a preview and spoken with the following piece, so audio trails the text by that many words. Keep it at `1` or more when text arrives a few words at a time: without a preview the model often does not stop where a piece ends (in our test, text fed four words at a time came out with 42–78% word errors at `0` and about 6% at `1`).

```python
import asyncio
import json
import websockets

async def main():
    async with websockets.connect("ws://localhost:8000/v1/audio/speech/stream", max_size=None) as ws:
        await ws.send(json.dumps({"type": "session.config", "voice": "alice", "response_format": "pcm"}))
        await ws.recv()  # session.configured

        for piece in ["Hello there, ", "this text arrives ", "in pieces."]:
            await ws.send(json.dumps({"type": "input.text", "text": piece}))
        await ws.send(json.dumps({"type": "input.done"}))

        pcm = bytearray()
        while True:
            msg = await ws.recv()
            if isinstance(msg, bytes):
                pcm += msg  # s16le, 24 kHz mono
            elif json.loads(msg)["type"] == "session.done":
                break

asyncio.run(main())
```

## Python Library

Every capability is available in-process via `zonos3.Engine`. Calls return a `Stream` (iterable with `for` or `async for`) yielding `Audio(pcm)` (float32 mono at 44.1 kHz), `Text(delta)`, and finally `Done(finish_reason, usage)`.

```python
import torch
from zonos3 import Audio, Done, Engine, Turn, Voice
from zonos3.audio import read_wav, write_wav

# Loads q8 experts on GPU 0 (downloads from Hugging Face if not cached; or pass a local path)
engine = Engine.load("Zyphra/ZONOS3-Small")
# Two-GPU bf16 mode:
# engine = Engine.load("Zyphra/ZONOS3-Small", devices=[0, 1], precision="bf16")

# Text-to-speech
pcm = engine.speak("Hello there.").audio()
write_wav("hello.wav", pcm, 44100)

# Voice cloning & streaming
wave, sr = read_wav("ref.wav")
voice = engine.voice(wave, sr, transcript="Transcript of ref.wav, optional.")
engine.register_voice("alice", voice)

chunks = []
for event in engine.speak("Streaming, chunk by chunk.", voices=["alice"]):
    if isinstance(event, Audio):
        chunks.append(event.pcm)
    elif isinstance(event, Done):
        print(event.finish_reason, event.usage)

voice.save("alice.safetensors")  # reload later with Voice.load("alice.safetensors")

# Multi-speaker dialogue (one request per turn for strict voice locking)
bob = Voice.load("bob.safetensors")
turns = [("alice", "Did you see the game last night?"), (bob, "I did. What an ending!")]
dialogue = torch.cat([engine.speak(text, voices=[v]).audio() for v, text in turns])

# Incremental-text TTS (feed() and end() are thread-safe)
stream = engine.speak_stream(voices=["alice"])
stream.feed("Hello there, ")
stream.feed("this text arrives in pieces.")
stream.end()
pcm = stream.audio()

# Lookahead and guidance (each guidance scale above 1 uses one more stream slot)
stream = engine.speak_stream(voices=["alice"], lookahead=2)   # default 1
pcm = engine.speak("[whispering] Keep it down.", voices=["alice"], reference_cfg=2.0, tag_cfg=1.5).audio()

# Transcription & translation
wave, sr = read_wav("speech.wav")
print(engine.transcribe(wave, sr).text())

# Transcription of audio that arrives in pieces
live = engine.transcribe_stream()
for start in range(0, len(wave), 2 * sr):                      # 2 s at a time
    live.feed(wave[start:start + 2 * sr], sr, final=start + 2 * sr >= len(wave))
print(live.text())                                             # or iterate the stream for Text events as they come
print(engine.transcribe(wave, sr, speaker_labels=True).text())
print(engine.translate(wave, sr, language="French").text())

# Chat with audio and text
answer = engine.chat([Turn("user", [(wave, sr), "Summarize this clip."])]).text()
for ev in engine.chat([Turn("user", ["Is the sky blue?"])], top_logprobs=5):   # Logprob events precede each token's Text
    print(ev)

# Sound generation, audio continuation, text completion
rain = engine.generate_audio("Rain falling on a tin roof.", max_seconds=8).audio()
more = engine.continue_audio(wave, sr, max_seconds=10).audio()  # only the new audio
text = engine.complete_text("The capital of France is", max_tokens=20).text()

engine.close()
```

### Library notes

- **Sampling**: Pass `sampling=` as a `zonos3.Sampling` instance or dict (e.g., `sampling={"temperature": 0.6, "seed": 7}`). Audio defaults to `temperature=0.75`, `top_k=80`, `top_p=0.69`, `repetition_penalty=2.4`; text defaults to greedy decoding (`temperature=0.0`).
- **Duration limits**: Reference clips must be at least 1 s (only the first 240 s are used). Recordings longer than 300 s are transcribed in windows, passing the trailing words of the previous window as context (up to 256 tokens).
- **Control & stats**: Call `stream.cancel()` to abort a request and `engine.stats()` to inspect queue depth, active streams, and GPU memory.
- **Errors**: `PromptTooLong`, `Overloaded`, and `InvalidAudio` all inherit from `EngineError`.
- **Text normalization**: Pass `language="de"` to `speak()` or `speak_stream()` to normalize numbers, dates, currency, units, and abbreviations while preserving `[speaker:k]` and `[pause:x]` tags.
- **Audio decoding**: `zonos3.audio.decode_any(data: bytes)` decodes `mp3`, `flac`, `ogg`, and other containers (requires the `server` extra).
- **Multi-speaker ordering**: When passing multiple voices in one request (`voices=[a, b]` with `[speaker:1] ... [speaker:2] ...`), `speak()` automatically renumbers speakers by first appearance so `[speaker:k]` maps to the `k`-th voice regardless of who speaks first. Because `speak_stream()` (and the WebSocket API) process text as it arrives, list `voices` in the order speakers first talk.

## Zonos3 Studio

`studio/` is a web UI covering Speak, Dialogue, Converse (assistant and interpreter), Listen, Sound, Text, and Voices, where outputs can be chained across workspaces. A pre-built bundle is included, served by a zero-dependency Node server that proxies `/v1` (HTTP and WebSocket) and `/health` to your inference server (requires Node 20+):

```bash
node studio/server.mjs --upstream http://gpu-host:8000
# Serves at http://127.0.0.1:8080 (also accepts --host, --port, --api-key-file)
```

If running on a remote host, forward the port so the browser grants microphone access over `localhost`:

```bash
ssh -L 8080:127.0.0.1:8080 gpu-host
```

Studio polls `/health` only while its tab is visible and has received input within the last 5 minutes (allowing scale-to-zero deployments to idle down). Clips and documents are stored locally in the browser (IndexedDB) and can be exported or imported as a `.zip` from Settings. Voices can be uploaded directly in the UI or batch-registered from a custom manifest with `node studio/scripts/seed-voices.mjs --upstream <url> --picks <picks.json>` (supports `--dry-run` and `--replace`).

For Studio development (Node 20+, pnpm 10):

```bash
pnpm --dir studio install
ZONOS3_UPSTREAM=http://gpu-host:8000 pnpm --dir studio dev
```

Available scripts: `check`, `test`, `test:server`, `test:seed`, `build`, and `e2e` (runs Playwright against a fake upstream; pass `E2E_UPSTREAM=http://gpu-host:8000 pnpm --dir studio e2e --project real` to test against a live server).

## Architecture & Training

ZONOS3-Small builds on the ZONOS3-Mini recipe—scaling active parameters by ~40× while adding audio context compression and broad multi-task chat-format pretraining across speech, text, and general audio.

| Component | Specification |
|---|---|
| **Parameters** | **61B total / 3.9B active** per token |
| **Backbone** | 48 layers, width 2,560; 3:1 hybrid of **36 Gated DeltaNet (GDN)** layers (12 Q/K heads, 24 V heads) and **12 global attention** layers; Attention Residuals |
| **MoE FFN** | Latent MoE with **256 experts** (**8 active** per token), routed in a 640-dimensional latent space |
| **Audio Codec** | **Zyphra Audio Codec 1 (ZAC 1)** — 15 fps, 10 codebooks, 44.1 kHz |
| **Text Tokenizer** | **40,960-entry SuperBPE** vocabulary (1.37× more text content per FLOP budget and lower TTS WER vs. ZONOS3-Mini's 8,192 vocab) |
| **Audio Context Compression** | 16-layer transformer encoder compressing read audio **2×** for voice references (up to 240 s across clips/speakers) and **8×** for ASR/Omni (1.29× training speedup, ~5× ASR/Omni prefill speedup); no separate speaker-embedding path |
| **Optimization** | 269,000 steps × 12M tokens/step, **Muon + AdamW**, warmup-stable-decay (final 20% decay) |

Pretraining data is rendered into a unified chat format at load time (TTS/ASR, with or without speaker labels or pause marks, single-turn or multi-turn history, whole text or streamed chunks with short lookahead), using 17 million mined same-speaker clip pairs for reference matching:

| Share | Unique Hours / Volume | Data |
|---:|---|---|
| **58%** | ~5M hours | Speech with transcripts, trained bidirectionally (TTS and ASR) |
| **35%** | 1.1T tokens | Text: instruction/conversation data, web text, and parallel translation data |
| **4%** | 2.2M hours | Raw audio continuation |
| **1.4%** | ~330k hours | Natural language + audio pretraining corpus and translation data for ASR |
| **0.8%** | ~19k hours | SFT-quality natural language + audio data |

## Training Data

The openly licensed portion of ZONOS3's speech training data and ASR labels is indexed in [Zyphra/ZONOS3-dataset](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset) and split by license family:

- **Audio + ASR labels** (~320k hours / 18.53 TiB across 175 configs): [CC0 / public domain](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset-cc0), [CC-BY / Apache-2.0 / MIT / ODC-BY](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset-cc-by), and [CC-BY-SA](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset-cc-by-sa)
- **Labels only** (~1.64M hours across 56 configs, linked to upstream publishers): [Zyphra/ZONOS3-dataset-labels](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset-labels)
- **Chat-task labels** (25.9M rows of speech translation, audio QA, and voice descriptions): [Zyphra/ZONOS3-Omni-Atlas](https://huggingface.co/datasets/Zyphra/ZONOS3-Omni-Atlas)

Per-source licenses and provenance are documented in [`sources.csv`](https://huggingface.co/datasets/Zyphra/ZONOS3-dataset/blob/main/sources.csv).

## Benchmarks & Evaluations

### Speech Generation (TTS)

![ZONOS3-Small vs leading TTS models: ZTTS2-Eval clean WER, all 35 languages and English and Chinese](assets/zonos3_small_tts.webp)

| Benchmark | Metric | ZONOS3-Small | Notes |
|---|---|---:|---|
| **ZTTS2-Eval Clean** (35 languages) | Macro-avg WER ↓ | **4.84%** | #1 of 23 full-coverage systems |
| **ZTTS2-Eval Clean** (English & Chinese) | Macro-avg WER ↓ | **2.52%** | #1 among compared models |
| **ZTTS2-Eval In-the-Wild** (20 languages) | WER ↓ | **4.7%** | #2 overall |
| **Zyphra TTS Capability Index v1** (reference mode) | Score ↑ | **53.9** | #9 of 38 overall (vs. 44.6 for ZONOS3-Mini) |
| **Higgs Multilingual Eval** (110 languages, step 110k/269k) | Overall ER ↓ / Sim ↑ | **18.8%** / **0.673** | #5 of 14; beats ZONOS3-Mini in 69/110 languages |

### Automatic Speech Recognition (Hugging Face Open ASR Leaderboard)

![ZONOS3-Small ranks third overall and first among open-weight models on the 10-language Open ASR Leaderboard](assets/zonos3_small_asr_multilingual.webp)

| Track | Metric | ZONOS3-Small | Standing |
|---|---|---:|---|
| **Multilingual** (10 languages, v1.20.0) | Mean rank ↓ | **10.8** | #3 overall · **#1 open-weight model** |
| **Multilingual** (8 commonly supported languages) | Mean ER ↓ | **4.07%** | #4 overall · **#1 open-weight model** |
| **General English** | Leaderboard rank | **#14** (open-weight) | Outperforms Whisper-Large-V3 & Canary-1B-v2 |
| **Long-Form English** (Dec 18, 2026) | WER ↓ | **10.27%** | #9 overall |

### Audio Understanding (Omni)

![Audio understanding accuracy across MMAU, MMAR, Big Bench Audio, MMSU, and MMAU-Pro](assets/zonos3_small_audio_understanding.webp)

| Benchmark | ZONOS3-Small | Qwen4-35B-A3B + ZONOS3-Small (Tool) |
|---|---:|---:|
| **MMAU** (1,000 test-mini) | 74.9% | **81.1%** |
| **MMAR** | 64.0% | **73.9%** |
| **Big Bench Audio** | 79.4% | **99.1%** |
| **MMSU** (after reasoning; tool on 1,600 / 5,000) | 63.9% | **84.2%** |
| **MMAU-Pro** (tool on 1,100 / 5,304) | 55.3% | **66.6%** |

## Performance

Measured on **1× NVIDIA H100 80 GB** with 8-bit experts (`python tools/bench.py`):

| Metric | Result |
|---|---|
| Decode step (1 stream / 16 streams) | 3.6 ms / 10.9 ms |
| Prefill (50 rows / 1024 rows) | 15 ms / 44 ms |
| Time to first audio, registered voice (p95 at 1 / 4 / 8 / 16 concurrent) | 70 / 115 / 175 / 220 ms |
| Transcription RTF (LibriSpeech `test-clean`, 16 concurrent) | 0.010 |
| `q8` vs. `bf16` teacher-forced audio cross-entropy | 5.960 vs. 5.961 (Δ 0.001) |

To re-tune GEMM or expert kernels for your environment, run `python tools/bench.py --tune-gemm` or `--tune-experts` (updates `zonos3/kernels/tuning.json`).

In addition to this native CuTe DSL runtime (`zonos3-serve`), [Zyphra/ZONOS3-Small](https://huggingface.co/Zyphra/ZONOS3-Small) ships a Hugging Face Transformers checkpoint (`Zonos3SmallForConditionalGeneration`) at its root and provides day-0 **SGLang** support via a unified OpenAI-style streaming chat completions endpoint. For hosted inference, use the [Zyphra Inference Cloud](https://platform.zyphra.com/).

## Converting Checkpoints

The official [Zyphra/ZONOS3-Small](https://huggingface.co/Zyphra/ZONOS3-Small) repo already includes pre-converted weights in `zonos3/`. You only need `zonos3.convert` when converting a raw training DCP checkpoint or a Transformers checkpoint (`model_type: zonos3_small`, e.g., the root of `Zyphra/ZONOS3-Small` or the output of `zonos3.export_hf`) manually on CPU:

```bash
# From a PyTorch DCP training checkpoint (containing params.json; requires the convert extra for the codec)
python -m zonos3.convert \
  --checkpoint /path/to/checkpoint \
  --out /path/to/artifact \
  --codec-release /path/to/codec-release \
  --experts q8

# From a Transformers checkpoint (no --params needed; loads codec from Zyphra/ZAC-1-hf, revision full_mr)
python -m zonos3.convert \
  --checkpoint /path/to/ZONOS3-Small \
  --out /path/to/artifact \
  --experts both
```

<details>
<summary>Conversion flags, artifact layout, and exporting to Transformers</summary>

| Flag | Description |
|---|---|
| `--checkpoint` | Training DCP step directory or Transformers checkpoint directory |
| `--params` | Path to `params.json` (default: `<checkpoint>/params.json` for a DCP; not needed for Transformers checkpoints) |
| `--out` | Output directory (must be empty unless `--resume` is set) |
| `--experts` | `q8` (default, 1-GPU), `nvfp4` (1-GPU, 4-bit), `bf16` (2-GPU), `both` (`q8` + `bf16`), or `all` |
| `--device` | Device for NVFP4 quantization (defaults to `cuda` if available, else `cpu`) |
| `--calibration` | Optional directory of captured MoE inputs (`L<layer>/*.pt`) to cast NVFP4 experts with GPTQ |
| `--holdout-every` | Every n-th calibration capture held out to measure GPTQ output error (default `10`) |
| `--codec-release` | Directory containing codec decoder, encoder, and teacher weights (training checkpoints) |
| `--zac`, `--zac-revision` | ZAC-1 Transformers codec directory or Hub repo and revision (Transformers checkpoints; default `Zyphra/ZAC-1-hf`, `full_mr`) |
| `--only` | `lm`, `codec`, or `all` (default) |
| `--resume` | Keep output files whose `manifest.json` entry still matches |

Output directory layout:

| File | Size | Contents |
|---|---:|---|
| `lm_dense.safetensors` | 3.7 GiB | Embeddings, attention, GDN layers, router, heads (`bf16`) |
| `lm_experts_q8.safetensors` | 56 GiB | Experts in `int8` with one `fp32` scale per row |
| `lm_experts_nvfp4.safetensors` | 31 GiB | Experts in NVFP4 (`e2m1` codes, `e4m3` block scales per 16 inputs, `fp32` global scale per expert) |
| `lm_experts_bf16.safetensors` | 111 GiB | Experts in `bf16` (`--experts bf16`, `both`, or `all`) |
| `refcomp.safetensors` | 0.5 GiB | Reference-audio encoder and dequantizer |
| `wave_encoder.safetensors` | 0.4 GiB | Trained wave encoder for context audio (when present) |
| `codec_decoder.safetensors`, `codec_encoder.safetensors`, `teacher.safetensors` | 4.6 GiB | Audio codec |
| `tokenizer.json`, `config.json`, `manifest.json` | — | Tokenizer, model config, and file sizes/SHA-256 hashes |

**Export to Transformers:** `zonos3.export_hf` writes a training checkpoint in Transformers format (`Zonos3SmallForConditionalGeneration` with its processor; `bf16` weights in 2 GB shards, ~123 GB; loads the codec from `Zyphra/ZAC-1-hf`):

```bash
python -m zonos3.export_hf --checkpoint /path/to/checkpoint --out /path/to/ZONOS3-Small
```

</details>

## Development & Testing

```bash
uv pip install -e ".[server,dev]"

# CPU-only unit tests (requires tokenizer.json from an artifact)
ZONOS3_TOKENIZER=/path/to/tokenizer.json pytest -q -m "not gpu and not full" tests

# Full suite including kernel, LM, and codec tests (requires an H100)
pytest tests -q

# End-to-end integration tests on the full model (optional Z3_ASR_MANIFEST JSONL with audio/text)
Z3_ARTIFACT=/path/to/artifact pytest tests/test_integration.py -s
```

Additional utilities under `tools/`:

- `tools/bench.py` — step/prefill timings, kernel breakdown, time to first audio under load, and kernel tuning
- `tools/eval_asr.py` — ASR error rates and `--tts-roundtrip` synthesis evaluation
- `tools/check_hf_mapping.py` — validates Hugging Face export tensor mapping
- `tools/check_hf_lm.py` — validates Transformers export names and shapes against the Transformers model, DCP metadata, and Hub export
- `tools/check_codec_from_hf.py` — validates codec files converted from `Zyphra/ZAC-1-hf` against an artifact's
- `tools/make_*goldens.py` — regenerates golden test fixtures (requires the `oracle` extra)

## License & Acknowledgments

ZONOS3-Small is licensed under the [Apache License 2.0](LICENSES/Apache-2.0.txt).

Code adapted from **vLLM**, **FlashInfer**, **Hugging Face Transformers**, **TorchAudio**, and **sglang-omni** retains its original license headers. Full attributions are listed in [`NOTICE`](NOTICE), and license texts are in [`LICENSES/`](LICENSES/).

The CuTe DSL kernels depend on NVIDIA's CUTLASS Python DSL (`nvidia-cutlass-dsl`), distributed under the NVIDIA Software License Agreement.

## Citation

```bibtex
@misc{zyphra2026zonos3small,
  title         = {{ZONOS3-Small Technical Report}},
  author        = {Gabriel Clark and Sofian Mejjoute and George Close and Beren Millidge},
  year          = {2026},
  note          = {Technical report forthcoming},
  url           = {https://huggingface.co/Zyphra/ZONOS3-Small},
}
```
