# SPDX-License-Identifier: Apache-2.0
# Vendored from Zyphra/ZONOS3-Small-Modal (main): sglang_omni/models/zonos3/nvfp4_gptq.py;
# changes: updated imports to zonos3.nvfp4 and float8 torch.where compatibility on CPU.
"""GPTQ for NVFP4 experts: the same storage format as nvfp4.quantize_nvfp4, with the rounding error of each column
compensated in the columns not yet quantized, weighted by the calibration inputs' second moments (Frantar et al.,
2022).

For an expert matrix W [rows, columns] with inputs x (one per routed token), GPTQ minimizes sum_t g_t^2 |(W - Q) x_t|^2,
where g_t is the token's routing weight (the expert's output is scaled by it). Columns are quantized left to right;
each 16-column group takes its e4m3 block scale from the group's error-updated values (the same search as
quantize_nvfp4) when its first column comes up. All experts of a layer run as one batch.
"""

from __future__ import annotations

import glob
import os
from typing import Protocol

import torch

from zonos3.nvfp4 import (
    ABSOLUTE_MAXIMUM_FLOOR,
    E2M1_MAX,
    E4M3_MAX,
    GROUP_SIZE,
    SCALE_SEARCH_MULTIPLIERS,
    dequantize_nvfp4,
    e2m1_codes,
    e2m1_values,
    pack_codes,
    quantize_nvfp4,
)

# Columns quantized between two full updates of the remaining columns (GPTQ's lazy batch); a multiple of GROUP_SIZE.
LAZY_COLUMNS = 128
# Diagonal damping, as a fraction of the mean Hessian diagonal.
GATE_UP_DAMPING = 0.1
DOWN_DAMPING = 1.0
# Each failed Cholesky retry of an expert multiplies its damping by this factor.
DAMPING_RETRY_FACTOR = 10.0
# Floor of the plain cast's fit error in the down projection's error ratio.
FIT_ERROR_FLOOR = 1e-30


class ExpertInputTransform(Protocol):
    """Maps an expert's latent inputs [tokens, latent] to the inputs of its matrix."""

    def __call__(self, expert: int, inputs: torch.Tensor) -> torch.Tensor: ...


def group_scale(group: torch.Tensor, global_scale: torch.Tensor) -> torch.Tensor:
    """e4m3 block scale [experts, rows] of group [experts, rows, 16] with the least squared rounding error."""
    absolute_maximum = group.abs().amax(dim=-1)
    base_scale = absolute_maximum / E2M1_MAX / global_scale[:, None]
    best_scale = None
    best_error = None
    for multiplier in SCALE_SEARCH_MULTIPLIERS:
        candidate_scale = (
            (base_scale * multiplier).clamp(max=E4M3_MAX).to(torch.float8_e4m3fn)
        )
        effective_scale = candidate_scale.float() * global_scale[:, None]
        divisor_scale = torch.where(
            effective_scale > 0, effective_scale, torch.ones_like(effective_scale)
        )
        restored = (
            e2m1_values(e2m1_codes(group / divisor_scale[..., None]))
            * effective_scale[..., None]
        )
        error = (restored - group).square().sum(dim=-1)
        if best_error is None:
            best_scale, best_error = candidate_scale, error
        else:
            is_better = error < best_error
            best_scale = torch.where(
                is_better, candidate_scale.view(torch.uint8), best_scale.view(torch.uint8)
            ).view(torch.float8_e4m3fn)
            best_error = torch.where(is_better, error, best_error)
    return best_scale


def inverse_hessian_factor(
    hessian: torch.Tensor, damping_fraction: float
) -> torch.Tensor:
    """Upper Cholesky factor of the damped inverse Hessian, batched [experts, columns, columns] float32."""
    hessian = hessian.clone()
    diagonal = torch.diagonal(hessian, dim1=-2, dim2=-1)
    # A column no calibration input touches is quantized as is (no update flows through it).
    is_unused_column = diagonal <= 0
    diagonal[is_unused_column] = 1.0
    damping = damping_fraction * diagonal.mean(dim=-1, keepdim=True)
    diagonal += damping
    lower, failure_codes = torch.linalg.cholesky_ex(hessian)
    if bool((failure_codes != 0).any()):
        for expert in torch.nonzero(failure_codes).flatten().tolist():
            damping_multiplier = DAMPING_RETRY_FACTOR
            while True:
                retried_hessian = hessian[expert] + torch.eye(
                    hessian.shape[-1], device=hessian.device
                ) * (damping_multiplier * damping[expert])
                retried_lower, retry_status = torch.linalg.cholesky_ex(retried_hessian)
                if int(retry_status) == 0:
                    lower[expert] = retried_lower
                    break
                else:
                    damping_multiplier *= DAMPING_RETRY_FACTOR
    inverse = torch.cholesky_inverse(lower)
    return torch.linalg.cholesky(inverse, upper=True)


