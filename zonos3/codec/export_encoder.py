# SPDX-License-Identifier: Apache-2.0
# Vendored in part from sglang-omni (Zyphra zonos3 port): sglang_omni/models/zonos3/components/codec_encoder.py
# (Zonos3CodecEncoder.from_model_directory) and semantic_features.py (W2vBertSemanticFeatures.__init__); changes:
# the encoder state and the teacher weights are written once into the artifact (codec_encoder.safetensors,
# teacher.safetensors) instead of being rebuilt at every load.
"""One-time export of the release codec encoder and its w2v-BERT teacher into the artifact.

Export-time only: transformers and numpy are imported here (the SeamlessM4TFeatureExtractor constants), never at
runtime.
"""

from __future__ import annotations

import json
from pathlib import Path

import torch
from torch import nn

from zonos3 import safetensors
from zonos3.codec.codec import GENERATOR_CHECKPOINT, QUANTIZER_PREFIX_RENAMES
from zonos3.codec.codec_encoder import (
    ENCODER_FILE,
    ENCODER_TRANSFORMER_CHECKPOINT_INDICES,
    RESIDUAL_UNIT_INFIX_RENAMES,
    Zonos3CodecEncoder,
)
from zonos3.codec.codec_transformer import TRANSFORMER_INFIX_RENAMES
from zonos3.codec.export import load_checkpoint_state, rename_state_dict
from zonos3.codec.teacher import (
    FBANK_MEL_FILTERS,
    FBANK_WINDOW,
    TEACHER_FFT_SAMPLES,
    TEACHER_FILE,
    TEACHER_MEL_BINS,
    TEACHER_WINDOW_SAMPLES,
    Wav2Vec2BertTeacher,
)

TEACHER_DIRECTORY = "autoencoder/teacher"
ENCODER_PREFIX_RENAMES: list[tuple[str, str]] = (
    [
        ("to_internal.kernel", "to_internal_kernel"),
        ("encoder.0.conv.", "input_conv."),
        ("encoder.1.module.", "downsample_blocks.0."),
        ("encoder.2.module.", "downsample_blocks.1."),
        ("semantic_encoder.", "semantic_encoder."),
    ]
    + [
        (f"encoder.{checkpoint_index}.", f"transformer_stages.{stage_index}.")
        for stage_index, checkpoint_index in enumerate(ENCODER_TRANSFORMER_CHECKPOINT_INDICES)
    ]
    + QUANTIZER_PREFIX_RENAMES
)


def encoder_state(
    release_directory: str | Path, device: torch.device | str | None = None
) -> dict[str, torch.Tensor]:
    """The encoder's module state on the host, without the teacher: the acoustic encoder, the semantic encoder and
    head and the quantizers of generator.pt (weight norms folded on ``device``, default CUDA when available), with
    convolution and linear weights bfloat16 and norms, scales and quantizers float32, plus ``to_internal_kernel``."""
    if device is None:
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    state = rename_state_dict(
        load_checkpoint_state(
            Path(release_directory) / GENERATOR_CHECKPOINT,
            "generator",
            device,
            prefixes=[prefix for prefix, _ in ENCODER_PREFIX_RENAMES],
        ),
        ENCODER_PREFIX_RENAMES,
        RESIDUAL_UNIT_INFIX_RENAMES + TRANSFORMER_INFIX_RENAMES,
    )
    to_internal_kernel = state.pop("to_internal_kernel")
    with torch.device("meta"):
        encoder = Zonos3CodecEncoder(nn.Module(), to_internal_kernel)
    encoder.load_state_dict(state, strict=True, assign=True)
    # note (zhaochenyang20): autocast would cast these convolution and linear weights to bfloat16 on every call;
    # holding them in bfloat16 gives the same products without the casts, while norms, scales and the quantizers
    # keep float32.
    for module in (
        encoder.input_conv,
        encoder.downsample_blocks,
        encoder.transformer_stages,
        encoder.semantic_encoder,
        encoder.quantizer.semantic_head,
    ):
        for submodule in module.modules():
            if isinstance(submodule, nn.Linear | nn.Conv1d):
                submodule.to(torch.bfloat16)
            else:
                pass
    exported = {name: tensor.contiguous() for name, tensor in encoder.state_dict().items()}
    exported["to_internal_kernel"] = to_internal_kernel.float().contiguous()
    return exported


def export_encoder(
    release_directory: str | Path, out_directory: str | Path, *, device: torch.device | str | None = None
) -> list[str]:
    """Write ``codec_encoder.safetensors`` into out_directory; returns the written file names."""
    out_directory = Path(out_directory)
    out_directory.mkdir(parents=True, exist_ok=True)
    safetensors.write(
        out_directory / ENCODER_FILE,
        encoder_state(release_directory, device),
        metadata={"source": GENERATOR_CHECKPOINT},
    )
    return [ENCODER_FILE]


def teacher_state(release_directory: str | Path) -> tuple[dict[str, torch.Tensor], dict]:
    """(teacher tensors, teacher config) of the release's w2v-BERT teacher: query/key/value projections stacked as
    ``self_attn.query_key_value_{weight,bias}``, layer norms float32, everything else in its stored bfloat16, plus
    the SeamlessM4TFeatureExtractor window and mel filters (float64)."""
    import numpy as np
    from transformers import SeamlessM4TFeatureExtractor

    teacher_directory = Path(release_directory) / TEACHER_DIRECTORY
    config = json.loads((teacher_directory / "config.json").read_text())
    with safetensors.open(teacher_directory / "model.safetensors") as file:
        source = {name: file.read(name) for name in file.keys()}
    with torch.device("meta"):
        teacher = Wav2Vec2BertTeacher(config)
    layer_norms = {f"{name}.{suffix}" for name, module in teacher.named_modules()
                   if isinstance(module, nn.LayerNorm) for suffix in ("weight", "bias")}
    state: dict[str, torch.Tensor] = {}
    for name in teacher.state_dict():
        if name.endswith(".self_attn.query_key_value_weight") or name.endswith(".self_attn.query_key_value_bias"):
            prefix, kind = name.rsplit(".query_key_value_", 1)
            tensor = torch.cat([source[f"{prefix}.linear_{p}.{kind}"] for p in ("q", "k", "v")])
        else:
            tensor = source[name]
        state[name] = (tensor.float() if name in layer_norms else tensor).contiguous()
    extractor = SeamlessM4TFeatureExtractor()
    window = torch.from_numpy(np.asarray(extractor.window, dtype=np.float64))
    mel_filters = torch.from_numpy(np.asarray(extractor.mel_filters, dtype=np.float64))
    assert window.shape == (TEACHER_WINDOW_SAMPLES,), window.shape
    assert mel_filters.shape == (TEACHER_FFT_SAMPLES // 2 + 1, TEACHER_MEL_BINS), mel_filters.shape
    state[FBANK_WINDOW] = window.contiguous()
    state[FBANK_MEL_FILTERS] = mel_filters.contiguous()
    return state, config


def export_teacher(release_directory: str | Path, out_directory: str | Path) -> tuple[list[str], dict]:
    """Write ``teacher.safetensors`` into out_directory; returns (written file names, teacher config), the config
    to embed in the artifact's config.json under ``teacher``."""
    state, config = teacher_state(release_directory)
    out_directory = Path(out_directory)
    out_directory.mkdir(parents=True, exist_ok=True)
    safetensors.write(out_directory / TEACHER_FILE, state, metadata={"source": f"{TEACHER_DIRECTORY}/model.safetensors"})
    return [TEACHER_FILE], config
