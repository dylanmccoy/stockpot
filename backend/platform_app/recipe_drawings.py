"""The drawing of a recipe whose cook picked none: a dish type, a color and what lies on it, by fixed rules.

It reads only the title and the recipe's own lines, so stock and scale never change it, and it is never saved.
The words are the ones of `recipe_pictures`. In a title the last dish named counts, as in "taco salad".
"""
from functools import lru_cache
import re
from typing import get_args
import unicodedata

from platform_app.catalog_values import counted, key
from platform_app.recipe_pictures import MAX_INGREDIENTS, Color, DishType, Ingredient

PLATE = "plate"
COLORS = get_args(Color)

# What a name says of a dish type, the longest first. "=" counts only as the last word, as in "peanut sauce": soy
# sauce chicken is no sauce. "a|b" lists several names.
DISHES: dict[DishType, str] = {
    "soup": "soup|chowder|bisque|minestrone|gazpacho|borscht|consomme|=broth|=stock",
    "stew": "stew|=chili|=chilli|chili con carne|gumbo|goulash|tagine|ragout|cassoulet|bourguignon|ratatouille|coq au vin|=ragu",
    "curry": "curry|korma|masala|vindaloo|=dal|=daal|=dahl|butter chicken|rendang|saag|palak paneer|jalfrezi|madras",
    "stir_fry": "stir fry|stir fries|stir fried|stir-fry|stir-fried|fried rice|kung pao|beef and broccoli",
    "salad": "salad|slaw|coleslaw|tabbouleh|tabouli|caprese",
    "pasta": "pasta|spaghetti|penne|fettuccine|linguine|rigatoni|fusilli|tagliatelle|macaroni|mac and cheese|mac & cheese|gnocchi|orzo"
             "|ravioli|tortellini|carbonara|bolognese|alfredo|cacio e pepe|puttanesca",
    "noodles": "noodle|ramen|pho|udon|soba|lo mein|chow mein|pad thai|laksa|japchae",
    "rice": "rice|risotto|paella|pilaf|biryani|jambalaya",
    "bowl": "bowl|poke|bibimbap",
    "roast": "pot roast|meatloaf|prime rib|rack of lamb|beef wellington|=ham",
    "casserole": "casserole|lasagna|lasagne|=bake|gratin|enchilada|moussaka|shepherd's pie|cottage pie|baked ziti|eggplant parmesan"
                 "|eggplant parmigiana|chicken parmesan|chicken parmigiana|=parmigiana|strata|=stuffing",
    "skewers": "skewer|kebab|kabob|satay|yakitori|souvlaki",
    "sandwich": "sandwich|grilled cheese|panini|hot dog|blt|bagel|banh mi|sloppy joe|=toast|=melt|bruschetta|crostini",
    "burger": "burger|hamburger|cheeseburger|slider",
    "taco": "taco|fajita|tostada",
    "wrap": "wrap|burrito|spring roll|summer roll|gyro|shawarma|quesadilla",
    "pizza": "pizza|calzone",
    "dumplings": "dumpling|gyoza|potsticker|wonton|pierogi|samosa|empanada",
    "eggs": "egg|omelet|omelette|frittata|shakshuka|=scramble",
    "pie": "pie|tart|quiche|galette|cobbler|crumble|=crisp|turnover",
    "bread": "bread|=loaf|=loaves|=roll|=bun|baguette|focaccia|brioche|biscuit|scone|croissant|cornbread|=dough|pretzel|challah|doughnut"
             "|donut|=sourdough|yorkshire pudding",
    "flatbread": "flatbread|naan|=pita|=tortilla|roti|chapati|paratha",
    "pancakes": "pancake|waffle|crepe|blini|french toast|dutch baby",
    "muffins": "muffin|cupcake",
    "cake": "cake|cheesecake|torte|tiramisu|gingerbread|coffee cake",
    "cookies": "cookie|shortbread|macaron|macaroon|snickerdoodle|biscotti|gingersnap",
    "bars": "=bar|brownie|blondie|fudge",
    "pudding": "pudding|custard|panna cotta|mousse|flan|creme brulee|trifle",
    "ice_cream": "ice cream|ice cream sandwich|gelato|sorbet|sherbet|popsicle|frozen yogurt",
    "porridge": "porridge|oatmeal|overnight oats|congee|=grits|=polenta|granola|muesli",
    "dip": "=dip|hummus|guacamole|=salsa|tzatziki|baba ganoush|=queso|=spread",
    "sauce": "=sauce|gravy|=dressing|vinaigrette|=pesto|=marinade|=aioli|=mayonnaise|=ketchup",
    "jar": "=jam|=jelly|marmalade|chutney|=pickle|preserves|=relish|=compote|=curd|pickled|=kimchi|=sauerkraut|=seasoning|=spice mix|=rub"
           "|=butter|=syrup|=vinegar|=oil|chili crisp",
    "drink": "smoothie|=juice|lemonade|cocktail|margarita|=tea|=coffee|latte|milkshake|=shake|=punch|hot chocolate|sangria|lassi|eggnog",
    PLATE: "crab cake|fish cake|rice cake|fish and chips",
}
# A cook never sees these in the dish, whatever stands before them, as in "chicken broth" and "garlic powder".
UNSEEN = (r"broth|stock|bouillon|powder|oil|sauce|vinegar|extract|flour|milk|seasoning|spray|wine|cider|starch|syrup|sugar|zest"
          r"|crumbs|dressing|flakes|peppercorns?|juice")
