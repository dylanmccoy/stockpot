"""Finds the values of session settings and cookies, and long tokens, in text from any web page.

A small pattern finds the label. `_value_span` then walks the value once, so no pattern has to
describe brackets inside brackets, and the work grows with the length of the text. What counts
as a label and where a value ends: docs/platform/tickets/P23B1a.md#redaction.
"""
import re
from typing import cast

REDACTED = "[REDACTED]"

_QUOTE = r"""\\*+["'`]"""
# A name holds `session` or `sessid`, or one of its parts between `.`, `_` and `-` is `sid` or `sess`.
# It may follow an escape such as `\n` or `\u0026`.
_LABEL = re.compile(
    rf"""(?P<cookie>(?<![\w-])(?:Set-)?Cookie(?:{_QUOTE})?\s*+:\s*+(?=(?:\[\s*+)?(?:{_QUOTE})?[\w.-]++=))"""
    r"""|(?P<name>(?:(?<![\w.-])|(?<=\\[bfnrt])|(?<=\\x[0-9a-f]{2})|(?<=\\u[0-9a-f]{4}))"""
    r"""(?=[\w.-]*?sess(?:ion|id)|(?:[\w.-]*?[._-])?(?:sid|sess)(?![^\W_]))[\w.-]++"""
    r"""(?:(?<=session)[ ](?:id|token|key)\b)?)"""
    # `session[id]=` and `session["id"] =`, then the closing quote of the name.
    rf"""(?:\]|\[(?:{_QUOTE})?[\w.-]*+(?:{_QUOTE})?\])*+(?P<quoted>{_QUOTE})?"""
    r"""(?:\s*(?:(?P<colon>:(?!=))|[!:=]?=+>?|(?(quoted)(?P<comma>,)|(?!)))\s*(?P<value>))?"""
    rf"""|\b(?P<pair>value|content)(?:{_QUOTE})?\s*[:=]\s*""", re.I)
# Names that never start a sentence, so any value after their colon counts.
_ID_NAME = re.compile(r"sess(?:ion)?id|session[._ -]?(?:id|token|key)(?![a-z])|_session$|[._-]sid$", re.I)
_OPENS_QUOTE = re.compile(_QUOTE)
_INSIDE = re.compile(rf"""(?P<quote>(?<!\\){_QUOTE})|[{{\[(]|(?P<close>[}}\])])|</""")
_PLAIN = re.compile(r"""(?:[^\s;,&<>"'`{\[(]|\[REDACTED\])++""")
_CUT = re.compile(r"[\r\n]|</|\Z")
_COOKIE_END = re.compile(r"[\r\n<]|\Z")
# "Session: 1h30min" and "Session: gas4" are recipes.
_AMOUNT = re.compile(r"(?<![\d.,/½¼¾⅓⅔])[\d.,/½¼¾⅓⅔]++(?:°?[cf]|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s"
                     r"|kg|mg|g|ml|cl|dl|l|oz|lbs?|cm|mm|am|pm|st|nd|rd|th|x)(?![a-z])"
                     r"|(?:gas|day|part|step)-?\d+", re.I)
# After such a colon, `(30 min)` is a remark and `hover{` is a style sheet.
_NO_VALUE = re.compile(r"""\((?![^)\r\n]{0,200}["'`])|:?[a-z-]++\{""", re.I)
_CALLED = re.compile(r"""\(\s*\\*["'`]\Z""")
_ANY = re.compile(r"(?s:.*)")


def _closing_quote(text, start, quote):
    """The same quote on this line, with no more and no fewer escapes, or nothing."""
    escapes = len(quote) - 1
    if escapes > 15:  # Nobody nests strings five deep, and each depth may read the line once.
        return None
    found = re.compile(rf"[\r\n]|(?<!\\)(?:\\{{{2 * escapes + 2}}})*+\\{{{escapes}}}{quote[-1]}").search(text, start)
    return found if found and found[0] not in "\r\n" else None


def _bracket_end(text, at):
    """Just past the bracket that closes the one at `at`. Without one, up to the next `</` or the end."""
    depth = 0
    while token := _INSIDE.search(text, at):
        at = token.end()
        if token["quote"]:
            closing = _closing_quote(text, at, token["quote"])
            at = closing.end() if closing else at
        elif token[0] == "</":
            return token.start()
        else:
            depth += -1 if token["close"] else 1
            if not depth:
                return at
    return len(text)


