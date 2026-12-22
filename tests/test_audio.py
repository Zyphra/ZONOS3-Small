import io
import math
import struct
import wave as stdlib_wave

import av
import pytest
import torch
import torchaudio.functional as TAF

from zonos3 import audio

SR = 44100


def _signal(n: int, seed: int = 0) -> torch.Tensor:
    g = torch.Generator().manual_seed(seed)
    t = torch.arange(n) / SR
    x = 0.5 * torch.sin(2 * math.pi * 440 * t) + 0.2 * (torch.rand(n, generator=g) * 2 - 1)
    return x.float()


@pytest.mark.parametrize("subtype,tol", [("PCM_U8", 1 / 128), ("PCM_16", 1 / 32768), ("PCM_24", 2 ** -23),
                                         ("PCM_32", 2 ** -31), ("FLOAT", 0.0)])
def test_wav_round_trip(tmp_path, subtype, tol):
    x = _signal(4410)
    x[0], x[1] = 1.0, -1.0  # full scale clamps instead of wrapping
    path = tmp_path / "x.wav"
    audio.write_wav(path, x, 22050, subtype=subtype)
    y, sr = audio.read_wav(path)
    assert sr == 22050 and y.dtype == torch.float32 and y.shape == x.shape
    assert float((y - x).abs().max()) <= tol + 1e-7
    assert float(audio.read_wav(path.read_bytes())[0].sub(y).abs().max()) == 0.0


