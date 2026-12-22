"""Codec decoder: CuTe DSL kernels vs their Triton originals, whole-clip decode vs the original code's goldens,
streaming slots vs whole-clip decode, CUDA-graph replay of a slot pass vs eager.

The decoder weights (``codec_decoder.safetensors``, 2.07 GB in bf16) come from ``--artifact`` or ``$Z3_CODEC_ARTIFACT``.
Default runs keep 2 layers per transformer stage of the real weights (fits a busy GPU); ``Z3_FULL_CODEC=1`` runs the
full decoder (needs about 4.5 GB free for the bf16 checks, 7 GB with the float32 port check).

SNR thresholds: the bf16 decoder (sglang-omni numerics: whole stages and the residual stream in bf16) is chaotic in its
rounding: one bf16 ulp changed in one LayerNorm bias moves the full trunk's SNR to float32 by up to 3 dB (measured
23-37 dB over six inputs for the CuTe DSL trunk, the Triton originals' trunk and the eager trunk alike), and the iSTFT
head exponentiates log-magnitudes. 40 dB is therefore checked where the arithmetic is shared (float32 port vs float32
original; the 2-layer truncated trunks), and full-depth bf16 paths against fixed floors well above any real defect
(a wrong weight, window or ring position lands below 10 dB).
"""

from __future__ import annotations

import contextlib
import copy
import os
import sys
import time
from pathlib import Path

import pytest
import torch
from torch import nn

from conftest import GOLDENS, assert_ulps

sys.path.insert(0, str(Path(__file__).parent))

pytestmark = pytest.mark.gpu

FULL = os.environ.get("Z3_FULL_CODEC") == "1"
TRUNCATED_LAYERS = 2
# Full-depth bf16 floors (see the module docstring); the truncated decoder holds 40 dB.
TRUNK_SNR_DB = 22.0 if FULL else 40.0
WAVE_SNR_DB = 25.0 if FULL else 30.0
DEFAULT_ARTIFACT = Path("/scratch") / os.environ.get("USER", "") / "zonos3" / "codec-decoder"
DEFAULT_RELEASE = "/data/groups/audio/gabriel/hf_release_zonos3mini_20261020"


def report(line: str) -> None:
    """Measured values go to stderr (shown with -s or -rA)."""
    print(line, file=sys.stderr)


@contextlib.contextmanager
def float32_matmuls():
    """TF32 off for float32 references."""
    saved = torch.backends.cuda.matmul.allow_tf32, torch.backends.cudnn.allow_tf32
    torch.backends.cuda.matmul.allow_tf32 = torch.backends.cudnn.allow_tf32 = False
    try:
        yield
    finally:
        torch.backends.cuda.matmul.allow_tf32, torch.backends.cudnn.allow_tf32 = saved


def snr_db(estimate: torch.Tensor, reference: torch.Tensor) -> float:
    estimate, reference = estimate.double().cpu(), reference.double().cpu()
    return float(10 * torch.log10(reference.pow(2).sum() / (estimate - reference).pow(2).sum()))


def worst_frame_snr_db(estimate: torch.Tensor, reference: torch.Tensor, frame: int = 2940) -> float:
    """Lowest per-frame SNR over frames holding at least 1e-3 of the loudest frame's energy (catches boundary glitches)."""
    n = reference.shape[-1] // frame * frame
    e = estimate[:n].double().cpu().view(-1, frame)
    r = reference[:n].double().cpu().view(-1, frame)
    energy = r.pow(2).sum(1)
    loud = energy >= 1e-3 * energy.max()
    return float((10 * torch.log10(energy[loud] / (e - r)[loud].pow(2).sum(1))).min())


@pytest.fixture(scope="module")
def artifact(request) -> Path:
    option = request.config.getoption("--artifact")
    directory = Path(option or os.environ.get("Z3_CODEC_ARTIFACT") or DEFAULT_ARTIFACT)
    if not (directory / "codec_decoder.safetensors").exists():
        pytest.skip(f"no codec_decoder.safetensors in {directory}")
    return directory


