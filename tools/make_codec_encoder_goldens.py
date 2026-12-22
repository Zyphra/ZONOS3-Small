"""Goldens of the original Zonos3 codec encoder (the campaign package's hybrid_adapter path) for tests/test_codec_encoder.py.

Runs the package's own code (``<package>/source`` on sys.path: MossCodec, SemanticTeacher, the training
Wav2Vec2BertFeaturePreprocessor and IndependentBatcher), so it needs the package's environment (dac, audiotools,
transformers, torchaudio), e.g. ``/data/groups/audio/gabriel/s1_s2_dac/.venv/bin/python``, and a whole GPU:

    srun -p dev --gres=gpu:h100:1 --mem=64G /data/groups/audio/gabriel/s1_s2_dac/.venv/bin/python \
        tools/make_codec_encoder_goldens.py --out tests/goldens/codec

Writes
  encoder_codes.pt   {"codes": [int16 (10, T_i)], "clips": [int], "samples": [int], "starts": [int]}: codes of
                     waveform audio_examples.pt["audio"][clip, 0] tiled to `samples` samples from `starts`, encoded
                     by MossAutoencoder.encode (20 s lanes, 10 s context, batch 4, eager);
  encoder_latents.pt {"clips": [int], "latents": [f32 (1024, T_i)]}: the acoustic encoder's latent of each whole
                     example (its zero-padded 20 s lane, bf16 autocast) before quantization;
  encoder_teacher.pt {"clips", "features": [f32 (999, 160)], "hidden": [f32 (999, 1024)]}: the training filterbank
                     of a clip's zero-padded 20 s lane and the teacher's last_hidden_state under bf16 autocast.
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path
from types import SimpleNamespace

PACKAGE = (
    "/data/groups/audio/gabriel/s1_s2_dac/downstream/campaigns/opus_dual_finished_50k_20260912/packages/"
    "3n_600k_sched600k_r4096"
)
SAMPLE_RATE = 44100
LANE_SAMPLES = 300 * 2940
# (clip index, start sample, samples): the five examples whole, a 1 s and a one-sample-past-a-frame clip, and a 31 s
# tiling that spans two lanes.
CLIPS = [(0, 0, None), (1, 0, None), (2, 0, None), (3, 0, None), (4, 0, None), (1, 1000, 44117), (3, 0, 2941),
         (2, 0, 31 * SAMPLE_RATE + 17)]
TEACHER_CLIPS = [0, 2]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--package", default=PACKAGE)
    parser.add_argument("--out", default="tests/goldens/codec")
    args = parser.parse_args()
    package = Path(args.package)
    sys.path.insert(0, str(package / "source"))

    import numpy as np
    import torch
    import torch.nn.functional as F
    from data_processing.independent_batcher import IndependentBatcher
    from hybrid10_dual_encoding.inference import extract_ssl
    from hybrid10_dual_encoding.model import MossCodec
    from hybrid_adapter import MossAutoencoder
    from s1dac.losses import SemanticTeacher
    from s1dac.same_data.npy_ogg_dataset import Wav2Vec2BertFeaturePreprocessor

    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    device = torch.device("cuda", 0)
    torch.cuda.set_device(device)

    # MossAutoencoder.__init__ without its validation pass (it writes reports into the package): same model, teacher,
    # resampler and batcher; the acoustic encoder runs eagerly (the package asserts graph == eager).
    adapter = MossAutoencoder.__new__(MossAutoencoder)
    receipt_state = torch.load(package / "checkpoints/generator.pt", map_location="cpu", weights_only=True, mmap=True)
    config = receipt_state["config"]["model"]
    model = MossCodec(config)
    model.load_state_dict(receipt_state["generator"], strict=True, assign=True)
    model.eval().requires_grad_(False)
    adapter.resample = model.to_internal.cpu()
    del model.decoder, model.to_external, model.to_internal
    adapter.model = model.to(device)
    adapter.teacher = (
        SemanticTeacher(str(package / "checkpoints/teacher"), layer=receipt_state["config"]["teacher"]["layer"],
                        dtype=torch.bfloat16)
        .to(device)
        .eval()
        .requires_grad_(False)
    )
    adapter.device = device
    adapter.receipt = {"step": receipt_state["step"]}
    adapter.codebook_sizes = [config["semantic_codebook_size"]] + [config["residual_codebook_size"]] * 9
    adapter.optimized = None
    del receipt_state
    adapter.packer = IndependentBatcher(
        torch=torch, device=device, sample_rate=44160, hop_length=2944, feature_dim=10, prepare=adapter._prepare,
        run=adapter._run, batch_size=4, chunk_seconds=20.0, continuation_context_seconds=10.0, window=32,
        output_dtype=np.int16, label="goldens", input_dtype=torch.float32, input_channels=2,
    )

    examples = torch.load(package / "source/audio_examples.pt", map_location="cpu", weights_only=True)
    assert examples["sample_rate"] == SAMPLE_RATE
    audio = examples["audio"][:, 0]

    codes, clips, samples, starts = [], [], [], []
    with torch.inference_mode():
        for clip, start, length in CLIPS:
            wave = audio[clip, start:]
            length = wave.shape[-1] if length is None else length
            wave = wave.repeat(math.ceil(length / wave.shape[-1]))[:length]
            output = adapter.encode(wave[None].numpy().copy(), SAMPLE_RATE)
            assert output.shape == (math.ceil(length / 2940), 10), output.shape
            codes.append(torch.from_numpy(np.ascontiguousarray(output.T)).to(torch.int16))
            clips.append(clip)
            samples.append(length)
            starts.append(start)
            print(f"clip {clip} start {start} samples {length}: {output.shape[0]} frames", flush=True)

        # The acoustic latent of each whole example's zero-padded lane (MossAutoencoder._dual's model.encoder call
        # under bf16 autocast, the lane repeated over the batch of 4).
        latents = []
        for clip in range(audio.shape[0]):
            prepared = adapter._prepare(audio[clip][None].numpy().copy(), SAMPLE_RATE)
            frames = prepared.shape[-1] // 2944
            lane = F.pad(prepared, (0, adapter.packer.chunk_samples - prepared.shape[-1])).repeat(4, 1, 1).to(device)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                latent = adapter.model.encoder(lane[:, 0:1].contiguous())
            latents.append(latent[0, :, :frames].float().cpu())

        preprocessor = Wav2Vec2BertFeaturePreprocessor(SAMPLE_RATE)
        features, hidden = [], []
        for clip in TEACHER_CLIPS:
            lane = F.pad(audio[clip], (0, LANE_SAMPLES - audio.shape[-1]))
            info: dict = {}
            preprocessor(lane[None], info)
            assert bool(info["w2v_bert_attention_mask"].all())
            features.append(info["w2v_bert_input_features"].float().clone())
            with torch.autocast("cuda", dtype=torch.bfloat16):
                states = extract_ssl(lane[None, None].to(device), adapter.teacher)
            hidden.append(states[0].float().cpu())
            print(f"teacher clip {clip}: features {tuple(features[-1].shape)} hidden {tuple(hidden[-1].shape)}",
                  flush=True)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    torch.save({"codes": codes, "clips": clips, "samples": samples, "starts": starts}, out / "encoder_codes.pt")
    torch.save({"clips": list(range(audio.shape[0])), "latents": latents}, out / "encoder_latents.pt")
    torch.save({"clips": TEACHER_CLIPS, "features": features, "hidden": hidden}, out / "encoder_teacher.pt")


if __name__ == "__main__":
    main()
