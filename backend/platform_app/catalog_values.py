import unicodedata

def key(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())

