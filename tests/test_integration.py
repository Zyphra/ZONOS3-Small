"""End-to-end capability tests on the real model: one engine (8-bit experts, one GPU) serves every test.

Runs only with a converted artifact (``--artifact DIR`` or ``Z3_ARTIFACT``). Tests that need recorded speech read
LibriSpeech test-clean through a manifest (``Z3_ASR_MANIFEST``: JSON lines with ``audio`` and ``text``) and skip
without it. Generated speech is checked by transcribing it with the model's own ASR; cloned voices by their pitch.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

import pytest
import torch

from zonos3.audio import decode_any, resample, write_wav

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from eval_asr import normalise, rate  # noqa: E402

pytestmark = [pytest.mark.gpu, pytest.mark.full]
SR = 44100
MANIFEST = os.environ.get(
    "Z3_ASR_MANIFEST",
    "/mnt/mfs/checkpoints/george/zonos3_d2560_bench_data/asr/librispeech_test_clean/manifest.jsonl")
SENTENCE = "The quick brown fox jumps over the lazy dog, and then it runs back home before the rain begins."


# ------------------------------------------------------------------------------------------------ fixtures
@pytest.fixture(scope="module")
def engine(request, device):
    artifact = request.config.getoption("--artifact") or os.environ.get("Z3_ARTIFACT")
    if not artifact:
        pytest.skip("set Z3_ARTIFACT (or --artifact) to a converted artifact")
    precision = request.config.getoption("--precision") or os.environ.get("Z3_PRECISION", "q8")
    from zonos3 import Engine

    engine = Engine.load(artifact, devices=[device.index or 0], precision=precision)
    yield engine
    engine.close()             # frees the GPU for the later test modules (the server test's app still holds it)


@pytest.fixture(scope="module")
def librispeech():
    """(wave float32, sample rate, transcript) of 60 manifest utterances spread over the file (many speakers)."""
    path = Path(MANIFEST)
    if not path.exists():
        pytest.skip(f"no ASR manifest at {path} (set Z3_ASR_MANIFEST)")
    lines = path.read_text().splitlines()
    rows = [json.loads(line) for line in lines[:: max(len(lines) // 60, 1)][:60]]
    out = []
    for r in rows:
        wave, sr = decode_any(Path(r["audio"]).read_bytes())
        out.append((wave, sr, r["text"]))
    return out


@pytest.fixture(scope="module")
def utterance(librispeech):
    """One 8-16 s utterance (wave, sample rate, transcript)."""
    return next(u for u in librispeech if 8.0 <= u[0].numel() / u[1] <= 16.0)


# ------------------------------------------------------------------------------------------------ helpers
def wer(ref: str, hyp: str) -> float:
    return rate([(ref, hyp)], "en")


def transcript(engine, pcm: torch.Tensor) -> str:
    return engine.transcribe(pcm, SR).text().strip()


def run(stream) -> tuple[torch.Tensor, str, object]:
    """(audio, text, Done) of a finished stream."""
    from zonos3 import Audio, Done, Text

    audio, text, done = [], [], None
    for ev in stream:
        if isinstance(ev, Audio):
            audio.append(ev.pcm)
        elif isinstance(ev, Text):
            text.append(ev.delta)
        elif isinstance(ev, Done):
            done = ev
    return (torch.cat(audio) if audio else torch.zeros(0)), "".join(text), done


def rms(pcm: torch.Tensor) -> float:
    return float(pcm.pow(2).mean().sqrt()) if pcm.numel() else 0.0


def median_f0(wave: torch.Tensor, sr: int) -> float:
    """Median pitch (Hz) of the voiced 40 ms frames: autocorrelation peak in 60-400 Hz above 0.6."""
    w = resample(wave.float(), sr, 16000)
    frames = w.unfold(0, 640, 160)
    frames = frames - frames.mean(1, keepdim=True)
    energy = frames.pow(2).mean(1)
    spec = torch.fft.rfft(frames, n=1280)
    ac = torch.fft.irfft(spec.abs().pow(2), n=1280)[:, :640]
    ac = ac / ac[:, :1].clamp_min(1e-12)
    lo, hi = 16000 // 400, 16000 // 60
    peak, lag = ac[:, lo:hi].max(1)
    voiced = (peak > 0.6) & (energy > 0.1 * energy.max())
    if int(voiced.sum()) < 10:
        return float("nan")
    return float((16000.0 / (lag[voiced] + lo).float()).median())


# ------------------------------------------------------------------------------------------------ speech
def test_speak_round_trip(engine):
    pcm, _, done = run(engine.speak(SENTENCE, sampling={"seed": 1}))
    seconds = pcm.numel() / SR
    print(f"speak: {seconds:.2f} s, done {done.finish_reason} {done.usage}")
    assert done.finish_reason == "stop"
    assert done.usage["output_tokens"] > 0 and done.usage["input_tokens"] > 0
    words = len(SENTENCE.split())
    assert words / 5.0 < seconds < words / 1.2            # 1.2 to 5 words per second
    assert rms(pcm) > 1e-3 and float(pcm.abs().max()) <= 1.0
    hyp = transcript(engine, pcm)
    print("speak transcript:", hyp)
    assert wer(SENTENCE, hyp) <= 10.0


def test_seeded_speech_repeats(engine):
    a, _, _ = run(engine.speak("Seeded requests sound the same every time.", sampling={"seed": 7}))
    b, _, _ = run(engine.speak("Seeded requests sound the same every time.", sampling={"seed": 7}))
    c, _, _ = run(engine.speak("Seeded requests sound the same every time.", sampling={"seed": 8}))
    # same codes; the streaming decoder's chunking (timing-dependent) moves samples by ~1e-8
    assert a.shape == b.shape and torch.allclose(a, b, atol=1e-5)
    assert not (a.shape == c.shape and torch.allclose(a, c, atol=1e-3))


def _contrasting_voices(engine, librispeech):
    """The highest- and lowest-pitched utterances of at least 4 s, as (Voice, reference pitch)."""
    pitched = []
    for wave, sr, _ in librispeech:
        if wave.numel() / sr >= 4.0:
            pitched.append((median_f0(wave, sr), wave, sr))
    pitched = [p for p in pitched if p[0] == p[0]]
    pitched.sort(key=lambda p: p[0])
    (f_lo, w_lo, sr_lo), (f_hi, w_hi, sr_hi) = pitched[0], pitched[-1]
    if f_hi / f_lo < 1.4:
        pytest.skip("no two reference voices of clearly different pitch among the utterances")
    return (engine.voice(w_lo, sr_lo), f_lo), (engine.voice(w_hi, sr_hi), f_hi)


def test_cloned_voices_keep_their_pitch(engine, librispeech):
    (low, f_low), (high, f_high) = _contrasting_voices(engine, librispeech)
    out_low, _, _ = run(engine.speak(SENTENCE, voices=[low], sampling={"seed": 1}))
    out_high, _, _ = run(engine.speak(SENTENCE, voices=[high], sampling={"seed": 1}))
    g_low, g_high = median_f0(out_low, SR), median_f0(out_high, SR)
    print(f"pitch: references {f_low:.0f} / {f_high:.0f} Hz, clones {g_low:.0f} / {g_high:.0f} Hz")
    assert g_high / g_low > 1.25
    assert abs(g_low / f_low - 1) < 0.3 and abs(g_high / f_high - 1) < 0.3
    for out in (out_low, out_high):
        assert wer(SENTENCE, transcript(engine, out)) <= 15.0


def test_registered_voice_hits_prefix_cache(engine, librispeech):
    (low, _), _ = _contrasting_voices(engine, librispeech)

    def hits():
        return sum(r["prefix_cache"]["hits"] for r in engine.stats()["replicas"])

    engine.register_voice("integration-low", low)
    try:
        before = hits()
        pcm, _, done = run(engine.speak(SENTENCE, voices=["integration-low"], sampling={"seed": 2}))
        assert hits() == before + 1
        assert done.finish_reason == "stop"
        assert wer(SENTENCE, transcript(engine, pcm)) <= 15.0
    finally:
        engine.unregister_voice("integration-low")


def test_streamed_speech_starts_before_the_text_ends(engine):
    from zonos3 import Audio, Done

    first, rest = "Streaming speech starts early, ", "long before the rest of this sentence has even arrived."
    fed = engine.speak_stream(sampling={"seed": 3})
    fed.feed(first)
    chunks, got_audio, done = [], threading.Event(), []

    def consume():
        for ev in fed:
            if isinstance(ev, Audio):
                chunks.append(ev.pcm)
                got_audio.set()
            elif isinstance(ev, Done):
                done.append(ev)

    t = threading.Thread(target=consume)
    t.start()
    assert got_audio.wait(30), "no audio before the text was finished"
    fed.feed(rest)
    fed.end()
    t.join(60)
    assert done and done[0].finish_reason == "stop"
    hyp = transcript(engine, torch.cat(chunks))
    print("stream transcript:", hyp)
    assert wer(first + rest, hyp) <= 15.0


def test_concurrent_speech_streams_stay_separate(engine):
    texts = ["Please close the window before you leave the house.",
             "The museum opens at nine in the morning on weekdays.",
             "My brother plays the violin in a small orchestra.",
             "We planted tomatoes and peppers in the garden this spring.",
             "The train to the airport leaves from platform four.",
             "She painted the old wooden fence a bright shade of yellow."]
    streams = [engine.speak(t, sampling={"seed": i}) for i, t in enumerate(texts)]
    outs = [run(s)[0] for s in streams]
    hyps = [engine.transcribe(o, SR) for o in outs]
    for text, h in zip(texts, hyps):
        hyp = h.text().strip()
        print(f"{wer(text, hyp):5.1f}% {hyp}")
        assert wer(text, hyp) <= 20.0


# ------------------------------------------------------------------------------------------------ listening
def test_transcribe_librispeech(engine, librispeech):
    clips = librispeech[:12]
    streams = [engine.transcribe(w, sr) for w, sr, _ in clips]
    pairs = [(text, s.text().strip()) for (_, _, text), s in zip(clips, streams)]
    score = rate(pairs, "en")
    print(f"LibriSpeech WER over {len(pairs)} utterances: {score:.2f} %")
    assert score <= 5.0


def test_transcribe_with_speaker_labels(engine, utterance):
    wave, sr, text = utterance
    hyp = engine.transcribe(wave, sr, speaker_labels=True).text().strip()
    assert hyp.startswith("[speaker:1]")
    assert wer(text, hyp.replace("[speaker:1]", " ")) <= 10.0


def test_transcribe_longer_than_one_window(engine, librispeech):
    """More than 300 s: transcribed in windows, the later ones with the transcript so far as context."""
    waves, texts, seconds = [], [], 0.0
    for wave, sr, text in librispeech:
        waves.append(resample(wave, sr, 16000))
        texts.append(text)
        seconds += wave.numel() / sr
        if seconds > 330:
            break
    if seconds <= 310:
        pytest.skip("not enough manifest audio for two windows")
    long = torch.cat(waves)
    stream = engine.transcribe(long, 16000)
    hyp = stream.text().strip()
    score = wer(" ".join(texts), hyp)
    print(f"{seconds:.0f} s recording, WER {score:.2f} %")
    assert score <= 8.0
    assert normalise(texts[-1], "en")[-3:] == normalise(hyp, "en")[-3:]   # the end is not lost at a window cut


def test_translate_to_french(engine, utterance):
    wave, sr, text = utterance
    hyp = engine.translate(wave, sr, language="French").text().strip()
    words = normalise(hyp, "en")
    french = {"le", "la", "les", "de", "des", "du", "et", "à", "en", "un", "une", "au", "aux", "pour", "qui"}
    print("translation:", hyp)
    assert sum(w in french for w in words) / max(len(words), 1) >= 0.15
    assert wer(text, hyp) >= 60.0          # not the English transcript


def test_chat_with_text(engine):
    from zonos3 import Turn

    answer = engine.chat([Turn("user", ["What is the capital of France? Answer in one word."])]).text()
    assert "paris" in answer.lower()


def test_chat_about_audio(engine):
    from zonos3 import Turn

    pcm, _, _ = run(engine.speak("My favourite colour is green, and I have two black cats.", sampling={"seed": 4}))
    answer = engine.chat([Turn("user", [(pcm, SR), "What colour does the speaker like?"])]).text()
    print("chat about audio:", answer)
    assert "green" in answer.lower()


def test_caption(engine, utterance):
    from zonos3 import Turn

    wave, sr, _ = utterance
    _, text, done = run(engine.chat([Turn("user", [(wave, sr), "Describe this recording."])], task="caption"))
    print("caption:", text)
    assert done.finish_reason == "stop" and len(text.split()) >= 3


# ------------------------------------------------------------------------------------------------ generation
def test_generate_audio(engine):
    pcm, _, done = run(engine.generate_audio("Heavy rain falling on a tin roof.", max_seconds=6,
                                             sampling={"seed": 5}))
    seconds = pcm.numel() / SR
    print(f"generated {seconds:.2f} s, rms {rms(pcm):.4f}, {done.finish_reason}")
    assert 1.0 <= seconds <= 6.0 + 1e-6 and rms(pcm) > 1e-3


def test_continue_audio(engine, utterance):
    wave, sr, _ = utterance
    cut = wave[: int(3.0 * sr)]                  # mid-utterance
    pcm, _, done = run(engine.continue_audio(cut, sr, max_seconds=8, sampling={"seed": 6}))
    seconds = pcm.numel() / SR
    print(f"continuation {seconds:.2f} s, rms {rms(pcm):.4f}")
    assert seconds >= 1.0 and rms(pcm) > 1e-3


def test_complete_text(engine):
    _, text, done = run(engine.complete_text("The capital of France is", max_tokens=8))
    assert "Paris" in text
    assert done.finish_reason in ("stop", "length") and done.usage["output_tokens"] <= 8


# ------------------------------------------------------------------------------------------------ control
GUIDED = "Well [laughs] I did not expect that at all. Let us try again tomorrow."


@pytest.fixture(scope="module")
def own_voice(engine):
    """A voice made from the model's own speech (no recorded audio needed)."""
    pcm = engine.speak(SENTENCE, sampling={"seed": 5}).audio()
    return engine.voice(pcm, SR, SENTENCE)


