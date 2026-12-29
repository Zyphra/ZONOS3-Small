import asyncio
import base64
import json
import math
import shutil
import struct
import threading
import time

import pytest
import torch
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from zonos3 import audio
from zonos3 import safetensors as st
from zonos3.server import ChatTurn, EngineAPI
from zonos3.server.app import Settings, create_app
from zonos3.server.metrics import Metrics
from zonos3.stream import (Audio, Done, EngineFailure, InvalidAudio, Logprob, Overloaded, PromptTooLong, Stream,
                           Text)

SR = 44100
CHUNK = 4410  # 0.1 s per fake audio event


class FakeVoice:
    def __init__(self, codes: torch.Tensor, transcript: str | None):
        self.codes, self.transcript = codes, transcript

    def save(self, path: str) -> None:
        st.write(path, {"codes": self.codes}, metadata={"transcript": self.transcript or ""})

    @classmethod
    def load(cls, path: str) -> "FakeVoice":
        with st.open(path) as f:
            return cls(f.read("codes"), f.metadata.get("transcript") or None)


class FedStream(Stream):
    """``speak_stream``: one 0.1 s audio event per ``feed``; ``end`` finishes."""

    def __init__(self, engine):
        super().__init__(f"fed{len(engine.streams)}", on_cancel=engine._on_cancel)
        self.fed: list[str] = []

    def feed(self, text: str) -> None:
        self.fed.append(text)
        self._put(Audio(torch.full((CHUNK,), 0.25)))

    def end(self) -> None:
        self._put(Done("stop", {"input_tokens": 7, "output_tokens": len(self.fed)}))


class AudioFedStream(Stream):
    """``transcribe_stream``: one word per fed chunk; the final chunk or ``end`` finishes."""

    def __init__(self, engine):
        super().__init__(f"asr{len(engine.streams)}", on_cancel=engine._on_cancel)
        self.fed: list[tuple[int, int, bool]] = []

    def feed(self, wave, sample_rate: int, final: bool = False) -> None:
        self.fed.append((wave.numel(), sample_rate, final))
        self._put(Text(f" w{len(self.fed)}"))
        if final:
            self.end()

    def end(self) -> None:
        self._put(Done("stop", {"input_tokens": 4, "output_tokens": len(self.fed), "total_tokens": 4 + len(self.fed)}))


class FakeEngine:
    """Implements ``zonos3.server.EngineAPI`` with scripted streams."""

    def __init__(self):
        self.calls: list[tuple[str, tuple, dict]] = []
        self.streams: list[Stream] = []
        self.registered: dict[str, FakeVoice] = {}
        self.unregistered: list[str] = []
        self.ready = True
        self.failure: str | None = None
        self.overloaded = False
        self.fail_with: Exception | None = None
        self.infinite = False
        self.audio_events = 3
        self.text = ["Hello", " world", "."]

    def _on_cancel(self, s: Stream) -> None:
        if not self.infinite:
            s._put(Done("cancelled", {}))

    def _new(self, name, args, kwargs, kind: str) -> Stream:
        self.calls.append((name, args, kwargs))
        if self.overloaded:
            raise Overloaded("queue full")
        if self.fail_with is not None:
            raise self.fail_with
        s = Stream(f"s{len(self.streams)}", on_cancel=self._on_cancel)
        self.streams.append(s)
        if kind == "audio" and self.infinite:
            def produce():
                while not s.cancelled:
                    s._put(Audio(torch.full((CHUNK,), 0.1)))
                    time.sleep(0.005)
                s._put(Done("cancelled", {}))
            threading.Thread(target=produce, daemon=True).start()
        elif kind == "audio":
            for _ in range(self.audio_events):
                s._put(Audio(torch.full((CHUNK,), 0.25)))
            s._put(Done("stop", {"input_tokens": 11, "output_tokens": 40}))
        else:
            for d in self.text:
                if kwargs.get("top_logprobs") is not None:
                    s._put(Logprob(d.encode(), -0.5, [(d.encode(), -0.5), (b"x", -2.0)][:kwargs["top_logprobs"]]))
                s._put(Text(d))
            s._put(Done("stop", {"input_tokens": 5, "output_tokens": len(self.text)}))
        return s

    def speak(self, text, **kw):
        return self._new("speak", (text,), kw, "audio")

    def speak_stream(self, **kw):
        self.calls.append(("speak_stream", (), kw))
        if self.overloaded:
            raise Overloaded("queue full")
        s = FedStream(self)
        self.streams.append(s)
        return s

    def transcribe(self, wave, sample_rate, **kw):
        return self._new("transcribe", (wave, sample_rate), kw, "text")

    def transcribe_stream(self, **kw):
        self.calls.append(("transcribe_stream", (), kw))
        s = AudioFedStream(self)
        self.streams.append(s)
        return s

    def translate(self, wave, sample_rate, **kw):
        return self._new("translate", (wave, sample_rate), kw, "text")

    def chat(self, turns, **kw):
        return self._new("chat", (turns,), kw, "text")

    def generate_audio(self, prompt, **kw):
        return self._new("generate_audio", (prompt,), kw, "audio")

    def continue_audio(self, wave, sample_rate, **kw):
        return self._new("continue_audio", (wave, sample_rate), kw, "audio")

    def complete_text(self, text, **kw):
        return self._new("complete_text", (text,), kw, "text")

    def encode(self, wave, sample_rate):
        self.calls.append(("encode", (wave, sample_rate), {}))
        return torch.zeros(math.ceil(wave.numel() / sample_rate * 15), 10, dtype=torch.int16)

    def voice(self, wave, sample_rate, transcript=None):
        self.calls.append(("voice", (wave, sample_rate), {"transcript": transcript}))
        if wave.numel() < sample_rate:
            raise InvalidAudio("reference audio must be at least 1 s long")
        frames = math.ceil(wave.numel() / sample_rate * 15)
        return FakeVoice(torch.arange(frames * 10, dtype=torch.int16).view(frames, 10), transcript)

    def register_voice(self, name, voice):
        self.registered[name] = voice

    def unregister_voice(self, name):
        self.unregistered.append(name)

    def stats(self):
        return {"ready": self.ready, "active_streams": len(self.streams), "queue_depth": 2,
                "gpu_memory_bytes": {"cuda:0": 1234}}

    def health(self):
        return self.failure

    def last(self, name):
        return next(c for c in reversed(self.calls) if c[0] == name)


