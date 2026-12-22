"""Decoder goldens from the ORIGINAL codec code: waveforms of the release decoder (iSTFT head ``full_mr``) for a few clips.

Runs ``istft_head_a_20261002.model.ISTFTCodec`` (the training/deployment model of the release decoder: quantizer, stages
decoder.0-8 and the multi-resolution iSTFT head, then the 44160 -> 44100 Hz resampler) from the codec package sources,
with the release weights. It needs the package's environment (dac, audiotools), e.g. the s1_s2_dac venv:

    srun -p dev --gres=gpu:h100:1 --mem=64G /data/groups/audio/gabriel/s1_s2_dac/.venv/bin/python \
        tools/make_codec_goldens.py --package P --release R --out tests/goldens/codec

Needs a GPU with about 6 GB free (fp32 weights, bf16 autocast as the original runs on CUDA). Codes come from the encoder
goldens ``<out>/encoder_codes.pt`` (original encoder on ``P/source/audio_examples.pt``) when present, else from seeded
random codes. Writes ``<out>/decoder_golden.pt``:
``{"codes": int16 [B, 10, T], "frames": [T_b], "wave": float32 [B, T*2940] (original, bf16 autocast, no headroom gain),
"wave_fp32": same in float32 without autocast (TF32 off), "source": "encoder_codes" | "random"}``; rows shorter than T
are right-padded with code 0 and their waveforms with zeros (each row is decoded alone at its own length).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import torch

DEFAULT_PACKAGE = (
    "/data/groups/audio/gabriel/s1_s2_dac/downstream/campaigns/opus_dual_finished_50k_20260912/packages/"
    "3n_600k_sched600k_r4096"
)
DEFAULT_RELEASE = "/data/groups/audio/gabriel/hf_release_zonos3mini_20261020"
DEFAULT_HEAD_REPO = "/data/groups/audio/gabriel/s1_s2_dac"
SAMPLES_PER_FRAME = 2940


def load_codes(out: Path, entries: list[int], frames: int) -> tuple[list[torch.Tensor], str]:
    encoder_codes = out / "encoder_codes.pt"
    if encoder_codes.exists():
        stored = torch.load(encoder_codes, map_location="cpu", weights_only=True)
        return [stored["codes"][i].to(torch.int16) for i in entries], "encoder_codes"
    generator = torch.Generator().manual_seed(1234)
    return [
        torch.randint(0, 4096, (10, max(frames - 7 * i, 1)), generator=generator, dtype=torch.int16)
        for i in range(len(entries))
    ], "random"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--package", default=DEFAULT_PACKAGE)
    parser.add_argument("--release", default=DEFAULT_RELEASE)
    parser.add_argument("--head-repo", default=DEFAULT_HEAD_REPO, help="parent of istft_head_a_20261002 (model code)")
    parser.add_argument("--out", default="tests/goldens/codec")
    parser.add_argument("--entries", default="0,1,5,6",
                        help="entries of encoder_codes.pt (two 67-frame clips, a 16-frame and a 2-frame one)")
    parser.add_argument("--frames", type=int, default=64, help="frames of the random-code fallback")
    parser.add_argument("--device", default="cuda:0")
    args = parser.parse_args()

    sys.path[:0] = [str(Path(args.package) / "source"), args.head_repo]
    from istft_head_a_20261002.model import ISTFTCodec  # noqa: PLC0415 - original code, found on sys.path above

    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    release = Path(args.release)
    head = torch.load(release / "autoencoder/heads/full_mr/step_0050000.pt", map_location="cpu", mmap=True,
                      weights_only=False)
    generator = torch.load(release / "autoencoder/generator.pt", map_location="cpu", mmap=True, weights_only=True)
    cfg = head["config"]
    assert generator["config"]["model"] == cfg["model"]
    model = ISTFTCodec(cfg["model"], cfg["head"])
    model.load_pretrained(generator["generator"])
    model.load_trainable_state_dict(head["trainable"])
    del generator, head
    model = model.train(False).to(args.device)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    codes, source = load_codes(out, [int(i) for i in args.entries.split(",")], args.frames)
    longest = max(c.shape[1] for c in codes)
    waves, waves_fp32 = [], []
    with torch.inference_mode():
        for clip in codes:
            batch = clip.long()[None].to(args.device)
            waves.append(model(batch)[0, 0].float().cpu())
            # Same model without autocast: the float32 reference the bf16 deployment approximates.
            latent = model.latent(batch)
            x = latent
            for stage in model.stages:
                x = stage(x)
            internal = model.head(x)
            waves_fp32.append(model.to_external(internal.float())[0, 0, : batch.shape[-1] * SAMPLES_PER_FRAME].cpu())

    def pad(rows, width):
        return torch.stack([torch.nn.functional.pad(r, (0, width - r.shape[-1])) for r in rows])

    golden = {
        "codes": pad(codes, longest),
        "frames": [c.shape[1] for c in codes],
        "wave": pad(waves, longest * SAMPLES_PER_FRAME),
        "wave_fp32": pad(waves_fp32, longest * SAMPLES_PER_FRAME),
        "source": source,
    }
    torch.save(golden, out / "decoder_golden.pt")
    snr = 10 * torch.log10(golden["wave_fp32"].pow(2).sum() / (golden["wave"] - golden["wave_fp32"]).pow(2).sum())
    print(f"wrote {out / 'decoder_golden.pt'}: {len(codes)} clips from {source}, frames {golden['frames']}, "
          f"bf16-autocast vs fp32 SNR {float(snr):.1f} dB")


if __name__ == "__main__":
    main()
