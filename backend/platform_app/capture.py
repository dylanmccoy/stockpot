"""Bounded, inert source preprocessing. Locators are stable within a snapshot."""

import re
from html.parser import HTMLParser

MAX_BYTES = 20 * 1024 * 1024
MAX_SPANS = 5000
VERSION = "simple-blocks/1"
BLOCKS = {"h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "div", "section", "br",
          "tr", "blockquote", "ul", "ol"}
IGNORED = {"script", "style", "nav", "footer", "header", "aside", "form", "iframe",
           "svg", "template", "noscript"}


class Blocks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.spans = []
        self.parts = []
        self.kind = "text"
        self.ignored = []

    def flush(self):
        value = " ".join("".join(self.parts).split())
        self.parts = []
        if value:
            if len(value) > 16000:
                raise ValueError("Source block is too long")
            if len(self.spans) >= MAX_SPANS:
                raise ValueError("Too many source blocks")
            self.spans.append({"locator": len(self.spans), "kind": self.kind, "text": value})
        self.kind = "text"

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
            self.kind = "heading" if re.fullmatch(r"h[1-6]", tag) else "item" if tag == "li" else "text"

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored[-1]:
                self.ignored.pop()
            return
        if tag in BLOCKS:
            self.flush()

    def handle_data(self, data):
        if not self.ignored:
            self.parts.append(data)


def extract(raw: bytes, media_type: str):
    try:
        value = raw.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError as exc:
        raise ValueError("Source must be valid UTF-8") from exc
    if media_type == "text/html":
        parser = Blocks()
        parser.feed(value)
        parser.close()
        parser.flush()
        spans = parser.spans
    else:
        lines = [line.strip() for line in value.splitlines() if line.strip()]
        if len(lines) > MAX_SPANS:
            raise ValueError("Too many source lines")
        spans = [{"locator": i, "kind": "text", "text": line} for i, line in enumerate(lines)]
    title = ""
    ingredients, steps = [], []
    field = None
    unused = []
    for span in spans:
        line = span["text"]
        label = line.lower().strip(" :")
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
        title = ""
    if len(ingredients) > 500 or len(steps) > 500:
        raise ValueError("Too many recipe lines")
    warnings = []
    if not title:
        warnings.append("Title needs review")
    if not ingredients:
        warnings.append("Ingredients are missing")
    if not steps:
        warnings.append("Steps are missing")
    document = {"version": 1, "title": title or "Untitled import",
                "ingredients": [{"text": item["text"]} for item in ingredients],
                "steps": [{"text": item["text"]} for item in steps]}
    evidence = {"version": VERSION, "spans": spans, "ingredients": ingredients,
                "steps": steps, "unassigned": unused, "warnings": warnings}
    return document, evidence