def wav_bytes(seconds: float, sr: int = 16000) -> bytes:
    n = int(seconds * sr)
    return audio.wav_bytes(0.3 * torch.sin(torch.arange(n) * 0.05), sr)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


@pytest.fixture
def engine():
    return FakeEngine()


@pytest.fixture
def make_client(engine, tmp_path):
    def make(**kw):
        kw.setdefault("voices_dir", tmp_path / "voices")
        kw.setdefault("load_voice", FakeVoice.load)
        return TestClient(create_app(engine, Settings(**kw)))
    return make


@pytest.fixture
def client(make_client):
    return make_client()


def assert_error(r, status, *, code=None, param=None, type_=None):
    assert r.status_code == status, r.text
    err = r.json()["error"]
    assert set(err) == {"message", "type", "param", "code"} and err["message"]
    if code is not None:
        assert err["code"] == code
    if param is not None:
        assert err["param"] == param
    if type_ is not None:
        assert err["type"] == type_
    return err


def sse_events(text: str) -> list:
    assert text.endswith("\n\n")
    out = []
    for block in text.strip("\n").split("\n\n"):
        assert block.startswith("data: "), block
        data = block[len("data: "):]
        out.append(data if data == "[DONE]" else json.loads(data))
    return out


def test_fake_engine_satisfies_protocol(engine):
    assert isinstance(engine, EngineAPI)


# --------------------------------------------------------------------------------------------- basics


def test_health_reports_the_build(make_client):
    assert make_client(build="30c8662a84cd").get("/health").json() == {"status": "ok", "build": "30c8662a84cd"}


def test_health_models_metrics(client, engine):
    assert client.get("/health").json() == {"status": "ok"}
    engine.ready = False
    assert client.get("/health").status_code == 503
    m = client.get("/v1/models").json()
    assert m["object"] == "list" and m["data"][0]["id"] == "zyphra/ZONOS3-Small"
    client.post("/v1/audio/speech", json={"input": "hi", "response_format": "pcm"})
    text = client.get("/metrics").text
    assert 'zonos3_requests_total{route="/v1/models",status="200"} 1' in text
    assert 'zonos3_requests_total{route="/v1/audio/speech",status="200"} 1' in text
    assert "zonos3_ttfa_seconds_count 1" in text
    assert "zonos3_audio_seconds_total 0.300" in text
    assert "zonos3_active_streams 1" in text and "zonos3_queue_depth 2" in text
    assert 'zonos3_gpu_memory_bytes{device="cuda:0"} 1234' in text
    assert 'zonos3_rows_total{kind="decode"} 0' in text


def test_metrics_engine_side():
    m = Metrics()
    m.observe_step(0.007)
    m.observe_step(0.5)
    m.add_rows("prefill", 50)
    text = m.render({})
    assert 'zonos3_step_seconds_bucket{le="0.008"} 1' in text
    assert 'zonos3_step_seconds_bucket{le="+Inf"} 2' in text and "zonos3_step_seconds_count 2" in text
    assert 'zonos3_rows_total{kind="prefill"} 50' in text


def test_request_id_header(client):
    r = client.get("/v1/models", headers={"x-request-id": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"
    assert client.get("/v1/models").headers["x-request-id"].startswith("req_")


def test_health_reports_engine_failure(client, engine):
    engine.failure = "replica 0: LM thread exited"
    r = client.get("/health")
    assert r.status_code == 503 and r.json() == {"status": "failed", "reason": "replica 0: LM thread exited"}
    client.app.state.server.draining = True  # draining wins: the server is going away anyway
    assert client.get("/health").json() == {"status": "draining"}


def test_unknown_route_error_object(client):
    assert_error(client.get("/v1/nope"), 404, type_="invalid_request_error")


# --------------------------------------------------------------------------------------------- speech


def test_speech_buffered_wav_has_content_length(client, engine):
    r = client.post("/v1/audio/speech", json={"input": "Hello.", "response_format": "wav", "stream": False})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
    assert int(r.headers["content-length"]) == len(r.content)
    assert (r.headers["x-usage-input-tokens"], r.headers["x-usage-output-tokens"], r.headers["x-usage-total-tokens"],
            r.headers["x-finish-reason"]) == ("11", "40", "51", "stop")
    assert struct.unpack_from("<I", r.content, 4)[0] == len(r.content) - 8
    y, sr = audio.read_wav(r.content)
    assert sr == SR and y.numel() == 3 * CHUNK
    assert torch.allclose(y, torch.full_like(y, 0.25), atol=1e-4)


def test_speech_streamed_wav_header(client):
    with client.stream("POST", "/v1/audio/speech", json={"input": "Hello.", "response_format": "wav"}) as r:
        assert r.status_code == 200 and "content-length" not in r.headers
        body = b"".join(r.iter_bytes())
    assert body[:4] == b"RIFF" and struct.unpack_from("<I", body, 4)[0] == 0xFFFFFFFF
    assert struct.unpack_from("<I", body, 40)[0] == 0xFFFFFFFF
    y, sr = audio.read_wav(body)
    assert sr == SR and y.numel() == 3 * CHUNK


def test_speech_sse(client):
    r = client.post("/v1/audio/speech", json={"input": "Hello.", "response_format": "pcm", "stream_format": "sse"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    evs = sse_events(r.text)
    assert [e["type"] for e in evs[:-1]] == ["speech.audio.delta"] * (len(evs) - 1)
    done = evs[-1]
    assert done["type"] == "speech.audio.done" and done["finish_reason"] == "stop"
    assert done["usage"] == {"input_tokens": 11, "output_tokens": 40, "total_tokens": 51}
    pcm = b"".join(base64.b64decode(e["audio"]) for e in evs[:-1])
    assert len(pcm) == 2 * math.ceil(3 * CHUNK * 24000 / SR)


@pytest.mark.parametrize("fmt", ["mp3", "opus", "aac", "flac"])
def test_speech_compressed_formats(client, fmt):
    r = client.post("/v1/audio/speech", json={"input": "Hello.", "response_format": fmt})
    assert r.status_code == 200 and r.headers["content-type"] == audio.content_type(fmt)
    y, sr = audio.decode_any(r.content)
    assert abs(y.numel() / sr - 0.3) < 0.1


def test_speech_validation_errors(client):
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "speed": 1.5}), 400, param="speed",
                 type_="invalid_request_error")
    assert_error(client.post("/v1/audio/speech", json={"voice": "default"}), 400, param="input")
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "response_format": "ogg"}), 400,
                 param="response_format")
    assert_error(client.post("/v1/audio/speech", json={"input": "x" * 4097}), 400, param="input")
    assert_error(client.post("/v1/audio/speech", content=b"{not json", headers={"content-type": "application/json"}),
                 400)
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "model": "gpt-4o-mini-tts"}), 404,
                 code="model_not_found")
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "voice": "nobody"}), 400, param="voice")
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "ref_audio": "https://example.com/a.wav"}), 400,
                 param="ref_audio")
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "ref_audio": "!!!"}), 400, param="ref_audio")
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "references": [{"text": "t"}]}), 400)
    # unknown fields are ignored
    assert client.post("/v1/audio/speech", json={"input": "x", "model": "zyphra/ZONOS3-Small", "foo": 1,
                                                 "response_format": "pcm"}).status_code == 200