# What each name shows. After "~" are the names that show it only when the title does too: lemon juice in lemon pasta.
SEEN: dict[Ingredient | None, str] = {
    None: "black pepper|white pepper|cayenne pepper|ground pepper|bread crumb|corn tortilla|flour tortilla|tortilla chip|potato chip"
          "|cream of tartar|ice cream|bean sprout|vanilla bean|coffee bean|curry leaf|curry leaves|bay leaf|bay leaves|cumin seed|coriander seed"
          "|mustard seed|fennel seed|celery seed|celery salt|garlic salt|onion salt|rice paper|dried parsley|dried basil|dried dill|dried oregano"
          "|dried rosemary|dried sage|dried thyme|dried mint|dried herb|curry paste|fish stick|apple butter|chipotle pepper|peppercorn",
    "beef": "beef|steak|brisket|sirloin|veal|lamb|short rib|meatball|venison",
    "pork": "pork|ham|rib|sparerib|carnitas",
    "chicken": "chicken|butter chicken|turkey|duck",
    "bacon": "bacon|pancetta|prosciutto|lardon",
    "sausage": "sausage|chorizo|pepperoni|salami|kielbasa|bratwurst|hot dog|frankfurter",
    "fish": "fish|cod|tuna|halibut|tilapia|trout|snapper|haddock|sea bass|mackerel|sardine",
    "salmon": "salmon",
    "shrimp": "shrimp|prawn",
    "shellfish": "scallop|mussel|clam|crab|crabmeat|lobster|oyster|squid|calamari",
    "tofu": "tofu|tempeh|seitan",
    "egg": "egg",
    "tomato": "tomato|cherry tomato|grape tomato~tomato paste|tomato puree|tomato sauce|marinara sauce|marinara",
    "onion": "onion|shallot|leek",
    "scallion": "scallion|green onion|spring onion",
    "garlic": "garlic",
    "carrot": "carrot",
    "potato": "potato",
    "sweet_potato": "sweet potato|yam",
    "squash": "squash|pumpkin~pumpkin puree|canned pumpkin",
    "beet": "beet|beetroot",
    "bell_pepper": "bell pepper|sweet pepper|red pepper|green pepper|yellow pepper|orange pepper|stuffed pepper|peppers|capsicum",
    "chili": "chili|chile|chilli|chili pepper|chile pepper|jalapeno|jalapeno pepper|poblano|poblano pepper|serrano|habanero",
    "cucumber": "cucumber|pickle|gherkin",
    "zucchini": "zucchini|courgette",
    "eggplant": "eggplant|aubergine",
    "broccoli": "broccoli|broccolini",
    "cauliflower": "cauliflower",
    "cabbage": "cabbage|brussels sprout|kimchi|sauerkraut",
    "leafy_greens": "lettuce|spinach|kale|chard|arugula|rocket|bok choy|greens|romaine|watercress|collard",
    "asparagus": "asparagus",
    "celery": "celery",
    "radish": "radish|turnip",
    "mushroom": "mushroom|portobello|shiitake|cremini",
    "corn": "corn",
    "peas": "pea|snow pea|snap pea|edamame",
    "green_beans": "green bean|haricot vert",
    "beans": "bean|black-eyed pea",
    "chickpeas": "chickpea|garbanzo|garbanzo bean",
    "lentils": "lentil",
    "avocado": "avocado|guacamole",
    "olives": "olive",
    "rice": "rice|quinoa|couscous|bulgur|barley",
    "pasta": "pasta|spaghetti|penne|fettuccine|linguine|rigatoni|fusilli|tagliatelle|macaroni|gnocchi|orzo|ravioli|tortellini|lasagna noodle",
    "noodles": "noodle|egg noodle|rice noodle|ramen|udon|soba|vermicelli",
    "bread": "bread|baguette|sourdough|crouton|naan|pita",
    "cheese": "cheese|cheddar|mozzarella|parmesan|pecorino|feta|ricotta|gruyere|monterey jack|paneer|halloumi|brie~cream cheese",
    "cream": "cream|sour cream|creme fraiche|yogurt|yoghurt",
    "butter": "butter|ghee",
    "apple": "apple",
    "banana": "banana",
    "orange": "orange|clementine|mandarin|tangerine|grapefruit~orange juice|orange zest",
    "lemon": "lemon~lemon juice|lemon zest",
    "lime": "lime~lime juice|lime zest",
    "strawberry": "strawberry",
    "blueberry": "blueberry",
    "raspberry": "raspberry|blackberry",
    "cherry": "cherry|cranberry",
    "peach": "peach|nectarine|apricot",
    "pear": "pear",
    "pineapple": "pineapple",
    "mango": "mango",
    "grapes": "grape",
    "coconut": "coconut~coconut milk|coconut cream",
    "raisins": "raisin|sultana|currant|date|prune|dried cranberry",
    "herbs": "herb|parsley|cilantro|basil|dill|mint|chive|rosemary|sage|thyme|oregano|tarragon",
    "seeds": "sesame seed|pumpkin seed|sunflower seed|poppy seed|chia seed|pomegranate seed",
    "nuts": "nut|almond|walnut|pecan|cashew|peanut|pistachio|hazelnut|pine nut~peanut butter|almond butter",
    "chocolate": "chocolate|chocolate chip|milk chocolate~cocoa powder|cocoa",
    "syrup": "maple syrup|golden syrup|honey",
}
MEAT = {"beef", "pork", "chicken"}
FROM_ANIMALS = {*MEAT, "bacon", "sausage", "fish", "salmon", "shrimp", "shellfish"}
VEGETABLES = {"tomato", "onion", "garlic", "carrot", "potato", "sweet_potato", "squash", "beet", "bell_pepper", "chili", "zucchini", "eggplant",
              "broccoli", "cauliflower", "cabbage", "leafy_greens", "asparagus", "mushroom", "corn", "peas", "green_beans"}