def collect(stream) -> tuple[torch.Tensor, str, str]:
    """(audio, text, finish reason) of a stream."""
    from zonos3 import Audio, Done, Text

    events = list(stream)
    pcm = [e.pcm for e in events if isinstance(e, Audio)]
    text = "".join(e.delta for e in events if isinstance(e, Text))
    return (torch.cat(pcm) if pcm else torch.zeros(0)), text, next(e.finish_reason for e in events if isinstance(e, Done))


def idle(engine) -> bool:
    return all(not r.active and len(r.free_slots) == r.lm.slots and not r.committed for r in engine.replicas)


def test_guided_speech(engine, own_voice):
    """Each guidance scale, and all three at once (the request and three twins in step), speak the text."""
    plain = "Well I did not expect that at all. Let us try again tomorrow."
    for scales in ({"reference_cfg": 2.0}, {"instruction_cfg": 2.0}, {"tag_cfg": 2.0},
                   {"reference_cfg": 2.0, "instruction_cfg": 1.5, "tag_cfg": 2.0}):
        stream = engine.speak(GUIDED, voices=[own_voice], instructions="A calm, low voice.", sampling={"seed": 9},
                              **scales)
        pcm, _, finish = collect(stream)
        assert finish == "stop" and pcm.numel() > SR, scales
        assert wer(plain, transcript(engine, pcm)) <= 10.0, scales
    assert idle(engine)
    # a scale whose condition the request lacks changes nothing
    a = engine.speak(SENTENCE, sampling={"seed": 3}).audio()
    b = engine.speak(SENTENCE, sampling={"seed": 3}, reference_cfg=3.0, instruction_cfg=3.0, tag_cfg=3.0).audio()
    assert a.shape == b.shape and float((a - b).abs().max()) < 1e-3
    with pytest.raises(ValueError):
        engine.speak(SENTENCE, tag_cfg=5.5)


