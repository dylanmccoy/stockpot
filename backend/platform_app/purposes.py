"""The words that say what an ingredient is for, as in "for the topping" and "to serve". A closed list of them.

The reader takes them off the name of a food, and `line_remarks` knows that they ask for nothing. Any other noun may be
a second food or another use, so "for Friday" and "for serving sauce" are not here.
"""
import re


def one_of(words):
    """A pattern for one of these words or phrases, the longest first."""
    listed = sorted({*(words.split("|") if "|" in words else words.split())}, key=lambda word: (-len(word), word))
    # Atomic, so a word that matches is never tried a second way. A long remark would take minutes otherwise.
    return "(?>" + "|".join(map(re.escape, listed)) + r")(?!\w)"


DOING = one_of("serving garnish garnishing dusting greasing brushing drizzling sprinkling frying sauteing searing cooking baking coating kneading rolling finishing "
               "topping tossing seasoning thinning dipping spreading shaping boiling rubbing decoration decorating oiling flouring")
DO = one_of("serve garnish grease dust brush drizzle sprinkle finish top coat cover season thin decorate toss")
PLACE = one_of("pan|pans|baking pan|baking dish|baking sheet|baking sheets|baking tray|cake pan|cake tin|loaf pan|muffin tin|frying pan|dish|tin|tray|pot|skillet"
               "|griddle|grill|grates|bowl|counter|board|work surface|worktop|surface|countertop|hands|top|tops|parchment|foil|rolling pin|table")
MIX = one_of("dough crust filling topping sauce glaze batter frosting marinade dressing")  # Only after "the": "for serving sauce" may be a sauce.
TARGET = rf"(?: (?:on |over |in )?(?:(?:(?:the|your|a) )?{PLACE}|the {MIX}))"
PURPOSE = (rf"(?:for (?:{DOING}(?: (?:and|or) {DOING})?{TARGET}?|(?:(?:the|your) )?{PLACE}(?: and {PLACE})?|the {MIX})"
           rf"|to {DO}(?: (?:and|or) {DO})?{TARGET}?)")