@pytest.fixture(scope="module")
def decoder(artifact, device):
    """The real decoder, truncated to TRUNCATED_LAYERS layers per stage unless Z3_FULL_CODEC=1."""
    from zonos3.codec.codec import Decoder, Zonos3CodecDecoder
    from zonos3.codec.kernels.codec_kernels import is_kernel_device

    if FULL:
        return Decoder.load(artifact, device)
    model = Zonos3CodecDecoder.from_artifact(artifact, "cpu")
    for stage in model.transformer_stages:
        stage.layers = stage.layers[:TRUNCATED_LAYERS]
    model = model.to(device)
    model.uses_fused_trunk = is_kernel_device(model.to_external_kernel)
    return Decoder(model)


def random_codes(shape, seed):
    return torch.randint(0, 4096, shape, generator=torch.Generator().manual_seed(seed))


def speech_codes(lengths: list[int], seed: int) -> torch.Tensor:
    """(len(lengths), 10, max) codes of real speech (the encoder goldens' 31 s clip, rows starting 300 frames apart),
    or random codes when the encoder goldens are absent. Random codes are not speech; full-depth bf16 SNRs on them
    are lower and noisier."""
    path = GOLDENS / "codec" / "encoder_codes.pt"
    width = max(lengths)
    if not path.exists():
        return random_codes((len(lengths), 10, width), seed)
    longest = max(torch.load(path, map_location="cpu", weights_only=True)["codes"], key=lambda c: c.shape[1]).long()
    starts = [(300 * i) % max(longest.shape[1] - width, 1) for i in range(len(lengths))]
    assert longest.shape[1] >= width
    return torch.stack([longest[:, start : start + width] for start in starts])


# ------------------------------------------------------------------------------------------------- kernels


@pytest.mark.parametrize(
    "dtypes",
    [(torch.bfloat16,) * 3, (torch.float32,) * 3, (torch.float32, torch.bfloat16, torch.float32),
     (torch.bfloat16, torch.bfloat16, torch.float32)],
)
def test_scaled_residual(device, dtypes):
    from oracles import codec_kernels as oracle

    from zonos3.codec.kernels.codec_kernels import scaled_residual

    g = torch.Generator(device=device).manual_seed(0)
    hidden, update, scale = (
        torch.randn(shape, device=device, generator=g).to(dtype)
        for shape, dtype in zip(((3, 17, 1280), (3, 17, 1280), (1280,)), dtypes)
    )
    out = scaled_residual(hidden, update, scale)
    ref = oracle.scaled_residual(hidden, update, scale)
    assert out.dtype == ref.dtype and torch.equal(out, ref)


@pytest.mark.parametrize("heads, head_dimension", [(20, 64), (12, 64)])
@pytest.mark.parametrize("leading_frames", [0, 5])
@pytest.mark.parametrize("per_row_tables", [False, True])
def test_write_rotary_states(device, heads, head_dimension, leading_frames, per_row_tables):
    from oracles import codec_kernels as oracle

    from zonos3.codec.codec_transformer import rotary_tables
    from zonos3.codec.kernels.codec_kernels import write_rotary_states

    torch.manual_seed(1)
    batch, frames = 3, 37
    model_dimension = heads * head_dimension
    qkv = torch.randn(batch, frames, 3 * model_dimension, device=device, dtype=torch.bfloat16)
    if per_row_tables:
        positions = (torch.arange(batch, device=device)[:, None] * 11 + torch.arange(frames, device=device))[:, None]
    else:
        positions = torch.arange(frames, device=device)
    cos, sin = rotary_tables(positions.float(), head_dimension)
    shape = (3, batch, heads, leading_frames + frames, head_dimension)
    out = torch.zeros(shape, device=device, dtype=torch.bfloat16)
    ref = torch.zeros_like(out)
    write_rotary_states(qkv, cos, sin, out, leading_frames)
    oracle.write_rotary_states(qkv, cos, sin, ref, leading_frames)
    assert torch.equal(out, ref)


