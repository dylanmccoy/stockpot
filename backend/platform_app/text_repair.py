"""Repair text that a site wrote wrongly into its page: codes, letters in the wrong encoding and odd brackets.

Each repair needs a mark that right text does not have. Never save it for text that a person typed or pasted as plain text.
"""

import html
import re

# A code that is still there after the markup was read was written twice. "&lt;" stays, so no markup can come back.
CODE = re.compile(r"&(?!(?:lt|gt|#0*(?:60|62)|#x0*3[ce]);)(?:[a-z][a-z0-9]{1,30}|#[0-9]{1,7}|#x[0-9a-f]{1,6});", re.I)
# UTF-8 that was read as Windows-1252: "Â¼" for "¼", "Ã©" for "é" and "â€™" for "’".
SECOND = "\u0080-\u00bf€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"
WRONG_LETTER = re.compile(f"[ÂÃ][{SECOND}]|â[{SECOND}]{{2}}")
DOUBLED = re.compile(r"\(\(([^()]*)\)\)")
# A site puts its note in brackets with the comma that stood before it: "1 onion (, chopped)". A number stays as it is.
NOTE = re.compile(r"(?<=[^\s,])[\s,]*+\(\s*+[,;]\s*+(?=[^\W\d¼-¾⅐-⅞])([^()]*+(?:\([^()]*+\)[^()]*+)*+)\)\s*+\Z")
NOTHING = re.compile(r"(?<=\S)[^\S\n]*+\((?:[^\S\n]|,)*+\)")
GAP = re.compile(r"[^\S\n]{9,}")
# Not U+FEFF, which counts as a character of its line in a benchmark case.
UNSEEN = re.compile("[\u00ad\u200b\u2060]")
# An emoji in JSON is two codes, as in "\ud83c\udf70". The first group is backslashes that stand for themselves.
EMOJI_CODES = re.compile(r"(?<!\\)((?:\\\\)*+)(?:(\\u[dD][89abAB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2})|\\u[dD][89a-fA-F][\da-fA-F]{2})")


def _letter(found):
    try:
        return "".join(chr(ord(char)) if ord(char) < 256 else char.encode("cp1252").decode("latin-1")
                       for char in found[0]).encode("latin-1").decode("utf-8")
    except UnicodeError:
        return found[0]


def _code(found):
    text = html.unescape(found[0]).replace("\xa0", " ")
    return found[0] if "<" in text or ">" in text else text


def without_half_emoji(html):
    """The page with `?` for each code in its data that is only half of an emoji. JSON can hold one, but no file or
    database can, and some parsers fail on it."""
    return EMOJI_CODES.sub(lambda found: found[0] if found[2] else found[1] + "?", html)


def seen(text):
    """The text without characters that nobody can see."""
    return UNSEEN.sub("", text)


def with_plain_notes(text):
    """The text with "onion, chopped" for "onion (, chopped)". The ingredient rules read a line this way too."""
    text = NOTHING.sub("", DOUBLED.sub(r"(\1)", text))
    return NOTE.sub(r", \1", re.sub(r",\s*+\)", ")", text))


def repaired(text):
    text = GAP.sub(" ", seen(text))
    # "&amp;amp;deg;" was written three times.
    for _ in range(2):
        text = CODE.sub(_code, text)
    return with_plain_notes(WRONG_LETTER.sub(_letter, text))
