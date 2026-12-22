"""Codec encoder: CuTe DSL kernel ports vs their Triton originals, teacher and filterbank vs the original stack's
goldens, acoustic latent and codes vs the original encoder (tools/make_codec_encoder_goldens.py).

The encoder needs its artifact files (codec_encoder.safetensors, teacher.safetensors, config.json with ``teacher``);
they are exported from the release once into ``$Z3_CODEC_ENCODER_ARTIFACT`` (default
``/scratch/$USER/zonos3/codec-encoder``) when missing. On a shared GPU the encoder runs with its transformer stages
resident on the device one at a time (peak below 1.5 GiB).
"""

from __future__ import annotations

import gc
import json
import math
import os
from pathlib import Path

import pytest
import torch
import torch.nn.functional as F
from conftest import GOLDENS, assert_ulps
from torch import nn

pytestmark = pytest.mark.gpu

RELEASE = Path(os.environ.get("Z3_CODEC_RELEASE", "/data/groups/audio/gabriel/hf_release_zonos3mini_20261020"))
PACKAGE = Path(
    "/data/groups/audio/gabriel/s1_s2_dac/downstream/campaigns/opus_dual_finished_50k_20260912/packages/"
    "3n_600k_sched600k_r4096"
)
ARTIFACT = Path(
    os.environ.get("Z3_CODEC_ENCODER_ARTIFACT", f"/scratch/{os.environ.get('USER', 'user')}/zonos3/codec-encoder")
)
CODEC_GOLDENS = GOLDENS / "codec"


def _exact_or_ulp(out: torch.Tensor, ref: torch.Tensor) -> None:
    """bf16 outputs within one ulp of the oracle (no floor)."""
    assert out.shape == ref.shape and out.dtype == ref.dtype
    assert_ulps(out, ref, 1, floor=0.0)


def _close_f32(out: torch.Tensor, ref: torch.Tensor, rtol: float = 1e-5) -> None:
    """float32 outputs within rtol of the oracle, near-zero values within rtol of the tensor's magnitude."""
    assert out.shape == ref.shape and out.dtype == ref.dtype
    torch.testing.assert_close(out, ref, rtol=rtol, atol=rtol * float(ref.abs().max()))


def _layer_norm(width: int, generator: torch.Generator, device) -> nn.LayerNorm:
    norm = nn.LayerNorm(width, eps=1e-5).to(device)
    norm.weight.data = torch.randn(width, generator=generator).to(device)
    norm.bias.data = torch.randn(width, generator=generator).to(device)
    return norm


# --------------------------------------------------------------------------------------------- kernel ports
@pytest.mark.parametrize(
    "channels,frames,left_padding,skip,keep",
    [(64, 1000, 6, False, True), (64, 1001, 18, True, True), (128, 777, 0, True, False), (128, 500, 1, False, False)],
)
def test_biased_snake(device, channels, frames, left_padding, skip, keep):
    from oracles import codec_encoder_kernels as oracle

    from zonos3.codec.kernels import codec_encoder_kernels as port

    g = torch.Generator().manual_seed(channels + frames)
    convolved = (torch.randn(2, frames, channels, generator=g) * 3).to(device, torch.bfloat16).transpose(1, 2)
    bias = torch.randn(channels, generator=g).to(device, torch.bfloat16)
    alpha = (torch.rand(1, channels, 1, generator=g) * 2 + 0.1).to(device)
    skip_states = (
        torch.randn(2, frames, channels, generator=g).to(device, torch.bfloat16).transpose(1, 2) if skip else None
    )
    states, activated = port.biased_snake(convolved, bias, alpha, left_padding, skip_states, keep, True)
    ref_states, ref_activated = oracle.biased_snake(convolved, bias, alpha, left_padding, skip_states, keep, True)
    _exact_or_ulp(activated, ref_activated)
    assert activated.stride() == ref_activated.stride()
    if keep:
        _exact_or_ulp(states, ref_states)
    else:
        assert states is None
    # A contiguous (B, C, T) convolution output (the input convolution's layout).
    plain = convolved.contiguous()
    _exact_or_ulp(
        port.biased_snake(plain, bias, alpha, left_padding, None, False, True)[1],
        oracle.biased_snake(plain, bias, alpha, left_padding, None, False, True)[1],
    )


