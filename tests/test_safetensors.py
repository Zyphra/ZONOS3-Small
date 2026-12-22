"""zonos3.safetensors reads split across the reader pool and, to the GPU, the reused staging slots."""

from __future__ import annotations

import threading

import pytest
import torch

from zonos3 import safetensors


def test_read_splits_large_tensors_across_readers(tmp_path, monkeypatch):
    monkeypatch.setattr(safetensors, "_CHUNK_BYTES", 1 << 20)
    t = torch.randint(-2**31, 2**31 - 1, (5 * (1 << 18) + 7,), dtype=torch.int32)  # 6 chunks, the last one short
    safetensors.write(tmp_path / "a.safetensors", {"small": torch.arange(3.0), "t": t})
    with safetensors.open(tmp_path / "a.safetensors") as f:
        assert torch.equal(f.read("t"), t)
        assert torch.equal(f.read("small"), torch.arange(3.0))


def test_reads_work_again_after_the_readers_are_closed(tmp_path, monkeypatch):
    monkeypatch.setattr(safetensors, "_CHUNK_BYTES", 1 << 20)
    t = torch.arange(3 << 18, dtype=torch.int32)  # 3 chunks
    safetensors.write(tmp_path / "a.safetensors", {"t": t})
    with safetensors.open(tmp_path / "a.safetensors") as f:
        f.read("t")
        safetensors.close_readers()
        assert not [th for th in threading.enumerate() if th.name.startswith("zonos3-read")]
        assert torch.equal(f.read("t"), t)
    safetensors.close_readers()


@pytest.mark.gpu
def test_read_into_cycles_the_staging_slots(tmp_path):
    t = torch.randint(-2**31, 2**31 - 1, (5 * (1 << 20) + 3,), dtype=torch.int32)
    safetensors.write(tmp_path / "a.safetensors", {"t": t})
    staging = torch.empty(safetensors._SLOTS << 16, dtype=torch.uint8, pin_memory=True)  # 64 KiB slots: 321 chunks
    dst = torch.empty_like(t, device="cuda")
    with safetensors.open(tmp_path / "a.safetensors") as f:
        f.read_into("t", dst, staging)
    assert torch.equal(dst.cpu(), t)


def test_float8_e4m3_round_trip(tmp_path):
    t = torch.linspace(-20.0, 20.0, 257).to(torch.float8_e4m3fn)
    safetensors.write(tmp_path / "fp8.safetensors", {"scale": t})
    with safetensors.open(tmp_path / "fp8.safetensors") as f:
        got = f.read("scale")
    assert got.dtype == torch.float8_e4m3fn
    assert torch.equal(got.view(torch.uint8), t.view(torch.uint8))


@pytest.mark.gpu
def test_float8_e4m3_read_into_gpu(tmp_path):
    t = torch.linspace(-20.0, 20.0, 4096).to(torch.float8_e4m3fn)
    safetensors.write(tmp_path / "fp8.safetensors", {"scale": t})
    dst = torch.empty_like(t, device="cuda")
    with safetensors.open(tmp_path / "fp8.safetensors") as f:
        f.read_into("scale", dst)
    assert torch.equal(dst.cpu().view(torch.uint8), t.view(torch.uint8))