def test_speech_parameters_reach_engine(client, engine):
    data_url = "data:audio/wav;base64," + b64(wav_bytes(1.5))
    r = client.post("/v1/audio/speech", json={
        "input": "Hi there.", "speaker": "default", "ref_audio": data_url, "ref_text": "reference words",
        "references": [{"audio": b64(wav_bytes(2.0)), "text": "second"}], "instructions": "Whisper.",
        "temperature": 0.5, "seed": 7, "max_new_tokens": 150, "response_format": "pcm"})
    assert r.status_code == 200, r.text
    _, args, kw = engine.last("speak")
    assert args == ("Hi there.",)
    assert [v.transcript for v in kw["voices"]] == ["reference words", "second"]
    assert [v.codes.shape[0] for v in kw["voices"]] == [23, 30]
    assert kw["instructions"] == "Whisper." and kw["sampling"] == {"temperature": 0.5, "seed": 7}
    assert kw["max_seconds"] == 10.0
    _, (wave, sr), _ = engine.last("voice")
    assert sr == 16000 and wave.dtype == torch.float32


def test_speech_pauses_and_history_reach_engine(client, engine):
    r = client.post("/v1/audio/speech", json={
        "input": "[speaker:2]Fine.", "pauses": True, "response_format": "pcm",
        "history": [{"text": "How are you?", "speaker": 1, "audio": b64(wav_bytes(1.0))},
                    {"text": "Hm.", "speaker": 2}]})
    assert r.status_code == 200, r.text
    _, _, kw = engine.last("speak")
    assert kw["pauses"] is True
    assert [h.speaker for h in kw["history"]] == [1, 2]
    assert kw["history"][0].codes.shape == (15, 10)
    assert kw["history"][1].codes is None
    _, (_, sr), _ = engine.last("encode")
    assert sr == 16000
    assert client.post("/v1/audio/speech", json={"input": "x", "response_format": "pcm"}).status_code == 200
    _, _, kw = engine.last("speak")
    assert kw["pauses"] is True and kw["history"] == []
    assert client.post("/v1/audio/speech", json={"input": "x", "pauses": False, "response_format": "pcm"}).status_code == 200
    assert engine.last("speak")[2]["pauses"] is False


def test_speech_language(client, engine):
    r = client.post("/v1/audio/speech", json={"input": "It costs $5.", "language": "German", "response_format": "pcm"})
    assert r.status_code == 200, r.text
    assert engine.last("speak")[2]["language"] == "German"
    assert_error(client.post("/v1/audio/speech", json={"input": "x", "language": "Klingon"}), 400, param="language")


def test_speech_history_validation(client):
    def post(history):
        return client.post("/v1/audio/speech", json={"input": "x", "history": history})

    assert_error(post([{"text": "a", "speaker": 0}]), 400, param="history.0.speaker")
    assert_error(post([{"text": "a"}] * 17), 400, param="history")
    assert_error(post([{"text": "a", "audio": "!!"}]), 400, param="history.0.audio")


def test_speech_engine_errors(client, engine):
    engine.overloaded = True
    r = client.post("/v1/audio/speech", json={"input": "x"})
    assert_error(r, 429, code="rate_limit_exceeded")
    assert r.headers["retry-after"] == "1"
    engine.overloaded = False
    engine.fail_with = PromptTooLong("prompt has 20000 rows; the limit is 16384")
    assert "16384" in assert_error(client.post("/v1/audio/speech", json={"input": "x"}), 400)["message"]
    engine.fail_with = EngineFailure("replica unavailable: device unusable")
    assert_error(client.post("/v1/audio/speech", json={"input": "x"}), 500, code="engine_failure", type_="server_error")


def test_short_reference_is_invalid_audio(client):
    r = client.post("/v1/audio/speech", json={"input": "x", "ref_audio": b64(wav_bytes(0.5))})
    assert "1 s" in assert_error(r, 400)["message"]


