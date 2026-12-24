import re
import unicodedata

def key(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def counted(name):
    """A pattern for `name` as whole words, in the singular or the plural."""
    irregular = {"y": "ies", "f": "ves"}.get(name[-1:])
    whole = rf"(?<!\w){re.escape(name)}(?:es|s)?(?!\w)"
    return whole if not irregular else rf"(?:{whole}|(?<!\w){re.escape(name[:-1])}{irregular}(?!\w))"


def _plurals(name):
    return {name + "s", name + "es", *{"y": [name[:-1] + "ies"], "f": [name[:-1] + "ves"]}.get(name[-1:], ())}


def same_but_for_number(one, other):
    """Whether two names are the same or differ only in number, as in "onion" and "onions"."""
    return one == other or other in _plurals(one) or one in _plurals(other)


# Categories nobody measures out of the cupboard, so they start tracked by level. The other curated ones go by amount.
BY_LEVEL = {"category:herbs", "category:oils", "category:sauces", "category:baking"}
BY_AMOUNT = {"category:produce", "category:dairy", "category:protein", "category:pantry"}


def default_tracking(food, category):
    """The curated way to track a food before anyone chooses one."""
    if food == "food:tap-water":
        return "always"
    if food == "food:salt" or category in BY_LEVEL:
        return "presence"
    return "quantity" if category in BY_AMOUNT else "untracked"