@pytest.mark.parametrize("batch, frames", [(1, 1), (3, 50)])
def test_nearest_codes(device, batch, frames):
    from oracles import codec_kernels as oracle

    from zonos3.codec.kernels.codec_kernels import nearest_codes

    g = torch.Generator(device=device).manual_seed(2)
    codebook = torch.randn(4096, 8, device=device, generator=g)
    codebook[17] = codebook[5]  # an exact tie: the lowest index wins
    normalized = nn.functional.normalize(codebook, dim=-1)
    columns, squares = normalized.t().contiguous(), normalized.pow(2).sum(1)
    projected = torch.randn(batch, 8, frames, device=device, generator=g)
    projected[0, :, 0] = codebook[17] * 3
    codes, straight = nearest_codes(projected, columns, squares, codebook)
    ref_codes, ref_straight = oracle.nearest_codes(projected, columns, squares, codebook)
    assert torch.equal(codes, ref_codes) and int(codes[0, 0]) == 5
    assert torch.equal(straight, ref_straight)


@pytest.mark.parametrize("dtype", [torch.bfloat16, torch.float32])
@pytest.mark.parametrize("model_dimension", [1280, 768])
def test_scaled_residual_norm(device, dtype, model_dimension):
    from oracles import codec_decoder_kernels as oracle

    from zonos3.codec.kernels.codec_decoder_kernels import scaled_residual_norm

    g = torch.Generator(device=device).manual_seed(3)
    hidden = torch.randn(2, 33, model_dimension, device=device, generator=g).to(dtype)
    update = torch.randn(2, 33, model_dimension, device=device, generator=g).to(dtype)
    scale = (torch.rand(model_dimension, device=device, generator=g) * 0.1).to(dtype)
    norm = nn.LayerNorm(model_dimension, eps=1e-5).to(device, dtype)
    with torch.no_grad():
        norm.weight.normal_(generator=g)
        norm.bias.normal_(generator=g)
    out, normalized = scaled_residual_norm(hidden, update, scale, norm)
    ref_out, ref_normalized = oracle.scaled_residual_norm(hidden, update, scale, norm)
    assert torch.equal(out, ref_out)
    # The row sums run in another reduction order than Triton's tree.
    if dtype == torch.bfloat16:
        assert_ulps(normalized, ref_normalized, 1, floor=0.0)
    else:
        torch.testing.assert_close(normalized, ref_normalized, rtol=1e-5, atol=1e-5)


@pytest.mark.parametrize("dtype", [torch.bfloat16, torch.float32])
@pytest.mark.parametrize("frames", [1, 3, 45])
def test_depthwise_norm(device, dtype, frames):
    import triton
    from oracles import codec_decoder_kernels as oracle

    from zonos3.codec.kernels.codec_decoder_kernels import _compile_depthwise_norm

    g = torch.Generator(device=device).manual_seed(4)
    batch, channels, taps = 3, 768, 7
    states = torch.randn(batch, frames, channels, device=device, generator=g).to(dtype)
    weight = torch.randn(channels, 1, taps, device=device, generator=g).to(dtype)
    bias = torch.randn(channels, device=device, generator=g).to(dtype)
    norm_weight = torch.randn(channels, device=device, generator=g).to(dtype)
    norm_bias = torch.randn(channels, device=device, generator=g).to(dtype)
    out = torch.empty_like(states)
    ref = torch.empty_like(states)
    _compile_depthwise_norm(dtype, dtype, dtype, channels, taps)(
        states, weight.view(-1), bias, norm_weight, norm_bias, out, frames, 1e-6
    )
    oracle.depthwise_norm_kernel[(batch, triton.cdiv(frames, oracle.CONVNEXT_BLOCK_FRAMES))](
        states, weight, bias, norm_weight, norm_bias, ref, frames, 1e-6,
        CHANNELS=channels, KERNEL_SIZE=taps, BLOCK_CHANNELS=triton.next_power_of_2(channels),
        BLOCK_FRAMES=oracle.CONVNEXT_BLOCK_FRAMES, num_warps=oracle.CONVNEXT_WARPS,
    )
    if dtype == torch.bfloat16:
        assert_ulps(out, ref, 1, floor=0.0)
    else:
        torch.testing.assert_close(out, ref, rtol=1e-5, atol=1e-5)