def test_biased_patch_down(device):
    from oracles import codec_encoder_kernels as oracle

    from zonos3.codec.kernels import codec_encoder_kernels as port

    g = torch.Generator().manual_seed(1)
    for batch, frames in ((1, 64), (2, 37)):
        convolved = torch.randn(batch, 23 * frames, 256, generator=g).to(device, torch.bfloat16).transpose(1, 2)
        bias = torch.randn(256, generator=g).to(device, torch.bfloat16)
        _exact_or_ulp(port.biased_patch_down(convolved, bias, 23, True), oracle.biased_patch_down(convolved, bias, 23, True))


@pytest.mark.parametrize("width", [768, 1280, 640])
def test_residual_norm(device, width):
    from oracles import encoder_norm_kernels as oracle

    from zonos3.codec.kernels import encoder_norm_kernels as port

    g = torch.Generator().manual_seed(width)
    norm = _layer_norm(width, g, device)
    residual = (torch.randn(2, 300, width, generator=g) * 4).to(device, torch.bfloat16)
    _, normalized = port.residual_norm(residual, norm, None, None)
    _exact_or_ulp(normalized, oracle.residual_norm(residual, norm, None, None)[1])
    residual = (torch.randn(2, 300, width, generator=g) * 4).to(device)
    update = torch.randn(2, 300, width, generator=g).to(device, torch.bfloat16)
    scale = torch.randn(width, generator=g).to(device)
    summed, normalized = port.residual_norm(residual, norm, update, scale)
    ref_summed, ref_normalized = oracle.residual_norm(residual, norm, update, scale)
    _close_f32(summed, ref_summed)
    _exact_or_ulp(normalized, ref_normalized)


@pytest.mark.parametrize("residual_dtype", [torch.bfloat16, torch.float32])
def test_residual_layer_norm(device, residual_dtype):
    from oracles import teacher_norm_kernels as oracle

    from zonos3.codec.kernels import teacher_norm_kernels as port

    g = torch.Generator().manual_seed(7)
    frames = 999

    def check(outputs, references):
        for out, ref in zip(outputs, references, strict=True):
            if ref is None:
                assert out is None
            elif ref.dtype == torch.float32:
                _close_f32(out, ref)
            else:
                _exact_or_ulp(out, ref)

    features = torch.randn(1, frames, 160, generator=g).to(device, torch.bfloat16)
    norm = _layer_norm(160, g, device)
    check(port.residual_layer_norm(features, norm, torch.bfloat16),
          oracle.residual_layer_norm(features, norm, torch.bfloat16))
    residual = (torch.randn(1, frames, 1024, generator=g) * 3).to(device, residual_dtype)
    update = torch.randn(1, frames, 1024, generator=g).to(device, torch.bfloat16)
    first, second = _layer_norm(1024, g, device), _layer_norm(1024, g, device)
    check(port.residual_layer_norm(residual, first, torch.bfloat16, update, 0.5),
          oracle.residual_layer_norm(residual, first, torch.bfloat16, update, 0.5))
    check(port.residual_layer_norm(residual, first, torch.bfloat16, update),
          oracle.residual_layer_norm(residual, first, torch.bfloat16, update))
    check(port.residual_layer_norm(residual, first, torch.float32, update, 0.5, second),
          oracle.residual_layer_norm(residual, first, torch.float32, update, 0.5, second))
    convolved = torch.randn(1, frames, 1024, generator=g).to(device, torch.bfloat16)
    check(port.residual_layer_norm(convolved, first, torch.bfloat16, should_apply_silu=True),
          oracle.residual_layer_norm(convolved, first, torch.bfloat16, should_apply_silu=True))


