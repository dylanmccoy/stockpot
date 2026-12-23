"""Exported prompts lose session values and long tokens, and keep dates (P23B1a-G1)."""
import json

import pytest

from platform_app.prompt_exchange import build_prompt_preview, restore_redactions

JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX3ZhbHVl"


def recipe(step):
    return {"title": "Soup", "ingredients": [{"id": "line-water", "text": "1 l water"}],
            "steps": [{"id": "step-boil", "text": step}]}


@pytest.mark.parametrize("text,secret", [
    ("Saved with PHPSESSID=9c1f0d2ab34cd56ef7890a1b2c3d4e5f; path=/", "9c1f0d2ab34cd56ef7890a1b2c3d4e5f"),
    ("Set-Cookie: session=k9xyz; path=/", "k9xyz"),
    ('{"sid": "k9xyz", "b": 1}', "k9xyz"),
    ('"session": {"a": {"b": ["k9xyz"]}}, "b": 1', "k9xyz"),
    ('setItem("sid", "k9xyz")', "k9xyz"),
    (f"Your pass {JWT} was saved", JWT),
    ("Your visit x0EDSm_wGKPwU5oS7b6SU7n0LtniQ_Tunv9lqmcZwR8 was saved", "x0EDSm_wGKPwU5oS7b6SU7n0LtniQ_Tunv9lqmcZwR8"),
    ("Visit hckkw1lxZMSmBYoAWBoisi3lBHJDPS5E/ti2uDV+RM0= was saved", "hckkw1lxZMSmBYoAWBoisi3lBHJDPS5E"),
    ("Visit 0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913 was saved", "0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913"),
])
def test_prompt_loses_session_values_and_tokens(text, secret):
    document = recipe(text)
    for shown, path in ((build_prompt_preview(document, "revision-1"), "steps[0].text"),
                        (build_prompt_preview(recipe("Boil."), "revision-1", text), "instructions")):
        assert secret not in json.dumps(shown)
        assert "[REDACTED]" in shown["redacted_prompt"]
        assert [(item["path"], item["categories"]) for item in shown["redactions"]] == [(path, ["token"])]


def test_an_answer_gets_its_session_value_back():
    text = "Boil. PHPSESSID=9c1f0d2ab34cd56ef7890a1b2c3d4e5f"
    answer = {"steps": [{"id": "step-boil", "text": "Boil. PHPSESSID=[REDACTED]"}]}
    restored, paths, left = restore_redactions(answer, recipe(text))
    assert restored["steps"][0]["text"] == text
    assert (paths, left) == (["steps[0].text"], [])


@pytest.mark.parametrize("text", [
    "Checked on 2026-12-18.", "Use by 2026-12-18", "Made 2026-12-18 10:30", "On 2026-12-18 250 g flour was left",
    "Frozen 2026-12-18 - 2027-01-05", "Fed the starter (2024-02-29) twice", "2026-12-18. 2 cups flour",
    "Session: 1h30min rest", "Country-Bread-With-Roasted-Garlic-And-2-Tomatoes",
    "See https://example.org/recipes/Easy+Chicken+Tacos/", "Bake 25 - 30 (350 F) in 1000 - 1200 ml stock.",
])
def test_prompt_keeps_dates_and_recipe_wording(text):
    shown = build_prompt_preview(recipe(text), "revision-1", text)
    assert shown["redactions"] == []
    assert shown["redacted_prompt"].count(text) == 2


@pytest.mark.parametrize("text", [
    "Call 2026-12-18 555-123-4567", "Call 555-123-4567 2026-12-18", "Call +44 2026-12-18", "Call 2026-13-45",
    "Call 9926-12-18", "Call 2026-12-1855", "Call 2025-02-29", "Call 555-1234 2026-12-18",
])
def test_a_phone_number_beside_or_like_a_date_still_goes(text):
    shown = build_prompt_preview(recipe(text), "revision-1")
    assert shown["redaction_categories"] == ["phone"]
    assert text[5:] not in shown["redacted_prompt"]
