"""The native codec files from a Transformers ZAC-1 checkpoint (``Zyphra/ZAC-1-hf``, revision ``full_mr``).

The checkpoint (``config.json`` + float32 ``model.safetensors``, weight norms folded) holds the encoder, the decoder
with its multi-resolution iSTFT head, both quantizers, the semantic branch and the Wav2Vec2-BERT teacher. This module
inverts the fork's ``convert_zac_to_hf.py`` and reapplies the layout of ``export.py``/``export_encoder.py``: it writes
``codec_decoder.safetensors``, ``codec_encoder.safetensors`` and ``teacher.safetensors`` with the tensor names, dtypes
and metadata of the release export, and builds refcomp's frozen dequantizer. The resampler kernels and the teacher's
filterbank constants are recomputed; nothing here imports transformers.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Iterator, Mapping
from pathlib import Path

import torch
from torch import nn

from zonos3 import safetensors
from zonos3.audio import sinc_kernel
from zonos3.codec.codec import DECODER_FILE, GENERATOR_CHECKPOINT, ISTFT_HEAD_CHECKPOINT, Zonos3CodecDecoder
from zonos3.codec.codec_encoder import ENCODER_FILE, Zonos3CodecEncoder
from zonos3.codec.export_encoder import TEACHER_DIRECTORY
from zonos3.codec.teacher import (
    FBANK_MEL_FILTERS,
    FBANK_WINDOW,
    TEACHER_FFT_SAMPLES,
    TEACHER_FILE,
    TEACHER_MEL_BINS,
    TEACHER_SAMPLE_RATE_HZ,
    TEACHER_WINDOW_SAMPLES,
    Wav2Vec2BertTeacher,
)

ZAC_REPO = "Zyphra/ZAC-1-hf"
# main holds the 2-layer keep2_plain decoder; the engine decodes with the full-size full_mr one.
ZAC_REVISION = "full_mr"
WEIGHTS = "model.safetensors"

# ZAC-1 is the release codec (registries/codec_registry.json); the HF checkpoint drops its registry entry, so the
# name, decoder headroom, silence frame and provenance written into the native files are this codec's constants.
CODEC_NAME = "opus_dual_3n_600k_sched600k_r4096_step600000"
HEADROOM_DB = 3.0
SILENCE_FRAME = (1918, 746, 3544, 234, 1267, 2914, 3944, 2849, 326, 1337)
GENERATOR_SHA256 = "1cedeb12d7d964026c0a16afc32abd1de23dc484533111f24c950775f1941172"

# sha256 of this float32 tensor in the interleaved RoPE layout (the native qkv rows); identifies ZAC-1 and tells
# whether the checkpoint stores q/k rows interleaved (main) or half-split per head (full_mr).
ROPE_PROBE = "encoder.stages.0.layers.0.self_attn.q_proj.weight"
ROPE_PROBE_SHA256 = "7caaec5dc659aae2834dcf827083ce565a02c16dc56dc7e46321224f734e7f6e"

# Teacher filterbank of SeamlessM4TFeatureExtractor: kaldi mel scale from 20 Hz to Nyquist.
FBANK_MIN_HZ = 20.0
FBANK_POVEY_POWER = 0.85

_LAYER_RENAMES = (
    ("input_layernorm.", "norm1."),
    ("post_attention_layernorm.", "norm2."),
    ("self_attn.o_proj.", "attention_out."),
    ("self_attn_layer_scale.scale", "attention_scale"),
    ("mlp_layer_scale.scale", "ffn_scale"),
    ("mlp.fc1.", "ffn_input."),
    ("mlp.fc2.", "ffn_output."),
)
_RESIDUAL_UNIT = {"snake1.": "input_activation.", "conv1.conv.": "dilated_conv.", "snake2.": "output_activation.",
                  "conv2.conv.": "pointwise_conv."}
_CONVNEXT = ("dwconv.weight", "dwconv.bias", "norm.weight", "norm.bias", "pwconv1.weight", "pwconv1.bias",
             "pwconv2.weight", "pwconv2.bias")
_ENCODER_F32 = re.compile(r"(\.alpha|_scale|\.norm\d?\.(weight|bias))$")


class Checkpoint(Mapping):
    """HF name -> CPU tensor of a safetensors file, read on access."""

    def __init__(self, path: str | Path):
        self.file = safetensors.open(path)

    def __getitem__(self, name: str) -> torch.Tensor:
        return self.file.read(name)

    def __iter__(self) -> Iterator[str]:
        return iter(self.file.keys())

    def __len__(self) -> int:
        return len(self.file.keys())

    def __contains__(self, name: object) -> bool:
        return name in self.file

    def __enter__(self) -> Checkpoint:
        return self

    def __exit__(self, *exc) -> None:
        self.file.close()


def interleave_heads(weight: torch.Tensor, head_dim: int) -> torch.Tensor:
    """q/k projection rows from the half-split RoPE layout (per head: all even pair members, then all odd ones) to
    the interleaved one the native stages use."""
    rows, cols = weight.shape
    return weight.view(rows // head_dim, 2, head_dim // 2, cols).transpose(1, 2).reshape(rows, cols)


def _convnext(rest: str) -> str:
    return rest.replace("dwconv.conv.", "dwconv.", 1)


def _count(ckpt: Mapping[str, torch.Tensor], prefix: str) -> int:
    return len({name[len(prefix):].split(".", 1)[0] for name in ckpt if name.startswith(prefix)})


def _stages(ckpt: Mapping[str, torch.Tensor], prefix: str, head_dim: int, half_split: bool) -> dict[str, torch.Tensor]:
    """``{prefix}stages.*`` -> ``transformer_stages.*``, the q/k/v projections stacked into ``qkv.weight``."""
    out: dict[str, torch.Tensor] = {}
    for name in ckpt:
        if not name.startswith(prefix + "stages."):
            continue
        rest = name[len(prefix) + len("stages."):]
        if re.fullmatch(r"\d+\.(input|output)_proj\.weight", rest):
            out[f"transformer_stages.{rest}"] = ckpt[name]
            continue
        stage, layer, leaf = re.fullmatch(r"(\d+)\.layers\.(\d+)\.(.+)", rest).groups()
        native = f"transformer_stages.{stage}.layers.{layer}."
        if projection := re.fullmatch(r"self_attn\.([qkv])_proj\.weight", leaf):
            if projection[1] == "q":
                base = name[: -len("q_proj.weight")]
                q, k, v = (ckpt[f"{base}{p}_proj.weight"] for p in "qkv")
                if half_split:
                    q, k = interleave_heads(q, head_dim), interleave_heads(k, head_dim)
                out[native + "qkv.weight"] = torch.cat([q, k, v])
            continue
        for old, new in _LAYER_RENAMES:
            if leaf.startswith(old):
                out[native + new + leaf[len(old):]] = ckpt[name]
                break
        else:
            raise ValueError(f"unexpected tensor {name!r}")
    return out


def _quantizer(ckpt: Mapping[str, torch.Tensor]) -> dict[str, torch.Tensor]:
    """Both quantizers and the semantic head under the native ``quantizer.`` prefix (float32)."""
    depth = _count(ckpt, "semantic_head.layers.")
    out: dict[str, torch.Tensor] = {}
    for name in ckpt:
        if name.startswith("semantic_quantizer.quantizers.0."):
            native = "quantizer.semantic_quantizer." + name.removeprefix("semantic_quantizer.quantizers.0.")
        elif name.startswith("acoustic_quantizer.quantizers."):
            native = "quantizer.residual_quantizers." + name.removeprefix("acoustic_quantizer.quantizers.")
        elif name.startswith("semantic_head.layers."):
            index, rest = name.removeprefix("semantic_head.layers.").split(".", 1)
            native = f"quantizer.semantic_head.{index}.{_convnext(rest)}"
        elif name.startswith("semantic_head.out_proj."):
            native = f"quantizer.semantic_head.{depth}." + name.removeprefix("semantic_head.out_proj.")
        else:
            continue
        out[native] = ckpt[name].float()
    return out


def decoder_tensors(ckpt: Mapping[str, torch.Tensor], head_dim: int, half_split: bool) -> dict[str, torch.Tensor]:
    """``codec_decoder.safetensors`` tensors but ``to_external_kernel``: transformer stages and iSTFT-head ConvNeXt
    blocks bfloat16, quantizers and synthesis float32 (``export.decoder_state``)."""
    out = _quantizer(ckpt)
    out.update({n: t.to(torch.bfloat16) for n, t in _stages(ckpt, "decoder.", head_dim, half_split).items()})
    for name in ckpt:
        if not name.startswith("decoder.") or name.startswith("decoder.stages."):
            continue
        rest = name.removeprefix("decoder.")
        if rest.startswith("head.layers."):
            index, leaf = rest.removeprefix("head.layers.").split(".", 1)
            out[f"head.blocks.{index}.{_convnext(leaf)}"] = ckpt[name].to(torch.bfloat16)
        elif match := re.fullmatch(r"head\.branches\.(\d+)\.linear\.(weight|bias)", rest):
            out[f"head.outs.{match[1]}.{match[2]}"] = ckpt[name].float()
        elif rest.startswith(("head.norm.", "head.mixer.")):
            out[rest] = ckpt[name].float()
        else:
            raise ValueError(f"unexpected tensor {name!r}")
    return out


def _encoder_name(name: str) -> str:
    if name.startswith("encoder.conv_in.conv."):
        return "input_conv." + name.removeprefix("encoder.conv_in.conv.")
    if match := re.fullmatch(r"encoder\.blocks\.(\d+)\.res_unit(\d+)\.(.+)", name):
        for old, new in _RESIDUAL_UNIT.items():
            if match[3].startswith(old):
                return (f"downsample_blocks.{match[1]}.residual_units.{int(match[2]) - 1}."
                        + new + match[3][len(old):])
    elif match := re.fullmatch(r"encoder\.blocks\.(\d+)\.(snake1\.|conv1\.conv\.)(.+)", name):
        module = "activation." if match[2] == "snake1." else "downsample_conv."
        return f"downsample_blocks.{match[1]}.{module}{match[3]}"
    elif name.startswith("semantic_encoder.in_proj."):
        return "semantic_encoder.0." + name.removeprefix("semantic_encoder.in_proj.")
    elif match := re.fullmatch(r"semantic_encoder\.layers\.(\d+)\.(.+)", name):
        return f"semantic_encoder.{int(match[1]) + 1}.{_convnext(match[2])}"
    raise ValueError(f"unexpected tensor {name!r}")


def _encoder_f32(name: str) -> bool:
    return name.startswith(("quantizer.semantic_quantizer.", "quantizer.residual_quantizers.")) or bool(
        _ENCODER_F32.search(name))


def encoder_tensors(ckpt: Mapping[str, torch.Tensor], head_dim: int, half_split: bool) -> dict[str, torch.Tensor]:
    """``codec_encoder.safetensors`` tensors but ``to_internal_kernel``: convolution and linear weights bfloat16,
    norms, scales, snake alphas and the quantizers float32 (``export_encoder.encoder_state``)."""
    out = _quantizer(ckpt)
    out.update(_stages(ckpt, "encoder.", head_dim, half_split))
    for name in ckpt:
        if name.startswith(("encoder.", "semantic_encoder.")) and not name.startswith("encoder.stages."):
            out[_encoder_name(name)] = ckpt[name]
    return {name: tensor.float() if _encoder_f32(name) else tensor.to(torch.bfloat16) for name, tensor in out.items()}


def fbank_window() -> torch.Tensor:
    """The symmetric povey window (float64), ``np.hanning(400) ** 0.85``."""
    n = torch.arange(1 - TEACHER_WINDOW_SAMPLES, TEACHER_WINDOW_SAMPLES, 2, dtype=torch.float64)
    return (0.5 + 0.5 * torch.cos(math.pi * n / (TEACHER_WINDOW_SAMPLES - 1))).pow(FBANK_POVEY_POWER)


def fbank_mel_filters() -> torch.Tensor:
    """Kaldi mel filters (float64, [257, 80]), triangular in mel space (``audio_utils.mel_filter_bank``)."""
    low = 1127.0 * math.log(1.0 + FBANK_MIN_HZ / 700.0)
    high = 1127.0 * math.log(1.0 + (TEACHER_SAMPLE_RATE_HZ // 2) / 700.0)
    centers = torch.arange(TEACHER_MEL_BINS + 2, dtype=torch.float64) * ((high - low) / (TEACHER_MEL_BINS + 1)) + low
    centers[-1] = high
    bin_hz = TEACHER_SAMPLE_RATE_HZ / TEACHER_FFT_SAMPLES
    bins = torch.arange(TEACHER_FFT_SAMPLES // 2 + 1, dtype=torch.float64) * bin_hz
    slopes = centers[None] - 1127.0 * torch.log(1.0 + bins / 700.0)[:, None]
    widths = centers.diff()
    return torch.minimum(-slopes[:, :-2] / widths[:-1], slopes[:, 2:] / widths[1:]).clamp_min(0.0)


def teacher_tensors(ckpt: Mapping[str, torch.Tensor]) -> dict[str, torch.Tensor]:
    """``teacher.safetensors`` tensors: q/k/v stacked as ``self_attn.query_key_value_{weight,bias}``, layer norms
    float32, the rest bfloat16 (the teacher's stored dtype), plus the float64 filterbank constants."""
    out: dict[str, torch.Tensor] = {}
    for name in ckpt:
        if not name.startswith("semantic_model.") or name == "semantic_model.masked_spec_embed":  # SpecAugment only
            continue
        rest = name.removeprefix("semantic_model.")
        if match := re.fullmatch(r"(.+\.self_attn)\.linear_([qkv])\.(weight|bias)", rest):
            if match[2] == "q":
                out[f"{match[1]}.query_key_value_{match[3]}"] = torch.cat(
                    [ckpt[f"semantic_model.{match[1]}.linear_{p}.{match[3]}"] for p in "qkv"])
            continue
        out[rest] = ckpt[name]
    out = {n: t.float() if "layer_norm" in n else t.to(torch.bfloat16) for n, t in out.items()}
    out[FBANK_WINDOW] = fbank_window()
    out[FBANK_MEL_FILTERS] = fbank_mel_filters()
    return out


def dequantizer_tensors(ckpt: Mapping[str, torch.Tensor]) -> tuple[dict, dict[str, torch.Tensor]]:
    """(shape, state) of refcomp's frozen dequantizer (``RefcompDequantizer``) from the quantizers and the semantic
    head, float32 with the 1x1 convolutions as linear weights."""
    sem = "semantic_quantizer.quantizers.0."
    depth = _count(ckpt, "semantic_head.layers.")
    n_residual = _count(ckpt, "acoustic_quantizer.quantizers.")
    state = {
        "sem_codebook.weight": ckpt[sem + "codebook.weight"],
        "sem_out.weight": ckpt[sem + "out_proj.weight"].squeeze(-1),
        "sem_out.bias": ckpt[sem + "out_proj.bias"],
    }
    for i in range(depth):
        for leaf in _CONVNEXT:
            state[f"head.{i}.{leaf}"] = ckpt[f"semantic_head.layers.{i}.{leaf.replace('dwconv.', 'dwconv.conv.')}"]
    state["head_out.weight"] = ckpt["semantic_head.out_proj.weight"].squeeze(-1)
    state["head_out.bias"] = ckpt["semantic_head.out_proj.bias"]
    for i in range(n_residual):
        res = f"acoustic_quantizer.quantizers.{i}."
        state[f"res_codebooks.{i}.weight"] = ckpt[res + "codebook.weight"]
        state[f"res_out.{i}.weight"] = ckpt[res + "out_proj.weight"].squeeze(-1)
        state[f"res_out.{i}.bias"] = ckpt[res + "out_proj.bias"]
    state = {name: tensor.float().contiguous() for name, tensor in state.items()}
    codebook_size, codebook_dim = state["sem_codebook.weight"].shape
    shape = {"n_residual": n_residual, "codebook_size": codebook_size, "codebook_dim": codebook_dim,
             "width": state["sem_out.weight"].shape[0], "hidden": state["head.0.pwconv1.weight"].shape[0],
             "depth": depth, "latent_dim": state["head_out.weight"].shape[0],
             "kernel": state["head.0.dwconv.weight"].shape[-1]}
    return shape, state


def dequantizer_state(zac_dir: str | Path) -> tuple[dict, dict[str, torch.Tensor]]:
    """The ``{"shape", "state"}`` dequantizer blob ``convert.py`` loads, built from the checkpoint's quantizers."""
    with Checkpoint(Path(zac_dir) / WEIGHTS) as ckpt:
        return dequantizer_tensors(ckpt)


def _sha256(tensor: torch.Tensor) -> str:
    return hashlib.sha256(safetensors._bytes(tensor.contiguous())).hexdigest()  # noqa: SLF001 - raw bytes, no numpy


def rope_half_split(ckpt: Mapping[str, torch.Tensor], head_dim: int) -> bool:
    """Whether the checkpoint stores q/k rows half-split per head; raises unless it is ZAC-1 in either layout."""
    probe = ckpt[ROPE_PROBE].float()
    if _sha256(probe) == ROPE_PROBE_SHA256:
        return False
    if _sha256(interleave_heads(probe, head_dim)) == ROPE_PROBE_SHA256:
        return True
    raise ValueError(f"{ROPE_PROBE} is ZAC-1's in neither the interleaved nor the half-split RoPE layout: "
                     "not the ZAC-1 codec")


def _ordered(file: str, tensors: dict[str, torch.Tensor], expected: Mapping[str, torch.Size],
             hint: str = "") -> dict[str, torch.Tensor]:
    """tensors in the native module's state order, after checking names and shapes against it."""
    missing, unexpected = sorted(expected.keys() - tensors.keys()), sorted(tensors.keys() - expected.keys())
    wrong = sorted(n for n in expected.keys() & tensors.keys() if tuple(tensors[n].shape) != tuple(expected[n]))
    if missing or unexpected or wrong:
        raise ValueError(f"{file}: {len(missing)} missing {missing[:3]}, {len(unexpected)} unexpected "
                         f"{unexpected[:3]}, {len(wrong)} misshapen {wrong[:3]}{hint}")
    return {name: tensors[name].contiguous() for name in expected}


def _teacher_config(config: dict) -> dict:
    return {**config["semantic_model_config"], "architectures": ["Wav2Vec2BertModel"], "dtype": "bfloat16"}


def codec_config(zac_dir: str | Path) -> dict:
    """The ``config.json`` pieces ``convert.py`` writes for the codec: ``teacher``, ``codec`` and ``dequantizer``.
    Reads config.json, the RoPE probe (ZAC-1 check) and the quantizer tensors; writes nothing."""
    zac_dir = Path(zac_dir)
    config = json.loads((zac_dir / "config.json").read_text())
    with Checkpoint(zac_dir / WEIGHTS) as ckpt:
        rope_half_split(ckpt, config["head_dim"])
        shape, _ = dequantizer_tensors(ckpt)
    return {"teacher": _teacher_config(config), "codec": {"name": CODEC_NAME, "headroom_db": HEADROOM_DB},
            "dequantizer": shape}


def codec_files(zac_dir: str | Path, out_dir: str | Path) -> dict:
    """Write ``codec_decoder``, ``codec_encoder`` and ``teacher.safetensors`` into out_dir from a ZAC-1 checkpoint
    directory; returns ``codec_config(zac_dir)``."""
    zac_dir, out_dir = Path(zac_dir), Path(out_dir)
    config = json.loads((zac_dir / "config.json").read_text())
    with Checkpoint(zac_dir / WEIGHTS) as ckpt:
        _write_codec_files(ckpt, config, out_dir)
    return codec_config(zac_dir)


def _write_codec_files(ckpt: Checkpoint, config: dict, out_dir: Path) -> None:
    head_dim = config["head_dim"]
    half_split = rope_half_split(ckpt, head_dim)
    rates = config["sampling_rate"], config["internal_sampling_rate"]
    resampler = {"lowpass_filter_width": config["resample_lowpass_filter_width"], "rolloff": config["resample_rolloff"]}
    to_internal = sinc_kernel(*rates, **resampler)[0]
    to_external = sinc_kernel(*reversed(rates), **resampler)[0]
    out_dir.mkdir(parents=True, exist_ok=True)

    with torch.device("meta"):
        expected = {n: t.shape for n, t in Zonos3CodecDecoder().state_dict().items()}
    tensors = decoder_tensors(ckpt, head_dim, half_split) | {"to_external_kernel": to_external}
    hint = f" ({ZAC_REPO} main holds the keep2_plain decoder; the engine needs revision {ZAC_REVISION!r})"
    safetensors.write(out_dir / DECODER_FILE, _ordered(DECODER_FILE, tensors, expected, hint), metadata={
        "codec": CODEC_NAME, "headroom_db": repr(HEADROOM_DB), "silence_frame": json.dumps(list(SILENCE_FRAME)),
        "generator_sha256": GENERATOR_SHA256, "istft_head": ISTFT_HEAD_CHECKPOINT})
    del tensors

    with torch.device("meta"):
        expected = {n: t.shape for n, t in Zonos3CodecEncoder(nn.Module(), to_internal).state_dict().items()}
    expected["to_internal_kernel"] = to_internal.shape
    tensors = encoder_tensors(ckpt, head_dim, half_split) | {"to_internal_kernel": to_internal}
    safetensors.write(out_dir / ENCODER_FILE, _ordered(ENCODER_FILE, tensors, expected),
                      metadata={"source": GENERATOR_CHECKPOINT})
    del tensors

    with torch.device("meta"):
        expected = {n: t.shape for n, t in Wav2Vec2BertTeacher(_teacher_config(config)).state_dict().items()}
    tensors = teacher_tensors(ckpt)
    expected |= {name: tensors[name].shape for name in (FBANK_WINDOW, FBANK_MEL_FILTERS)}
    safetensors.write(out_dir / TEACHER_FILE, _ordered(TEACHER_FILE, tensors, expected),
                      metadata={"source": f"{TEACHER_DIRECTORY}/model.safetensors"})
