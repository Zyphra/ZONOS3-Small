"""zonos3.hub: local directories vs Hugging Face repos, native vs Transformers format."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from zonos3.hub import (DEFAULT_REPO_ID, EXPERT_FILES, NATIVE_FOLDER, SHARED_FILES, is_hf_repo_id, required_files,
                        resolve_artifact)


def _populate(root: Path, files: tuple[str, ...]) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    for name in files:
        (root / name).write_bytes(b"x")
    return root


def _transformers_dir(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "config.json").write_text(json.dumps({"model_type": "zonos3_small"}))
    return root


def test_is_hf_repo_id():
    assert is_hf_repo_id(DEFAULT_REPO_ID)
    assert is_hf_repo_id("org-1/model_v2.0")
    assert not is_hf_repo_id(Path("Zyphra/ZONOS3-Small"))
    assert not is_hf_repo_id("/abs/path")
    assert not is_hf_repo_id("./rel/path")
    assert not is_hf_repo_id("../up/path")
    assert not is_hf_repo_id("~/cached/model")
    assert not is_hf_repo_id("localdir")
    assert not is_hf_repo_id("a/b/c")


def test_required_files():
    q8 = required_files("q8")
    assert set(SHARED_FILES).issubset(q8)
    assert EXPERT_FILES["q8"] in q8 and EXPERT_FILES["bf16"] not in q8

    bf16 = required_files("bf16")
    assert set(SHARED_FILES).issubset(bf16)
    assert EXPERT_FILES["bf16"] in bf16 and EXPERT_FILES["q8"] not in bf16

    nvfp4 = required_files("nvfp4")
    assert set(SHARED_FILES).issubset(nvfp4)
    assert EXPERT_FILES["nvfp4"] in nvfp4 and EXPERT_FILES["q8"] not in nvfp4 and EXPERT_FILES["bf16"] not in nvfp4

    with pytest.raises(ValueError, match="unsupported precision"):
        required_files("fp8")


def test_resolve_local_native_dir_skips_hub(tmp_path):
    art = tmp_path / "artifact"
    art.mkdir()
    with patch("huggingface_hub.snapshot_download") as dl:
        assert resolve_artifact(art, precision="q8") == art
        assert resolve_artifact(str(art), precision="bf16") == art
        dl.assert_not_called()


def test_resolve_local_transformers_dir_converts(tmp_path):
    src = _transformers_dir(tmp_path / "hf")
    with patch("huggingface_hub.snapshot_download") as dl, \
            patch("zonos3.convert.from_transformers", return_value=tmp_path / "native") as conv:
        assert resolve_artifact(src, precision="bf16") == tmp_path / "native"
    conv.assert_called_once_with(src, precision="bf16")
    dl.assert_not_called()


def test_resolve_missing_local_path_raises(tmp_path):
    missing = tmp_path / "does-not-exist"
    with patch("huggingface_hub.snapshot_download") as dl:
        with pytest.raises(FileNotFoundError, match="artifact directory not found"):
            resolve_artifact(str(missing))
        with pytest.raises(FileNotFoundError, match="artifact directory not found"):
            resolve_artifact(Path("Zyphra/ZONOS3-Small"))
        dl.assert_not_called()


@pytest.mark.parametrize("precision,other", [("q8", "bf16"), ("bf16", "q8"), ("nvfp4", "q8")])
def test_resolve_hf_downloads_the_native_folder_for_one_precision(tmp_path, precision, other):
    snap = tmp_path / f"snap_{precision}"
    _populate(snap / NATIVE_FOLDER, required_files(precision))
    calls = []

    def fake_download(*, repo_id, revision, allow_patterns):
        calls.append((repo_id, revision, allow_patterns))
        return str(snap)

    with patch("huggingface_hub.snapshot_download", side_effect=fake_download):
        got = resolve_artifact(DEFAULT_REPO_ID, precision=precision, revision="rev-1")

    assert got == snap / NATIVE_FOLDER
    assert len(calls) == 1
    repo_id, revision, allow = calls[0]
    assert repo_id == DEFAULT_REPO_ID and revision == "rev-1"
    assert f"{NATIVE_FOLDER}/{EXPERT_FILES[precision]}" in allow
    assert f"{NATIVE_FOLDER}/{EXPERT_FILES[other]}" not in allow
    assert all(f"{NATIVE_FOLDER}/{name}" in allow for name in SHARED_FILES)


def test_resolve_hf_incomplete_native_folder_raises(tmp_path):
    snap = tmp_path / "snap"
    _populate(snap / NATIVE_FOLDER, ("config.json",))
    with patch("huggingface_hub.snapshot_download", return_value=str(snap)):
        with pytest.raises(FileNotFoundError, match="lm_experts_q8.safetensors") as exc:
            resolve_artifact(DEFAULT_REPO_ID, precision="q8")
    assert "tokenizer.json" in str(exc.value)


def test_resolve_hf_transformers_only_repo_converts(tmp_path):
    empty, hf = tmp_path / "native_snap", _transformers_dir(tmp_path / "hf_snap")
    empty.mkdir()
    with patch("huggingface_hub.snapshot_download", side_effect=[str(empty), str(hf)]) as dl, \
            patch("zonos3.convert.from_transformers", return_value=tmp_path / "native") as conv:
        assert resolve_artifact(DEFAULT_REPO_ID, precision="q8") == tmp_path / "native"
    assert dl.call_count == 2 and "model*.safetensors" in dl.call_args.kwargs["allow_patterns"]
    conv.assert_called_once_with(hf, precision="q8")


def test_resolve_hf_repo_with_neither_format_raises(tmp_path):
    (tmp_path / "README.md").write_text("# ZONOS3-Small\n")
    with patch("huggingface_hub.snapshot_download", return_value=str(tmp_path)):
        with pytest.raises(FileNotFoundError, match="neither"):
            resolve_artifact(DEFAULT_REPO_ID)