def test_cancelled_guided_request_frees_its_twins(engine, own_voice):
    stream = engine.speak(SENTENCE * 3, voices=[own_voice], instructions="A calm, low voice.", reference_cfg=2.0,
                          instruction_cfg=2.0)
    for n, _ in enumerate(stream):
        if n == 2:
            stream.cancel()
    deadline = time.monotonic() + 10
    while not idle(engine) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert idle(engine)


def test_streamed_speech_with_lookahead_and_guidance(engine, own_voice):
    """Text that arrives while the audio is made: every word is voiced once, each chunk's preview opens the next
    chunk, and a guidance twin is given the same chunks. (What the model then says is not asserted: from a few words
    at a time it loses or repeats words now and then, less often with a preview than without.)"""
    pieces = ("The quick brown fox jumps over the lazy dog, ", "and then it runs back home ", "before the rain begins.")
    for kw in ({"lookahead": 2}, {"lookahead": 1, "tag_cfg": 2.0}):
        fed = engine.speak_stream(voices=[own_voice], sampling={"seed": 4}, **kw)
        logs = []
        for program in (fed._program, *(twin for twin, _ in fed._program.followers)):
            log, start = [], program._start_chunk
            program._start_chunk = lambda text, eot, ahead, frames, log=log, start=start: (
                log.append((text, eot, ahead)), start(text, eot, ahead, frames))[1]
            logs.append(log)
        out: list = []
        reader = threading.Thread(target=lambda: out.append(collect(fed)))
        reader.start()
        for piece in pieces:
            fed.feed(piece)
            time.sleep(0.8)
        fed.end()
        reader.join()
        chunks = logs[0]
        assert out[0][2] == "stop" and out[0][0].numel() > 2 * SR, kw
        assert " ".join(text for text, _, _ in chunks).split() == SENTENCE.split(), chunks
        assert len(chunks) > 1 and chunks[-1][1] and not chunks[-1][2], chunks
        assert all(0 < len(ahead.split()) <= kw["lookahead"] and nxt[0].startswith(ahead)
                   for (_, _, ahead), nxt in zip(chunks, chunks[1:])), chunks
        assert all(log == chunks for log in logs[1:]) and len(logs) == len(kw), kw
    assert idle(engine)


