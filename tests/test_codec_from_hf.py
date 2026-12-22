"""zonos3.codec.from_hf: Transformers ZAC-1 names and layouts -> the native codec files, on tiny synthetic tensors."""

from __future__ import annotations

import pytest
import torch

from zonos3.codec.from_hf import (
    ROPE_PROBE,
    decoder_tensors,
    dequantizer_tensors,
    encoder_tensors,
    fbank_mel_filters,
    fbank_window,
    interleave_heads,
    rope_half_split,
    teacher_tensors,
)

HEAD_DIM, DIM, HIDDEN, CODE_DIM = 4, 8, 16, 2


def _t(*shape: int) -> torch.Tensor:
    return torch.randn(*shape)


def _half_split(weight: torch.Tensor) -> torch.Tensor:
    """Per head: the even rows, then the odd rows."""
    heads = weight.view(-1, HEAD_DIM, weight.shape[1])
    return torch.cat([heads[:, 0::2], heads[:, 1::2]], dim=1).reshape(weight.shape)


def _convnext(prefix: str) -> dict[str, torch.Tensor]:
    return {f"{prefix}dwconv.conv.weight": _t(DIM, 1, 7), f"{prefix}dwconv.conv.bias": _t(DIM),
            f"{prefix}norm.weight": _t(DIM), f"{prefix}norm.bias": _t(DIM),
            f"{prefix}pwconv1.weight": _t(HIDDEN, DIM), f"{prefix}pwconv1.bias": _t(HIDDEN),
            f"{prefix}pwconv2.weight": _t(DIM, HIDDEN), f"{prefix}pwconv2.bias": _t(DIM)}


def _stage(prefix: str) -> dict[str, torch.Tensor]:
    layer = f"{prefix}layers.0."
    return {f"{prefix}input_proj.weight": _t(DIM, DIM), f"{prefix}output_proj.weight": _t(DIM, DIM),
            f"{layer}input_layernorm.weight": _t(DIM), f"{layer}input_layernorm.bias": _t(DIM),
            f"{layer}post_attention_layernorm.weight": _t(DIM), f"{layer}post_attention_layernorm.bias": _t(DIM),
            f"{layer}self_attn.q_proj.weight": _t(DIM, DIM), f"{layer}self_attn.k_proj.weight": _t(DIM, DIM),
            f"{layer}self_attn.v_proj.weight": _t(DIM, DIM), f"{layer}self_attn.o_proj.weight": _t(DIM, DIM),
            f"{layer}self_attn_layer_scale.scale": _t(DIM), f"{layer}mlp_layer_scale.scale": _t(DIM),
            f"{layer}mlp.fc1.weight": _t(HIDDEN, DIM), f"{layer}mlp.fc2.weight": _t(DIM, HIDDEN)}


def _quantizers() -> dict[str, torch.Tensor]:
    out = {}
    for prefix, n, width in (("semantic_quantizer", 1, DIM), ("acoustic_quantizer", 2, 2 * DIM)):
        for i in range(n):
            q = f"{prefix}.quantizers.{i}."
            out |= {f"{q}codebook.weight": _t(32, CODE_DIM), f"{q}in_proj.weight": _t(CODE_DIM, width, 1),
                    f"{q}in_proj.bias": _t(CODE_DIM), f"{q}out_proj.weight": _t(width, CODE_DIM, 1),
                    f"{q}out_proj.bias": _t(width)}
    for i in range(2):
        out |= _convnext(f"semantic_head.layers.{i}.")
    return out | {"semantic_head.out_proj.weight": _t(2 * DIM, DIM, 1), "semantic_head.out_proj.bias": _t(2 * DIM)}