def test_generation_and_continuation(client, engine):
    r = client.post("/v1/audio/generations", json={"prompt": "rain on a tin roof", "response_format": "wav",
                                                   "stream": False, "max_seconds": 4})
    assert r.status_code == 200 and audio.read_wav(r.content)[0].numel() == 3 * CHUNK
    assert engine.last("generate_audio")[2]["max_seconds"] == 4
    r = client.post("/v1/audio/continuations", files={"file": ("a.wav", wav_bytes(1.0), "audio/wav")},
                    data={"response_format": "flac", "max_seconds": "5", "top_k": "40"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/flac"
    _, (wave, sr), kw = engine.last("continue_audio")
    assert sr == 16000 and wave.numel() == 16000 and kw == {"sampling": {"top_k": 40}, "max_seconds": 5.0}
    assert_error(client.post("/v1/audio/continuations", data={"response_format": "wav"}), 400, param="file")


# --------------------------------------------------------------------------------------------- disconnect


def test_client_disconnect_cancels_stream(engine, tmp_path):
    engine.infinite = True
    app = create_app(engine, Settings(voices_dir=tmp_path, load_voice=FakeVoice.load))
    body = json.dumps({"input": "go on forever", "response_format": "pcm"}).encode()

    async def run():
        got_audio = asyncio.Event()
        sent = []
        requested = False

        async def receive():
            nonlocal requested
            if not requested:
                requested = True
                return {"type": "http.request", "body": body, "more_body": False}
            await got_audio.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body" and message.get("body"):
                got_audio.set()

        scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1",
                 "method": "POST", "scheme": "http", "path": "/v1/audio/speech", "raw_path": b"/v1/audio/speech",
                 "query_string": b"", "root_path": "", "client": ("test", 1), "server": ("test", 80),
                 "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]}
        await asyncio.wait_for(app(scope, receive, send), 10)
        return sent

    sent = asyncio.run(run())
    assert sent[0]["status"] == 200
    assert engine.streams[-1].cancelled


# --------------------------------------------------------------------------------------------- auth / limits


def test_auth(make_client):
    c = make_client(api_keys={"k1": "", "k2": ""})
    assert c.get("/health").status_code == 200
    assert_error(c.get("/v1/models"), 401, code="invalid_api_key")
    assert_error(c.get("/v1/models", headers={"Authorization": "Bearer nope"}), 401, code="invalid_api_key")
    assert_error(c.get("/metrics", headers={"Authorization": "Basic k1"}), 401)
    assert c.get("/v1/models", headers={"Authorization": "Bearer k2"}).status_code == 200
    assert c.post("/v1/audio/speech", json={"input": "x", "response_format": "pcm"},
                  headers={"Authorization": "Bearer k1"}).status_code == 200
    with pytest.raises(WebSocketDisconnect) as e:
        with c.websocket_connect("/v1/audio/speech/stream") as ws:
            ws.receive_json()
    assert e.value.code == 1008
    with c.websocket_connect("/v1/audio/speech/stream", headers={"Authorization": "Bearer k1"}) as ws:
        ws.send_json({"type": "session.config"})
        assert ws.receive_json()["type"] == "session.configured"


def test_api_keys_loading(tmp_path):
    from zonos3.server.app import load_api_keys

    p = tmp_path / "keys"
    p.write_text("alpha\n# comment\n\nacme:beta  # trailing\n")
    assert load_api_keys(str(p), "gamma, admin:delta,") == {"alpha": "", "beta": "acme", "gamma": "", "delta": "admin"}
    with pytest.raises(ValueError):
        load_api_keys(None, "bad name:key")


def test_client_concurrency_limit(engine, tmp_path):
    engine.infinite = True
    app = create_app(engine, Settings(voices_dir=tmp_path, load_voice=FakeVoice.load, client_max_concurrency=1,
                                      api_keys={"k1": "c1", "k2": "c2"}))
    body = json.dumps({"input": "go on forever", "response_format": "pcm"}).encode()

    async def run():
        async def request(key: str, hang_up: asyncio.Event):
            """POST /v1/audio/speech as ``key``: (status, first body chunk, task) once the body starts; the client
            stays connected until ``hang_up``."""
            first = asyncio.get_running_loop().create_future()
            status, requested = None, False

            async def receive():
                nonlocal requested
                if not requested:
                    requested = True
                    return {"type": "http.request", "body": body, "more_body": False}
                await hang_up.wait()
                return {"type": "http.disconnect"}

            async def send(message):
                nonlocal status
                if message["type"] == "http.response.start":
                    status = message["status"]
                elif message["type"] == "http.response.body" and not first.done():
                    first.set_result(message.get("body", b""))

            scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1",
                     "method": "POST", "scheme": "http", "path": "/v1/audio/speech", "raw_path": b"/v1/audio/speech",
                     "query_string": b"", "root_path": "", "client": ("test", 1), "server": ("test", 80),
                     "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                 (b"authorization", f"Bearer {key}".encode())]}
            task = asyncio.create_task(app(scope, receive, send))
            chunk = await asyncio.wait_for(first, 5)
            return status, chunk, task

        held = asyncio.Event()
        s1, _, t1 = await request("k1", held)  # c1's only slot, held while its audio streams
        s2, err, t2 = await request("k1", held)
        s3, _, t3 = await request("k2", held)  # another client is not affected
        held.set()
        await asyncio.wait_for(asyncio.gather(t1, t2, t3), 10)
        s4, _, t4 = await request("k1", done := asyncio.Event())  # the slot is free again
        done.set()
        await asyncio.wait_for(t4, 10)
        return (s1, s2, s3, s4), json.loads(err)["error"]["code"]

    statuses, code = asyncio.run(run())
    assert statuses == (200, 429, 200, 200) and code == "concurrency_limit_exceeded"

    engine.infinite = False
    c, k1 = TestClient(app), {"Authorization": "Bearer k1"}
    with c.websocket_connect("/v1/audio/speech/stream", headers=k1) as ws:  # a session holds a slot too
        ws.send_json({"type": "session.config"})
        assert ws.receive_json()["type"] == "session.configured"
        assert_error(c.post("/v1/audio/speech", json={"input": "x", "response_format": "pcm"}, headers=k1), 429)
        with pytest.raises(WebSocketDisconnect) as e:
            with c.websocket_connect("/v1/audio/speech/stream", headers=k1) as ws2:
                ws2.receive_json()
        assert e.value.code == 1013
    assert c.post("/v1/audio/speech", json={"input": "x", "response_format": "pcm"}, headers=k1).status_code == 200


def test_body_limit(make_client):
    c = make_client(max_body_bytes=1000)
    assert_error(c.post("/v1/audio/speech", json={"input": "x" * 2000}), 413, code="request_too_large")

    def chunks():
        for _ in range(4):
            yield b"x" * 400

    r = c.post("/v1/audio/transcriptions", content=chunks(),
               headers={"content-type": "multipart/form-data; boundary=zz"})
    assert_error(r, 413, code="request_too_large")


def test_draining(client):
    client.app.state.server.draining = True
    assert client.get("/health").status_code == 503
    assert_error(client.get("/v1/models"), 503, code="server_draining")


# --------------------------------------------------------------------------------------------- voices


def test_voices_crud(make_client, engine, tmp_path):
    c = make_client()
    form = {"name": "alice", "consent": "yes", "ref_text": "hello alice"}
    r = c.post("/v1/audio/voices", data=form, files={"audio_sample": ("a.wav", wav_bytes(2.0), "audio/wav")})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "alice" and r.json()["duration_s"] == 2.0
    assert (tmp_path / "voices" / "alice.safetensors").exists()
    assert engine.registered["alice"].transcript == "hello alice"
    listing = c.get("/v1/audio/voices").json()
    assert listing["voices"] == ["default", "alice"]
    assert listing["uploaded_voices"][0]["ref_text"] == "hello alice"
    r = c.post("/v1/audio/voices", data=form, files={"audio_sample": ("a.wav", wav_bytes(2.0), "audio/wav")})
    assert_error(r, 409, param="name")
    r = c.post("/v1/audio/voices", data={**form, "name": "bad name!"},
               files={"audio_sample": ("a.wav", wav_bytes(2.0), "audio/wav")})
    assert_error(r, 400, param="name")
    r = c.post("/v1/audio/voices", data={"name": "bob"}, files={"audio_sample": ("a.wav", wav_bytes(2.0))})
    assert_error(r, 400, param="consent")
    r = c.post("/v1/audio/voices", data={"name": "bob", "consent": "y"},
               files={"audio_sample": ("a.wav", wav_bytes(0.4))})
    assert_error(r, 400)
    assert "bob" not in engine.registered

    r = c.post("/v1/audio/speech", json={"input": "Hi.", "voice": "alice", "response_format": "pcm",
                                         "references": [{"voice": "alice"}]})
    assert r.status_code == 200
    vs = engine.last("speak")[2]["voices"]
    assert len(vs) == 2 and all(v.transcript == "hello alice" for v in vs)

    # a restarted server finds the stored voices
    c2 = TestClient(create_app(engine2 := FakeEngine(), Settings(voices_dir=tmp_path / "voices",
                                                                load_voice=FakeVoice.load)))
    assert speak(c2, "alice").status_code == 200
    assert torch.equal(engine2.last("speak")[2]["voices"][0].codes, engine.registered["alice"].codes)

    assert c.delete("/v1/audio/voices/alice").json() == {"name": "alice", "deleted": True}
    assert engine.unregistered == ["alice"] and not (tmp_path / "voices" / "alice.safetensors").exists()
    assert_error(c.delete("/v1/audio/voices/alice"), 404)
    assert c.get("/v1/audio/voices").json()["voices"] == ["default"]


class MirrorSync:
    """A shared-volume stand-in: each server works on its own copy of the voices directory; ``push`` publishes the
    copy, ``pull`` replaces it with the last published state."""

    def __init__(self, local, remote):
        self.local, self.remote = local, remote
        self.pushes = 0

    def push(self) -> None:
        self.pushes += 1
        shutil.rmtree(self.remote)
        shutil.copytree(self.local, self.remote)

    def pull(self) -> None:
        shutil.rmtree(self.local)
        shutil.copytree(self.remote, self.local)


def register(c, name, ref_text="hello", headers=None):
    return c.post("/v1/audio/voices", data={"name": name, "consent": "yes", "ref_text": ref_text},
                  files={"audio_sample": ("a.wav", wav_bytes(2.0), "audio/wav")}, headers=headers)


def speak(c, voice, headers=None):
    return c.post("/v1/audio/speech", json={"input": "Hi.", "voice": voice, "response_format": "pcm"}, headers=headers)


def wait_until(cond, timeout: float = 2.0) -> bool:
    deadline = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > deadline:
            return False
        time.sleep(0.01)
    return True


def mirrored_servers(tmp_path, **kw):
    """Two servers whose voices directories are copies synced through ``tmp_path/remote``."""
    (tmp_path / "remote").mkdir()
    out = []
    for name in ("a", "b"):
        sync, engine = MirrorSync(tmp_path / name, tmp_path / "remote"), FakeEngine()
        app = create_app(engine, Settings(voices_dir=sync.local, load_voice=FakeVoice.load, voices_sync=sync,
                                          voices_pull_interval=0, **kw.get(name, {})))
        out.append((TestClient(app), engine, sync))
    return out


def test_voices_shared_between_servers(tmp_path):
    (a, _, sync_a), (b, engine_b, _) = mirrored_servers(tmp_path)
    assert register(a, "alice", "hello alice").status_code == 200 and sync_a.pushes == 1
    r = speak(b, "alice")  # a miss pulls
    assert r.status_code == 200, r.text
    assert engine_b.last("speak")[2]["voices"][0].transcript == "hello alice"

    assert register(a, "bob").status_code == 200
    assert_error(register(b, "bob"), 409, code="voice_exists")  # writes pull first

    assert a.delete("/v1/audio/voices/alice").json()["deleted"]
    assert b.get("/v1/audio/voices").json()["voices"] == ["default", "bob"]  # listings pull
    assert_error(speak(b, "alice"), 400, param="voice")


def test_voices_background_refresh(tmp_path):
    (a, _, _), (b, _, _) = mirrored_servers(tmp_path, b={"voices_refresh_interval": 0.05})
    with b:  # runs the lifespan
        assert register(a, "alice").status_code == 200
        assert speak(b, "alice").status_code == 200
        assert a.delete("/v1/audio/voices/alice").json()["deleted"]
        # b's lookups trust its copy until a pull: only the periodic one removes alice there
        assert wait_until(lambda: speak(b, "alice").status_code == 400)


def test_voice_namespaces(make_client, engine, tmp_path):
    c = make_client(api_keys={"ka": "acme", "kb": "bolt", "kz": "admin"})
    acme, bolt, admin = ({"Authorization": f"Bearer {k}"} for k in ("ka", "kb", "kz"))

    def transcript_for(headers, voice):
        assert speak(c, voice, headers).status_code == 200
        return engine.last("speak")[2]["voices"][0].transcript

    assert register(c, "narrator", "acme narrator", acme).status_code == 200
    assert (tmp_path / "voices" / "clients" / "acme" / "narrator.safetensors").exists()
    assert transcript_for(acme, "narrator") == "acme narrator"
    assert_error(speak(c, "narrator", bolt), 400, param="voice")  # private to acme
    assert_error(speak(c, "../clients/acme/narrator", bolt), 400, param="voice")  # names never leave a namespace
    assert c.get("/v1/audio/voices", headers=bolt).json()["voices"] == ["default"]

    assert register(c, "news", "shared news", admin).status_code == 200
    assert (tmp_path / "voices" / "news.safetensors").exists()
    assert transcript_for(bolt, "news") == "shared news"
    listing = c.get("/v1/audio/voices", headers=acme).json()
    assert listing["voices"] == ["default", "narrator", "news"]
    assert [v["shared"] for v in listing["uploaded_voices"]] == [False, True]
    assert c.get("/v1/audio/voices", headers=admin).json()["voices"] == ["default", "news"]

    assert register(c, "news", "acme news", acme).status_code == 200  # a private voice shadows a shared one
    assert transcript_for(acme, "news") == "acme news" and transcript_for(bolt, "news") == "shared news"
    assert_error(c.delete("/v1/audio/voices/news", headers=bolt), 404)  # only the admin deletes shared voices
    assert c.delete("/v1/audio/voices/news", headers=admin).json()["deleted"]
    assert_error(speak(c, "news", bolt), 400, param="voice")
    assert transcript_for(acme, "news") == "acme news"


def test_voice_limit_per_client(make_client):
    c = make_client(max_voices_per_client=1, api_keys={"ka": "acme", "kz": "admin"})
    acme, admin = {"Authorization": "Bearer ka"}, {"Authorization": "Bearer kz"}
    assert register(c, "one", headers=acme).status_code == 200
    assert_error(register(c, "two", headers=acme), 400, code="voice_limit_reached")
    assert register(c, "two", headers=admin).status_code == 200  # the shared catalog counts separately


def test_unreadable_voice_file_is_skipped(make_client, tmp_path):
    voices = tmp_path / "voices"
    voices.mkdir()
    (voices / "broken.safetensors").write_bytes(b"not a safetensors file")
    assert make_client().get("/v1/audio/voices").json()["voices"] == ["default"]


# --------------------------------------------------------------------------------------------- text out


def test_transcriptions(client, engine):
    files = {"file": ("a.wav", wav_bytes(1.0), "audio/wav")}
    r = client.post("/v1/audio/transcriptions", files=files,
                    data={"prompt": "earlier words", "instructions": "Transcribe verbatim.", "speaker_labels": "true",
                          "temperature": "0"})
    assert r.status_code == 200, r.text
    assert r.json() == {"text": "Hello world.", "usage": {"type": "tokens", "input_tokens": 5, "output_tokens": 3,
                                                          "total_tokens": 8}}
    _, (wave, sr), kw = engine.last("transcribe")
    assert sr == 16000 and kw["context"] == "earlier words" and kw["instructions"] == ("Transcribe verbatim.",)
    assert kw["speaker_labels"] is True and kw["sampling"] == {"temperature": 0.0} and kw["pauses"] is False
    r = client.post("/v1/audio/transcriptions", files=files, data={"response_format": "text", "pauses": "true"})
    assert r.text == "Hello world." and r.headers["content-type"].startswith("text/plain")
    assert engine.last("transcribe")[2]["pauses"] is True and engine.last("transcribe")[2]["speaker_labels"] is False
    r = client.post("/v1/audio/transcriptions", files=files, data={"stream": "true"})
    evs = sse_events(r.text)
    assert [e["delta"] for e in evs[:-1]] == ["Hello", " world", "."]
    assert evs[-1]["type"] == "transcript.text.done" and evs[-1]["text"] == "Hello world."
    assert_error(client.post("/v1/audio/transcriptions", files=files, data={"response_format": "verbose_json"}), 400,
                 param="response_format")
    assert_error(client.post("/v1/audio/transcriptions", files=files,
                             data={"timestamp_granularities[]": "word"}), 400)
    assert_error(client.post("/v1/audio/transcriptions", files={"file": ("a.bin", b"garbage" * 20)}), 400,
                 param="file")


def test_translations(client, engine):
    r = client.post("/v1/audio/translations", files={"file": ("a.wav", wav_bytes(1.0))}, data={"language": "French"})
    assert r.json()["text"] == "Hello world."
    assert engine.last("translate")[2]["language"] == "French"


def test_chat_completions(client, engine):
    msgs = [{"role": "user", "content": [{"type": "input_audio", "input_audio": {"data": b64(wav_bytes(1.0)),
                                                                                "format": "wav"}},
                                         {"type": "text", "text": "What is said?"}]},
            {"role": "assistant", "content": "Something."},
            {"role": "user", "content": "And then?"}]
    r = client.post("/v1/chat/completions", json={"model": "zyphra/ZONOS3-Small", "messages": msgs, "max_tokens": 50})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["object"] == "chat.completion" and out["model"] == "zyphra/ZONOS3-Small"
    assert out["choices"][0]["message"] == {"role": "assistant", "content": "Hello world."}
    assert out["choices"][0]["finish_reason"] == "stop"
    assert out["usage"] == {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8}
    _, (turns,), kw = engine.last("chat")
    assert [t.role for t in turns] == ["user", "assistant", "user"] and all(isinstance(t, ChatTurn) for t in turns)
    (wave, sr), text = turns[0].parts
    assert sr == 16000 and wave.numel() == 16000 and text == "What is said?"
    assert kw == {"task": "chat", "system": None, "sampling": {"temperature": 1.0, "top_p": 1.0}, "max_tokens": 50}

    r = client.post("/v1/chat/completions", json={"messages": msgs[-1:], "stream": True, "task": "caption",
                                                  "temperature": 0.2, "stream_options": {"include_usage": True}})
    evs = sse_events(r.text)
    assert evs[-1] == "[DONE]"
    assert evs[0]["object"] == "chat.completion.chunk" and evs[0]["choices"][0]["delta"]["role"] == "assistant"
    assert "".join(e["choices"][0]["delta"].get("content", "") for e in evs[1:-3]) == "Hello world."
    assert evs[-3]["choices"][0]["finish_reason"] == "stop" and evs[-2]["usage"]["total_tokens"] == 8
    assert engine.last("chat")[2]["task"] == "caption"
    assert engine.last("chat")[2]["sampling"] == {"temperature": 0.2, "top_p": 1.0}

    sys_msgs = [{"role": "system", "content": "Be nice."},
                {"role": "developer", "content": [{"type": "text", "text": "Answer in French."}]}, msgs[-1]]
    assert client.post("/v1/chat/completions", json={"messages": sys_msgs}).status_code == 200
    assert engine.last("chat")[2]["system"] == "Be nice.\n\nAnswer in French."
    assert_error(client.post("/v1/chat/completions", json={"messages": sys_msgs, "task": "caption"}), 400,
                 param="messages.0.role")
    assert_error(client.post("/v1/chat/completions", json={"messages": [msgs[-1], sys_msgs[0], msgs[-1]]}), 400,
                 param="messages.1.role")
    assert_error(client.post("/v1/chat/completions", json={"messages": sys_msgs[:1]}), 400, param="messages")
    audio_sys = [{"role": "system", "content": msgs[0]["content"]}, msgs[-1]]
    assert_error(client.post("/v1/chat/completions", json={"messages": audio_sys}), 400, param="messages.0.content.0")
    assert_error(client.post("/v1/chat/completions", json={"messages": msgs[-1:], "modalities": ["text", "audio"]}),
                 400, param="modalities")
    assert_error(client.post("/v1/chat/completions", json={"messages": msgs[:2]}), 400, param="messages")
    assert_error(client.post("/v1/chat/completions", json={"messages": []}), 400, param="messages")
    bad_part = [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "x"}}]}]
    assert_error(client.post("/v1/chat/completions", json={"messages": bad_part}), 400)


