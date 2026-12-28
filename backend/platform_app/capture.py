"""Bounded, inert source preprocessing. Locators are stable within a snapshot."""

import re
from html.parser import HTMLParser
from urllib.parse import parse_qsl, urlsplit

from platform_app import chat_answer, recipe_facts

MAX_BYTES = 20 * 1024 * 1024
MAX_SPANS = 5000
VERSION = "simple-blocks/3"
BLOCKS = {"h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "div", "section", "br",
          "tr", "blockquote", "ul", "ol"}
CELLS = {"td", "th", "dt", "dd"}
IGNORED = {"script", "style", "nav", "footer", "header", "aside", "form", "iframe",
           "svg", "template", "noscript"}
# A raised numerator, its slash and its denominator. Bounded, so a hostile page stays cheap.
INLINE = r"(?:</?(?:sup|sub|span|a|b|i|em|strong|small|font)\b[^<>]*>\s*){0,4}"
RAISED = (
    rf"{INLINE}<sup\b[^<>]*>\s*{INLINE}(?P<top>[1-9]\d?)\s*{INLINE}"
    rf"(?:[/\u2044\u2215]|&(?:frasl|sol|#47|#8260|#x2f|#x2044);)\s*{INLINE}(?P<bottom>\d{{1,2}})(?!\d)")
RAISED_FRACTION = re.compile(rf"(?<=\d){RAISED}", re.I)
# In a line of page data the whole number and the fraction can have a space between them. A line break may part two lines.
SPACED_FRACTION = re.compile(rf"(?<=\d)(?:[^\S\r\n]|&(?:nbsp|#160|#xa0);)*{RAISED}", re.I)


SECRET_NAME = re.compile(r"(?:password|passwd|secret|csrf|xsrf|token|api[-_]?key|authorization|session[-_]?id)", re.I)

# One character of a login, which sits between "//" and "@". A quote before punctuation ends a string in page data, as in
# {'@context':'https://schema.org','@type':'Recipe'}. A "?" or "#" is part of a login only after "name:".
LOGIN = r"""(?!(?:['`\\]|&quot;)\s*[,;:)}\]])[^\s/<>"]"""
LOGIN_URL = re.compile(rf"https?://(?:(?:(?![?#]){LOGIN})+@|(?:(?![?#:]){LOGIN})+:(?:{LOGIN})+@)", re.I)
# Code that looks a value up holds none: `token: session.getToken()` or `csrfToken = document.querySelector("meta")`.
# A digit, a long word or something after the call may be one: `decrypt("sk_live_01")` or `cookie("csrf") || "9f8e7d"`.
TEXT = r"""(?P<quote>["'`])(?![^"'`]*[\w-]{16})(?:(?!(?P=quote))\D){1,200}(?P=quote)"""
LOOKUP = rf"""(?:[a-z_$][a-z_$.]*\({TEXT}|(?:[a-z_$]+\.)+[a-z_$]+\(|get[a-z_$]+\()\)(?=\s*(?:[;,)}}\]<]|$)|[^\S\n]*\n|\.[a-z_$])"""
# `{mailApiKey:"plainText"}` says what kind of field that is. Any other word there may be a key.
FIELD_TYPE = r"""(?<=[a-z]ApiKey:)"plainText"\s*[,}]"""
ASSIGNMENT = re.compile(
    rf"""(?:password|api[_-]?key|access[_-]?token|csrf[_-]?token)\s*[:=]\s*(?!{LOOKUP}|(?-i:{FIELD_TYPE}))["']?[^\s"'<>;,]{{8,}}""", re.I)
# The class of a button that shows a password: `.show-password::after{`. Only in a style, where it is no value.
STYLE = re.compile(r"(<style\b[^<>]*>)([^<]*)(?=</style\s*>)", re.I)
SHOW_PASSWORD = re.compile(r"(\.[a-z][a-z-]*-password)::?(?:after|before)(?=\s*(?:,|$))")
# What such a rule shows can be a password itself, and so can a word that is no property.
SHOWN_WORD = re.compile(r"""["'][^"']*[\w-]{8}|content:\s*[\w-]{8}|(?:^|;)\s*(?![\w-]+\s*:)[^\s;]{8}""")


def _without_selectors(style):
    """A style without the names of such buttons, except in a rule that can hold a password."""
    rules = []
    for rule in style.split("}"):
        names, brace, body = rule.rpartition("{")
        rules.append(rule if SHOWN_WORD.search(body) else SHOW_PASSWORD.sub(r"\1", names) + brace + body)
    return "}".join(rules)


class HoldsCredential(ValueError):
    """The source holds something like a password or a key, so it is not kept."""