BAKED = {"pie", "pancakes", "muffins", "cake", "cookies", "bars", "pudding", "ice_cream", "porridge", "bread", "flatbread", "drink"}

# The drawing of these dishes shows this already.
ITSELF = {"pasta": {"pasta", "noodles"}, "noodles": {"noodles", "pasta"}, "rice": {"rice"}, "stir_fry": {"rice", "noodles"}, "eggs": {"egg"},
          "bread": {"bread"}, "flatbread": {"bread"}, "sandwich": {"bread"}, "burger": {"bread"}, "curry": {"rice"}, "stew": {"chili"}, "pizza": {"bread"}}
# These melt or cook into most dishes. They show in the ones listed, or when the title names them.
ONLY_IN = {"egg": {"bowl", "noodles", "salad", "stir_fry", "rice", "sandwich"}, "butter": {"pancakes"}, "garlic": set(),
           "syrup": {"pancakes", "porridge"}, "cream": {"soup", "stew", "curry", "bowl", "taco", "dip"}}
NOT_IN_BAKED = {"onion", "scallion", "cheese", "bread", "herbs", "rice", "potato"}
# What lies on top comes after what the dish is made of, and what gives only its taste comes last.
ON_TOP = {"cheese", "herbs", "cream", "nuts", "seeds", "chocolate", "syrup", "raisins", "olives", "bread", "butter"}
FOR_TASTE = {"onion", "scallion", "celery", "lemon", "lime", "garlic", "chili"}