def gptq_nvfp4(
    weight: torch.Tensor, hessian: torch.Tensor, damping: float
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """weight [experts, rows, columns], hessian [experts, columns, columns] -> (packed, block_scale, global_scale)
    as quantize_nvfp4 returns them."""
    experts, rows, columns = weight.shape
    lazy = min(LAZY_COLUMNS, columns)
    assert columns % lazy == 0 and lazy % GROUP_SIZE == 0
    updated_weight = weight.float().clone()
    global_scale = updated_weight.abs().amax(dim=(1, 2)).clamp(
        min=ABSOLUTE_MAXIMUM_FLOOR
    ) / (E4M3_MAX * E2M1_MAX)
    factor = inverse_hessian_factor(hessian.float(), damping)
    codes = torch.empty(experts, rows, columns, dtype=torch.uint8, device=weight.device)
    block_scales = torch.empty(
        experts,
        rows,
        columns // GROUP_SIZE,
        dtype=torch.float8_e4m3fn,
        device=weight.device,
    )
    for start in range(0, columns, lazy):
        end = start + lazy
        block = updated_weight[:, :, start:end].clone()
        errors = torch.zeros_like(block)
        block_factor = factor[:, start:end, start:end]
        effective_scale = None
        for offset in range(lazy):
            column = start + offset
            if column % GROUP_SIZE == 0:
                group = block[:, :, offset : offset + GROUP_SIZE]
                scale = group_scale(group, global_scale)
                block_scales[:, :, column // GROUP_SIZE] = scale
                effective_scale = scale.float() * global_scale[:, None]
                effective_scale = torch.where(
                    effective_scale > 0,
                    effective_scale,
                    torch.ones_like(effective_scale),
                )
            values = block[:, :, offset]
            column_codes = e2m1_codes(values / effective_scale)
            codes[:, :, column] = column_codes
            restored = e2m1_values(column_codes) * effective_scale
            diagonal = block_factor[:, offset, offset]
            error = (values - restored) / diagonal[:, None]
            # Spread this column's error over the block's later columns.
            block[:, :, offset + 1 :] -= (
                error[:, :, None] * block_factor[:, None, offset, offset + 1 :]
            )
            errors[:, :, offset] = error
        updated_weight[:, :, end:] -= torch.bmm(errors, factor[:, start:end, end:])
    return pack_codes(codes), block_scales, global_scale


def routed_tokens(
    expert_ids: torch.Tensor, routing_weights: torch.Tensor, num_experts: int
) -> list[tuple[torch.Tensor, torch.Tensor]]:
    """For each expert, the indices of the tokens routed to it and their routing weights (float32)."""
    top_k = expert_ids.shape[1]
    flat_ids = expert_ids.flatten().long()
    flat_tokens = torch.arange(
        expert_ids.shape[0], device=expert_ids.device
    ).repeat_interleave(top_k)
    flat_weights = routing_weights.flatten().float()
    order = torch.argsort(flat_ids, stable=True)
    counts = torch.bincount(flat_ids, minlength=num_experts)
    expert_bounds = [0] + counts.cumsum(0).tolist()
    return [
        (
            flat_tokens[order[expert_bounds[expert] : expert_bounds[expert + 1]]],
            flat_weights[order[expert_bounds[expert] : expert_bounds[expert + 1]]],
        )
        for expert in range(num_experts)
    ]


def gated_activation(gate_up_output: torch.Tensor) -> torch.Tensor:
    """silu(gate) * up of a [tokens, 2 x intermediate] gate_up output (gate columns first)."""
    gate, up = gate_up_output.chunk(2, dim=-1)
    return torch.nn.functional.silu(gate) * up


def expert_hessians(
    inputs: torch.Tensor,
    routes: list[tuple[torch.Tensor, torch.Tensor]],
    width: int,
    transform: ExpertInputTransform | None = None,
) -> torch.Tensor:
    """Routing-weighted second moments [experts, width, width] float32 of each expert's matrix inputs:
    inputs [tokens, latent]; transform(expert, x) maps an expert's latent inputs to its matrix input
    (identity when None)."""
    hessians = torch.zeros(len(routes), width, width, device=inputs.device)
    for expert, (tokens, weights) in enumerate(routes):
        if tokens.numel() > 0:
            x = inputs[tokens].float()
            if transform is not None:
                x = transform(expert, x)
            weighted = x * weights[:, None]
            hessians[expert] = weighted.t() @ weighted / tokens.numel()
    return hessians


def weighted_error(
    weight: torch.Tensor, restored: torch.Tensor, hessian: torch.Tensor
) -> torch.Tensor:
    """Per expert trace((W - Q) H (W - Q)^T): the routing-weighted squared output error on the calibration inputs."""
    error = (weight.float() - restored).contiguous()
    return (torch.bmm(error, hessian) * error).sum(dim=(1, 2))


def pick_per_expert(
    weight: torch.Tensor,
    hessian: torch.Tensor,
    candidates: list[tuple[torch.Tensor, torch.Tensor, torch.Tensor]],
) -> tuple[
    tuple[torch.Tensor, torch.Tensor, torch.Tensor], torch.Tensor, list[torch.Tensor]
]:
    """Of several NVFP4 casts of weight, keep per expert the one with the least weighted output error; returns the
    chosen cast, the index chosen per expert and each candidate's per-expert error."""
    errors = [
        weighted_error(weight, dequantize_nvfp4(*cast, torch.float32), hessian)
        for cast in candidates
    ]
    choice = torch.stack(errors).argmin(dim=0)
    chosen: list[torch.Tensor] = []
    for part in range(3):
        selected = candidates[0][part]
        for index in range(1, len(candidates)):
            mask = (choice == index).view(-1, *([1] * (selected.dim() - 1)))
            option = candidates[index][part]
            if selected.dtype == torch.float8_e4m3fn:
                # torch.where has no float8 kernel; select the raw bytes.
                selected = torch.where(
                    mask, option.view(torch.uint8), selected.view(torch.uint8)
                ).view(torch.float8_e4m3fn)
            else:
                selected = torch.where(mask, option, selected)
        chosen.append(selected)
    return tuple(chosen), choice, errors


def moe_output(
    inputs: torch.Tensor,
    routes: list[tuple[torch.Tensor, torch.Tensor]],
    gate_up: torch.Tensor,
    down: torch.Tensor,
) -> torch.Tensor:
    """The experts' routing-weighted output [tokens, latent] float32 for float weights gate_up / down."""
    output = torch.zeros(inputs.shape[0], down.shape[1], device=inputs.device)
    for expert, (tokens, weights) in enumerate(routes):
        if tokens.numel() > 0:
            x = inputs[tokens].float()
            y = (
                gated_activation(x @ gate_up[expert].float().t())
                @ down[expert].float().t()
            )
            output.index_add_(0, tokens, y * weights[:, None])
    return output


def concatenate_captures(
    captures: list[dict[str, torch.Tensor]],
) -> dict[str, torch.Tensor]:
    """One {"x", "ids", "weights"} capture of several, concatenated along tokens."""
    return {
        name: torch.cat([capture[name] for capture in captures])
        for name in ("x", "ids", "weights")
    }


def load_calibration(
    directory: str | os.PathLike, layer: int, holdout_every: int
) -> tuple[dict[str, torch.Tensor], dict[str, torch.Tensor]]:
    """The captured (x, ids, weights) of one MoE layer, split into a fit set and every holdout_every-th capture."""
    paths = sorted(glob.glob(os.path.join(os.fspath(directory), f"L{layer:02d}", "*.pt")))
    assert paths, f"no calibration captures for layer {layer} in {directory}"
    fit_captures: list[dict[str, torch.Tensor]] = []
    held_captures: list[dict[str, torch.Tensor]] = []
    for index, path in enumerate(paths):
        capture = torch.load(path, weights_only=True)
        if index % holdout_every == holdout_every - 1:
            held_captures.append(capture)
        else:
            fit_captures.append(capture)
    return concatenate_captures(fit_captures), concatenate_captures(held_captures)


def held_relative_error(
    held_inputs: torch.Tensor,
    held_routes: list[tuple[torch.Tensor, torch.Tensor]],
    reference: torch.Tensor,
    reference_norm: float,
    cast_up: tuple[torch.Tensor, torch.Tensor, torch.Tensor],
    cast_down: tuple[torch.Tensor, torch.Tensor, torch.Tensor],
) -> float:
    """Relative error against reference of the held-out experts' output with the NVFP4 casts of gate_up and down."""
    output = moe_output(
        held_inputs,
        held_routes,
        dequantize_nvfp4(*cast_up, torch.float32),
        dequantize_nvfp4(*cast_down, torch.float32),
    )
    return (output - reference).norm().item() / max(reference_norm, 1e-30)


def gptq_layer(
    gate_up: torch.Tensor,
    down: torch.Tensor,
    fit: dict[str, torch.Tensor],
    held: dict[str, torch.Tensor],
    device: str | torch.device,
) -> tuple[dict[str, torch.Tensor], dict[str, torch.Tensor], dict[str, int | float]]:
    """GPTQ NVFP4 casts of one layer's experts (gate_up [experts, 2 x intermediate, latent] with gate rows first,
    down [experts, latent, intermediate]), each expert kept only where it beats the plain cast on the fit set's
    weighted error.

    The down projection's inputs are the activations of the already quantized gate_up, as at inference. Returns the
    gate_up cast, the down cast (each {"packed", "block_scale", "global_scale"}) and statistics, among them the
    relative error of the experts' summed output on the held-out tokens for the plain and the GPTQ cast.
    """
    num_experts = gate_up.shape[0]
    w13 = gate_up.to(device)
    w2 = down.to(device)
    x = fit["x"].to(device)
    routes = routed_tokens(
        fit["ids"].to(device), fit["weights"].to(device), num_experts
    )
    plain13 = quantize_nvfp4(w13)
    plain2 = quantize_nvfp4(w2)

    hessian13 = expert_hessians(x, routes, w13.shape[2])
    cast13, choice13, errors13 = pick_per_expert(
        w13, hessian13, [plain13, gptq_nvfp4(w13, hessian13, GATE_UP_DAMPING)]
    )
    del hessian13
    restored13 = dequantize_nvfp4(*cast13, torch.float32)
    hessian2 = expert_hessians(
        x,
        routes,
        w2.shape[2],
        lambda expert, inputs: gated_activation(inputs @ restored13[expert].t()),
    )
    cast2, choice2, errors2 = pick_per_expert(
        w2, hessian2, [plain2, gptq_nvfp4(w2, hessian2, DOWN_DAMPING)]
    )
    del hessian2

    held_x = held["x"].to(device)
    held_routes = routed_tokens(
        held["ids"].to(device), held["weights"].to(device), num_experts
    )
    reference = moe_output(held_x, held_routes, w13, w2)
    reference_norm = reference.norm().item()

    statistics: dict[str, int | float] = {
        "fit_tokens": int(x.shape[0]),
        "held_tokens": int(held_x.shape[0]),
        "held_relative_output_error_plain": held_relative_error(
            held_x, held_routes, reference, reference_norm, plain13, plain2
        ),
        "held_relative_output_error_gptq": held_relative_error(
            held_x, held_routes, reference, reference_norm, cast13, cast2
        ),
        "gate_up_experts_gptq": int(choice13.sum().item()),
        "down_experts_gptq": int(choice2.sum().item()),
        "gate_up_fit_error_ratio": (
            errors13[1].sum() / errors13[0].sum().clamp(min=FIT_ERROR_FLOOR)
        ).item(),
        "down_fit_error_ratio": (
            errors2[1].sum() / errors2[0].sum().clamp(min=FIT_ERROR_FLOOR)
        ).item(),
    }
    part_names = ("packed", "block_scale", "global_scale")
    return (
        {name: part.cpu() for name, part in zip(part_names, cast13)},
        {name: part.cpu() for name, part in zip(part_names, cast2)},
        statistics,
    )
