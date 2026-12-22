"""Request tags respelled as the training loader spelled them (zonos3.tags vs lingua transcript_tags)."""

from __future__ import annotations

import pytest

from zonos3.tags import normalize

# (input, output of the training code's normalize_transcript_tags, 2026-12-17)
TRAINING = [
    ("Haha [laughs] okay.", "Haha [Laughter] okay."),
    ("Well <laugh> sure.", "Well [Laughter] sure."),
    ("[sighs] Fine.", "[Sigh] Fine."),
    ("[LAUGHING] no way", "[Laughter] no way"),
    ("*[gasps]* what", "[Gasp] what"),
    ("[door slams] Who is there?", "[Door Slams] Who is there?"),
    ("[Illustration: a map] here", "[Illustration: a map] here"),
    ("[excited] Great!", "[Excited] Great!"),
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
    ("[pause] and [pause:0.5]", "[Pause] and [pause:0.5]"),
    ("<spk:1> hi", "hi"),
    ("risas [risas]", "risas [Laughter]"),
    ("<hestitaion> ok", "[Hesitation] ok"),
    ("[1] footnote", "[1] footnote"),
    ("a  \t b", "a b"),
]


@pytest.mark.parametrize("text,trained", TRAINING)
def test_matches_training(text, trained):
    assert normalize(text) == trained


def test_numbered_speaker_labels_are_kept():
    """Training drops these as unverified source labels; in a request they name speakers."""
    assert normalize("[Speaker 1] Hi [SPEAKER_2] yo [speaker_3] x [speaker1] z [Speaker A] y") == \
        "[speaker 1] Hi [speaker 2] yo [speaker 3] x [speaker 1] z y"
