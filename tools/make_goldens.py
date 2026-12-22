"""Golden logits of the training model (CPU, fp32) for tests/test_reference.py and the full-model parity test.

    python tools/make_goldens.py --lingua <lingua root> --out tests/goldens/tiny
    python tools/make_goldens.py --lingua <lingua root> --checkpoint <DCP or HF dir> [--params params.json] --out <dir>
        [--layers-limit N]

Tiny mode builds a seeded tiny ``LMTransformer`` with this model's structure (gdn3_global1, Block AttnRes 8, grouped
GDN value heads, latent MoE from layer 1, coarse context, text head, transformer reference encoder) and a tiny
``RefcompDequantizer``. Full mode loads the training checkpoint (needs ~250 GB RAM for all 48 layers;
``--layers-limit`` truncates the model to its first N layers for a smoke run). Tiny mode packs four seeded random
conversations (text, reference rows at x=2 and x=8, closed audio spans); full mode three conversations over REAL codec
codes (raw audio from a training shard, TTS with a real reference and a real-speech span, ASR), printing their
teacher-forced audio accuracy. Both run them through ``LMTransformer.forward``. ``--checkpoint`` is a DCP
step directory or an HF export (then ``--params`` names the params.json), read through
``zonos3.convert.open_source``. Saved: ``state_dict.pt`` (tiny only), ``deq.pt`` ({"shape","state"}), ``args.json``
(model args), ``inputs.pt`` (packed tokens, cu_seqlens, segments, and per-conversation Rows-like
``conversations``) and ``logits.pt`` (audio logits as returned by the model, -inf on invalid ids; text logits =
softcap(multi_output_text(out_norm(h)))).
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import math
import sys
import time
import types
from pathlib import Path

import torch

TINY_ARGS = dict(
    n_layers=8, dim=64, head_dim=16, n_heads=4, n_kv_heads=2, ffn_dim_multiplier=2.0, multiple_of=16,
    moe_ffn_dim_multiplier=1.0, moe_multiple_of=16, norm_eps=1e-5, rope_theta=10000.0, max_seqlen=256,
    n_codebooks=10, codebook_size=16, eoa_id=16, audio_pad_id=17, context_codebooks=2, text_vocab=48,
    text_loss_weight=1.0, refcomp_x=8, refcomp_latent_dim=16, refcomp_encoder="transformer", refcomp_enc_dim=32,
    refcomp_enc_layers=2, refcomp_enc_head_dim=16, refcomp_enc_ffn=0, attention_pattern="gdn3_global1",
    qwen_gating_style="headwise", residual_type="block_attnres", block_attnres_block_size=8,
    block_attnres_backend="reference", embedding_norm=True, moe_router_topk=3, moe_n_experts=8, moe_alpha=0.25,
    moe_start_from_layer=1, loss_softcap=15.0, gdn_inner_dim=32, gdn_head_dim=16, gdn_v_heads=4, gdn_split_ab=True,
)
TINY_DEQ = dict(n_residual=9, codebook_size=16, codebook_dim=4, width=24, hidden=32, depth=2, latent_dim=16, kernel=7)


def setup_lingua(root: str):
    sys.path.insert(0, root)
    try:
        import kernels  # noqa: F401
    except ImportError:          # only used to fetch the CUDA flash-attention kernel
        stub = types.ModuleType("kernels")
        stub.get_kernel = stub.get_local_kernel = None
        sys.modules["kernels"] = stub
    from apps.zonos import cpu_reference

    transformer = cpu_reference.install()
    # The trained expert forward (SonicMoE `_swiglu`, apps/zonos/expert_fused.py) reads the gate at w13 rows 0::2 and
    # up at rows 1::2; cpu_reference._experts_forward has them swapped, so the golden uses the trained convention.
    transformer.SonicExperts.forward = _experts_forward_trained
    return transformer


def _experts_forward_trained(self, x, top_scores, selected_indices, plan=None):
    import torch.nn.functional as F

    num_tokens, top_k = selected_indices.shape
    flat_expert = selected_indices.reshape(-1)
    flat_token = torch.arange(num_tokens, device=x.device).repeat_interleave(top_k)
    flat_score = top_scores.reshape(-1).float()
    out = x.new_zeros(num_tokens, self.dim, dtype=torch.float32)
    for e in flat_expert.unique().tolist():
        rows = flat_expert == e
        tokens = flat_token[rows]
        h = x.index_select(0, tokens) @ self.w13[e].t()
        gate, up = h[:, 0::2], h[:, 1::2]
        y = (up * F.silu(gate)) @ self.w2[e].t()
        out = out.index_add(0, tokens, y.float() * flat_score[rows, None])
    return out.to(x.dtype)


# ------------------------------------------------------------------------------------------- conversations
def shear(codes: torch.Tensor, C: int, pad: int, eoa: int) -> torch.Tensor:
    """Closed span rows [F+C, C]: codebook c of frame t at row t+c, EOA at row F+c, pad elsewhere."""
    F = codes.shape[0]
    out = torch.full((F + C, C), pad, dtype=torch.long)
    for c in range(C):
        out[c:c + F, c] = codes[:, c]
        out[F + c, c] = eoa
    return out


def conversation(ops, C: int, pad: int, text_pad: int):
    """ops: ("text", ids) | ("ctx", codes, x) | ("span", codes) -> (tokens [N, C+1], [(codes, row, rows, x)])."""
    parts, ctx, r = [], [], 0
    for op in ops:
        if op[0] == "text":
            t = torch.full((len(op[1]), C + 1), pad, dtype=torch.long)
            t[:, C] = torch.tensor(op[1])
        elif op[0] == "ctx":
            n = math.ceil(op[1].shape[0] / op[2])
            t = torch.full((n, C + 1), pad, dtype=torch.long)
            t[:, C] = text_pad
            ctx.append((op[1], r, n, op[2]))
        else:
            s = shear(op[1], C, pad, pad - 1)
            t = torch.cat((s, torch.full((s.shape[0], 1), text_pad, dtype=torch.long)), 1)
        parts.append(t)
        r += t.shape[0]
    return torch.cat(parts), ctx


def make_conversations(gen, C, codebook_size, text_vocab, specials, scale=1):
    """Four seeded tiny conversations covering text, ctx x=2 / x=8 and closed spans."""
    pad, text_pad = codebook_size + 1, text_vocab
    ids = lambda n: torch.randint(4, specials, (n,), generator=gen).tolist()  # noqa: E731
    codes = lambda f: torch.randint(0, codebook_size, (f, C), generator=gen)  # noqa: E731
    convs = [
        [("text", [2] + ids(9 * scale) + [3])],
        [("text", ids(3)), ("ctx", codes(7 * scale), 2), ("text", ids(5 * scale)), ("span", codes(5 * scale)),
         ("text", ids(2))],
        [("text", ids(4)), ("ctx", codes(19 * scale), 8), ("text", ids(6 * scale))],
        [("text", ids(2)), ("ctx", codes(4 * scale), 2), ("text", ids(2)), ("ctx", codes(9 * scale), 8),
         ("text", ids(3)), ("span", codes(3 * scale)), ("text", ids(1))],
    ]
    return [conversation(c, C, pad, text_pad) for c in convs]


def pack(convs):
    tokens = torch.cat([t for t, _ in convs])
    lengths = [t.shape[0] for t, _ in convs]
    cu = torch.tensor([0, *torch.tensor(lengths).cumsum(0).tolist()], dtype=torch.int32)
    segments, off = [], 0
    for (t, ctx) in convs:
        segments += [(codes, off + row, rows, x) for codes, row, rows, x in ctx]
        off += t.shape[0]
    return tokens, cu, segments


@torch.no_grad()
def run_model(transformer, refcomp, model, deq, tokens, cu, segments, refcomp_x):
    lengths = [s[0].shape[0] for s in segments]
    cu_frames = torch.tensor([0, *torch.tensor(lengths).cumsum(0).tolist()], dtype=torch.long)
    codes = torch.cat([s[0] for s in segments])
    z = deq.latents(codes, cu_frames).to(torch.bfloat16)
    fi = refcomp.frame_index_mixed(lengths, [s[3] for s in segments], refcomp_x)
    positions = torch.cat([torch.arange(s[1], s[1] + s[2]) for s in segments]).long()
    captured = {}
    hook = model.out_norm.register_forward_hook(lambda m, i, o: captured.__setitem__("h", o))
    maxlen = int((cu[1:] - cu[:-1]).max())
    audio, _, _ = model(tokens, target=None, cu_seqlens=cu, maxlen=maxlen, refcomp_frames=z,
                        refcomp_cu_frames=cu_frames.to(torch.int32), refcomp_frame_index=fi,
                        refcomp_positions=positions)
    hook.remove()
    text = model.soft_cap(model.multi_output_text(captured["h"])).float()
    return audio.float(), text


@torch.no_grad()
def randomise(model, gen):
    """Give zero / one initialised parameters random values so the goldens exercise them."""
    for name, p in model.named_parameters():
        if "embedders" in name:
            continue
        if name.endswith("A_log"):
            p.copy_(torch.rand(p.shape, generator=gen) * 1.5)
        elif name.endswith("dt_bias"):
            p.copy_(torch.randn(p.shape, generator=gen))
        elif name == "block_attnres_queries":
            p.copy_(torch.randn(p.shape, generator=gen) * 0.3)
        elif p.ndim == 1 or name.endswith("temp") or name.endswith("proj2.weight"):
            base = p.abs().max()
            p.add_(torch.randn(p.shape, generator=gen) * (0.2 if base > 0 else 0.05))
    for name, b in model.named_buffers():
        if name.endswith("balancing_biases"):
            b.copy_(torch.randn(b.shape, generator=gen) * 0.3)
    for head in (model.multi_output, model.multi_output_text):   # logits of a few units: a sensitive comparison
        head.weight.mul_(30.0)


def tiny(args, out: Path):
    transformer = setup_lingua(args.lingua)
    from apps.zonos import refcomp
    torch.manual_seed(1234)
    gen = torch.Generator().manual_seed(1234)
    margs = transformer.LMTransformerArgs(**TINY_ARGS)
    model = transformer.LMTransformer(margs).float().eval()
    randomise(model, gen)
    deq = refcomp.RefcompDequantizer(**TINY_DEQ).float().eval()
    C = margs.n_codebooks
    convs = make_conversations(gen, C, margs.codebook_size, margs.text_vocab, margs.text_vocab - 2)
    tokens, cu, segments = pack(convs)
    audio, text = run_model(transformer, refcomp, model, deq, tokens, cu, segments, margs.refcomp_x)
    out.mkdir(parents=True, exist_ok=True)
    torch.save({k: v.contiguous() for k, v in model.state_dict().items()}, out / "state_dict.pt")
    save_common(out, dataclasses.asdict(margs), deq, TINY_DEQ, tokens, cu, segments, audio, text, convs)


def save_common(out, margs, deq, deq_shape, tokens, cu, segments, audio, text, convs):
    torch.save({"shape": deq_shape, "state": deq.state_dict()}, out / "deq.pt")
    (out / "args.json").write_text(json.dumps(margs, indent=1, default=str))
    torch.save({"tokens": tokens, "cu_seqlens": cu,
                "segments": [{"codes": c, "row": r, "rows": n, "x": x} for c, r, n, x in segments],
                # per conversation, Rows-like (reference.forward / the engine): rows are local to the conversation
                "conversations": [{"tokens": t, "ctx": [{"codes": c, "row": r, "rows": n, "x": x} for c, r, n, x in ctx]}
                                  for t, ctx in convs]}, out / "inputs.pt")
    torch.save({"audio": audio, "text": text}, out / "logits.pt")
    print(f"wrote {out}: rows {tokens.shape[0]}, segments {len(segments)}, "
          f"audio {tuple(audio.shape)}, text {tuple(text.shape)}")


def load_training_model(transformer, margs, source, layers_limit=0):
    """Training ``LMTransformer`` in fp32 from a mapping of training names -> tensors (``zonos3.convert`` sources),
    built on the meta device and filled tensor by tensor (one copy of the weights in RAM)."""
    if layers_limit:
        margs.n_layers = layers_limit
    with torch.device("meta"):
        model = transformer.LMTransformer(margs)
    model = model.to_empty(device="cpu").float().eval()
    for _, buf in model.named_buffers():
        buf.zero_()
    state = model.state_dict(keep_vars=True)          # persistent tensors only; other buffers stay zero
    loaded, t0 = 0, time.time()
    for name, dst in state.items():
        if name == "block_attnres_queries" and layers_limit:   # truncated model: its own rows + the final query
            q = source[name]
            dst.data.copy_(torch.cat((q[: 2 * layers_limit], q[-1:])))
        elif name in source:
            dst.data.copy_(source[name].reshape(dst.shape))
        elif name.endswith("router.ent_denom"):                 # persistent constant log(E), not exported
            dst.data.fill_(math.log(margs.moe_n_experts))
            continue
        else:
            raise KeyError(f"checkpoint lacks {name}")
        loaded += 1
    valid = torch.zeros(model.n_codebooks, model.audio_vocab, dtype=torch.bool)   # plain attribute built on meta
    for i, size in enumerate(model.codebook_sizes):
        valid[i, :size] = True
        valid[i, margs.eoa_id] = True
    model.valid_audio_logits = valid
    model.rope_cache = transformer.precompute_freqs_cis(margs.rope_head_dim or margs.head_dim, margs.max_seqlen,
                                                        theta=margs.rope_theta)
    print(f"loaded {loaded} tensors in {time.time() - t0:.0f} s", flush=True)
    return model


REAL_SENTENCE = "She hoped the letter would arrive before the end of the week, so that everyone could plan the trip."
ASR_TEXT = "The weather turned cold that evening, and the children hurried home before the rain began."


def real_conversations(tokenizer_path, codec_codes, codes_shard):
    """Three in-distribution conversations over real codec codes, laid out by zonos3.prompt:
    raw audio (BOS EOS + an 80-frame span of a training shard), TTS (reference voice of 67 real frames at x=2, then a
    closed 67-frame span of real speech), ASR (466 real frames at x=8, then a transcript and END)."""
    import numpy as np
    from zonos3 import prompt
    from zonos3.config import END
    from zonos3.tokenizer import SuperBPE
    tok = SuperBPE.load(tokenizer_path)
    clips = [c.t().contiguous().long() for c in torch.load(codec_codes, weights_only=False)["codes"]]
    shard = torch.from_numpy(np.array(np.load(codes_shard, mmap_mode="r")[1000:1080], dtype=np.int64))
    ops = [
        [prompt.Text((2, 3)), prompt.Span(shard, closed=True)],
        prompt.tts(tok, REAL_SENTENCE, voices=[prompt.Reference(clips[0])]).ops
        + [prompt.Span(clips[3], closed=True), prompt.Text((END,))],
        prompt.asr(tok, clips[7]).ops + [prompt.Text(tuple(tok.chat_text_ids(ASR_TEXT)) + (END,))],
    ]
    out = []
    for o in ops:
        rows = prompt.build_rows(o)
        out.append((rows.tokens, [(s.codes, s.row, s.rows, s.x) for s in rows.ctx]))
    return out


def report_audio_accuracy(audio, cu, convs):
    """Teacher-forced accuracy on every row whose next row carries a real code (sanity of the goldens)."""
    for i, (lo, hi) in enumerate(zip(cu[:-1].tolist(), cu[1:].tolist())):
        tok, lg = convs[i][0], audio[lo:hi]
        for c in (0, 1, 5, 9):
            t = tok[1:, c]
            m = t < 4096
            if not m.any():
                continue
            l, tt = lg[:-1][m, c].float(), t[m]
            nll = (torch.logsumexp(l, -1) - l.gather(1, tt[:, None])[:, 0]).mean()
            print(f"conv {i} cb{c}: n {int(m.sum())} top1 {(l.argmax(-1) == tt).float().mean():.3f} nll {nll:.3f}",
                  flush=True)


def full(args, out: Path):
    transformer = setup_lingua(args.lingua)
    from apps.zonos import refcomp
    from zonos3.convert import open_source
    source, par = open_source(args.checkpoint, args.params)
    fields = {f.name for f in dataclasses.fields(transformer.LMTransformerArgs)}
    margs = transformer.LMTransformerArgs(**{k: v for k, v in par.model.items() if k in fields})
    margs.block_attnres_backend = "reference"
    model = load_training_model(transformer, margs, source, args.layers_limit)
    blob = torch.load(args.dequantizer or par.dequantizer_path, map_location="cpu", weights_only=True)
    deq = refcomp.RefcompDequantizer(**blob["shape"]).float().eval()
    deq.load_state_dict(blob["state"])
    convs = real_conversations(par.tokenizer_path, args.codec_codes, args.codes_shard)
    tokens, cu, segments = pack(convs)
    t0 = time.time()
    audio, text = run_model(transformer, refcomp, model, deq, tokens, cu, segments, margs.refcomp_x)
    print(f"forward of {tokens.shape[0]} rows in {time.time() - t0:.0f} s", flush=True)
    report_audio_accuracy(audio, cu, convs)
    out.mkdir(parents=True, exist_ok=True)
    margs_d = dataclasses.asdict(margs)
    margs_d["step"] = par.step
    save_common(out, margs_d, deq, blob["shape"], tokens, cu, segments, audio, text, convs)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--lingua", required=True)
    p.add_argument("--checkpoint", help="DCP step dir or HF export dir (with --params)")
    p.add_argument("--params", help="params.json (required for an HF export; default <dcp>/params.json)")
    p.add_argument("--dequantizer", help="dequantizer blob overriding the one params.json names")
    p.add_argument("--layers-limit", type=int, default=0)
    p.add_argument("--codec-codes", default=str(Path(__file__).resolve().parents[1] / "tests/goldens/codec/encoder_codes.pt"),
                   help="real codec codes (list of [10, F]) for the full-mode references, spans and ASR audio")
    p.add_argument("--codes-shard", default="/data/groups/audio/gabriel/s1_s2_dac/downstream/campaigns/"
                   "opus_dual_finished_50k_20260912/packages/3n_600k_sched600k_r4096/dataset/"
                   "opus_dual_3n_600k_sched600k_r4096_step600000/zv3subsample/part-00000-of-00001/"
                   "part-00001-of-00016/shard_000002.npy", help="training codec shard for the raw-audio span")
    p.add_argument("--out", required=True)
    args = p.parse_args()
    torch.set_grad_enabled(False)
    (full if args.checkpoint else tiny)(args, Path(args.out))


if __name__ == "__main__":
    main()
