"""ASR / TTS round-trip evaluation against the reference build's per-utterance results.

    python tools/eval_asr.py --artifact A --manifest M.jsonl --reference-results DIR --limit 300
    python tools/eval_asr.py --artifact A --manifest RESULTS/tts/zero_shot/en/records.jsonl --tts-roundtrip

Scores our hypotheses and the reference build's ``hyp`` for the same uids with one normaliser (lower-case,
punctuation stripped; characters for zh/ja).
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

CHAR_LANGS = {"zh", "ja", "ko", "th"}


def normalise(text: str, lang: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text).lower()
    text = "".join(" " if unicodedata.category(c)[0] in "PS" else c for c in text)
    if lang in CHAR_LANGS:
        return [c for c in text if not c.isspace()]
    return text.split()


def edits(ref: list[str], hyp: list[str]) -> int:
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        cur = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r != h))
        prev = cur
    return prev[-1]


def rate(pairs: list[tuple[str, str]], lang: str) -> float:
    e = n = 0
    for ref, hyp in pairs:
        r = normalise(ref, lang)
        e += edits(r, normalise(hyp, lang))
        n += len(r)
    return 100.0 * e / max(n, 1)


def load_manifest(path: str, limit: int | None) -> list[dict]:
    rows = [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]
    return rows[:limit] if limit else rows


def transcribe_all(engine, rows: list[dict], clients: int) -> tuple[dict[str, str], float, float]:
    """``clients`` concurrent clients, each decoding its file, transcribing and waiting for the text (as server
    requests would); wall time covers decoding."""
    from concurrent.futures import ThreadPoolExecutor

    from zonos3.audio import decode_any

    def one(row):
        wave, sr = decode_any(Path(row["audio"]).read_bytes())
        return row["uid"], engine.transcribe(wave, sr).text().strip(), wave.shape[-1] / sr

    t0 = time.monotonic()
    with ThreadPoolExecutor(clients) as pool:
        results = list(pool.map(one, rows))
    return {uid: hyp for uid, hyp, _ in results}, time.monotonic() - t0, sum(s for *_, s in results)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--artifact", required=True)
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--reference-results", help="directory with <dataset>.jsonl of the reference build")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--devices", default="0")
    ap.add_argument("--precision", default="q8")
    ap.add_argument("--batch", type=int, default=16, help="concurrent requests")
    ap.add_argument("--tts-roundtrip", action="store_true",
                    help="manifest = the reference build's TTS records.jsonl (text, prompt_wav, wav)")
    ap.add_argument("--out", help="write per-utterance results (jsonl)")
    args = ap.parse_args()

    from zonos3 import Engine

    rows = load_manifest(args.manifest, args.limit)
    lang = rows[0].get("lang", "en")
    engine = Engine.load(args.artifact, devices=[int(d) for d in args.devices.split(",")],
                         precision=args.precision, max_queue=max(64, args.batch))
    try:
        if args.tts_roundtrip:
            roundtrip(engine, rows, lang, args)
            return
        hyps, wall, audio_s = transcribe_all(engine, rows, args.batch)
        ours = [(r["text"], hyps[r["uid"]]) for r in rows]
        print(f"ours: {rate(ours, lang):.2f}% over {len(rows)} utterances, RTF {wall / audio_s:.4f}")
        if args.reference_results:
            dataset = Path(args.manifest).parent.name
            ref = {}
            for line in (Path(args.reference_results) / f"{dataset}.jsonl").read_text().splitlines():
                d = json.loads(line)
                ref[d["uid"]] = d["hyp"]
            common = [r for r in rows if r["uid"] in ref]
            print(f"reference build: {rate([(r['text'], ref[r['uid']]) for r in common], lang):.2f}% "
                  f"over the same {len(common)} utterances")
            print(f"ours on those:   {rate([(r['text'], hyps[r['uid']]) for r in common], lang):.2f}%")
        if args.out:
            with open(args.out, "w") as f:
                for r in rows:
                    f.write(json.dumps({"uid": r["uid"], "ref": r["text"], "hyp": hyps[r["uid"]]},
                                       ensure_ascii=False) + "\n")
    finally:
        engine.close()


def roundtrip(engine, rows: list[dict], lang: str, args) -> None:
    """Synthesize each record's text in its prompt voice, transcribe ours and the reference build's wav with our ASR."""
    from zonos3.audio import decode_any

    ours, theirs, lengths, short, seconds = [], [], [], 0, 0.0
    for i in range(0, len(rows), args.batch):
        chunk = rows[i:i + args.batch]
        streams = []
        for r in chunk:
            wave, sr = decode_any(Path(r["prompt_wav"]).read_bytes())
            streams.append(engine.speak(r["text"], voices=(engine.voice(wave, sr),)))
        clips = [s.audio() for s in streams]
        for r, pcm in zip(chunk, clips):
            seconds += pcm.numel() / 44100
            short += pcm.numel() / 44100 < 0.4 * len(r["text"]) / 15
        ours_s = [engine.transcribe(pcm, 44100) for pcm in clips]
        ref_s = []
        for r in chunk:
            if r.get("wav"):
                wave, sr = decode_any(Path(r["wav"]).read_bytes())
                ref_s.append((r, engine.transcribe(wave, sr)))
        ours += [(r["text"], s.text().strip()) for r, s in zip(chunk, ours_s)]
        theirs += [(r["text"], s.text().strip()) for r, s in ref_s]
        lengths += [pcm.numel() / 44100 for pcm in clips]
    print(f"round trip: ours {rate(ours, lang):.2f}% over {len(ours)} texts (mean {seconds / max(len(ours), 1):.2f} s, "
          f"{short} clip(s) shorter than 40% of len(text)/15 s)")
    if theirs:
        print(f"reference build wavs, same ASR: {rate(theirs, lang):.2f}% over {len(theirs)} texts")
    if args.out:
        ref_hyp = {t: h for t, h in theirs}
        with open(args.out, "w") as f:
            for r, (t, h), sec in zip(rows, ours, lengths):
                f.write(json.dumps({"uid": r["uid"], "text": t, "ours": h, "seconds": round(sec, 2),
                                    "ours_rate": rate([(t, h)], lang), "reference_hyp": ref_hyp.get(t)},
                                   ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