def test_completions(client, engine):
    r = client.post("/v1/completions", json={"prompt": ["Once upon"], "max_tokens": 9})
    out = r.json()
    assert out["object"] == "text_completion" and out["choices"][0]["text"] == "Hello world."
    assert engine.last("complete_text")[1:] == (("Once upon",), {"sampling": None, "max_tokens": 9})
    evs = sse_events(client.post("/v1/completions", json={"prompt": "Once", "stream": True}).text)
    assert evs[-1] == "[DONE]" and "".join(e["choices"][0]["text"] for e in evs[:-1]) == "Hello world."
    assert evs[-2]["choices"][0]["finish_reason"] == "stop"
    assert_error(client.post("/v1/completions", json={"prompt": ["a", "b"]}), 400, param="prompt")


# --------------------------------------------------------------------------------------------- WebSocket


def _utterance(ws) -> tuple[list, bytes]:
    """Collect JSON messages and binary audio until session.done."""
    msgs, data = [], b""
    while True:
        m = ws.receive()
        if m.get("bytes") is not None:
            data += m["bytes"]
            continue
        msg = json.loads(m["text"])
        msgs.append(msg)
        if msg["type"] in ("session.done", "error"):
            return msgs, data


def test_ws_two_utterances(client, engine):
    with client.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config", "response_format": "pcm", "sample_rate": 16000, "top_p": 0.5,
                      "pauses": True})
        cfg = ws.receive_json()
        assert cfg["type"] == "session.configured" and cfg["sample_rate"] == 16000 and cfg["session_id"]
        for k in range(2):
            ws.send_json({"type": "input.text", "text": "Hello there "})
            ws.send_json({"type": "input.text", "text": "my friend."})
            ws.send_json({"type": "input.done"})
            msgs, data = _utterance(ws)
            types = [m["type"] for m in msgs]
            assert types == ["audio.start", "audio.done", "session.done"], msgs
            assert msgs[0] == {"type": "audio.start", "utterance_index": k, "format": "pcm", "sample_rate": 16000}
            assert msgs[1]["usage"] == {"input_tokens": 7, "output_tokens": 2, "total_tokens": 9}
            assert msgs[2]["utterance_index"] == k
            assert len(data) == 2 * math.ceil(2 * CHUNK * 16000 / SR)
            fed = engine.streams[-1]
            assert fed.fed == ["Hello there ", "my friend."]
        assert engine.last("speak_stream")[2]["sampling"] == {"top_p": 0.5}
        assert engine.last("speak_stream")[2]["pauses"] is True
        # reconfigure between utterances, then an empty utterance
        ws.send_json({"type": "session.config", "session": {"response_format": "wav"}})
        assert ws.receive_json()["response_format"] == "wav"
        ws.send_json({"type": "input.done"})
        assert ws.receive_json() == {"type": "session.done", "utterance_index": 2}
        ws.send_json({"type": "bogus"})
        assert ws.receive_json()["error"]["param"] == "type"
        ws.send_json({"type": "session.close"})
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_ws_registered_voice_and_errors(make_client, engine, tmp_path):
    voices = tmp_path / "voices"
    voices.mkdir()
    FakeVoice(torch.zeros(30, 10, dtype=torch.int16), "hi").save(str(voices / "carol.safetensors"))
    c = make_client()
    with c.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config", "voice": "carol", "instructions": "Calm.", "language": "fr"})
        assert ws.receive_json()["type"] == "session.configured"
        ws.send_json({"type": "input.text", "text": "One two three "})
        assert ws.receive_json()["type"] == "audio.start"
        ws.receive_bytes()
        ws.send_json({"type": "session.config"})
        assert "between utterances" in ws.receive_json()["error"]["message"]
        ws.send_json({"type": "input.text", "text": 5})
        assert ws.receive_json()["error"]["param"] == "text"
        kw = engine.last("speak_stream")[2]
        assert kw["instructions"] == "Calm." and kw["voices"][0].transcript == "hi" and kw["language"] == "fr"
    assert engine.streams[-1].cancelled  # closing the socket mid-utterance cancels it

    with c.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "input.text", "text": "no config"})
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    with c.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config", "voice": "nobody"})
        assert ws.receive_json()["error"]["param"] == "voice"
    with c.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config", "language": "Klingon"})
        assert ws.receive_json()["error"]["param"] == "language"


