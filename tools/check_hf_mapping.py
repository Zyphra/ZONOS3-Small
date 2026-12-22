"""Verify the HF-export -> training-name mapping of ``zonos3.convert.HfSource`` against a training DCP.

    python tools/check_hf_mapping.py --hf 0000046200-bf16 \
        --params /mnt/mfs/checkpoints/george/z3final_step46200_sglomni/lm/zonos3/params.json \
        --dcp /mnt/mfs/checkpoints/gabriel/zonos3_final_runs/z3final_m0.0095_wd0.0011_B12.1M/0000048400 \
        --baseline /mnt/mfs/checkpoints/gabriel/zonos3_final_runs/z3final_m0.0095_wd0.0011_B12.1M/0000042900

The HF export and the DCP are different training steps, so tensors are compared by similarity: mean row-wise
cosine for matrices (rows = last dimension), Pearson correlation for vectors. For every tensor the table shows the
mapping ``HfSource`` uses (``chosen``), the DCP-to-DCP similarity between ``--baseline`` and ``--dcp`` (how far the
weights drift over that span), the best of the alternative row orders (``alt``), and ``perm``: the fraction of
head/row blocks whose most similar DCP block is the same block (1.000 = the identity is the best permutation).
"""

from __future__ import annotations

import argparse
import functools
import re
import sys
import time
import warnings
from pathlib import Path

import torch
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from zonos3.config import ModelConfig  # noqa: E402
from zonos3.convert import DcpSource, HfSource, read_params  # noqa: E402

warnings.filterwarnings("ignore")


def sim(a: torch.Tensor, b: torch.Tensor) -> float:
    a, b = a.float(), b.float()
    if a.numel() <= 512 or a.squeeze().dim() == 1:
        a, b = a.flatten() - a.mean(), b.flatten() - b.mean()
        return float(a @ b / (a.norm() * b.norm() + 1e-30))
    return float(F.cosine_similarity(a.reshape(-1, a.shape[-1]), b.reshape(-1, b.shape[-1]), dim=1).mean())


def perm_identity(a: torch.Tensor, b: torch.Tensor, block: int) -> float:
    """Fraction of ``block``-row groups of ``a`` whose most similar group of ``b`` is the same index."""
    a = F.normalize(a.float().reshape(-1, block * a.shape[-1]), dim=1)
    b = F.normalize(b.float().reshape(-1, block * b.shape[-1]), dim=1)
    return float((torch.argmax(a @ b.T, dim=1) == torch.arange(a.shape[0])).float().mean())


