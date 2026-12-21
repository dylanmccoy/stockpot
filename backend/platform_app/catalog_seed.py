"""Curated foods that every installation starts with."""
from platform_app.catalog_values import key

# Stable identifiers are independent of household data and display labels.
SEED_VERSION = "2026-12-1"
CATEGORIES = (("produce", "Produce"), ("pantry", "Pantry"), ("dairy", "Dairy"),
              ("herbs", "Herbs and spices"), ("protein", "Protein"))
FOODS = (
    ("garlic", "Garlic", "fresh", "produce"),
    ("garlic-powder", "Garlic powder", "dried ground", "herbs"),
    ("jarred-garlic", "Jarred minced garlic", "preserved minced", "produce"),
    ("onion", "Onion", "fresh", "produce"),
    ("yellow-onion", "Yellow onion", "fresh", "produce"),
    ("red-onion", "Red onion", "fresh", "produce"),
    ("green-onion", "Green onion", "fresh", "produce"),
    ("butter", "Butter", "", "dairy"),
    ("unsalted-butter", "Unsalted butter", "", "dairy"),
    ("salt", "Salt", "", "pantry"), ("pepper", "Black pepper", "ground", "herbs"),
    ("cream", "Cream", "", "dairy"), ("heavy-cream", "Heavy cream", "", "dairy"),
    ("flour", "Wheat flour", "", "pantry"), ("all-purpose-flour", "All-purpose flour", "", "pantry"),
    ("milk", "Milk", "", "dairy"), ("olive-oil", "Olive oil", "", "pantry"),
    ("cumin", "Cumin", "", "herbs"), ("coriander", "Coriander", "", "herbs"),
)
ALIASES = (("scallions", "green-onion"), ("scallion", "green-onion"),
           ("spring onion", "green-onion"), ("garlic cloves", "garlic"))
RELATIONS = (("yellow-onion", "onion"), ("red-onion", "onion"),
             ("unsalted-butter", "butter"), ("all-purpose-flour", "flour"),
             ("heavy-cream", "cream"))

SEEDS = (
    *(("INSERT INTO food_categories(id, household_id, name, normalized) VALUES (?,NULL,?,?)",
       ("category:" + slug, name, key(name))) for slug, name in CATEGORIES),
    *(("""INSERT INTO foods(id, household_id, name, normalized, form, category_id, status)
        VALUES (?,NULL,?,?,?,?,'curated')""",
       ("food:" + slug, name, key(name), form, "category:" + category)) for slug, name, form, category in FOODS),
    *(("INSERT INTO food_aliases(id, household_id, food_id, name, normalized) VALUES (?,NULL,?,?,?)",
       ("alias:" + key(alias), "food:" + target, alias, key(alias))) for alias, target in ALIASES),
    *(("""INSERT INTO food_relations(id, household_id, source_id, target_id, kind, note)
        VALUES (?,NULL,?,?,'satisfies','Curated specific-to-generic relationship')""",
       ("relation:" + specific, "food:" + specific, "food:" + generic)) for specific, generic in RELATIONS),
)