def test_ws_idle_timeout_and_overload(make_client, engine):
    c = make_client(ws_idle_timeout=0.2)
    with c.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config"})
        ws.receive_json()
        engine.overloaded = True
        ws.send_json({"type": "input.text", "text": "hi "})
        assert ws.receive_json()["error"]["code"] == "rate_limit_exceeded"
        err = ws.receive_json()
        assert err["type"] == "error" and err["error"]["code"] == "idle_timeout"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


# --------------------------------------------------------------------------------------------- serve / logging


def test_serve_args_and_drain():
    import signal

    import uvicorn

    from zonos3.serve import _server_class, parse_args
    from zonos3.server.app import ServerState

    a = parse_args(["--artifact", "/x", "--devices", "0,1", "--precision", "bf16", "--drain-timeout", "5"])
    assert a.devices == (0, 1) and a.precision == "bf16" and a.drain_timeout == 5.0 and a.revision is None
    assert parse_args(["--precision", "nvfp4"]).precision == "nvfp4"
    assert a.model_id == "zyphra/ZONOS3-Small"
    default_args = parse_args([])
    assert default_args.artifact == "Zyphra/ZONOS3-Small" and default_args.revision is None
    rev_args = parse_args(["--artifact", "Zyphra/ZONOS3-Small", "--revision", "v1"])
    assert rev_args.artifact == "Zyphra/ZONOS3-Small" and rev_args.revision == "v1"
    state = ServerState()
    state.inflight = 1
    srv = _server_class()(uvicorn.Config(lambda *a: None), state, 5.0)
    srv.handle_exit(signal.SIGTERM, None)
    assert state.draining
    time.sleep(0.15)
    assert not srv.should_exit  # still waiting for the in-flight request
    state.inflight = 0
    deadline = time.monotonic() + 2
    while not srv.should_exit and time.monotonic() < deadline:
        time.sleep(0.01)
    assert srv.should_exit and not srv.force_exit
    srv.handle_exit(signal.SIGINT, None)
    assert srv.force_exit


