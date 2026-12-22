# SPDX-License-Identifier: Apache-2.0
# Vendored in part from sglang-omni (zyphra_routes, 2026-11-03): sglang_omni/models/zonos3/components/codec.py
# (load_checkpoint_state, codec_registry_entry, Zonos3CodecDecoder.from_model_directory) and codec_layers.py
# (fold_weight_norm, rename_state_dict); changes: checkpoints are memory-mapped on the host and only the weight-norm
# pairs are folded on the device, the decoder state is written to codec_decoder.safetensors.
"""One-time export of the release codec decoder into the artifact (``codec_decoder.safetensors``)."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import torch

from zonos3 import safetensors
from zonos3.codec.codec import (
    CODEBOOK_COUNT,
    CODEC_REGISTRY,
    CUDA_COMPUTE_DTYPE,
    DECODER_FILE,
    DECODER_TRANSFORMER_CHECKPOINT_INDICES,
    GENERATOR_CHECKPOINT,
    ISTFT_HEAD_CHECKPOINT,
    QUANTIZER_PREFIX_RENAMES,
    SILENCE_FRAME_FILE,
    Zonos3CodecDecoder,
)
from zonos3.codec.codec_transformer import TRANSFORMER_INFIX_RENAMES


def _default_device() -> torch.device:
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def fold_weight_norm(
    state: dict[str, torch.Tensor], device: torch.device | str | None = None
) -> dict[str, torch.Tensor]:
    """Replace weight-norm (gain, direction) pairs with plain weight tensors.

    Each pair is folded on ``device`` (default: the tensors' own) and returned on the direction tensor's device.
    """
    folded: dict[str, torch.Tensor] = {}
    for name, tensor in state.items():
        if name.endswith(".parametrizations.weight.original1"):
            prefix = name.removesuffix(".parametrizations.weight.original1")
            gain = state[f"{prefix}.parametrizations.weight.original0"]
        elif name.endswith(".weight_v"):
            prefix = name.removesuffix(".weight_v")
            gain = state[f"{prefix}.weight_g"]
        elif name.endswith((".parametrizations.weight.original0", ".weight_g")):
            continue
        else:
            folded[name] = tensor
            continue
        fold_device = tensor.device if device is None else torch.device(device)
        # note (zhaochenyang20): the fused op the parametrized modules evaluate in training, so folded weights match the codec's numerics.
        folded[f"{prefix}.weight"] = torch._weight_norm(  # noqa: SLF001 - upstream spelling, no public fused op
            tensor.to(fold_device), gain.to(fold_device), 0
        ).to(tensor.device)
    return folded


def rename_state_dict(
    state: dict[str, torch.Tensor],
    prefix_renames: list[tuple[str, str]],
    infix_renames: list[tuple[str, str]],
) -> dict[str, torch.Tensor]:
    """Keep keys under the listed checkpoint prefixes and rename them to module keys."""
    renamed: dict[str, torch.Tensor] = {}
    for name, tensor in state.items():
        for checkpoint_prefix, module_prefix in prefix_renames:
            if name.startswith(checkpoint_prefix):
                module_name = module_prefix + name.removeprefix(checkpoint_prefix)
                for checkpoint_infix, module_infix in infix_renames:
                    module_name = module_name.replace(checkpoint_infix, module_infix)
                renamed[module_name] = tensor
                break
            else:
                pass
    return renamed


def load_checkpoint_state(
    checkpoint_path: Path | str,
    section: str,
    device: torch.device | str,
    prefixes: Iterable[str] | None = None,
) -> dict[str, torch.Tensor]:
    """Load one tensor section of a codec checkpoint (float32, on the host) with its weight norms folded on device.

    Folding on the inference device reproduces the GPU weight-norm numerics bit for bit. ``prefixes`` keeps only the
    keys under those checkpoint prefixes (the release generator holds far more than the decoder reads).
    """
    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True, mmap=True)
    keep = tuple(prefixes) if prefixes is not None else None
    state = {
        name: tensor.float()
        for name, tensor in checkpoint[section].items()
        if keep is None or name.startswith(keep)
    }
    return fold_weight_norm(state, device)


@dataclass(frozen=True, kw_only=True)
class CodecRegistryEntry:
    """The registry's single codec: its name, generator checksum, the decoder's output headroom in dB and the codec's silence frame (10,)."""

    codec: str
    checkpoint_sha256: str
    headroom_db: float
    silence_frame: torch.Tensor


def codec_registry_entry(model_directory: str | Path) -> CodecRegistryEntry:
    """Read the codec registry and the codec's silence frame file under model_directory."""
    registry = json.loads((Path(model_directory) / CODEC_REGISTRY).read_text())
    assert len(registry) == 1, sorted(registry)
    entry = next(iter(registry.values()))
    codec_name = str(entry["codec"])
    silence = json.loads(
        (
            Path(model_directory) / SILENCE_FRAME_FILE.format(codec=codec_name)
        ).read_text()
    )
    assert (
        silence["codec"] == codec_name and len(silence["frame"]) == CODEBOOK_COUNT
    ), silence
    assert Path(entry["decoder"]["campaign"]).name == Path(ISTFT_HEAD_CHECKPOINT).parent.name, entry["decoder"]
    assert entry["decoder"]["checkpoint"] == Path(ISTFT_HEAD_CHECKPOINT).name, entry["decoder"]
    return CodecRegistryEntry(
        codec=codec_name,
        checkpoint_sha256=str(entry["checkpoint_sha256"]),
        headroom_db=float(entry["decoder"]["headroom_db"]),
        silence_frame=torch.tensor(
            [int(code) for code in silence["frame"]], dtype=torch.int64
        ),
    )


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while chunk := file.read(64 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def decoder_state(
    release_directory: str | Path,
    device: torch.device | str | None = None,
    compute_dtype: torch.dtype = CUDA_COMPUTE_DTYPE,
) -> dict[str, torch.Tensor]:
    """The decoder's module state on the host: quantizer and to_external kernel from generator.pt, stages 0-8 and the
    multi-resolution iSTFT head from the full_mr head checkpoint (the conv-tail decoder of generator.pt is not used);
    transformer stages and iSTFT-head ConvNeXt blocks in compute_dtype (bfloat16, as the CUDA loader holds them), the
    rest float32."""
    release_directory = Path(release_directory)
    device = _default_device() if device is None else torch.device(device)
    generator_renames = QUANTIZER_PREFIX_RENAMES + [("to_external.kernel", "to_external_kernel")]
    generator_state = rename_state_dict(
        load_checkpoint_state(
            release_directory / GENERATOR_CHECKPOINT,
            "generator",
            device,
            prefixes=[prefix for prefix, _ in generator_renames],
        ),
        generator_renames,
        [],
    )
    head_state = rename_state_dict(
        load_checkpoint_state(
            release_directory / ISTFT_HEAD_CHECKPOINT, "trainable", device
        ),
        [
            (f"stages.{checkpoint_index}.", f"transformer_stages.{stage_index}.")
            for stage_index, checkpoint_index in enumerate(
                DECODER_TRANSFORMER_CHECKPOINT_INDICES
            )
        ]
        + [("head.", "head.")],
        TRANSFORMER_INFIX_RENAMES,
    )
    with torch.device("meta"):
        decoder = Zonos3CodecDecoder()
    decoder.load_state_dict(generator_state | head_state, strict=True, assign=True)
    decoder.transformer_stages.to(compute_dtype)
    decoder.head.blocks.to(compute_dtype)
    return {name: tensor.contiguous() for name, tensor in decoder.state_dict().items()}


def export_decoder(
    release_directory: str | Path,
    out_directory: str | Path,
    *,
    codec_name: str | None = None,
    device: torch.device | str | None = None,
    verify_checksum: bool = True,
) -> list[str]:
    """Write ``codec_decoder.safetensors`` into out_directory; returns the written file names.

    Checks that the registry's codec is ``codec_name`` (when given) and that generator.pt has the registry's checksum.
    """
    release_directory = Path(release_directory)
    entry = codec_registry_entry(release_directory)
    if codec_name is not None and entry.codec != codec_name:
        raise ValueError(f"release codec {entry.codec!r} is not the model's codec {codec_name!r}")
    if verify_checksum:
        digest = _sha256(release_directory / GENERATOR_CHECKPOINT)
        if digest != entry.checkpoint_sha256:
            raise ValueError(f"{GENERATOR_CHECKPOINT}: sha256 {digest} != registry {entry.checkpoint_sha256}")
    state = decoder_state(release_directory, device)
    out_directory = Path(out_directory)
    out_directory.mkdir(parents=True, exist_ok=True)
    safetensors.write(
        out_directory / DECODER_FILE,
        state,
        metadata={
            "codec": entry.codec,
            "headroom_db": repr(entry.headroom_db),
            "silence_frame": json.dumps(entry.silence_frame.tolist()),
            "generator_sha256": entry.checkpoint_sha256,
            "istft_head": ISTFT_HEAD_CHECKPOINT,
        },
    )
    return [DECODER_FILE]