def test_wav_interop_and_mixdown():
    # Our 16-bit output reads with the stdlib; a stdlib-written stereo file reads back as the channel mean.
    x = _signal(1000)
    with stdlib_wave.open(io.BytesIO(audio.wav_bytes(x, SR))) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()) == (SR, 1, 2, 1000)
    left = torch.round(x * 16000).to(torch.int16)
    right = -torch.round(x * 8000).to(torch.int16)
    buf = io.BytesIO()
    with stdlib_wave.open(buf, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(audio._raw(torch.stack([left, right], 1)))
    y, sr = audio.read_wav(buf.getvalue())
    assert sr == 16000
    torch.testing.assert_close(y, (left.float() + right.float()) / 2 / 32768)


def test_wav_extensible_float_and_streamed_sizes():
    x = _signal(500)
    data = audio._raw(x)
    fmt = struct.pack("<HHIIHHHHIH14s", 0xFFFE, 1, SR, SR * 4, 4, 32, 22, 32, 4, 3, b"\x00\x00\x00\x00\x10\x00\x80"
                      b"\x00\x00\xaa\x00\x38\x9b\x71")
    raw = b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt
    raw += b"data" + struct.pack("<I", 0xFFFFFFFF) + data
    y, sr = audio.read_wav(raw)
    assert sr == SR and torch.equal(y, x)
    with pytest.raises(audio.InvalidWav):
        audio.read_wav(b"RIFF\x00\x00\x00\x00WAVEjunk")


@pytest.mark.parametrize("sr_out", [8000, 16000, 22050, 24000, 44100, 48000])
def test_resample_matches_torchaudio(sr_out):
    x = _signal(SR // 2)
    torch.testing.assert_close(audio.resample(x, SR, sr_out), TAF.resample(x, SR, sr_out), atol=1e-6, rtol=0)
    x2 = torch.stack([x, -x])
    torch.testing.assert_close(audio.resample(x2, SR, sr_out), TAF.resample(x2, SR, sr_out), atol=1e-6, rtol=0)


def test_sinc_kernel_matches_torchaudio_transform():
    import torchaudio.transforms as T

    t = T.Resample(44160, 16000)
    kernel, width = audio.sinc_kernel(44160, 16000, math.gcd(44160, 16000))
    assert width == t.width
    torch.testing.assert_close(kernel, t.kernel, atol=0, rtol=0)


@pytest.mark.parametrize("sr_in,sr_out", [(44100, 24000), (44100, 48000), (44100, 16000), (24000, 44100),
                                          (44100, 44100)])
def test_stream_resampler_equals_one_shot(sr_in, sr_out):
    x = _signal(sr_in)
    ref = audio.resample(x, sr_in, sr_out)
    r = audio.StreamResampler(sr_in, sr_out)
    g = torch.Generator().manual_seed(1)
    parts, i, made = [], 0, 0
    while i < x.numel():
        n = int(torch.randint(1, 3000, (1,), generator=g))
        out = r.feed(x[i:i + n])
        i += n
        made += out.numel()
        parts.append(out)
        # held back input never exceeds the declared latency
        assert made >= math.floor((min(i, x.numel()) - r.latency) * sr_out / sr_in) - 1
    parts.append(r.flush())
    y = torch.cat(parts)
    assert y.shape == ref.shape
    torch.testing.assert_close(y, ref, atol=1e-5, rtol=0)


def _av_decode(data: bytes) -> tuple[int, int]:
    """(sample rate, samples) as PyAV sees the bytes."""
    with av.open(io.BytesIO(data)) as c:
        st = c.streams.audio[0]
        n = sum(f.samples for f in c.decode(st))
        return st.rate, n


@pytest.mark.parametrize("fmt,rate,expect_rate,slack", [
    ("wav", None, 44100, 0.0), ("wav", 16000, 16000, 0.0), ("mp3", None, 44100, 0.08), ("mp3", 24000, 24000, 0.12),
    ("opus", None, 48000, 0.03), ("opus", 44100, 48000, 0.03), ("opus", 24000, 24000, 0.03),
    ("aac", None, 44100, 0.08), ("flac", None, 44100, 0.0), ("flac", 22050, 22050, 0.0),
])
def test_encoder_formats_decode(fmt, rate, expect_rate, slack):
    x = _signal(SR)  # 1 s
    enc = audio.Encoder(fmt, rate)
    assert enc.sample_rate == expect_rate and enc.content_type == audio.content_type(fmt)
    chunks = [enc.feed(x[i:i + 2940]) for i in range(0, x.numel(), 2940)]
    data = b"".join(chunks) + enc.close()
    sr, n = _av_decode(data)
    decoded_rate = 48000 if fmt == "opus" else expect_rate  # Opus always decodes at 48 kHz
    assert sr == decoded_rate
    assert 1.0 - 1e-3 <= n / sr <= 1.0 + slack + 1e-3, n / sr
    y, sr2 = audio.decode_any(data)
    assert sr2 == decoded_rate and abs(y.numel() - n) <= 1
    if fmt in ("mp3", "opus", "aac"):
        assert sum(1 for c in chunks if c) >= len(chunks) // 2, "compressed output should stream, not buffer"


def test_encoder_pcm_and_wav_stream():
    x = _signal(SR)
    enc = audio.Encoder("pcm")
    assert enc.sample_rate == 24000
    data = b"".join(enc.feed(x[i:i + 4410]) for i in range(0, SR, 4410)) + enc.close()
    assert len(data) == 2 * 24000
    ref = audio.resample(x, SR, 24000)
    got = torch.frombuffer(bytearray(data), dtype=torch.int16).float() / 32768
    assert float((got - ref).abs().max()) < 1e-4

    enc = audio.Encoder("wav")
    first = enc.feed(x[:4410])
    assert first[:4] == b"RIFF" and struct.unpack_from("<I", first, 4)[0] == 0xFFFFFFFF
    assert struct.unpack_from("<I", first, 40)[0] == 0xFFFFFFFF and len(first) == 44 + 2 * 4410
    rest = enc.feed(x[4410:]) + enc.close()
    assert b"RIFF" not in rest[:4]
    y, sr = audio.read_wav(first + rest)
    assert sr == SR and y.numel() == SR
    assert _av_decode(first + rest) == (SR, SR)

    enc = audio.Encoder("wav", stream=False)
    assert enc.feed(x) == b""
    data = enc.close()
    assert struct.unpack_from("<I", data, 4)[0] == len(data) - 8
    assert struct.unpack_from("<I", data, 40)[0] == 2 * SR


def test_decode_any_errors():
    with pytest.raises(ValueError):
        audio.decode_any(b"definitely not audio" * 10)
