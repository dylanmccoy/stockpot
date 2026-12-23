import unicodedata

def key(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def default_tracking(food, category):
    """The curated way to track a food before anyone chooses one."""
    if food == "food:tap-water":
        return "always"
    return ("presence" if category == "category:herbs" or food in ("food:olive-oil", "food:salt")
            else "quantity" if category in ("category:produce", "category:dairy", "category:protein", "category:pantry")
            else "untracked")