@pytest.mark.parametrize("fft_size", [736, 2208])
@pytest.mark.parametrize("batch, frames", [(1, 2), (3, 40), (2, 700)])
def test_inverse_stft_equals_torch_istft(device, fft_size, batch, frames):
    """The fixed-plan inverse STFT (one cuFFT plan per size) reproduces torch.istft bit for bit."""
    from zonos3.codec.istft_head import ISTFT_HOP_SAMPLES, inverse_stft

    g = torch.Generator(device=device).manual_seed(10)
    bins = fft_size // 2 + 1
    spectrum = torch.polar(
        torch.rand(batch, bins, frames, device=device, generator=g) * 10,
        torch.rand(batch, bins, frames, device=device, generator=g) * 6.3,
    )
    window = torch.hann_window(fft_size, periodic=True, device=device)
    length = frames * ISTFT_HOP_SAMPLES
    reference = torch.istft(spectrum, fft_size, ISTFT_HOP_SAMPLES, fft_size, window, center=True, length=length)
    assert torch.equal(inverse_stft(spectrum, fft_size, window, length), reference)


# ------------------------------------------------------------------------------------------------- decoder


@pytest.fixture(scope="module")
def float_reference(decoder):
    """The same decoder (same bf16-rounded weights) computed in float32 on the eager trunk: the bf16 paths' common reference."""
    model = copy.deepcopy(decoder.model)
    model.transformer_stages.float()
    model.head.blocks.float()
    model.uses_fused_trunk = False  # FA4 has no float32 path
    yield model
    del model
    torch.cuda.empty_cache()


def test_fused_trunk_matches_eager_trunk(decoder, float_reference):
    """The FA4 + CuTe DSL trunk is as close to float32 as the eager SDPA trunk (both round to bf16 differently)."""
    model = decoder.model
    codes = random_codes((2, 10, 200), 5).to(decoder.device)
    with float32_matmuls(), torch.inference_mode():
        fused = model.decode_trunk(codes)
        model.uses_fused_trunk = False
        try:
            eager = model.decode_trunk(codes)
        finally:
            model.uses_fused_trunk = True
        reference = float_reference.decode_trunk(codes)
    report(f"trunk SNR vs float32: fused {snr_db(fused, reference):.1f} dB, eager {snr_db(eager, reference):.1f} dB, "
           f"fused vs eager {snr_db(fused, eager):.1f} dB")
    assert snr_db(fused, reference) >= TRUNK_SNR_DB
    assert snr_db(fused, eager) >= TRUNK_SNR_DB


@pytest.fixture(scope="module")
def golden():
    path = GOLDENS / "codec" / "decoder_golden.pt"
    if not path.exists():
        pytest.skip("run tools/make_codec_goldens.py")
    return torch.load(path, map_location="cpu", weights_only=True)


@pytest.mark.skipif(not FULL, reason="needs the full decoder (Z3_FULL_CODEC=1)")
def test_decode_matches_original(decoder, golden):
    """bf16 decode vs the original code's decodes (bf16 autocast and float32) of the encoder goldens' codes.

    The port keeps the sglang-omni numerics (whole stages in bf16, bf16 residual stream; documented there as 35 dB from
    float32 at unchanged WER and speaker similarity) where the original autocast keeps the residual stream in float32,
    which the float32 test below checks exactly.
    """
    gain = decoder.headroom_gain
    assert abs(gain - 10 ** (-3 / 20)) < 1e-12
    for row, frames in enumerate(golden["frames"]):
        codes = golden["codes"][row : row + 1, :, :frames].long()
        wave = decoder.decode(codes)[0].cpu() / gain
        assert wave.shape == (frames * 2940,)
        reference = golden["wave"][row, : frames * 2940]
        reference_fp32 = golden["wave_fp32"][row, : frames * 2940]
        report(f"clip {row} ({frames} frames): SNR vs original float32 {snr_db(wave, reference_fp32):.1f} dB, vs "
               f"original bf16 {snr_db(wave, reference):.1f} dB (original bf16 vs float32 "
               f"{snr_db(reference, reference_fp32):.1f} dB)")
        assert snr_db(wave, reference_fp32) >= WAVE_SNR_DB
        assert snr_db(wave, reference) >= WAVE_SNR_DB