@pytest.fixture
def hf() -> dict[str, torch.Tensor]:
    torch.manual_seed(0)
    out = _quantizers() | _stage("decoder.stages.0.") | _stage("encoder.stages.0.")
    out |= _convnext("decoder.head.layers.0.") | _convnext("semantic_encoder.layers.0.")
    out |= {"decoder.head.norm.weight": _t(DIM), "decoder.head.norm.bias": _t(DIM),
            "decoder.head.mixer.weight": _t(1, 2, 5), "decoder.head.branches.1.linear.weight": _t(10, DIM),
            "decoder.head.branches.1.linear.bias": _t(10),
            "semantic_encoder.in_proj.weight": _t(DIM, 2 * DIM, 1), "semantic_encoder.in_proj.bias": _t(DIM),
            "encoder.conv_in.conv.weight": _t(4, 1, 7), "encoder.conv_in.conv.bias": _t(4),
            "encoder.blocks.1.snake1.alpha": _t(1, 4, 1), "encoder.blocks.1.conv1.conv.weight": _t(8, 4, 4),
            "encoder.blocks.1.res_unit3.snake1.alpha": _t(1, 4, 1),
            "encoder.blocks.1.res_unit3.snake2.alpha": _t(1, 4, 1),
            "encoder.blocks.1.res_unit3.conv1.conv.weight": _t(4, 4, 7),
            "encoder.blocks.1.res_unit3.conv2.conv.bias": _t(4)}
    layer = "semantic_model.encoder.layers.0."
    return out | {"semantic_model.masked_spec_embed": _t(DIM),
                  "semantic_model.feature_projection.layer_norm.weight": _t(DIM),
                  f"{layer}self_attn.linear_q.weight": _t(DIM, DIM), f"{layer}self_attn.linear_k.weight": _t(DIM, DIM),
                  f"{layer}self_attn.linear_v.weight": _t(DIM, DIM), f"{layer}self_attn.linear_q.bias": _t(DIM),
                  f"{layer}self_attn.linear_k.bias": _t(DIM), f"{layer}self_attn.linear_v.bias": _t(DIM),
                  f"{layer}self_attn.linear_out.weight": _t(DIM, DIM), f"{layer}ffn1_layer_norm.bias": _t(DIM)}


def test_interleave_heads_inverts_half_split():
    weight = _t(3 * HEAD_DIM, 5)
    assert torch.equal(interleave_heads(_half_split(weight), HEAD_DIM), weight)


@pytest.mark.parametrize("half_split", [False, True])
def test_decoder_names_layouts_and_dtypes(hf, half_split):
    src = dict(hf)
    if half_split:
        for p in "qk":
            name = f"decoder.stages.0.layers.0.self_attn.{p}_proj.weight"
            src[name] = _half_split(hf[name])
    out = decoder_tensors(src, HEAD_DIM, half_split)
    layer = "decoder.stages.0.layers.0.self_attn."
    assert torch.equal(out["transformer_stages.0.layers.0.qkv.weight"].float(), torch.cat(
        [hf[f"{layer}{p}_proj.weight"] for p in "qkv"]).bfloat16().float())
    assert torch.equal(out["transformer_stages.0.layers.0.norm2.bias"], hf[
        "decoder.stages.0.layers.0.post_attention_layernorm.bias"].bfloat16())
    assert torch.equal(out["transformer_stages.0.layers.0.attention_scale"], hf[
        "decoder.stages.0.layers.0.self_attn_layer_scale.scale"].bfloat16())
    assert torch.equal(out["head.blocks.0.dwconv.weight"], hf["decoder.head.layers.0.dwconv.conv.weight"].bfloat16())
    assert torch.equal(out["head.outs.1.weight"], hf["decoder.head.branches.1.linear.weight"])
    assert torch.equal(out["quantizer.semantic_head.2.weight"], hf["semantic_head.out_proj.weight"])
    assert torch.equal(out["quantizer.semantic_quantizer.codebook.weight"],
                       hf["semantic_quantizer.quantizers.0.codebook.weight"])
    assert torch.equal(out["quantizer.residual_quantizers.1.out_proj.bias"],
                       hf["acoustic_quantizer.quantizers.1.out_proj.bias"])
    bf16 = {n for n, t in out.items() if t.dtype == torch.bfloat16}
    assert bf16 == {n for n in out if n.startswith(("transformer_stages.", "head.blocks."))}
    assert {"head.norm.weight", "head.mixer.weight", "transformer_stages.0.layers.0.ffn_input.weight",
            "transformer_stages.0.layers.0.ffn_output.weight", "transformer_stages.0.layers.0.attention_out.weight",
            "transformer_stages.0.layers.0.ffn_scale", "transformer_stages.0.output_proj.weight"} <= out.keys()
    assert not any("encoder" in n or "_proj.weight" in n and "self_attn" in n for n in out)