def _value_span(text, at):
    """Where the value at `at` starts and ends, and whether it holds a quote or bracket."""
    if quote := _OPENS_QUOTE.match(text, at):
        start, closing = quote.end(), _closing_quote(text, quote.end(), quote[0])
        if closing:
            return start, closing.end() - len(quote[0]), True
        return start, cast(re.Match[str], _CUT.search(text, start)).start(), True
    end, nested = at, False
    while True:
        if plain := _PLAIN.match(text, end):
            # Brackets and an escape at its end belong to what is around the value.
            end = plain.end()
        if text[end:end + 1] in ("{", "[", "("):
            end, nested = _bracket_end(text, end), True
        elif plain:
            kept = plain[0].rstrip("}])\\")
            return at, plain.start() + len(kept) + kept.endswith(REDACTED[:-1]), nested
        else:
            return at, end, nested


def _reads_as_code(value):
    rest = _AMOUNT.sub("", value)
    return bool(re.search("[0-9]{6}", value) or re.search("[A-Za-z]", rest) and re.search("[0-9]", rest))


class SessionValues:
    """Stands in for a pattern in `redact_text`, and matches each session value.

    Values with quotes or brackets go before the credential rules, which would break their shape.
    Plain ones go after, because they could break a credential such as `Bearer …`.
    """

    def __init__(self, *, plain):
        self.plain = plain

    def sub(self, change, text):
        parts, copied, at = [], 0, 0
        named = -1  # The end of the last session name after a quote or `=`, for a pair.
        seen = 0  # The end of a plain value that was read and left, so that no text is read twice.
        while label := _LABEL.search(text, at):
            at = label.end()
            # Only a call such as `setItem("sid", "…")` has its value after a comma.
            comma = label["comma"] and not _CALLED.search(text, max(0, label.start() - 200), label.start())
            if label["name"] and (label["value"] is None or comma):
                named = at if text[label.start() - 1:label.start()] in ("'", '"', "`", "=") else named
                continue
            if label["pair"] and (named < 0 or at - named > 200
                                  or re.search("[<>{}]", text[named:label.start()])):
                continue
            unsure = label["colon"] and not label["quoted"] and not _ID_NAME.search(label["name"])
            if at < seen and (unsure or not self.plain) or unsure and _NO_VALUE.match(text, at):
                continue
            if label["cookie"] and not re.compile(rf"\[|{_QUOTE}").match(text, at):
                start, end, nested = at, cast(re.Match[str], _COOKIE_END.search(text, at)).start(), True
            else:
                start, end, nested = _value_span(text, at)
            if not nested and (not self.plain or unsure and not _reads_as_code(text[start:end])):
                seen = end
                continue
            at = end
            if start < end and nested != self.plain:
                parts += text[copied:start], change(_ANY.fullmatch(text, start, end))
                copied = end
        return "".join(parts) + text[copied:]


UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_RUN = re.compile(r"[A-Za-z0-9_-]{24,}")
_MIXED = re.compile(r"[A-Za-z][0-9]|[0-9][A-Za-z]|[a-z][A-Z]")
# A signed or encrypted web token. Its parts can be short, and hold what it says about a person.
_JWT = re.compile(r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*){0,3}\.[A-Za-z0-9_-]+")
# Standard base64, whose `+`, `/` and `=` would cut a run in pieces.
_BASE64 = re.compile(r"(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/]{24,}+(?![_-])={0,2}")


def _token(match):
    run = match[0]
    if any(len(piece) >= 12 and re.search("[A-Za-z]", piece) and re.search("[0-9]", piece)
           for piece in re.split("[-_]", run)) or (len(run) >= 40 and _MIXED.search(run)):
        return REDACTED
    return run


def mark(match):
    return REDACTED


def _base64(match):
    run = match[0]
    # A web address has slashes too, but seldom a plus sign or an equals sign at its end.
    looks_encoded = "+" in run or "/" in run and run.endswith("=")
    if all(re.fullmatch("[A-Z]?[a-z]*|[0-9]+", word) for word in re.split("[+/]", run)):
        return run  # Words of a web address, as in `Easy+Chicken+Tacos`.
    return REDACTED if looks_encoded and all(re.search(kind, run) for kind in ("[a-z]", "[A-Z]", "[0-9]")) else run


# Rules for `redact_text`: the first go in `first`, the others in `extra`.
NESTED_SESSIONS = (("token", SessionValues(plain=False), mark),)
SESSIONS = (("token", SessionValues(plain=True), mark), ("token", _JWT, mark), ("token", _BASE64, _base64))
LONG_TOKEN = ("token", _RUN, _token)