def rot_half_unpermute(w: torch.Tensor, heads: int) -> torch.Tensor:
    """Undo HF's Llama conversion permutation (interleaved pairs -> rotate-half halves) per head."""
    d = w.shape[0] // heads
    return w.reshape(heads, 2, d // 2, -1).transpose(1, 2).reshape(w.shape)


def tiled(n_heads: int, group: int) -> torch.Tensor:
    """Value-head order if value head j used q/k head j % qk_heads (instead of j // group)."""
    j = torch.arange(n_heads)
    return (j % group) * (n_heads // group) + j // group


def head_rows(w: torch.Tensor, order: torch.Tensor, size: int) -> torch.Tensor:
    return w.reshape(len(order), size, *w.shape[1:])[order].reshape(w.shape)


def alternatives(name: str, src: HfSource, cfg: ModelConfig) -> tuple[dict, int | None]:
    """Alternative HF -> training interpretations of ``name`` (label -> thunk) and its permutation block size."""
    h, D, hd = src.hf, cfg.dim, cfg.head_dim
    def reversed_rows():
        t = src[name]
        return t.flip(next((d for d, n in enumerate(t.shape) if n > 1), 0))
    alt: dict = {"rows reversed": reversed_rows}
    m = re.fullmatch(r"layers\.(\d+)\.(.+)", name)
    if not m:
        if name == "block_attnres_queries":
            def swap():
                q = src[name].clone()
                q[:-1] = q[:-1].reshape(-1, 2, D).flip(1).reshape(-1, D)
                return q
            alt["attention/ffn queries swapped"] = swap
            return alt, 1
        if name.startswith("multi_embedder.embedders.") and not name.endswith("2.weight"):
            V, k = cfg.audio_vocab, int(name.split(".")[2])
            e = lambda: h("model.embeddings.embed_audio_tokens.weight")  # noqa: E731
            alt["halves swapped"] = lambda: e()[(1 - k) * V:(2 - k) * V]
            alt["rows interleaved"] = lambda: e()[k::2][:V]
            return alt, None
        if name == "multi_output.weight":
            V = cfg.audio_vocab
            alt["[vocab, codebook] order"] = lambda: h("lm_head.weight").reshape(V, cfg.n_codebooks, D).transpose(
                0, 1).reshape(-1, D)
        return alt, None
    l, rest = int(m.group(1)), m.group(2)
    p = f"model.layers.{l}."
    g, s, x = p + "linear_attn.", p + "self_attn.", p + "mlp."
    qk, hv = cfg.gdn_inner_dim, cfg.gdn_v_heads
    grp = hv // cfg.gdn_qk_heads
    order = tiled(hv, grp)
    if rest == "attention.in_proj.weight":
        def per_key_head():
            w = h(g + "in_proj_qkv.weight").reshape(cfg.gdn_qk_heads, -1, D)
            q, k, v = w[:, :hd], w[:, hd:2 * hd], w[:, 2 * hd:]
            return torch.cat([q.reshape(-1, D), k.reshape(-1, D), v.reshape(-1, D), h(g + "in_proj_z.weight")])

        def tiled_v():
            w, v = src[name].clone(), 2 * qk
            w[v:v + hv * hd] = head_rows(w[v:v + hv * hd], order, hd)
            w[v + hv * hd:] = head_rows(w[v + hv * hd:], order, hd)
            return w
        alt.update({"z before qkv": lambda: torch.cat([h(g + "in_proj_z.weight"), h(g + "in_proj_qkv.weight")]),
                    "qkv grouped per key head (Qwen3-Next)": per_key_head, "value heads tiled": tiled_v})
        return alt, hd
    if rest == "attention.ab_proj.weight":
        alt.update({"[b ; a]": lambda: torch.cat([h(g + "in_proj_b.weight"), h(g + "in_proj_a.weight")]),
                    "value heads tiled": lambda: torch.cat([h(g + "in_proj_a.weight")[order],
                                                            h(g + "in_proj_b.weight")[order]])})
        return alt, 1
    if rest == "attention.conv.weight":
        def per_key_head():
            w = h(g + "conv1d.weight").reshape(cfg.gdn_qk_heads, -1, 1, 4)
            return torch.cat([w[:, :hd].reshape(-1, 1, 4), w[:, hd:2 * hd].reshape(-1, 1, 4),
                              w[:, 2 * hd:].reshape(-1, 1, 4)])
        alt.update({"taps reversed": lambda: src[name].flip(-1), "channels grouped per key head": per_key_head})
        return alt, hd
    if rest in ("attention.A_log", "attention.dt_bias") and cfg.is_gdn(l):
        alt["value heads tiled"] = lambda: src[name][order]
        return alt, None
    if rest == "attention.wo.weight" and cfg.is_gdn(l):
        alt["value heads tiled (columns)"] = lambda: head_rows(src[name].T.contiguous(), order, hd).T
        return alt, None
    if rest == "attention.wq.weight":
        alt["rotate-half un-permuted"] = lambda: rot_half_unpermute(h(s + "q_proj.weight"), cfg.n_heads)
        return alt, hd
    if rest == "attention.wkv.weight":
        alt["[v ; k]"] = lambda: torch.stack([h(s + "v_proj.weight"), h(s + "k_proj.weight")])
        alt["k rotate-half un-permuted"] = lambda: torch.stack(
            [rot_half_unpermute(h(s + "k_proj.weight"), cfg.n_kv_heads), h(s + "v_proj.weight")])
        return alt, hd
    if rest == "attention.gater.weight":
        return alt, 1
    if rest == "feed_forward.w_in.weight":
        alt["[gate ; up]"] = lambda: torch.stack([h(x + "gate_proj.weight"), h(x + "up_proj.weight")])
        return alt, None
    if rest == "feed_forward.experts.w13":
        H = cfg.expert_hidden
        gu = functools.cache(lambda: h(x + "experts.gate_up_proj"))
        alt.pop("rows reversed")
        alt.update({
            "as stored (interleaved pairs)": gu,
            "[second ; first] halves, second at 2i (the 46200 staging export)":
                lambda: torch.stack([gu()[:, H:], gu()[:, :H]], 2).reshape(gu().shape),
            "interleaved pairs swapped": lambda: gu().reshape(gu().shape[0], H, 2, -1).flip(2).reshape(gu().shape),
        })
        return alt, None
    if rest in ("feed_forward.router.router_linear.weight", "feed_forward.latent_down.weight"):
        return alt, 1
    return alt, None


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--hf", required=True)
    ap.add_argument("--params", required=True)
    ap.add_argument("--dcp", required=True)
    ap.add_argument("--baseline", help="an earlier DCP step: DCP-to-DCP drift column")
    ap.add_argument("--layers", default="0,1,2,3,46,47")
    ap.add_argument("--experts-sample", type=int, default=64, help="experts compared per MoE layer")
    args = ap.parse_args()
    torch.set_num_threads(min(64, torch.get_num_threads()))
    cfg = ModelConfig.from_params(read_params(args.params).model)
    src = HfSource(args.hf, cfg)
    dcp = DcpSource(args.dcp)
    base = DcpSource(args.baseline) if args.baseline else None
    layers = {int(v) for v in args.layers.split(",")}

    def wanted(n: str) -> bool:
        m = re.match(r"layers\.(\d+)\.", n)
        r = re.match(r"refcomp_transformer\.layers\.(\d+)\.", n)
        return (m is None or int(m.group(1)) in layers) and (r is None or int(r.group(1)) in (0, cfg.refcomp_enc_layers - 1))

    names = [n for n in src if wanted(n)]
    names.sort(key=lambda n: ("experts" in n, n))  # all non-expert tensors first: one DCP load each
    print(f"{'tensor':58s} {'shape':>18s} {'chosen':>7s} {'drift':>7s} {'perm':>6s}  best alternative")
    bad, t = 0, time.time()
    for n in names:
        ref = dcp[n]
        mine = src[n]
        if tuple(mine.shape) != tuple(ref.shape):
            print(f"{n:58s} SHAPE {tuple(mine.shape)} != {tuple(ref.shape)}")
            bad += 1
            continue
        alts, block = alternatives(n, src, cfg)
        cut = slice(None)
        if n.endswith(("experts.w13", "experts.w2")):
            cut = slice(0, args.experts_sample)
        c = sim(mine[cut], ref[cut])
        drift = sim(base[n][cut], ref[cut]) if base is not None else float("nan")
        best = ("-", float("-inf"))
        for label, fn in alts.items():
            a = fn()
            if a.shape != ref.shape or torch.equal(a, mine):
                continue
            v = sim(a[cut], ref[cut])
            if v > best[1]:
                best = (label, v)
        perm = float("nan")
        if block is not None:
            rows = ref.reshape(-1, ref.shape[-1])
            if rows.shape[0] // block <= 8192:
                perm = perm_identity(mine.reshape(-1, ref.shape[-1]), rows, block)
        if n.endswith("experts.w13") or n.endswith("experts.w2"):
            perm = perm_identity(mine[:args.experts_sample].reshape(args.experts_sample, -1),
                                 ref[:args.experts_sample].reshape(args.experts_sample, -1), 1)
        ok = c > best[1] + 0.2 and (perm != perm or perm == 1.0) and (drift != drift or c >= drift - 0.1)
        bad += not ok
        print(f"{n:58s} {str(tuple(ref.shape)):>18s} {c:7.4f} {drift:7.4f} {perm:6.3f}  "
              f"{best[0]} ({best[1]:.4f}){'' if ok else '  <-- CHECK'}", flush=True)
    print(f"{len(names)} tensors, {bad} flagged, {time.time() - t:.0f} s")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