def test_encoder_names_and_dtypes(hf):
    out = encoder_tensors(hf, HEAD_DIM, False)
    unit = "downsample_blocks.1.residual_units.2."
    expected = {
        "input_conv.weight": "encoder.conv_in.conv.weight",
        "downsample_blocks.1.activation.alpha": "encoder.blocks.1.snake1.alpha",
        "downsample_blocks.1.downsample_conv.weight": "encoder.blocks.1.conv1.conv.weight",
        f"{unit}input_activation.alpha": "encoder.blocks.1.res_unit3.snake1.alpha",
        f"{unit}output_activation.alpha": "encoder.blocks.1.res_unit3.snake2.alpha",
        f"{unit}dilated_conv.weight": "encoder.blocks.1.res_unit3.conv1.conv.weight",
        f"{unit}pointwise_conv.bias": "encoder.blocks.1.res_unit3.conv2.conv.bias",
        "semantic_encoder.0.weight": "semantic_encoder.in_proj.weight",
        "semantic_encoder.1.dwconv.weight": "semantic_encoder.layers.0.dwconv.conv.weight",
        "semantic_encoder.1.norm.weight": "semantic_encoder.layers.0.norm.weight",
        "transformer_stages.0.layers.0.norm1.weight": "encoder.stages.0.layers.0.input_layernorm.weight",
        "transformer_stages.0.layers.0.ffn_scale": "encoder.stages.0.layers.0.mlp_layer_scale.scale",
        "quantizer.semantic_head.0.pwconv1.weight": "semantic_head.layers.0.pwconv1.weight",
        "quantizer.semantic_head.0.norm.bias": "semantic_head.layers.0.norm.bias",
        "quantizer.residual_quantizers.0.in_proj.weight": "acoustic_quantizer.quantizers.0.in_proj.weight",
    }
    float32 = {".alpha", "norm", "_scale", "quantizer.residual"}
    for native, name in expected.items():
        dtype = torch.float32 if any(k in native for k in float32) else torch.bfloat16
        assert out[native].dtype == dtype, native
        assert torch.equal(out[native], hf[name].to(dtype)), native
    assert not any(n.startswith(("decoder", "head.", "semantic_model")) for n in out)


def test_teacher_stacks_qkv_and_drops_pretraining_tensors(hf):
    out = teacher_tensors(hf)
    attn = "encoder.layers.0.self_attn."
    for kind in ("weight", "bias"):
        stacked = torch.cat([hf[f"semantic_model.{attn}linear_{p}.{kind}"] for p in "qkv"]).bfloat16()
        assert torch.equal(out[f"{attn}query_key_value_{kind}"], stacked)
    assert out["encoder.layers.0.ffn1_layer_norm.bias"].dtype == torch.float32
    assert out[f"{attn}linear_out.weight"].dtype == torch.bfloat16
    assert "masked_spec_embed" not in out and not any(".linear_q." in n for n in out)
    assert out["fbank.window"].dtype == out["fbank.mel_filters"].dtype == torch.float64


def test_dequantizer_layout(hf):
    shape, state = dequantizer_tensors(hf)
    assert shape == {"n_residual": 2, "codebook_size": 32, "codebook_dim": CODE_DIM, "width": DIM, "hidden": HIDDEN,
                     "depth": 2, "latent_dim": 2 * DIM, "kernel": 7}
    assert torch.equal(state["sem_out.weight"], hf["semantic_quantizer.quantizers.0.out_proj.weight"][:, :, 0])
    assert torch.equal(state["res_out.1.weight"], hf["acoustic_quantizer.quantizers.1.out_proj.weight"][:, :, 0])
    assert torch.equal(state["res_codebooks.1.weight"], hf["acoustic_quantizer.quantizers.1.codebook.weight"])
    assert torch.equal(state["head.1.dwconv.weight"], hf["semantic_head.layers.1.dwconv.conv.weight"])
    assert torch.equal(state["head_out.weight"], hf["semantic_head.out_proj.weight"][:, :, 0])
    assert all(t.is_contiguous() and t.dtype == torch.float32 for t in state.values())


def test_unknown_tensor_is_rejected(hf):
    with pytest.raises(ValueError, match="unexpected tensor"):
        decoder_tensors(hf | {"decoder.head.extra.weight": _t(2)}, HEAD_DIM, False)


def test_rope_probe_rejects_other_checkpoints():
    with pytest.raises(ValueError, match="not the ZAC-1 codec"):
        rope_half_split({ROPE_PROBE: _t(768, 768)}, 64)


def test_fbank_constants_match_seamless_m4t():
    transformers = pytest.importorskip("transformers")
    extractor = transformers.SeamlessM4TFeatureExtractor()
    assert torch.equal(fbank_mel_filters(), torch.from_numpy(extractor.mel_filters))
    window = torch.from_numpy(extractor.window)
    assert (fbank_window() - window).abs().max() <= 2 * torch.finfo(torch.float64).eps