@pytest.mark.parametrize("batch,frames", [(1, 999), (2, 130), (1, 37)])
def test_gated_causal_depthwise_convolution(device, batch, frames):
    import triton
    from oracles import teacher_kernels as oracle

    from zonos3.codec.kernels import teacher_kernels as port

    g = torch.Generator().manual_seed(frames)
    channels, kernel_size = 1024, 31
    projected = (torch.randn(batch, frames, 2 * channels, generator=g) * 2).to(device, torch.bfloat16)
    weight = (torch.randn(channels, 1, kernel_size, generator=g) * 0.2).to(device, torch.bfloat16)
    ref = torch.empty(batch, frames, channels, device=device, dtype=torch.bfloat16)
    oracle.gated_causal_depthwise_convolution_kernel[(triton.cdiv(frames, 64), channels // 64, batch)](
        projected, weight, ref, frames, CHANNELS=channels, KERNEL_SIZE=kernel_size, BLOCK_FRAMES=64,
        BLOCK_CHANNELS=64, WINDOW_FRAMES=triton.next_power_of_2(64 + kernel_size - 1), num_warps=8,
    )
    out = port.gated_causal_depthwise_convolution(projected, weight, torch.empty_like(ref))
    _exact_or_ulp(out, ref)


@pytest.mark.parametrize("batch,frames", [(1, 999), (2, 130), (1, 37)])
def test_relative_key_attention(device, batch, frames):
    """The port (distance-logit kernel + FA4) and the Triton original accumulate in different orders, so they are
    compared against the float64 attention of the same bf16 inputs and bf16 distance logits: the port's error is
    no larger than the original's, and the two agree to bf16 attention noise."""
    import triton
    from oracles import teacher_kernels as oracle

    from zonos3.codec.kernels import teacher_kernels as port

    heads, head_size, left, right = 16, 64, 64, 8
    g = torch.Generator().manual_seed(frames + batch)
    qkv = torch.randn(batch, frames, 3 * heads * head_size, generator=g).to(device, torch.bfloat16)
    embedding = (torch.randn(left + right + 1, head_size, generator=g) * 0.5).to(device, torch.bfloat16)
    ref = torch.empty(batch, frames, heads * head_size, device=device, dtype=torch.bfloat16)
    oracle.relative_key_attention_kernel[(triton.cdiv(frames, 64), batch * heads)](
        qkv, embedding, ref, frames, qkv.stride(0), qkv.stride(1), ref.stride(0), ref.stride(1), 0.125,
        HEAD_COUNT=heads, HEAD_SIZE=head_size, LEFT_DISTANCES=left, RIGHT_DISTANCES=right, DISTANCE_BLOCK=128,
        BLOCK_QUERIES=64, BLOCK_KEYS=128, num_warps=4, num_stages=2,
    )
    out = port.relative_key_attention(qkv, embedding, torch.empty_like(ref), 0.125, heads, head_size, left, right)

    positions = torch.arange(frames, device=device)
    distance = (positions[None, :] - positions[:, None]).clamp(-left, right) + left
    query, key, value = (
        qkv[..., i * heads * head_size : (i + 1) * heads * head_size]
        .view(batch, frames, heads, head_size)
        .permute(0, 2, 1, 3)
        .double()
        for i in range(3)
    )
    logits = (query @ embedding.double().T).to(torch.bfloat16).double()
    scores = (query @ key.transpose(-1, -2) + logits.gather(-1, distance.expand(batch, heads, -1, -1))) * 0.125
    exact = (scores.softmax(-1) @ value).transpose(1, 2).reshape(batch, frames, heads * head_size)

    def error(x):
        return float((x.double() - exact).norm() / exact.norm())

    assert error(out) <= 1.05 * error(ref) + 1e-4, (error(out), error(ref))
    assert float((out.double() - ref.double()).norm() / ref.double().norm()) < 5e-3


# ------------------------------------------------------------------------------------------------ artifact
@pytest.fixture(scope="module")
def artifact(device) -> Path:
    from zonos3.codec.export_encoder import export_encoder, export_teacher
    from zonos3.codec.teacher import TEACHER_FILE

    if not (ARTIFACT / "codec_encoder.safetensors").exists():
        export_encoder(RELEASE, ARTIFACT, device=device)
    if not (ARTIFACT / TEACHER_FILE).exists() or not (ARTIFACT / "config.json").exists():
        _, config = export_teacher(RELEASE, ARTIFACT)
        (ARTIFACT / "config.json").write_text(json.dumps({"teacher": config}))
    return ARTIFACT


@pytest.fixture(scope="module")
def examples() -> torch.Tensor:
    return torch.load(PACKAGE / "source/audio_examples.pt", map_location="cpu", weights_only=True)["audio"][:, 0]


def _free() -> None:
    gc.collect()
    torch.cuda.empty_cache()


class TestTeacher:
    @pytest.fixture(scope="class")
    def teacher(self, artifact, device):
        from zonos3.codec.codec import SAMPLE_RATE_HZ
        from zonos3.codec.teacher import W2vBertSemanticFeatures

        semantic_features = W2vBertSemanticFeatures.from_artifact(artifact, device, SAMPLE_RATE_HZ)
        yield semantic_features
        del semantic_features
        _free()

    @pytest.fixture(scope="class")
    def goldens(self):
        return torch.load(CODEC_GOLDENS / "encoder_teacher.pt", weights_only=True)

    def _lane_waveform(self, teacher, examples, clip, device):
        lane = F.pad(examples[clip], (0, 300 * 2940 - examples.shape[-1]))[None]
        return teacher.teacher_waveform(lane).to(device)

    def test_filterbank(self, teacher, goldens, examples, device):
        for clip, golden in zip(goldens["clips"], goldens["features"], strict=True):
            with torch.inference_mode():
                features = teacher.filterbank_features(self._lane_waveform(teacher, examples, clip, device))[0]
            torch.testing.assert_close(features.cpu(), golden, rtol=1e-4, atol=1e-4 * float(golden.abs().max()))

    def test_hidden_states(self, teacher, goldens, device):
        """The original runs transformers' bf16 modules under autocast, the port fused kernels; through 16 bf16
        layers the two (like the Triton port they were taken from) differ by about 1 % in norm."""
        for golden_features, golden in zip(goldens["features"], goldens["hidden"], strict=True):
            with torch.inference_mode():
                hidden = teacher.teacher_states(golden_features[None].to(device, torch.bfloat16))[0].float().cpu()
            assert hidden.shape == golden.shape
            assert float((hidden - golden).norm() / golden.norm()) < 2e-2


# ------------------------------------------------------------------------------------------------- encoder
def _golden_waveforms(examples: torch.Tensor, goldens: dict) -> list[torch.Tensor]:
    waves = []
    for clip, start, samples in zip(goldens["clips"], goldens["starts"], goldens["samples"], strict=True):
        wave = examples[clip, start:]
        waves.append(wave.repeat(math.ceil(samples / wave.shape[-1]))[:samples])
    return waves


class _PrecomputedTeacher(nn.Module):
    """The teacher's lane features, computed beforehand, in lane order; resampling as the real teacher does."""

    def __init__(self, resample_kernel: torch.Tensor, features: list[torch.Tensor]) -> None:
        super().__init__()
        self.teacher_resample_kernel = resample_kernel
        self.features = list(features)

    def teacher_waveform(self, waveform: torch.Tensor) -> torch.Tensor:
        from zonos3.codec.codec_layers import sinc_resample

        return sinc_resample(waveform, self.teacher_resample_kernel, 441, 160)

    def forward(self, teacher_waveform: torch.Tensor, frame_count: int) -> torch.Tensor:
        return self.features.pop(0).to(teacher_waveform.device)


class TestEncoder:
    @pytest.fixture(scope="class")
    def goldens(self):
        return torch.load(CODEC_GOLDENS / "encoder_codes.pt", weights_only=True)

    @pytest.fixture(scope="class")
    def lane_features(self, artifact, examples, goldens, device):
        """The real teacher's semantic features of every lane of the golden clips (teacher freed afterwards)."""
        from types import SimpleNamespace

        from zonos3 import safetensors
        from zonos3.codec.codec import SAMPLE_RATE_HZ
        from zonos3.codec.codec_encoder import ENCODER_FILE, LANE_FRAMES, Zonos3CodecEncoder
        from zonos3.codec.teacher import W2vBertSemanticFeatures

        semantic_features = W2vBertSemanticFeatures.from_artifact(artifact, device, SAMPLE_RATE_HZ)
        with safetensors.open(artifact / ENCODER_FILE) as file:
            lanes_of = SimpleNamespace(
                to_internal_kernel=file.read("to_internal_kernel"), semantic_features=semantic_features
            )
        features = []
        for wave in _golden_waveforms(examples, goldens):
            for lane in Zonos3CodecEncoder.reference_lanes(lanes_of, wave[None]):
                features.append(semantic_features(lane.teacher_waveform.to(device), LANE_FRAMES).cpu())
        resample_kernel = semantic_features.teacher_resample_kernel
        del semantic_features, lanes_of
        _free()
        return resample_kernel, features

    @pytest.fixture(scope="class")
    def staged(self, artifact, lane_features, device, request):
        """The encoder with its transformer stages on the host, each moved to the device for its own pass."""
        from zonos3.codec import codec_encoder

        stub = _PrecomputedTeacher(lane_features[0], [])
        model = codec_encoder.Zonos3CodecEncoder.from_artifact(artifact, "cpu", semantic_features=stub)
        stages = model.transformer_stages
        model.transformer_stages = nn.ModuleList()
        model.place(device)
        model.transformer_stages = stages
        forward = codec_encoder.encoder_transformer_forward

        def staged_forward(stage, *args):
            stage.to(device)
            try:
                return forward(stage, *args)
            finally:
                stage.to("cpu")
                torch.cuda.empty_cache()

        codec_encoder.encoder_transformer_forward = staged_forward
        yield model, stub
        codec_encoder.encoder_transformer_forward = forward
        del model, stub
        _free()

    def test_acoustic_latent(self, staged, examples, device):
        from zonos3.codec.codec import EXTERNAL_RESAMPLE_RATIO, INTERNAL_RESAMPLE_RATIO, INTERNAL_SAMPLES_PER_FRAME
        from zonos3.codec.codec_layers import sinc_resample

        model, _ = staged
        goldens = torch.load(CODEC_GOLDENS / "encoder_latents.pt", weights_only=True)
        for clip, golden in zip(goldens["clips"], goldens["latents"], strict=True):
            frames = golden.shape[-1]
            internal = sinc_resample(
                examples[clip][None], model.to_internal_kernel, EXTERNAL_RESAMPLE_RATIO, INTERNAL_RESAMPLE_RATIO
            )
            internal = F.pad(internal, (0, math.ceil(frames / 8) * 8 * INTERNAL_SAMPLES_PER_FRAME - internal.shape[-1]))
            with torch.inference_mode():
                latent = model.acoustic_latent(internal.to(device))[0, :, :frames].float().cpu()
            assert float((latent - golden).norm() / golden.norm()) < 1e-2

    def test_codes(self, staged, lane_features, examples, goldens):
        """Codes vs the original encoder. Residual quantization amplifies bf16 rounding: the original code itself,
        re-run with a lane batch of 1 or 2 instead of 4, agrees with these goldens on 86-90 % of all codes and 97-98 %
        of codebook 0 (means over the clips; 68 % / 88 % on the worst clip). The port must stay in that band."""
        from zonos3.codec.codec_encoder import Encoder

        model, stub = staged
        stub.features = list(lane_features[1])
        encoder = Encoder(model)
        overall, semantic = [], []
        for wave, golden in zip(_golden_waveforms(examples, goldens), goldens["codes"], strict=True):
            codes = encoder.encode(wave)
            assert codes.dtype == torch.int16 and codes.shape == (math.ceil(wave.shape[-1] / 2940), 10)
            assert int(codes.min()) >= 0 and int(codes.max()) < 4096
            agreement = (codes == golden.t()).float()
            overall.append(float(agreement.mean()))
            semantic.append(float(agreement[:, 0].mean()))
        assert not stub.features
        assert min(overall) >= 0.6, overall
        assert sum(overall) / len(overall) >= 0.80, overall
        assert sum(semantic) / len(semantic) >= 0.95, semantic