class SecretCheck(HTMLParser):
    """Reject recognizable credential-bearing fields before retaining source bytes."""

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "input" and ((attributes.get("type") or "").lower() == "password"
                               or SECRET_NAME.search(attributes.get("name") or "")):
            if attributes.get("value"):
                raise HoldsCredential("Source contains a credential field. Remove it before capture.")
        if tag == "meta" and attributes.get("content") and any(
            SECRET_NAME.search(attributes.get(name) or "") for name in ("name", "property", "http-equiv")
        ):
            raise HoldsCredential("Source contains credential metadata. Remove it before capture.")
        for name in ("href", "src", "action"):
            value = attributes.get(name)
            if value:
                try:
                    parsed = urlsplit(value)
                    login = parsed.username is not None or parsed.password is not None
                    query = parse_qsl(parsed.query)
                except ValueError as exc:
                    raise ValueError("Source contains an invalid or credential URL. Remove it before capture.") from exc
                if login or any(SECRET_NAME.search(key) for key, _ in query):
                    raise HoldsCredential("Source contains a credential URL. Remove it before capture.")


def check_secrets(value, media_type):
    if re.search(r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~-]{16,}", value, re.I):
        raise HoldsCredential("Source contains credentials. Remove them before capture.")
    if LOGIN_URL.search(value):
        raise HoldsCredential("Source contains a credential URL. Remove it before capture.")
    if media_type == "text/html":
        parser = SecretCheck()
        parser.feed(value)
        parser.close()
        value = STYLE.sub(lambda style: style[1] + _without_selectors(style[2]), value)
    if ASSIGNMENT.search(value):
        raise HoldsCredential("Source contains a credential assignment. Remove it before capture.")


def part_fractions(html, *, spaced=False):
    """Write a raised fraction after a whole number as "1 1/2". Its tags follow it, so the markup stays balanced.

    With `spaced`, for one line of page data, a space may stand between them. In a whole page that would join parts
    that only stand side by side.
    """
    return (SPACED_FRACTION if spaced else RAISED_FRACTION).sub(
        lambda found: f" {found['top']}/{found['bottom']}" + "".join(re.findall(r"<[^<>]*>", found[0])), html)


class Blocks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.spans = []
        self.parts = []
        self.kind = "text"
        self.level = None
        self.items = []  # The list items that are open, by number.
        self.item_count = 0
        self.lists = []  # The lists that are open, by number and by how many items were open before.
        self.list_count = 0
        self.buttons = []  # The buttons that are open in a list item, by how many blocks are around each.
        self.captions = 0  # The picture captions that are open.
        self.link = False
        self.words = set()  # Whether the words of this span stand in a link, and outside one.
        self.blocks = []  # The blocks that are open, by tag.
        self.ignored = []

    def flush(self):
        value = " ".join("".join(self.parts).split())
        self.parts = []
        words, self.words = self.words, set()
        if value:
            if len(value) > 16000:
                raise ValueError("Source block is too long")
            if len(self.spans) >= MAX_SPANS:
                raise ValueError("Too many source blocks")
            kind = "item" if self.items and self.kind != "heading" else self.kind
            self.spans.append({"locator": len(self.spans), "kind": kind, "text": value, "tag": self.blocks[-1] if self.blocks else "", "linked": words == {True},
                               **({"level": self.level} if self.level else {}),
                               **({"list": self.lists[-1][0]} if kind == "item" and self.lists else {}),
                               **({"item": self.items[-1]} if kind == "item" and self.items else {}),
                               **({"button": True} if self.buttons else {}),
                               **({"caption": True} if self.captions else {})})
        self.kind = "text"
        self.level = None

    def handle_starttag(self, tag, attrs):
        if self.ignored:
            if tag in IGNORED:
                self.ignored.append(tag)
            return
        if tag in IGNORED:
            self.flush()
            self.ignored.append(tag)
        elif tag in BLOCKS:
            self.flush()
            if tag in {"ul", "ol"}:
                self.list_count += 1
                self.lists.append((self.list_count, len(self.items)))
            if tag == "li":
                self.item_count += 1
                self.items.append(self.item_count)
            self.kind = "heading" if re.fullmatch(r"h[1-6]", tag) else "item" if tag == "li" else "text"
            self.level = int(tag[1]) if re.fullmatch(r"h[1-6]", tag) else None
            if self.blocks[-1:] == ["p"]:
                self.blocks.pop()  # Another block ends a paragraph.
            if tag != "br":
                self.blocks.append(tag)
        elif tag in CELLS:
            self.parts.append(" ")
        elif tag == "a":
            self.link = any(name == "href" for name, _ in attrs)  # Another one is a place on the page.
        elif tag == "figcaption":
            self.flush()
            self.captions += 1
        elif tag == "button" and self.items and self.kind != "heading":
            self.flush()
            # The end of a paragraph does not end a button in it, so that one does not count.
            self.buttons.append(len(self.blocks) - (self.blocks[-1:] == ["p"]))

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored[-1]:
                self.ignored.pop()
            return
        if tag in BLOCKS:
            self.flush()
            if tag in self.blocks:
                start = len(self.blocks) - 1 - self.blocks[::-1].index(tag)
                ended = self.blocks[start:]
                del self.blocks[start:]
                # The end of a block ends each button in it. An end too many in a list item ends none.
                if tag in {"ul", "ol"} or "li" not in ended:
                    while self.buttons and self.buttons[-1] > start:
                        self.buttons.pop()
            if tag in {"ul", "ol"} and self.lists:
                del self.items[self.lists.pop()[1]:]  # An item may leave out its end.
            if tag == "li":
                del self.items[-1:]
                self.buttons = []
        elif tag == "a":
            self.link = False
        elif tag == "figcaption" and self.captions:
            self.flush()
            self.captions -= 1
        elif tag == "button" and self.buttons:
            self.flush()
            self.buttons.pop()

    def handle_data(self, data):
        if not self.ignored:
            self.parts.append(data)
            if any(char.isalnum() for char in data):
                self.words.add(self.link)