def test_json_log_lines():
    import logging

    from zonos3.server.app import JsonFormatter, request_id

    token = request_id.set("req_1")
    try:
        rec = logging.LogRecord("zonos3.server", logging.INFO, __file__, 1, "request", None, None)
        rec.status = 200
        line = json.loads(JsonFormatter().format(rec))
    finally:
        request_id.reset(token)
    assert line["msg"] == "request" and line["request_id"] == "req_1" and line["status"] == 200


# ------------------------------------------------------------------------------------------------ guidance, logprobs
def test_speech_guidance_fields(client, engine):
    r = client.post("/v1/audio/speech", json={"input": "Hi [laughs]", "reference_cfg": 2.0, "instruction_cfg": 1.0,
                                              "tag_cfg": 3.5, "response_format": "pcm"})
    assert r.status_code == 200, r.text
    kw = engine.last("speak")[2]
    assert kw["reference_cfg"] == 2.0 and kw["instruction_cfg"] == 1.0 and kw["tag_cfg"] == 3.5   # 1.0 overrides default off
    client.post("/v1/audio/speech", json={"input": "Hi", "response_format": "pcm"})
    assert not {"reference_cfg", "instruction_cfg", "tag_cfg"} & set(engine.last("speak")[2])
    for bad in (0.5, 5.5):
        assert_error(client.post("/v1/audio/speech", json={"input": "Hi", "tag_cfg": bad}), 400, param="tag_cfg")


