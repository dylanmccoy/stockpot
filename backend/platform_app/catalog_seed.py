"""Immutable seed data for migration 5."""
from platform_app.catalog_values import key
from platform_app.persistence import execute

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


def seed(connection):
    for slug, name in CATEGORIES:
        execute(connection, "INSERT INTO food_categories(id, household_id, name, normalized) VALUES (:id,NULL,:name,:key)",
                id="category:" + slug, name=name, key=key(name))
    for slug, name, form, category in FOODS:
        execute(connection, """INSERT INTO foods(id, household_id, name, normalized, form, category_id, status)
            VALUES (:id,NULL,:name,:key,:form,:category,'curated')""", id="food:" + slug,
            name=name, key=key(name), form=form, category="category:" + category)
    for alias, target in ALIASES:
        execute(connection, "INSERT INTO food_aliases VALUES (:id,NULL,:food,:name,:key)",
                id="alias:" + key(alias), food="food:" + target, name=alias, key=key(alias))
    for specific, generic in RELATIONS:
        execute(connection, """INSERT INTO food_relations(id, household_id, source_id, target_id, kind, note)
            VALUES (:id,NULL,:source,:target,'satisfies','Curated specific-to-generic relationship')""",
            id="relation:" + specific, source="food:" + specific, target="food:" + generic)