@pytest.mark.skipif(not FULL, reason="needs the release checkpoints and 6 GB (Z3_FULL_CODEC=1)")
def test_float32_port_matches_original(device, golden):
    """The port in float32 (unrounded release weights, eager trunk, CuTe DSL elementwise kernels) reproduces the
    original float32 decode: checks the export's renames, weight-norm folding and the architecture."""
    from zonos3.codec.codec import Decoder, Zonos3CodecDecoder
    from zonos3.codec.export import decoder_state

    release = Path(os.environ.get("Z3_CODEC_RELEASE", DEFAULT_RELEASE))
    if not release.exists():
        pytest.skip(f"no release directory {release}")
    with torch.device("meta"):
        model = Zonos3CodecDecoder()
    model.load_state_dict(decoder_state(release, device, compute_dtype=torch.float32), strict=True, assign=True)
    model.headroom_db = 3.0
    float_decoder = Decoder(model.to(device))  # uses_fused_trunk stays False: FA4 has no float32 path
    with float32_matmuls():
        for row, frames in enumerate(golden["frames"]):
            codes = golden["codes"][row : row + 1, :, :frames].long()
            wave = float_decoder.decode(codes)[0].cpu() / float_decoder.headroom_gain
            value = snr_db(wave, golden["wave_fp32"][row, : frames * 2940])
            report(f"clip {row}: float32 port vs original float32 {value:.1f} dB")
            assert value >= 40.0
    del float_decoder, model
    torch.cuda.empty_cache()


def run_streams(streams, codes, lengths, chunks):
    """Push each stream's codes in chunks cycling through ``chunks`` frames (rows drop out as they end)."""
    slots = [streams.acquire() for _ in lengths]
    assert None not in slots
    pieces = [[] for _ in lengths]
    positions = [0] * len(lengths)
    step = 0
    while any(p < n for p, n in zip(positions, lengths)):
        size = chunks[step % len(chunks)]
        step += 1
        active = [i for i, n in enumerate(lengths) if positions[i] < n]
        valid = [min(size, lengths[i] - positions[i]) for i in active]
        batch = torch.zeros(len(active), 10, max(valid), dtype=torch.long)
        for row, i in enumerate(active):
            batch[row, :, : valid[row]] = codes[i, :, positions[i] : positions[i] + valid[row]]
        for row, (i, samples) in enumerate(zip(active, streams.push([slots[i] for i in active], batch, valid))):
            assert samples.dtype == torch.float32 and samples.device.type == "cpu"
            assert samples.numel() == (positions[i] + valid[row] - max(positions[i], 1)) * 2940
            pieces[i].append(samples)
            positions[i] += valid[row]
    for i, slot in enumerate(slots):
        pieces[i].append(streams.finish(slot))
        streams.release(slot)
    return [torch.cat(p) for p in pieces]


def test_streaming_matches_decode(decoder, float_reference):
    """Three slots of different lengths pushed in chunks of 1, 2, 4 and 16 frames, past every attention window and ring
    wrap: the concatenated stream matches the whole-clip decode and float32, without boundary glitches."""
    from zonos3.codec.stream import CodecStreams

    streams = CodecStreams(decoder, max_slots=4)
    lengths = [37, 200, 5]
    codes = speech_codes(lengths, seed=6)
    # The full decoder on real speech holds the plan's 40 dB stream-vs-whole gate; the truncated trunk or random codes
    # sit at the bf16 floor.
    speech = (GOLDENS / "codec" / "encoder_codes.pt").exists()
    waves = run_streams(streams, codes, lengths, [1, 2, 4, 16])
    for i, n in enumerate(lengths):
        whole = decoder.decode(codes[i : i + 1, :, :n])[0].cpu()
        with float32_matmuls(), torch.inference_mode():
            reference = float_reference.decode(codes[i : i + 1, :, :n].to(decoder.device))[0].cpu()
        reference = reference * decoder.headroom_gain
        assert waves[i].shape == whole.shape == (n * 2940,)
        report(f"stream {i} ({n} frames): SNR vs whole {snr_db(waves[i], whole):.1f} dB, worst frame "
               f"{worst_frame_snr_db(waves[i], whole):.1f} dB; vs float32 stream {snr_db(waves[i], reference):.1f} dB, "
               f"whole {snr_db(whole, reference):.1f} dB")
        assert snr_db(waves[i], reference) >= WAVE_SNR_DB
        assert snr_db(waves[i], whole) >= (40.0 if speech and FULL else WAVE_SNR_DB)
        assert worst_frame_snr_db(waves[i], whole) >= 20.0
    # A released slot starts clean: the same stream again gives the same samples.
    again = run_streams(streams, codes[1:2], [lengths[1]], [16])[0]
    assert snr_db(again, waves[1]) >= WAVE_SNR_DB


