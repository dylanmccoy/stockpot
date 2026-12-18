"""Map explicitly headed image transcriptions without inferring quantities."""

import re


def map_transcription(source: str) -> dict:
    lines = [line.strip() for line in source.splitlines() if line.strip()]
    if not lines:
        raise ValueError("Enter a recipe transcription first.")
    result = {"title": lines[0][:200], "ingredients": [], "steps": []}
    section = None
    for line in lines[1:]:
        heading = line.rstrip(":").strip().casefold()
        if heading in ("ingredients", "ingredient"):
            section = "ingredients"
        elif heading in ("directions", "instructions", "method", "steps"):
            section = "steps"
        elif section:
            result[section].append(re.sub(r"^(?:[-*•]\s+|\d+[.)]\s+)", "", line))
    if not result["ingredients"] or not result["steps"]:
        raise ValueError("Add Ingredients and Instructions headings, or edit the recipe JSON manually.")
    return result
