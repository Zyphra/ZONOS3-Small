from __future__ import annotations

import os
from pathlib import Path

import pytest
import torch

GOLDENS = Path(__file__).parent / "goldens"


def pytest_addoption(parser):
    parser.addoption("--artifact", default=None, help="converted full-size artifact directory")
    parser.addoption("--precision", default=None, help="LM expert precision (q8, bf16, nvfp4)")


@pytest.fixture(scope="session")
def device():
    if not torch.cuda.is_available():
        pytest.skip("needs a CUDA device")
    dev = torch.device(os.environ.get("Z3_TEST_DEVICE", "cuda:0"))
    if torch.cuda.get_device_capability(dev) != (9, 0):
        pytest.skip("needs an SM90 device")
    torch.cuda.set_device(dev)
    return dev


def bf16_ulp(x: torch.Tensor) -> torch.Tensor:
    """One bf16 unit in the last place at the magnitude of ``x``."""
    e = torch.floor(torch.log2(x.float().abs().clamp_min(2.0**-126)))
    return torch.exp2(e - 7)


def assert_ulps(out: torch.Tensor, ref: torch.Tensor, ulps: float, floor: float | None = None):
    """max |out - ref| <= ulps * ulp(ref) + floor, elementwise.

    ``floor`` (default ``2**-14 * max|ref|``) absorbs fp32 summation-order noise on
    results near zero, where one bf16 ulp is smaller than that noise.
    """
    err = (out.float() - ref.float()).abs()
    if floor is None:
        floor = 2.0**-14 * float(ref.float().abs().max())
    tol = ulps * bf16_ulp(ref) + floor
    bad = err > tol
    assert not bad.any(), (
        f"{int(bad.sum())} of {bad.numel()} elements beyond {ulps} ulps; "
        f"worst err {float(err.max()):.4g} at ref {float(ref.flatten()[err.flatten().argmax()]):.4g}"
    )