def test_transcribe_stream(engine):
    """Audio fed in pieces of any length gives the transcript of the whole clip, and text comes before the end."""
    pcm = engine.speak(SENTENCE + " Nobody spoke much until the first boat pushed away from the dock.",
                       sampling={"seed": 6}).audio()
    wave = resample(pcm, SR, 16000)
    whole = engine.transcribe(wave, 16000).text()
    for seconds, final in ((0.5, True), (2.0, True), (2.0, False), (2.0, False)):     # the repeat is fed at once
        stream = engine.transcribe_stream()
        step = int(seconds * 16000)
        early = None
        for lo in range(0, len(wave), step):
            last = lo + step >= len(wave)
            if last and early is None:
                time.sleep(2.0)                                 # the text of the earlier pieces is written by now
                early = stream.undelivered_events
            stream.feed(wave[lo:lo + step], 16000, final=final and last)
        if not final:
            stream.end()
        _, text, finish = collect(stream)
        assert finish == "stop" and early > 0
        assert wer(whole, text) <= 10.0, (seconds, final, text)
    empty = engine.transcribe_stream()
    empty.end()
    assert empty.text() == ""


def test_chat_logprobs(engine):
    import math

    from zonos3 import Logprob, Text, Turn

    turns = [Turn("user", ["What is the capital of France? Answer in one sentence."])]
    events = list(engine.chat(turns, sampling={"temperature": 0.0}, max_tokens=40, top_logprobs=5))
    reports = [e for e in events if isinstance(e, Logprob)]
    text = "".join(e.delta for e in events if isinstance(e, Text))
    assert reports and b"".join(r.token for r in reports).decode() == text
    assert text == engine.chat(turns, sampling={"temperature": 0.0}, max_tokens=40).text()
    for r in reports:
        assert len(r.top) == 5 and r.logprob <= 0 and r.top[0] == (r.token, r.logprob)     # greedy: the likeliest
        assert [lp for _, lp in r.top] == sorted((lp for _, lp in r.top), reverse=True)
        assert sum(math.exp(lp) for _, lp in r.top) <= 1 + 1e-4
    with pytest.raises(ValueError):
        engine.chat(turns, top_logprobs=101)


