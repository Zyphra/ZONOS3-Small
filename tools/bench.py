"""Benchmarks and tuning for the zonos3 engine (H100).

    python tools/bench.py --artifact A --concurrency 1,4,8,16 --seconds 10 [--voice ref.wav]
    python tools/bench.py --artifact A --tune-gemm --tune-experts     # writes zonos3/kernels/tuning.json

Reports: decode step time per batch size (CUDA-graph replay), per-kernel share of an eager step, prefill time at
50/200/1024 rows, and with ``--voice``: TTFA p50/p95 for registered-voice TTS at each concurrency (requests arriving
together), the minimum ``lead`` of any stream after its first chunk, and the real-time factor.
"""

from __future__ import annotations

import argparse
import gc
import json
import statistics
import sys
import threading
import time
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TUNING = Path(__file__).resolve().parents[1] / "zonos3" / "kernels" / "tuning.json"
DENSE_SHAPES = [(9264, 2560), (2560, 3072), (5152, 2560), (2560, 4096), (896, 2560), (2560, 640),
                (10240, 2560), (2560, 5120), (40980, 2560), (41088, 2560)]


def graph_time(fn, iters: int = 200) -> float:
    """Seconds per call of ``fn`` replayed ``iters`` times from one CUDA graph (after a warm-up)."""
    fn()
    torch.cuda.synchronize()
    g = torch.cuda.CUDAGraph()
    with torch.cuda.graph(g):
        for _ in range(iters):
            fn()
    g.replay()
    torch.cuda.synchronize()
    best = float("inf")
    for _ in range(3):
        a, b = torch.cuda.Event(enable_timing=True), torch.cuda.Event(enable_timing=True)
        a.record()
        g.replay()
        b.record()
        b.synchronize()
        best = min(best, a.elapsed_time(b) / 1000 / iters)
    return best


# ------------------------------------------------------------------------------------------------ tuning
def tune_gemm(device) -> dict:
    from zonos3.kernels import linear as lin
    from zonos3.kernels.skinny_gemm import ShapeDynamicSkinnyGemm

    table: dict = {}
    for n, k in DENSE_SHAPES:
        w = torch.randn(n, k, device=device, dtype=torch.bfloat16) * 0.02
        entry = table.setdefault(f"{n}x{k}", {})
        for m in range(1, 17):
            x = torch.randn(m, k, device=device, dtype=torch.bfloat16)
            out = torch.empty(m, n, device=device, dtype=torch.bfloat16)
            cands: list = []
            if lin._quack_ok(n):
                cands.append(["quack"])
            vw = ShapeDynamicSkinnyGemm._config(m, n, k).vector_width
            for bs in (32, 64, 128, 256):
                for opb in (1, 2, 4):
                    for ku in (1, 2, 4):
                        if k % (bs * vw) or n % opb:
                            continue
                        cands.append(["skinny", bs, opb, ku, vw])
            best, best_t = None, float("inf")
            for c in cands:
                lin.set_gemm_table({f"{n}x{k}": {str(m): c}})
                try:
                    t = graph_time(lambda: lin.linear(x, w, None, out), 50)
                except Exception as exc:  # an invalid combination: skip it
                    print(f"  skip {n}x{k} M={m} {c}: {type(exc).__name__}")
                    continue
                if t < best_t:
                    best, best_t = c, t
            entry[str(m)] = best
            print(f"gemm {n}x{k} M={m:2d}: {best} {best_t * 1e6:.1f} us", flush=True)
            del x, out
        del w
        torch.cuda.empty_cache()
    lin.set_gemm_table(table)
    return table


def tune_experts(device) -> int:
    from zonos3.kernels import experts as ex

    E, H, R, D = 256, 2560, 640, 2560
    w13 = torch.randint(-127, 128, (E, 2 * H, R), dtype=torch.int8, device=device)
    s13 = torch.rand(E, 2 * H, device=device) * 1e-3
    w2 = torch.randint(-127, 128, (E, R, H), dtype=torch.int8, device=device)
    s2 = torch.rand(E, R, device=device) * 1e-3
    bias = torch.zeros(E, device=device)
    best = 0
    for n in (1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256):
        raw = torch.randn(n, R + E, device=device, dtype=torch.bfloat16)
        rstd = torch.ones(n, device=device)
        y = torch.empty(n, R, device=device, dtype=torch.bfloat16)
        ws = ex.ExpertWorkspace(n, device)
        times = {}
        for path, limit in (("fma", 10 ** 6), ("mma", 0)):
            times[path] = graph_time(
                lambda: ex.expert_ffn(raw, rstd, bias, w13, s13, w2, s2, ws, y, fma_rows=limit), 20)
        print(f"experts N={n:4d}: fma {times['fma'] * 1e6:8.1f} us  mma {times['mma'] * 1e6:8.1f} us", flush=True)
        if times["fma"] <= times["mma"]:
            best = n
    return best


