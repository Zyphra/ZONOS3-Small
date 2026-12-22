"""Converter: training state dict / DCP / HF export -> artifact files (CPU only)."""

from __future__ import annotations

import hashlib
import json
import logging
import os
from pathlib import Path

import pytest
import torch

from zonos3 import convert
from zonos3 import safetensors as st
from zonos3.config import ModelConfig

CFG = ModelConfig(
    n_layers=5, dim=64, head_dim=16, n_heads=4, n_kv_heads=2, ffn_dim_multiplier=2.0, multiple_of=16,
    moe_ffn_dim_multiplier=1.0, moe_multiple_of=16, codebook_size=30, eoa_id=30, audio_pad_id=31, text_vocab=50,
    moe_router_topk=2, moe_n_experts=8, moe_alpha=0.25, gdn_inner_dim=32, gdn_head_dim=16, gdn_v_heads=4,
    refcomp_latent_dim=16, refcomp_enc_dim=16, refcomp_enc_layers=1, refcomp_enc_head_dim=8,
)
D = CFG.dim


def tiny_state_dict(cfg: ModelConfig = CFG, seed: int = 0) -> dict[str, torch.Tensor]:
    """Random fp32 tensors with the training model's names and shapes (``LMTransformer.state_dict()``)."""
    g = torch.Generator().manual_seed(seed)
    r = lambda *s: torch.randn(*s, generator=g)  # noqa: E731
    V, hd = cfg.audio_vocab, cfg.head_dim
    sd = {
        "multi_embedder.embedders.0.weight": r(V, D), "multi_embedder.embedders.1.weight": r(V, D),
        "multi_embedder.embedders.2.weight": r(cfg.text_vocab + 1, D), "block_attnres_queries": r(cfg.n_queries, D),
        "out_norm.weight": r(D), "multi_output.weight": r(cfg.n_codebooks * V, D),
        "multi_output_text.weight": r(cfg.text_vocab, D),
        "refcomp_projection.weight": r(D, 8 * 16), "refcomp_projection.bias": r(D),
        "refcomp_transformer.in_norm.weight": r(16), "refcomp_transformer.w_in.weight": r(16, 16),
        "refcomp_transformer.layers.0.wqkv.weight": r(48, 16), "refcomp_transformer.layers.0.temp": r(1, 2, 1),
        "refcomp_transformer.proj2.weight": r(D, D),
    }
    for e in (0, 1):  # padding rows zero, as initialised
        sd[f"multi_embedder.embedders.{e}.weight"][V - 1] = 0
    sd["multi_embedder.embedders.2.weight"][cfg.text_vocab] = 0
    for l in range(cfg.n_layers):
        p = f"layers.{l}."
        sd[p + "attention_norm.weight"], sd[p + "ffn_norm.weight"] = r(D), r(D)
        a = p + "attention."
        if cfg.is_gdn(l):
            qk, vd, hv = cfg.gdn_inner_dim, cfg.gdn_value_dim, cfg.gdn_v_heads
            sd.update({a + "in_proj.weight": r(2 * qk + 2 * vd, D), a + "ab_proj.weight": r(2 * hv, D),
                       a + "conv.weight": r(2 * qk + vd, 1, 4), a + "out_weight": r(cfg.gdn_head_dim),
                       a + "A_log": r(hv), a + "dt_bias": r(hv), a + "wo.weight": r(D, vd)})
        else:
            sd.update({a + "wq.weight": r(cfg.n_heads * hd, D), a + "wkv.weight": r(2, cfg.n_kv_heads * hd, D),
                       a + "wo.weight": r(D, cfg.n_heads * hd), a + "gater.weight": r(cfg.n_heads, D),
                       a + "temp": r(1, cfg.n_heads, 1)})
        f = p + "feed_forward."
        if cfg.is_moe(l):
            E, R, H = cfg.moe_n_experts, cfg.routed_dim, cfg.expert_hidden
            sd.update({f + "router.router_linear.weight": r(E, D), f + "router.rmsnorm_eda.weight": r(D),
                       f + "router.balancing_biases": r(E), f + "router.ent_denom": r(()),
                       f + "experts.w13": r(E, 2 * H, R), f + "experts.w2": r(E, R, H),
                       f + "latent_down.weight": r(R, D), f + "latent_up.weight": r(D, R)})
            sd[f + "experts.w13"][1, 3] = 0  # an all-zero row: scale 1
        else:
            sd.update({f + "w_in.weight": r(2, cfg.ffn_hidden, D), f + "w_out.weight": r(D, cfg.ffn_hidden)})
    return sd