def test_slot_pass_graph_matches_eager(decoder):
    from zonos3.codec.stream import Zonos3DecoderSlots, pass_input_views

    slots = Zonos3DecoderSlots(
        decoder.model, stream_slots=2, row_buckets=(2,), pass_frame_buckets=(4,), max_stream_frames=64
    )
    stream = slots.acquire()
    slot_pass = slots.passes[(2, 4)]
    slots.capture_pass(slot_pass)
    state = [slots.seen_frame_counts, slots.quantizer_histories, slots.head_histories, *slots.ring_keys,
             *slots.ring_values]

    def load_inputs(seed):
        codes, row_slots, valid = pass_input_views(slot_pass.inputs)
        codes.copy_(random_codes(codes.shape, seed))
        row_slots.copy_(torch.tensor([stream.slot, slots.scratch_slot]))
        valid.copy_(torch.tensor([3, 4]))

    with torch.inference_mode():
        for seed in (7, 8):  # the second pass continues the slot's state
            load_inputs(seed)
            before = [t.clone() for t in state]
            eager = [s.clone() for s in slots.run_pass(slot_pass)]
            after_eager = [t.clone() for t in state]
            for t, saved in zip(state, before):
                t.copy_(saved)
            slot_pass.graph.replay()
            torch.cuda.synchronize()
            for replayed, reference in zip(slot_pass.spectra, eager):
                assert torch.equal(replayed[0], reference[0])
            for t, reference in zip(state, after_eager):
                assert torch.equal(t, reference)
    slots.release(stream)


@pytest.mark.skipif(not FULL, reason="timings of the full decoder (Z3_FULL_CODEC=1)")
def test_report_pass_timings(decoder, capsys):
    """Per-pass replay time for rows {1, 16} x frames {1, 16}, and a 1-frame push of one slot (TTFA path)."""
    from zonos3.codec.stream import CodecStreams

    streams = CodecStreams(decoder, max_slots=16, row_buckets=(1, 16), pass_frame_buckets=(1, 16))
    streams.capture_all()
    lines = []
    for rows in (1, 16):
        for frames in (1, 16):
            slot_pass = streams.slots.passes[(rows, frames)]
            for _ in range(3):
                slot_pass.graph.replay()
            torch.cuda.synchronize()
            start = time.perf_counter()
            for _ in range(20):
                slot_pass.graph.replay()
            torch.cuda.synchronize()
            lines.append(f"pass rows={rows} frames={frames}: {(time.perf_counter() - start) / 20 * 1e3:.2f} ms")
    slot = streams.acquire()
    codes = random_codes((1, 10, 40), 9)
    streams.push([slot], codes[:, :, :8], [8])
    latencies = []
    for frame in range(8, 28):
        start = time.perf_counter()
        samples = streams.push([slot], codes[:, :, frame : frame + 1], [1])[0]
        latencies.append(time.perf_counter() - start)
        assert samples.numel() == 2940
    latencies.sort()
    lines.append(f"1-frame push (one slot, host to host incl. synthesis): median {latencies[10] * 1e3:.2f} ms, "
                 f"max {latencies[-1] * 1e3:.2f} ms")
    streams.release(slot)
    with capsys.disabled():
        print("\n" + "\n".join(lines))