# ------------------------------------------------------------------------------------------------ LM timings
def lm_timings(args) -> None:
    from zonos3.lm import LM, PrefillItem

    devices = [int(d) for d in args.devices.split(",")]
    conc = [int(c) for c in args.concurrency.split(",")]
    lm = LM.load(args.artifact, devices, args.precision, max_streams=max(conc), kv_pages=args.kv_pages)
    cfg = lm.cfg
    t0 = time.time()
    lm.capture()
    lm.heads.capture()
    print(f"graph capture: {time.time() - t0:.1f} s")
    g = torch.Generator().manual_seed(0)

    def tokens(n):
        t = torch.full((n, 11), cfg.audio_pad_id, dtype=torch.long)
        t[:, 10] = torch.randint(4, 40964, (n,), generator=g)
        return t

    # prefill timings (one stream)
    for n in (50, 200, 1024):
        times = []
        for _ in range(3):
            torch.cuda.synchronize()
            a = time.perf_counter()
            lm.prefill([PrefillItem(0, tokens(n), want=True)])
            torch.cuda.synchronize()
            times.append(time.perf_counter() - a)
            lm.release(0)
        print(f"prefill {n:5d} rows: {min(times) * 1e3:7.1f} ms ({n / min(times):,.0f} rows/s)")
    # decode step timings: every slot has a 100-row context
    for s in range(max(conc)):
        lm.prefill([PrefillItem(s, tokens(100))])
    for b in conc:
        ev = [torch.cuda.Event(enable_timing=True) for _ in range(2)]
        times = []
        for _ in range(30):
            lm.step_prepare(list(range(b)), tokens(b))
            ev[0].record()
            lm.step(b)
            ev[1].record()
            ev[1].synchronize()
            times.append(ev[0].elapsed_time(ev[1]))
        print(f"step B={b:2d}: {statistics.median(times):6.2f} ms (min {min(times):.2f})")
    for b in sorted({1, max(conc)}):
        kernel_shares(lm, b, tokens)


def kernel_shares(lm, b: int, tokens) -> None:
    from torch.profiler import ProfilerActivity, profile

    graphs = lm.graphs.pop(("step", b), None)
    lm.step_prepare(list(range(b)), tokens(b))
    lm.step(b)
    torch.cuda.synchronize()
    with profile(activities=[ProfilerActivity.CUDA]) as prof:
        lm.step_prepare(list(range(b)), tokens(b))
        lm.step(b)
        torch.cuda.synchronize()
    if graphs is not None:
        lm.graphs[("step", b)] = graphs
    totals: dict[str, float] = {}
    for e in prof.key_averages():
        if e.device_time_total > 0:
            name = e.key.split("(")[0][:60]
            totals[name] = totals.get(name, 0.0) + e.device_time_total
    total = sum(totals.values())
    print(f"kernel share of an eager step at B={b} (total {total / 1e3:.2f} ms of kernel time):")
    for name, t in sorted(totals.items(), key=lambda kv: -kv[1])[:15]:
        print(f"  {100 * t / total:5.1f}%  {t / 1e3:7.3f} ms  {name}")


# ------------------------------------------------------------------------------------------------ TTFA
def ttfa(args) -> None:
    from zonos3 import Engine
    from zonos3.audio import read_wav
    from zonos3.stream import Audio, Done

    conc = [int(c) for c in args.concurrency.split(",")]
    engine = Engine.load(args.artifact, devices=[int(d) for d in args.devices.split(",")],
                         precision=args.precision, max_streams=max(conc), kv_pages=args.kv_pages)
    wave, sr = read_wav(args.voice)
    engine.register_voice("bench", engine.voice(wave, sr))
    text = ("The quick brown fox jumps over the lazy dog, and then it runs back home "
            "before the rain begins to fall.")[:100]
    try:
        for c in conc:
            results = []
            lock = threading.Lock()

            def one():
                t0 = time.monotonic()
                s = engine.speak(text, voices=("bench",))
                first = None
                samples = 0
                worst_lead = float("inf")
                for ev in s:
                    now = time.monotonic()
                    if isinstance(ev, Audio):
                        if first is None:
                            first = now
                        else:
                            worst_lead = min(worst_lead, samples / 44100 - (now - first))
                        samples += ev.pcm.numel()
                    elif isinstance(ev, Done):
                        break
                with lock:
                    results.append((first - t0, worst_lead, samples / 44100, time.monotonic() - t0))

            for _ in range(2):
                results.clear()
                threads = [threading.Thread(target=one) for _ in range(c)]
                t_all = time.monotonic()
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()
                wall = time.monotonic() - t_all
            tt = sorted(r[0] for r in results)
            p95 = tt[min(len(tt) - 1, int(round(0.95 * (len(tt) - 1))))]
            audio = sum(r[2] for r in results)
            print(f"concurrency {c:2d}: TTFA p50 {statistics.median(tt) * 1e3:6.0f} ms p95 {p95 * 1e3:6.0f} ms; "
                  f"min lead {min(r[1] for r in results):+.2f} s; RTF {wall / audio:.3f} "
                  f"({audio:.1f} s audio in {wall:.1f} s)")
    finally:
        engine.close()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--artifact", required=True)
    ap.add_argument("--devices", default="0")
    ap.add_argument("--precision", default="q8")
    ap.add_argument("--concurrency", default="1,4,8,16")
    ap.add_argument("--kv-pages", type=int, default=1024)
    ap.add_argument("--seconds", type=float, default=10)
    ap.add_argument("--voice", help="reference wav: also measure TTFA / lead / RTF through the engine")
    ap.add_argument("--tune-gemm", action="store_true")
    ap.add_argument("--tune-experts", action="store_true")
    args = ap.parse_args()
    device = torch.device("cuda", int(args.devices.split(",")[0]))
    torch.cuda.set_device(device)
    if args.tune_gemm or args.tune_experts:
        tuning = json.loads(TUNING.read_text())
        if args.tune_gemm:
            tuning["gemm"] = tune_gemm(device)
        if args.tune_experts:
            tuning["expert_fma_max_rows"] = tune_experts(device)
        TUNING.write_text(json.dumps(tuning, indent=1) + "\n")
        print(f"wrote {TUNING}")
        return
    with torch.inference_mode():
        lm_timings(args)
    if args.voice:
        gc.collect()                 # the timing LM (graphs hold reference cycles) before the engine loads
        torch.cuda.empty_cache()
        ttfa(args)


if __name__ == "__main__":
    main()