def test_ws_lookahead_and_guidance(client, engine):
    with client.websocket_connect("/v1/audio/speech/stream") as ws:
        ws.send_json({"type": "session.config", "lookahead": 2, "reference_cfg": 3.0})
        assert ws.receive_json()["type"] == "session.configured"
        ws.send_json({"type": "input.text", "text": "Hello there my friend "})
        ws.send_json({"type": "input.done"})
        _utterance(ws)
        kw = engine.last("speak_stream")[2]
        assert kw["lookahead"] == 2 and kw["reference_cfg"] == 3.0 and "tag_cfg" not in kw
        ws.send_json({"type": "session.config", "lookahead": 4})
        assert ws.receive_json()["error"]["param"] == "lookahead"


def test_chat_logprobs(client, engine):
    msgs = [{"role": "user", "content": "Say hello."}]
    r = client.post("/v1/chat/completions", json={"messages": msgs, "logprobs": True, "top_logprobs": 2})
    assert r.status_code == 200, r.text
    assert engine.last("chat")[2]["top_logprobs"] == 2
    content = r.json()["choices"][0]["logprobs"]["content"]
    assert [c["token"] for c in content] == engine.text
    assert content[0] == {"token": "Hello", "logprob": -0.5, "bytes": list(b"Hello"),
                          "top_logprobs": [{"token": "Hello", "logprob": -0.5, "bytes": list(b"Hello")},
                                           {"token": "x", "logprob": -2.0, "bytes": [120]}]}
    r = client.post("/v1/chat/completions", json={"messages": msgs, "logprobs": True})
    assert engine.last("chat")[2]["top_logprobs"] == 0
    assert [c["top_logprobs"] for c in r.json()["choices"][0]["logprobs"]["content"]] == [[], [], []]
    r = client.post("/v1/chat/completions", json={"messages": msgs})
    assert "top_logprobs" not in engine.last("chat")[2] and r.json()["choices"][0]["logprobs"] is None
    assert_error(client.post("/v1/chat/completions", json={"messages": msgs, "top_logprobs": 2}), 400)
    assert_error(client.post("/v1/chat/completions", json={"messages": msgs, "logprobs": True, "top_logprobs": 101}),
                 400, param="top_logprobs")


def test_chat_logprobs_streamed(client, engine):
    msgs = [{"role": "user", "content": "Say hello."}]
    r = client.post("/v1/chat/completions", json={"messages": msgs, "logprobs": True, "top_logprobs": 1,
                                                  "stream": True})
    chunks = [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: {")]
    tokens = [c["token"] for ch in chunks for c in ((ch["choices"][0].get("logprobs") or {}).get("content") or [])]
    assert tokens == engine.text
    assert "".join(ch["choices"][0]["delta"].get("content", "") for ch in chunks) == "".join(engine.text)


# ------------------------------------------------------------------------------------------------ streamed transcription
def _transcript(ws):
    msgs = []
    while True:
        msgs.append(ws.receive_json())
        if msgs[-1]["type"] in ("session.done", "error"):
            return msgs


def test_ws_transcription(client, engine):
    with client.websocket_connect("/v1/audio/transcriptions/stream") as ws:
        ws.send_json({"type": "session.config", "sample_rate": 16000, "chunk_seconds": 1.0, "instructions": "Names."})
        cfg = ws.receive_json()
        assert cfg["type"] == "session.configured" and cfg["sample_rate"] == 16000 and cfg["chunk_seconds"] == 1.0
        pcm = struct.pack("<8000h", *([1000] * 8000))            # 0.5 s
        for _ in range(5):                                       # 2.5 s in half-second frames
            ws.send_bytes(pcm)
        ws.send_json({"type": "input.done"})
        msgs = _transcript(ws)
        fed = engine.streams[-1]
        # chunks of 1 s; the audio left at input.done is the final chunk
        assert fed.fed == [(16000, 16000, False), (16000, 16000, False), (8000, 16000, True)]
        assert [m["type"] for m in msgs] == ["transcript.text.delta"] * 3 + ["transcript.text.done", "session.done"]
        assert msgs[3]["text"] == " w1 w2 w3" and msgs[3]["finish_reason"] == "stop"
        assert msgs[3]["usage"]["output_tokens"] == 3
        assert engine.last("transcribe_stream")[2]["instructions"] == ("Names.",)
        # a second recording on the same connection; exactly one chunk long
        ws.send_bytes(pcm + pcm)
        ws.send_json({"type": "input.done"})
        msgs = _transcript(ws)
        assert engine.streams[-1].fed == [(16000, 16000, True)] and msgs[-2]["text"] == " w1"
        # no audio at all
        ws.send_json({"type": "input.done"})
        msgs = _transcript(ws)
        assert [m["type"] for m in msgs] == ["transcript.text.done", "session.done"] and msgs[0]["text"] == ""


def test_ws_transcription_config_errors(client):
    with client.websocket_connect("/v1/audio/transcriptions/stream") as ws:
        ws.send_json({"type": "session.config", "chunk_seconds": 0.1})
        assert ws.receive_json()["error"]["param"] == "chunk_seconds"
    with client.websocket_connect("/v1/audio/transcriptions/stream") as ws:
        ws.send_bytes(b"\0\0")
        assert ws.receive_json()["type"] == "error"


def test_ws_transcription_auth(make_client):
    c = make_client(api_keys={"k1": "alice"})
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect("/v1/audio/transcriptions/stream") as ws:
            ws.receive_json()
