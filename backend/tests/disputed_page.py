"""The worked page of ticket E03B2: what the local model reads, what a person decides and the text that makes.

`disputed-page.png` in the browser fixtures shows the same page. Its amounts are ½ and a smudge, its time 35 minutes.
"""
ACCEPTED = ("Lemon cake\nIngredients\n½ cup sugar\n[unreadable] cup milk\nSteps\nAdd half of the sugar\n"
            "Bake 35 minutes")
EDGES = ("left", "top", "right", "bottom")
PAGE = [  # line, region, kind, reading, uncertain
    (1, (0.10, 0.05, 0.60, 0.10), "text", "Lemon cake", False),
    (2, (0.10, 0.14, 0.40, 0.17), "text", "Ingredients", False),
    (3, (0.10, 0.20, 0.15, 0.23), "amount", "1½", False),
    (3, (0.16, 0.20, 0.40, 0.23), "text", "cup sugar", False),
    (4, (0.10, 0.25, 0.15, 0.28), "amount", None, True),
    (4, (0.16, 0.25, 0.40, 0.28), "text", "cup milk", False),
    (5, (0.10, 0.33, 0.25, 0.36), "text", "Steps", False),
    (6, (0.10, 0.39, 0.16, 0.42), "text", "Add", False),
    (6, (0.17, 0.39, 0.36, 0.42), "allocation", "half of the", True),
    (6, (0.37, 0.39, 0.50, 0.42), "text", "sugar", False),
    (7, (0.10, 0.45, 0.17, 0.48), "text", "Bake", False),
    (7, (0.18, 0.45, 0.34, 0.48), "time", "25 minutes", True)]
DECISIONS = [{"span_id": "s3", "action": "correct", "text": "½"}, {"span_id": "s5", "action": "unreadable"},
             {"span_id": "s9", "action": "keep"}, {"span_id": "s12", "action": "correct", "text": "35 minutes"}]


def box(*edges):
    return dict(zip(EDGES, edges, strict=True))


def span(line=1, region=(0.1, 0.1, 0.5, 0.2), kind="text", reading="Soup", uncertain=False, **other):
    return {"line": line, "region": region if isinstance(region, dict) else box(*region), "kind": kind,
            "reading": reading, "uncertain": uncertain, **other}


def page(*spans):
    return {"decision": "read", "spans": [span(*row) for row in PAGE] if not spans else list(spans)}