USUAL: dict[DishType, Color] = {
    "soup": "orange", "stew": "brown", "curry": "orange", "stir_fry": "brown", "salad": "green", "pasta": "yellow", "noodles": "golden",
    "rice": "cream", "bowl": "cream", PLATE: "brown", "roast": "brown", "casserole": "golden", "skewers": "brown", "sandwich": "golden",
    "burger": "brown", "taco": "yellow", "wrap": "cream", "pizza": "red", "dumplings": "cream", "eggs": "yellow", "vegetables": "green",
    "pie": "golden", "bread": "golden", "flatbread": "golden", "pancakes": "golden", "muffins": "golden", "cake": "golden",
    "cookies": "golden", "bars": "golden", "pudding": "cream", "ice_cream": "cream", "porridge": "cream", "dip": "cream", "sauce": "brown",
    "jar": "red", "drink": "orange",
}
# Dishes that take the color of what they are made of, and the color that each gives.
TINTED = {"soup", "pasta", "sauce", "dip", "jar", "drink", "pudding", "ice_cream", "cake", "muffins"}
TINTS: dict[Color, str] = {
    "dark_brown": "chocolate|cocoa|brownie|coffee",
    "red": "tomato|marinara|bolognese|puttanesca|arrabbiata|red velvet|salsa",
    "green": "pesto|verde|broccoli|pea|spinach|kale|asparagus|avocado|guacamole|zucchini|matcha|pistachio|lime|mint",
    "orange": "pumpkin|squash|carrot|sweet potato|peach|mango|orange",
    "yellow": "lemon|lemonade|corn|banana|pineapple|carbonara|cheese",
    "pink": "strawberry|raspberry|cherry",
    "purple": "blueberry|beet|grape|blackberry",
    "brown": "mushroom|lentil|onion|caramel|peanut",
    "cream": "cream|alfredo|vanilla|coconut|cauliflower|potato|leek",
}
CURRIES: dict[Color, str] = {"yellow": "korma|dal|daal|dahl", "green": "saag|palak|verde"}
SIDE = re.compile(r"\s(?:with|in|on|for|from|over)\s|[,(:–—]|\s-\s")  # What follows is not the dish itself.
AND = re.compile(r"\s(?:and|&)\s")
FOODS_TOO = {"eggs", "rice", "bread", "noodles", "pasta"}  # Dish types that are a part of other dishes as well.
# "Egg-free pancakes" have no egg. "Free-range chicken" has chicken.
WITHOUT = re.compile(r"(?<!\w)(?:\w+-free|(?:egg|dairy|milk|gluten|wheat|grain|nut|peanut|sugar|meat|soy|lactose|fat|oil|flour|butter|yeast|corn"
                     r"|cheese) free)(?![\w-])(?! range)")
NO_MEAT = re.compile(r"(?<!\w)(?:vegan|vegetarian|veggie|meatless|mock)(?!\w)")
ROASTED = re.compile(r"(?<!\w)roast(?:ed)?(?!\w)")


def _plain(words):
    """The words in small letters without accents."""
    return "".join(letter for letter in unicodedata.normalize("NFKD", key(words)) if not unicodedata.combining(letter))


def _names(table):
    """The meaning of each name, and a pattern that finds them, the longest first."""
    pairs = sorted(((name.removeprefix("="), name.startswith("="), word) for word, listed in table for name in listed.split("|") if name),
                   key=lambda pair: (-len(pair[0]), pair[0]))
    return re.compile(rf"(?<!\w)(?:{'|'.join(f'({counted(name)})' for name, _, _ in pairs)})"), pairs


_DISHES = _names(DISHES.items())
_INGREDIENTS = _names([((word, faint), names) for word, listed in SEEN.items()
                       for faint, names in enumerate(listed.split("~"))])
_TINTS, _CURRIES = _names(TINTS.items()), _names(CURRIES.items())
_UNSEEN = re.compile(rf"(?<!\w)(?:(?!(?:in|with|and|or|of|plus|for)\s)[\w'-]+\s+){{0,4}}(?:{UNSEEN})(?!\w)(?!\s+chocolate)")
_COLOR_WORD = re.compile(r"(?<!\w)(red|green|white|black|yellow|pink|purple)(?!\w)(?!\s+(?:pepper|onion|wine|garlic|salt|sesame))")


def _all(found, words):
    """Each name in the words with its meaning, in order: (word, whether only a last word counts, match)."""
    pattern, pairs = found
    return [(pairs[match.lastindex - 1][2], pairs[match.lastindex - 1][1], match) for match in pattern.finditer(words)]


def _hidden(words, found):
    """Whether a name is only the first part of something unseen, as chicken is in "chicken broth"."""
    return any(unseen.start() <= found.start() and unseen.end() > found.end() for unseen in _UNSEEN.finditer(words))


@lru_cache(maxsize=4096)
def _ingredient(words):
    """The ingredient that a food's name or a whole line shows first, and whether only the title makes it visible."""
    (word, faint), _, found = next(iter(_all(_INGREDIENTS, words)), ((None, 0), False, None))
    return (None, False) if not word or _hidden(words, found) else (word, bool(faint))


def _shown(title):
    """The ingredients that a title names, in its order."""
    return list(dict.fromkeys(word for (word, _), _, found in _all(_INGREDIENTS, title) if word and not _hidden(title, found)))