def extract(raw: bytes, media_type: str, *, check=True, form=False):
    """Read a source. `check` refuses the credentials of the person who saved or pasted it.

    A page that the server fetched itself holds none: it asks without a login, as any visitor would.
    In plain text a whole line such as "Serves 4" gives the servings. With `form` only "Servings: 4" does (U26-D3).
    """
    try:
        value = raw.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError as exc:
        raise ValueError("Source must be valid UTF-8") from exc
    if any(ord(char) < 32 and char not in "\r\n\t" for char in value):
        raise ValueError("Source contains invalid control characters")
    if media_type == "text/html" and not re.search(r"<[A-Za-z][^>]*>", value):
        raise ValueError("HTML source must contain markup")
    if check:
        check_secrets(value, media_type)
    if media_type == "text/html":
        parser = Blocks()
        parser.feed(part_fractions(value))
        parser.close()
        parser.flush()
        spans = parser.spans
    else:
        lines = [line.strip() for line in value.splitlines() if line.strip()]
        if len(lines) > MAX_SPANS:
            raise ValueError("Too many source lines")
        spans = [{"locator": i, "kind": "text", "text": line} for i, line in enumerate(lines)]
        if chat_answer.is_form(lines):
            return _written_by_chat(spans, lines)
    title = ""
    ingredients, steps = [], []
    field = None
    unused = []
    facts = {}
    for span in spans:
        line = span["text"]
        label = line.lower().strip(" :")
        if media_type == "text/plain" and (fact := recipe_facts.in_line(line, form=form)):
            facts[span["locator"]] = fact
            continue
        if label in {"ingredients", "ingredient"}:
            field = "ingredients"
            continue
        if label in {"directions", "instructions", "method", "steps", "preparation"}:
            field = "steps"
            continue
        if not title and (span["kind"] == "heading" or media_type == "text/plain"):
            title = line
            continue
        if span["kind"] == "heading":
            field = None
        if span.get("button") or span.get("caption"):
            unused.append(span["locator"])
            continue
        if field:
            cleaned = re.sub(r"^(?:[-*•]\s+|\d+[.)]\s+)", "", line)
            if len(cleaned) > 4000:
                unused.append(span["locator"])
                continue
            (ingredients if field == "ingredients" else steps).append(
                {"text": cleaned, "locator": span["locator"]})
        else:
            unused.append(span["locator"])
    if len(title) > 300:
        unused.insert(0, next(span["locator"] for span in spans if span["text"] == title))
        title = ""
    if len(ingredients) > 500 or len(steps) > 500:
        raise ValueError("Too many recipe lines")
    agreed, apart = recipe_facts.agreed_lines(facts)
    return _reading(spans, title, agreed, ingredients, steps, sorted([*unused, *apart]) if apart else unused)


def _written_by_chat(spans, lines):
    """A text in the form that a chat is asked for. Nothing here compared it with an original, so it says who wrote it."""
    try:
        answer = chat_answer.read(lines)
    except chat_answer.NoRecipe:
        answer = chat_answer.Answer("", {}, {}, [], [], list(range(len(lines))))
    ingredients, steps = ([{"text": row.text, "locator": row.place} for row in rows] for rows in (answer.ingredients, answer.steps))
    document, evidence = _reading(spans, answer.title, answer.facts, ingredients, steps, answer.ignored)
    return document, {**evidence, "written_by_chat": True}


def _reading(spans, title, facts, ingredients, steps, unused):
    warnings = []
    if not title:
        warnings.append("Title needs review")
    if not ingredients:
        warnings.append("Ingredients are missing")
    if not steps:
        warnings.append("Steps are missing")
    document = {"version": 1, "title": title or "Untitled import", **facts,
                "ingredients": [{"text": item["text"]} for item in ingredients],
                "steps": [{"text": item["text"]} for item in steps]}
    evidence = {"version": VERSION, "spans": spans, "ingredients": ingredients,
                "steps": steps, "unassigned": unused, "warnings": warnings}
    return document, evidence