def as_dict(it) -> dict[str, dict[str, torch.Tensor]]:
    out: dict[str, dict[str, torch.Tensor]] = {}
    for file, name, t in it:
        out.setdefault(file, {})[name] = t
    return out


def bf(t: torch.Tensor) -> torch.Tensor:
    return t.to(torch.bfloat16)


def test_lm_tensors_names_dtypes_and_fusions():
    sd = tiny_state_dict()
    files = as_dict(convert.lm_tensors(sd, CFG, ("q8", "bf16", "nvfp4")))
    assert set(files) == {convert.DENSE, *convert.EXPERTS.values()}
    dense = files[convert.DENSE]
    plan = {it.name: it for it in convert.lm_plan(CFG, ("q8", "bf16", "nvfp4"))}
    for f in files.values():
        for name, t in f.items():
            assert (t.dtype, tuple(t.shape)) == (plan[name].dtype, plan[name].shape), name
    eq = torch.testing.assert_close
    eq(dense["emb.audio0"], bf(sd["multi_embedder.embedders.0.weight"]), rtol=0, atol=0)
    eq(dense["emb.text"], bf(sd["multi_embedder.embedders.2.weight"]), rtol=0, atol=0)
    eq(dense["queries"], sd["block_attnres_queries"], rtol=0, atol=0)
    eq(dense["head.audio"], bf(sd["multi_output.weight"]), rtol=0, atol=0)
    eq(dense["head.text"], bf(sd["multi_output_text.weight"]), rtol=0, atol=0)
    assert dense["out_norm"].dtype == torch.float32
    # GDN layer 1: [in_proj ; ab_proj], conv [C, 4], 1-D tensors F32
    a = "layers.1.attention."
    eq(dense["l1.gdn_in"], bf(torch.cat([sd[a + "in_proj.weight"], sd[a + "ab_proj.weight"]])), rtol=0, atol=0)
    assert dense["l1.gdn_in"].shape == (CFG.gdn_in_dim, D)
    eq(dense["l1.conv"], sd[a + "conv.weight"][:, 0, :], rtol=0, atol=0)
    for n in ("out_weight", "A_log", "dt_bias"):
        eq(dense[f"l1.{n}"], sd[a + n], rtol=0, atol=0)
    eq(dense["l1.wo"], bf(sd[a + "wo.weight"]), rtol=0, atol=0)
    # attention layer 3: [wq ; wk ; wv ; gater], |temp|
    a = "layers.3.attention."
    wkv = sd[a + "wkv.weight"]
    eq(dense["l3.attn_in"], bf(torch.cat([sd[a + "wq.weight"], wkv[0], wkv[1], sd[a + "gater.weight"]])),
       rtol=0, atol=0)
    assert dense["l3.attn_in"].shape == (CFG.attn_in_dim, D)
    eq(dense["l3.temp_abs"], sd[a + "temp"].abs().flatten(), rtol=0, atol=0)
    # layer 0 dense FFN: rows (u_i, g_i)
    w_in = sd["layers.0.feed_forward.w_in.weight"]
    eq(dense["l0.ffn_in"][0::2], bf(w_in[0]), rtol=0, atol=0)
    eq(dense["l0.ffn_in"][1::2], bf(w_in[1]), rtol=0, atol=0)
    eq(dense["l0.ffn_out"], bf(sd["layers.0.feed_forward.w_out.weight"]), rtol=0, atol=0)
    # MoE layer 2: [latent_down ; router * eda gain] fused in fp32
    f = "layers.2.feed_forward."
    R = CFG.routed_dim
    eq(dense["l2.ffn_in"][:R], bf(sd[f + "latent_down.weight"]), rtol=0, atol=0)
    fused = sd[f + "router.router_linear.weight"] * sd[f + "router.rmsnorm_eda.weight"][None, :]
    eq(dense["l2.ffn_in"][R:], bf(fused), rtol=0, atol=0)
    eq(dense["l2.router_bias"], sd[f + "router.balancing_biases"], rtol=0, atol=0)
    eq(dense["l2.latent_up"], bf(sd[f + "latent_up.weight"]), rtol=0, atol=0)
    assert not any(k.startswith("l0.w13") for k in files[convert.EXPERTS["q8"]])
    # trained order: gate at w13 row 2i, up at 2i+1 (SonicMoE); the artifact stores (up_i, gate_i)
    w13 = files[convert.EXPERTS["bf16"]]["l2.w13"]
    eq(w13[:, 0::2], bf(sd[f + "experts.w13"][:, 1::2]), rtol=0, atol=0)
    eq(w13[:, 1::2], bf(sd[f + "experts.w13"][:, 0::2]), rtol=0, atol=0)
    eq(files[convert.EXPERTS["bf16"]]["l4.w2"], bf(sd["layers.4.feed_forward.experts.w2"]), rtol=0, atol=0)


