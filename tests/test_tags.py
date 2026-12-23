"""Request text cleaned of markup, bracket tags left as written (zonos3.tags)."""

from __future__ import annotations

import pytest

from zonos3.tags import normalize

# (input, text given to the model)
TRAINING = [
    ("Haha [laughs] okay.", "Haha [laughs] okay."),
    ("Well <laugh> sure.", "Well [Laughter] sure."),
    ("[sighs] Fine.", "[sighs] Fine."),
    ("[LAUGHING] no way", "[LAUGHING] no way"),
    ("*[gasps]* what", "[gasps] what"),
    ("[door slams] Who is there?", "[door slams] Who is there?"),
    ("[Illustration: a map] here", "[Illustration: a map] here"),
    ("[excited] Great!", "[excited] Great!"),
    ("[breath] So [calm neutral tone] yes [Whispering] ok", "[breath] So [calm neutral tone] yes [Whispering] ok"),
    ("[dog barking in the background] Hi", "[dog barking in the background] Hi"),
    ("I said **really** loud", "I said really loud"),
    ("<b>Bold</b> move", "Bold move"),
    ("Oh (laughs) no.", "Oh (laughs) no."),
    ("笑い声［笑］です", "笑い声[Laughter]です"),
    ("word<br>word", "word word"),
    ("[ ] gap", "gap"),
    ("[FF00FF]colored", "colored"),
    ("zero\u200bwidth", "zerowidth"),
    ("retard[s] edit", "retard[s] edit"),
    ("<um> well", "um well"),
    ("[speaker:2] Hi [pause:2] there.", "[speaker:2] Hi [pause:2] there."),
    ("[speaker 2]Hi", "[speaker 2]Hi"),
    ("[backchannel:speaker:1]", "[backchannel:speaker:1]"),
    ("[pause] and [pause:0.5]", "[pause] and [pause:0.5]"),
    ("<spk:1> hi", "hi"),
    ("risas [risas]", "risas [risas]"),
    ("<hestitaion> ok", "[Hesitation] ok"),
    ("[1] footnote", "[1] footnote"),
    ("a  \t b", "a b"),
]


@pytest.mark.parametrize("text,trained", TRAINING)
def test_matches_training(text, trained):
    assert normalize(text) == trained


def test_bracket_tags_pass_through():
    """Every tag of the training tag census reaches the model as typed, as on the sglang-omni server."""
    for tag in ("[Laughter]", "[laugh]", "[breath]", "[moan]", "[Whispering]", "[calm neutral tone]", "[softly]",
                "[heavy breathing]", "[Throat Clearing]", "[nvidia pronounced en vi dee uh]"):
        assert normalize(f"One {tag} two.") == f"One {tag} two."


def test_numbered_speaker_labels_are_kept():
    """Training drops these as unverified source labels; in a request they name speakers."""
    assert normalize("[Speaker 1] Hi [SPEAKER_2] yo [speaker_3] x [speaker1] z [Speaker A] y") == \
        "[speaker 1] Hi [speaker 2] yo [speaker 3] x [speaker 1] z y"