def _last(part, *, allowed=lambda word, only_last: True):
    """The dish type that a part of a title names last, or None."""
    return next((word for word, only_last, match in reversed(_all(_DISHES, part))
                 if (not only_last or match.end() == len(part)) and allowed(word, only_last)), None)


def _type(title):
    """The dish type that a title names, or None."""
    # "Mac and cheese" is one dish, though "and" is in its name.
    if whole := next((word for word, _, match in _all(_DISHES, title) if AND.search(match[0]) and match.end() == len(title)), None):
        return whole
    dish = SIDE.split(title)[0]
    # In "beef stew and dumplings" the first is the dish. In "ham and cheese omelet" it is the last.
    first = AND.split(dish)[0]
    named = (_last(first, allowed=lambda word, only_last: not only_last and word not in FOODS_TOO) if first != dish else None) or _last(dish)
    if named:
        return named
    shown = _shown(dish)
    vegetables = not set(shown) & FROM_ANIMALS and (
        bool(shown) and set(shown) <= VEGETABLES or re.search(r"(?<!\w)(?:vegetable|veggie)s?(?!\w)", dish))
    if ROASTED.search(dish):
        # A roast is drawn as a joint of meat.
        animal = next((word for word in shown if word in FROM_ANIMALS), None)
        if animal or not shown:
            return "vegetables" if vegetables else "roast" if animal in (*MEAT, None) else PLATE
        return "vegetables" if vegetables or set(shown) & VEGETABLES else PLATE
    if vegetables:
        return "vegetables"
    # "Chicken with rice" is drawn as rice, but steak with eggs is not drawn as eggs.
    return _last(title, allowed=lambda word, only_last: not only_last and word not in ("eggs", "bread")) if dish != title else None


def _color(dish, title, words):
    if re.search(r"brownie|(?<!\w)(?:chocolate|cocoa)", title) and dish in BAKED - {"drink"} and "chocolate chip" not in title:
        return "dark_brown"
    if dish == "stir_fry" and "rice" in title:
        return "cream"
    if dish == "soup" and "chicken" in title:
        return "golden"
    if dish not in TINTED and dish != "curry":
        return USUAL[dish]
    if named := _COLOR_WORD.search(title):
        return named[1]
    if named := _all(_CURRIES if dish == "curry" else _TINTS, title):
        return named[0][0]
    if dish in BAKED and any("cocoa" in each for each in words):
        return "dark_brown"
    if dish in ("soup", "pasta", "sauce") and any(_ingredient(each)[0] == "tomato" for each in words):
        return "red"
    return USUAL[dish]


def _visible(word, dish):
    return word not in ITSELF.get(dish, ()) and dish in ONLY_IN.get(word, {dish}) and not (dish in BAKED and word in NOT_IN_BAKED)


def _words(line, names):
    """A line by its food's name, or by its own words without one. Of alternatives the first counts."""
    needs = (line.get("interpretation") or {}).get("requirements") or []
    if not needs:
        return [_plain(line["text"])]
    return [_plain(names.get(choice.get("food_id")) or choice["food"]) for choice in (need["choices"][0] for need in needs)]


def draw(document, names):
    """The drawing for a recipe with the foods it uses now, or None when nothing says what it is. `names` has them by ID."""
    title = WITHOUT.sub(" ", _plain(document["title"])).strip()
    words = [each for line in document.get("ingredients") or [] for each in _words(line, names)]
    dish, shown = _type(title), _shown(title)
    seen = [found for each in words if (found := _ingredient(each))[0]]
    lying = [word for word, faint in seen if not faint]
    if NO_MEAT.search(title):
        # "Vegan chicken" is no chicken. In "chicken and veggie stir fry" a line has the chicken.
        shown = [word for word in shown if word not in FROM_ANIMALS or word in lying]
    if not dish and not shown:
        dish = next((word for word in lying if word in ("pasta", "noodles")), None)
    if not dish and not shown and not lying:
        return None
    dish = dish or PLATE
    # Honey in the name of a ham is a taste, not a pool of syrup.
    listed = [*(word for word in shown if word not in ITSELF.get(dish, ()) and (word != "syrup" or dish in BAKED)),
              *sorted((word for word in lying if _visible(word, dish)), key=lambda word: 2 if word in FOR_TASTE else 1 if word in ON_TOP else 0)]
    return {"dish_type": dish, "color": _color(dish, title, words), "ingredients": list(dict.fromkeys(listed))[:MAX_INGREDIENTS]}
