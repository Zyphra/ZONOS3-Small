"""Spoken-form normalization of speech input (zonos3.textnorm)."""

from __future__ import annotations

import pytest

from zonos3.textnorm import language_code, normalize


def test_tags_kept_while_text_is_normalized():
    text = "[speaker:1] It costs $5. [pause:0.5s] Bye, Dr. Smith! [backchannel:speaker:2] Yes."
    assert normalize(text, "en") == ("[speaker:1] It costs five dollars. [pause:0.5s] Bye, doctor Smith! "
                                     "[backchannel:speaker:2] Yes.")


@pytest.mark.parametrize("given, code", [("de", "de"), ("German", "de"), ("pt-BR", "pt"), ("zh_CN", "zh"),
                                         ("Norwegian Bokmål", "nb"), (None, None), ("", None), ("Auto", None)])
def test_language_code(given, code):
    assert language_code(given) == code


def test_unsupported_language():
    with pytest.raises(ValueError, match="unsupported language 'Klingon'"):
        language_code("Klingon")