def test_cancel_stops_a_stream(engine):
    from zonos3 import Audio

    stream = engine.speak(" ".join([SENTENCE] * 6), sampling={"seed": 9})
    t0 = None
    for ev in stream:
        if isinstance(ev, Audio) and t0 is None:
            t0 = time.monotonic()
            stream.cancel()
    assert t0 is not None and time.monotonic() - t0 < 5.0
    deadline = time.monotonic() + 5.0
    while engine.stats()["active_streams"] and time.monotonic() < deadline:
        time.sleep(0.05)
    assert engine.stats()["active_streams"] == 0


def test_request_errors(engine):
    from zonos3 import InvalidAudio, Overloaded, PromptTooLong

    with pytest.raises(InvalidAudio):
        engine.voice(torch.zeros(SR // 2), SR)
    with pytest.raises(PromptTooLong):
        engine.speak("word " * 20000)
    streams = []
    try:
        with pytest.raises(Overloaded):
            for _ in range(500):
                streams.append(engine.complete_text("Count slowly from one to one hundred:", max_tokens=256))
    finally:
        for s in streams:
            s.cancel()
    deadline = time.monotonic() + 10.0
    while (engine.stats()["active_streams"] or engine.stats()["queue_depth"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert engine.stats()["active_streams"] == 0 and engine.stats()["queue_depth"] == 0


# ------------------------------------------------------------------------------------------------ server
def test_server_end_to_end(engine, utterance, tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from zonos3.server.app import Settings, create_app

    wave, sr, _ = utterance
    ref = tmp_path / "ref.wav"
    write_wav(ref, wave, sr)
    client = TestClient(create_app(engine, Settings(voices_dir=tmp_path / "voices")))
    assert client.get("/health").json() == {"status": "ok"}
    r = client.post("/v1/audio/voices", data={"name": "integration", "consent": "yes"},
                    files={"audio_sample": ("ref.wav", ref.read_bytes(), "audio/wav")})
    assert r.status_code == 200, r.text
    try:
        assert "integration" in client.get("/v1/audio/voices").json()["voices"]
        r = client.post("/v1/audio/speech", json={"input": SENTENCE, "voice": "integration",
                                                   "response_format": "wav", "seed": 1})
        assert r.status_code == 200 and r.headers["content-type"].startswith("audio/wav")
        t = client.post("/v1/audio/transcriptions", files={"file": ("out.wav", r.content, "audio/wav")})
        assert wer(SENTENCE, t.json()["text"]) <= 15.0
        c = client.post("/v1/chat/completions", json={"messages": [
            {"role": "user", "content": "What is the capital of France? Answer in one word."}]})
        assert "paris" in c.json()["choices"][0]["message"]["content"].lower()
        with client.websocket_connect("/v1/audio/speech/stream") as ws:
            ws.send_json({"type": "session.config", "voice": "integration", "response_format": "pcm", "seed": 2})
            assert ws.receive_json()["type"] == "session.configured"
            for piece in ["Hello there, ", "this text arrives ", "in three pieces."]:
                ws.send_json({"type": "input.text", "text": piece})
            ws.send_json({"type": "input.done"})
            pcm, events = bytearray(), []
            while True:
                msg = ws.receive()
                if msg.get("bytes") is not None:
                    pcm += msg["bytes"]
                    continue
                events.append(json.loads(msg["text"])["type"])
                if events[-1] in ("session.done", "error"):
                    break
            ws.send_json({"type": "session.close"})
        assert events == ["audio.start", "audio.done", "session.done"]
        audio = torch.frombuffer(bytes(pcm), dtype=torch.int16).float() / 32768
        assert wer("Hello there, this text arrives in three pieces.", transcript(engine, resample(audio, 24000, SR))) <= 20.0
    finally:
        assert client.delete("/v1/audio/voices/integration").json() == {"name": "integration", "deleted": True}