def up_gate(w13: torch.Tensor) -> torch.Tensor:
    """Training w13 (gate_i, up_i) rows -> artifact (up_i, gate_i) rows."""
    E, H2, R = w13.shape
    return w13.view(E, H2 // 2, 2, R).flip(2).reshape(E, H2, R)


def test_q8_round_trip():
    sd = tiny_state_dict()
    q8 = as_dict(convert.lm_tensors(sd, CFG, ("q8",)))[convert.EXPERTS["q8"]]
    for l in (1, 2, 3, 4):
        for w in ("w13", "w2"):
            ref = sd[f"layers.{l}.feed_forward.experts.{w}"]
            ref = up_gate(ref) if w == "w13" else ref
            q, s = q8[f"l{l}.{w}.q"], q8[f"l{l}.{w}.s"]
            assert q.dtype == torch.int8 and s.dtype == torch.float32 and s.shape == ref.shape[:2]
            assert int(q.min()) >= -127
            err = (ref - q.float() * s[..., None]).abs()
            assert bool((err <= s[..., None] / 2 * (1 + 1e-5)).all())  # fp32 division/product rounding
            amax = ref.abs().amax(-1)
            torch.testing.assert_close(s, torch.where(amax == 0, torch.ones_like(amax), amax / 127))
    assert float(q8["l1.w13.s"][1, 2]) == 1.0 and not q8["l1.w13.q"][1, 2].any()  # training row 3 -> artifact row 2


def test_nvfp4_round_trip():
    from zonos3.nvfp4 import dequantize_nvfp4

    sd = tiny_state_dict()
    nv = as_dict(convert.lm_tensors(sd, CFG, ("nvfp4",)))[convert.EXPERTS["nvfp4"]]
    for l in (1, 2, 3, 4):
        for w in ("w13", "w2"):
            ref = sd[f"layers.{l}.feed_forward.experts.{w}"]
            ref = up_gate(ref) if w == "w13" else ref
            p, bs, gs = nv[f"l{l}.{w}.packed"], nv[f"l{l}.{w}.block_scale"], nv[f"l{l}.{w}.global_scale"]
            assert p.dtype == torch.uint8 and bs.dtype == torch.float8_e4m3fn and gs.dtype == torch.float32
            assert p.shape == (ref.shape[0], ref.shape[1], ref.shape[2] // 2)
            assert bs.shape == (ref.shape[0], ref.shape[1], ref.shape[2] // 16)
            assert gs.shape == (ref.shape[0],)
            deq = dequantize_nvfp4(p, bs, gs, torch.float32)
            rel_rms = float((deq - ref).norm() / ref.norm())
            assert rel_rms < 0.12
    # All-zero training row 3 -> artifact row 2 stays exact zero.
    deq1 = dequantize_nvfp4(nv["l1.w13.packed"], nv["l1.w13.block_scale"], nv["l1.w13.global_scale"], torch.float32)
    assert not deq1[1, 2].any()


def test_nvfp4_gptq_convert(tmp_path, assets):
    sd = tiny_state_dict()
    step = write_dcp(tmp_path, sd, assets["params"])
    cal = tmp_path / "cal"
    g = torch.Generator().manual_seed(3)
    for l in range(1, CFG.n_layers):
        ldir = cal / f"L{l:02d}"
        ldir.mkdir(parents=True)
        for c in range(2):
            torch.save({
                "x": torch.randn(32, CFG.routed_dim, generator=g),
                "ids": torch.randint(0, CFG.moe_n_experts, (32, CFG.moe_router_topk), generator=g),
                "weights": torch.softmax(torch.randn(32, CFG.moe_router_topk, generator=g), dim=-1),
            }, ldir / f"{c:03d}.pt")
    out = tmp_path / "artifact_gptq"
    convert.main(["--checkpoint", str(step), "--out", str(out), "--experts", "nvfp4", "--only", "lm",
                  "--codec-release", str(assets["release"]), "--device", "cpu",
                  "--calibration", str(cal), "--holdout-every", "2"])
    files = read_all(out)
    assert convert.EXPERTS["nvfp4"] in files
    assert json.loads((out / "config.json").read_text())["experts"] == ["nvfp4"]


def test_prefix_matrix_dtype_and_padding_warning(caplog):
    sd = tiny_state_dict()
    plain = as_dict(convert.lm_tensors(sd, CFG))
    prefixed = as_dict(convert.lm_tensors({"model." + k: v for k, v in sd.items()}, CFG))
    for f in plain:
        for n in plain[f]:
            assert torch.equal(plain[f][n], prefixed[f][n]), n
    fp32 = as_dict(convert.lm_tensors(sd, CFG, ("bf16",), matrix_dtype=torch.float32))
    assert torch.equal(fp32[convert.DENSE]["head.audio"], sd["multi_output.weight"])
    assert torch.equal(fp32[convert.EXPERTS["bf16"]]["l2.w13"], up_gate(sd["layers.2.feed_forward.experts.w13"]))
    assert not caplog.records
    sd["multi_embedder.embedders.2.weight"][CFG.text_vocab] = 1.0
    with caplog.at_level(logging.WARNING, logger="zonos3.convert"):
        as_dict(convert.lm_tensors(sd, CFG))
    assert any("emb.text: padding row" in r.message for r in caplog.records)


def test_refcomp_tensors():
    sd = tiny_state_dict()
    deq = {"sem_codebook.weight": torch.randn(30, 8), "head.0.dwconv.weight": torch.randn(4, 1, 7)}
    out = {n: t for _, n, t in convert.refcomp_tensors(sd, deq)}
    assert out["proj.weight"].dtype == torch.bfloat16 and out["proj.bias"].dtype == torch.float32
    assert torch.equal(out["enc.layers.0.wqkv.weight"], bf(sd["refcomp_transformer.layers.0.wqkv.weight"]))
    assert torch.equal(out["enc.layers.0.temp"], sd["refcomp_transformer.layers.0.temp"])
    assert torch.equal(out["enc.in_norm.weight"], sd["refcomp_transformer.in_norm.weight"])
    assert torch.equal(out["deq.head.0.dwconv.weight"], deq["head.0.dwconv.weight"])
    assert set(out) == {"proj.weight", "proj.bias", "deq.sem_codebook.weight", "deq.head.0.dwconv.weight",
                        *("enc." + k.split("refcomp_transformer.")[1] for k in sd if "refcomp_transformer." in k)}


# ------------------------------------------------------------------------------------------- end-to-end sources
@pytest.fixture()
def assets(tmp_path):
    """Tokenizer, dequantizer, codec registry and the matching training-layout params."""
    tok = tmp_path / "assets" / "tokenizer.json"
    tok.parent.mkdir()
    tok.write_text('{"model": {"type": "BPE"}}')
    deq = tmp_path / "assets" / "refcomp_dequantizer.pt"
    deq_state = {"sem_codebook.weight": torch.randn(30, 8)}
    torch.save({"shape": {"codebook_size": 30, "codebook_dim": 8}, "state": deq_state}, deq)
    release = tmp_path / "release"
    (release / "registries").mkdir(parents=True)
    (release / "registries" / "codec_registry.json").write_text(json.dumps(
        {"tiny": {"codec": "tiny_codec", "checkpoint_sha256": "0" * 64, "decoder": {"headroom_db": 3.0}}}))
    sha = hashlib.sha256(tok.read_bytes()).hexdigest()
    model = {**CFG.to_dict(), "attention_pattern": "gdn3_global1", "codec": "tiny_codec"}
    model.pop("refcomp_x_tts")
    params = {"name": "tiny-run", "model": model,
              "data": {"text_tokenizer_path": str(tok), "text_tokenizer_sha256": sha,
                       "refcomp_dequantizer_path": str(deq), "codec": "tiny_codec"}}
    return {"tok": tok, "deq": deq, "deq_state": deq_state, "release": release, "params": params, "sha": sha}


def write_dcp(tmp_path: Path, sd: dict, params: dict) -> Path:
    import torch.distributed.checkpoint as dcp
    step = tmp_path / "run" / "0000000123"
    step.mkdir(parents=True)
    optim = {"layers.1.attention.A_log.momentum": torch.randn(CFG.gdn_v_heads)}
    dcp.save({"model": {k: v.clone() for k, v in sd.items()}, "optim": optim}, checkpoint_id=step, no_dist=True)
    (step / "params.json").write_text(json.dumps(params))
    return step


def read_all(out: Path) -> dict[str, dict[str, torch.Tensor]]:
    res = {}
    for p in sorted(out.glob("*.safetensors")):
        with st.open(p) as f:
            res[p.name] = dict(f.iter())
    return res


def test_dcp_source_end_to_end_and_resume(tmp_path, assets):
    sd = tiny_state_dict()
    step = write_dcp(tmp_path, sd, assets["params"])
    out = tmp_path / "artifact"
    convert.main(["--checkpoint", str(step), "--out", str(out), "--experts", "both", "--only", "lm",
                  "--codec-release", str(assets["release"])])
    files = read_all(out)
    want = as_dict(convert.lm_tensors(sd, CFG, ("q8", "bf16")))
    want[convert.REFCOMP] = {n: t for _, n, t in convert.refcomp_tensors(sd, assets["deq_state"])}
    assert set(files) == set(want)
    for f in want:
        assert list(files[f]) == list(want[f]), f  # file order = plan order
        for n, t in want[f].items():
            assert files[f][n].dtype == t.dtype and torch.equal(files[f][n], t), (f, n)
    assert (out / convert.TOKENIZER).read_bytes() == assets["tok"].read_bytes()
    manifest = json.loads((out / "manifest.json").read_text())
    assert set(manifest) == {*want, convert.TOKENIZER}
    for name, e in manifest.items():
        data = (out / name).read_bytes()
        assert e == {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    config = json.loads((out / "config.json").read_text())
    assert config["format"] == 1 and config["name"] == "tiny-run" and config["step"] == 123
    assert config["experts"] == ["bf16", "q8"] and config["dequantizer"]["codebook_size"] == 30
    assert config["codec"] == {"name": "tiny_codec", "headroom_db": 3.0}
    assert config["model"]["refcomp_x_tts"] == 2 and ModelConfig.from_params(config["model"]) == CFG

    # non-empty output without --resume is refused
    with pytest.raises(SystemExit):
        convert.main(["--checkpoint", str(step), "--out", str(out), "--only", "lm",
                      "--codec-release", str(assets["release"])])
    # resume keeps complete files, rewrites a damaged one
    dense = out / convert.DENSE
    mtime = dense.stat().st_mtime_ns
    bf16 = out / convert.EXPERTS["bf16"]
    original = bf16.read_bytes()
    bf16.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    convert.main(["--checkpoint", str(step), "--out", str(out), "--experts", "both", "--only", "lm", "--resume",
                  "--codec-release", str(assets["release"])])
    assert dense.stat().st_mtime_ns == mtime
    assert json.loads((out / "manifest.json").read_text()) == manifest
    assert bf16.read_bytes() == original


def hf_state_dict(sd: dict, cfg: ModelConfig = CFG) -> dict[str, torch.Tensor]:
    """The Transformers ``zonos3_small`` export of a training state dict (dense layouts as determined by
    check_hf_mapping; experts ``[gate ; up]``, as the Transformers model reads them)."""
    hf = {
        "model.depth_queries": sd["block_attnres_queries"],
        "model.embeddings.embed_audio_tokens.weight": torch.cat(
            [sd["multi_embedder.embedders.0.weight"], sd["multi_embedder.embedders.1.weight"]]),
        "model.embeddings.embed_tokens.weight": sd["multi_embedder.embedders.2.weight"],
        "model.norm.weight": sd["out_norm.weight"], "lm_head.weight": sd["multi_output.weight"],
        "text_lm_head.weight": sd["multi_output_text.weight"],
        **{"model." + k: v for k, v in sd.items() if k.startswith("refcomp_")},
    }
    for l in range(cfg.n_layers):
        p, q = f"model.layers.{l}.", f"layers.{l}."
        hf[p + "input_layernorm.weight"] = sd[q + "attention_norm.weight"]
        hf[p + "post_attention_layernorm.weight"] = sd[q + "ffn_norm.weight"]
        a = q + "attention."
        if cfg.is_gdn(l):
            g, split = p + "linear_attn.", cfg.gdn_conv_dim
            ip, ab, hv = sd[a + "in_proj.weight"], sd[a + "ab_proj.weight"], cfg.gdn_v_heads
            hf.update({g + "in_proj_qkv.weight": ip[:split], g + "in_proj_z.weight": ip[split:],
                       g + "in_proj_a.weight": ab[:hv], g + "in_proj_b.weight": ab[hv:],
                       g + "conv1d.weight": sd[a + "conv.weight"], g + "norm.weight": sd[a + "out_weight"],
                       g + "A_log": sd[a + "A_log"], g + "dt_bias": sd[a + "dt_bias"],
                       g + "out_proj.weight": sd[a + "wo.weight"]})
        else:
            s = p + "self_attn."
            hf.update({s + "q_proj.weight": sd[a + "wq.weight"], s + "k_proj.weight": sd[a + "wkv.weight"][0],
                       s + "v_proj.weight": sd[a + "wkv.weight"][1], s + "g_proj.weight": sd[a + "gater.weight"],
                       s + "temperature": sd[a + "temp"].flatten(), s + "o_proj.weight": sd[a + "wo.weight"]})
        f, m = q + "feed_forward.", p + "mlp."
        if cfg.is_moe(l):
            w13 = sd[f + "experts.w13"]
            hf.update({m + "gate.weight": sd[f + "router.router_linear.weight"],
                       m + "gate.norm.weight": sd[f + "router.rmsnorm_eda.weight"],
                       m + "gate.balancing_biases": sd[f + "router.balancing_biases"],
                       m + "experts.gate_up_proj": torch.cat([w13[:, 0::2], w13[:, 1::2]], 1),
                       m + "experts.down_proj": sd[f + "experts.w2"],
                       m + "fc1_latent_proj.weight": sd[f + "latent_down.weight"],
                       m + "fc2_latent_proj.weight": sd[f + "latent_up.weight"]})
        else:
            hf.update({m + "up_proj.weight": sd[f + "w_in.weight"][0], m + "gate_proj.weight": sd[f + "w_in.weight"][1],
                       m + "down_proj.weight": sd[f + "w_out.weight"]})
    return {k: v.contiguous() for k, v in hf.items()}


def test_hf_source_equals_training_path(tmp_path, assets):
    sd = tiny_state_dict()
    hf = hf_state_dict(sd)
    export = tmp_path / "0000000123-bf16"
    export.mkdir()
    names = sorted(hf)
    shards = {"model-00001-of-00002.safetensors": names[::2], "model-00002-of-00002.safetensors": names[1::2]}
    for fname, keys in shards.items():
        st.write(export / fname, {k: hf[k] for k in keys})
    (export / "model.safetensors.index.json").write_text(json.dumps(
        {"metadata": {}, "weight_map": {k: f for f, ks in shards.items() for k in ks}}))
    (export / "config.json").write_text(json.dumps({"model_type": "zonos3_small", "hidden_size": D}))
    # George's serving layout: tokenizer / dequantizer paths relative to params.json
    bundle = tmp_path / "bundle"
    (bundle / "tokenizer").mkdir(parents=True)
    os.link(assets["tok"], bundle / "tokenizer" / "tok.json")
    os.link(assets["deq"], bundle / "deq.pt")
    model = {**assets["params"]["model"], "refcomp_x_tts": 2, "refcomp_dequantizer": "deq.pt",
             "text_tokenizer_spec": {"path": "tokenizer/tok.json", "sha256": assets["sha"]}}
    (bundle / "params.json").write_text(json.dumps({"model": model, "source": {"run": "tiny-run"}}))

    out = tmp_path / "from_hf"
    convert.main(["--checkpoint", str(export), "--params", str(bundle / "params.json"), "--out", str(out),
                  "--experts", "both", "--only", "lm", "--codec-release", str(assets["release"])])
    got = read_all(out)
    want = as_dict(convert.lm_tensors(sd, CFG, ("q8", "bf16")))
    want[convert.REFCOMP] = {n: t for _, n, t in convert.refcomp_tensors(sd, assets["deq_state"])}
    assert set(got) == set(want)
    for f in want:
        assert list(got[f]) == list(want[f]), f
        for n, t in want[f].items():
            assert torch.equal(got[f][n], t), (f, n)
    config = json.loads((out / "config.json").read_text())
    assert config["step"] == 123 and config["name"] == "tiny-run"


def test_from_transformers_converts_once_until_the_checkpoint_changes(tmp_path, monkeypatch):
    monkeypatch.setenv("ZONOS3_CACHE", str(tmp_path / "cache"))
    ckpt = tmp_path / "ckpt"
    ckpt.mkdir()
    (ckpt / "config.json").write_text("{}")
    weights = ckpt / "model.safetensors"
    weights.write_bytes(b"v1")
    calls = []

    def fake_convert(src, out, **kw):
        calls.append(kw)
        Path(out).mkdir(parents=True, exist_ok=True)
        (Path(out) / "config.json").write_text("{}")
        return Path(out)

    monkeypatch.setattr(convert, "convert", fake_convert)
    first = convert.from_transformers(ckpt)
    assert convert.from_transformers(ckpt) == first and len(calls) == 1
    assert calls[0]["experts"] == ("q8",) and calls[0]["resume"]
    weights.write_bytes(b"v2!")
    second = convert.from_transformers(ckpt)
    assert second != first and len(calls) == 2
    assert convert.from_transformers(ckpt, precision="bf16") not in (first, second)
    assert convert.from_transformers(ckpt, precision="nvfp4") not in (first, second)
