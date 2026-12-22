"""Wave encoder, refcomp_x_asr, and latent-context path tests (CPU + optional real-weights parity)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import torch

from zonos3 import convert, prompt
from zonos3 import safetensors as st
from zonos3.config import ModelConfig
from zonos3.engine import Voice, _key
from zonos3.hf_lm import hf_config, training_model
from zonos3.refcomp import RefcompDequantizer, refcomp_rows
from zonos3.wave_encoder import WAVE_ENCODER, WaveEncoder, export_wave_encoder, load_wave_encoder


def _tiny_wave_layout():
    return {
        "sample_rate": 44100,
        "internal_sample_rate": 44160,
        "frame_samples": 2940,
        "internal_frame_samples": 2944,
        "patch_samples": 92,
        "lookahead": 2,
        "resample": {"lowpass_filter_width": 16, "rolloff": 0.99},
        "stages": [
            {"prefix": "encoder.0.stage", "heads": 2, "context": 8, "rate": 480, "merge_after": 4},
            {"prefix": "encoder.4", "heads": 2, "context": 8, "rate": 120, "merge_after": 8},
        ],
    }


def _tiny_wave_weights():
    g = torch.Generator().manual_seed(7)
    r = lambda *s: torch.randn(*s, generator=g) * 0.02  # noqa: E731
    return {
        "encoder.0.stage.input_proj.weight": r(16, 92),
        "encoder.0.stage.layers.0.norm1.weight": torch.ones(16),
        "encoder.0.stage.layers.0.norm1.bias": torch.zeros(16),
        "encoder.0.stage.layers.0.norm2.weight": torch.ones(16),
        "encoder.0.stage.layers.0.norm2.bias": torch.zeros(16),
        "encoder.0.stage.layers.0.qkv.weight": r(48, 16),
        "encoder.0.stage.layers.0.attention_out.weight": r(16, 16),
        "encoder.0.stage.layers.0.ffn.0.weight": r(32, 16),
        "encoder.0.stage.layers.0.ffn.3.weight": r(16, 32),
        "encoder.0.stage.layers.0.attention_scale": torch.full((16,), 0.1),
        "encoder.0.stage.layers.0.ffn_scale": torch.full((16,), 0.1),
        "encoder.0.stage.output_proj.weight": r(8, 16),
        "encoder.4.input_proj.weight": r(16, 32),
        "encoder.4.layers.0.norm1.weight": torch.ones(16),
        "encoder.4.layers.0.norm1.bias": torch.zeros(16),
        "encoder.4.layers.0.norm2.weight": torch.ones(16),
        "encoder.4.layers.0.norm2.bias": torch.zeros(16),
        "encoder.4.layers.0.qkv.weight": r(48, 16),
        "encoder.4.layers.0.attention_out.weight": r(16, 16),
        "encoder.4.layers.0.ffn.0.weight": r(32, 16),
        "encoder.4.layers.0.ffn.3.weight": r(16, 32),
        "encoder.4.layers.0.attention_scale": torch.full((16,), 0.1),
        "encoder.4.layers.0.ffn_scale": torch.full((16,), 0.1),
        "encoder.4.output_proj.weight": r(4, 16),
    }


def test_wave_encoder_round_trip_and_shapes(tmp_path):
    layout = _tiny_wave_layout()
    weights = _tiny_wave_weights()
    path = tmp_path / WAVE_ENCODER
    st.write(path, weights, {"layout": json.dumps(layout), "parameters": "1", "step": "42"})
    enc = load_wave_encoder(path, "cpu")
    assert enc.latent_dim == 32  # output_width=4 * merge_after=8
    wav = torch.randn(2940 * 3 + 500)
    lat = enc.encode(wav)
    assert lat.dtype == torch.float32 and lat.shape == (4, 32)
    assert torch.isfinite(lat).all()
    empty = enc.encode(torch.zeros(0))
    assert empty.shape == (0, 32)


def test_refcomp_rows_latents_bypass_dequantizer():
    cfg = ModelConfig(
        n_layers=4, dim=32, head_dim=8, n_heads=4, n_kv_heads=2,
        refcomp_x=8, refcomp_x_tts=2, refcomp_x_asr=4,
        refcomp_latent_dim=16, refcomp_enc_dim=16, refcomp_enc_layers=1, refcomp_enc_head_dim=8,
    )
    assert cfg.x_user == 4
    g = torch.Generator().manual_seed(11)
    r = lambda *s: torch.randn(*s, generator=g) * 0.1  # noqa: E731
    deq = RefcompDequantizer(n_residual=9, codebook_size=32, codebook_dim=4, width=16, hidden=32, depth=1,
                             latent_dim=16, kernel=3)
    weights = {
        "proj.weight": r(32, 8 * 16),
        "proj.bias": r(32),
        "enc.in_norm.weight": torch.ones(16),
        "enc.w_in.weight": r(16, 16),
        "enc.out_norm.weight": torch.ones(16),
        "enc.proj1.weight": r(32, 8 * 16),
        "enc.proj2.weight": r(32, 32),
        "enc.layers.0.attention_norm.weight": torch.ones(16),
        "enc.layers.0.wqkv.weight": r(48, 16),
        "enc.layers.0.wo.weight": r(16, 16),
        "enc.layers.0.temp": torch.ones(1, 2, 1),
        "enc.layers.0.ffn_norm.weight": torch.ones(16),
        "enc.layers.0.w13.weight": r(2 * cfg.refcomp_enc_hidden, 16),
        "enc.layers.0.w2.weight": r(16, cfg.refcomp_enc_hidden),
        **{f"deq.{k}": v for k, v in deq.state_dict().items()},
    }
    codes = torch.randint(0, 32, (6, 10), generator=g)
    cu = torch.tensor([0, 6], dtype=torch.long)
    z = deq.latents(codes, cu)
    rows_from_codes = refcomp_rows(weights, [(codes, 4)], cfg, torch.device("cpu"), dtype=torch.float32)
    # Remove deq.* to prove float latents never touch the dequantizer
    no_deq = {k: v for k, v in weights.items() if not k.startswith("deq.")}
    rows_from_latents = refcomp_rows(no_deq, [(z, 4)], cfg, torch.device("cpu"), dtype=torch.float32)
    assert rows_from_latents.shape == (2, 32)  # ceil(6 / 4) == 2
    torch.testing.assert_close(rows_from_latents, rows_from_codes, rtol=0, atol=0)


def test_prompt_and_voice_with_latents_and_x_user(tmp_path):
    class _Tok:
        def chat_text_ids(self, text: str):
            return [10, 11]

    lat = torch.randn(9, 1024, dtype=torch.float32)
    p = prompt.asr(_Tok(), lat, x_user=4)
    rows = prompt.build_rows(p.ops)
    assert len(rows.ctx) == 1
    assert rows.ctx[0].x == 4 and rows.ctx[0].rows == 3  # ceil(9 / 4)

    # Voice.save / load preserves float32 latents
    v = Voice(lat, "hello")
    v.save(tmp_path / "voice.safetensors")
    loaded = Voice.load(tmp_path / "voice.safetensors")
    assert loaded.codes.dtype == torch.float32 and loaded.transcript == "hello"
    assert torch.equal(loaded.codes, lat)

    # Prefix-cache key distinguishes distinct float32 latents that would collide under int16 truncation
    lat_a = torch.full((4, 16), 0.1, dtype=torch.float32)
    lat_b = torch.full((4, 16), 0.9, dtype=torch.float32)
    ra = prompt.build_rows(prompt.asr(_Tok(), lat_a, x_user=4).ops)
    rb = prompt.build_rows(prompt.asr(_Tok(), lat_b, x_user=4).ops)
    assert _key(ra.tokens, ra.ctx) != _key(rb.tokens, rb.ctx)


def test_hf_config_preserves_refcomp_x_asr_and_wave_encoder():
    base = {
        "n_layers": 8, "dim": 64, "head_dim": 16, "n_heads": 4, "n_kv_heads": 2, "ffn_dim_multiplier": 2.0,
        "multiple_of": 64, "moe_ffn_dim_multiplier": 1.0, "moe_multiple_of": 64, "norm_eps": 1e-5,
        "rope_theta": 10000.0, "max_seqlen": 256, "n_codebooks": 3, "codebook_size": 30,
        "codebook_sizes": [30, 30, 30], "eoa_id": 30, "audio_pad_id": 31, "context_codebooks": 2, "text_vocab": 41088,
        "block_attnres_block_size": 8, "moe_router_topk": 2, "moe_n_experts": 8, "moe_alpha": 0.25,
        "moe_start_from_layer": 2, "loss_softcap": 15.0, "gdn_inner_dim": 32, "gdn_head_dim": 16, "gdn_v_heads": 4,
        "refcomp_x": 8, "refcomp_x_tts": 2, "refcomp_x_asr": 4, "refcomp_latent_dim": 16,
        "refcomp_encoder": "transformer", "refcomp_enc_dim": 16, "refcomp_enc_layers": 2,
        "refcomp_enc_head_dim": 16, "refcomp_enc_ffn": 0, "wave_encoder": WAVE_ENCODER,
        "attention_pattern": "gdn3_global1", "residual_type": "block_attnres", "gdn_split_ab": True,
        "embedding_norm": True, "speaker_enabled": False,
    }
    conf = hf_config(base)
    assert conf["refcomp_x_asr"] == 4 and conf["wave_encoder"] == WAVE_ENCODER
    back = training_model(conf)
    cfg = ModelConfig.from_params(back)
    assert cfg.refcomp_x_asr == 4 and cfg.x_user == 4 and cfg.wave_encoder == WAVE_ENCODER


def test_read_params_and_export_wave_encoder(tmp_path):
    distill_cfg = tmp_path / "distill.json"
    distill_cfg.write_text(json.dumps({
        "model": {
            "sample_rate": 44100, "internal_sample_rate": 44160,
            "external_samples_per_frame": 2940, "internal_hop_length": 2944,
            "boundary_resampler": {"lowpass_filter_width": 16, "rolloff": 0.99},
            "encoder_stages": [
                {"type": "S1"}, {"type": "S2"}, {"type": "S3"}, {"type": "P"},
                {"type": "Moss", "num_heads": 2, "context_frames": 8, "frame_rate": 120},
                {"type": "P"},
                {"type": "Moss", "num_heads": 2, "context_frames": 8, "frame_rate": 15},
            ],
        },
        "student": {
            "lookahead_frames": 2,
            "stage_layers": {"4": [0, 0], "6": [0, 0]},
            "frontend": {"patch_rate": 480, "num_heads": 2, "context_frames": 8},
        },
    }))
    weights = {
        **_tiny_wave_weights(),
        "encoder.6.input_proj.weight": torch.randn(16, 32) * 0.02,
        "encoder.6.layers.0.norm1.weight": torch.ones(16),
        "encoder.6.layers.0.norm1.bias": torch.zeros(16),
        "encoder.6.layers.0.norm2.weight": torch.ones(16),
        "encoder.6.layers.0.norm2.bias": torch.zeros(16),
        "encoder.6.layers.0.qkv.weight": torch.randn(48, 16) * 0.02,
        "encoder.6.layers.0.attention_out.weight": torch.randn(16, 16) * 0.02,
        "encoder.6.layers.0.ffn.0.weight": torch.randn(32, 16) * 0.02,
        "encoder.6.layers.0.ffn.3.weight": torch.randn(16, 32) * 0.02,
        "encoder.6.layers.0.attention_scale": torch.full((16,), 0.1),
        "encoder.6.layers.0.ffn_scale": torch.full((16,), 0.1),
        "encoder.6.output_proj.weight": torch.randn(16, 16) * 0.02,
    }
    pt_path = tmp_path / "wave_encoder.pt"
    torch.save({"model": weights, "step": 307900, "source": {"config": str(distill_cfg)}}, pt_path)
    out = export_wave_encoder(pt_path, distill_cfg, tmp_path / WAVE_ENCODER, step=307900)
    enc = load_wave_encoder(out, "cpu")
    assert enc.latent_dim == 16
    assert enc.encode(torch.randn(2940 * 2)).shape == (2, 16)
