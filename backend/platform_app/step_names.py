"""Which ingredients the text of a step names.

A mention is certain only when the wording proves it: the ingredient's own name, whole, with
nothing around it that could make it another food. Everything else that might be the
ingredient is a possible use. A step can use what it does not name clearly.
"""
from collections import defaultdict
from itertools import product
import re
from typing import NamedTuple
import unicodedata

from platform_app.ingredient_parser import COUNTED, INFORMAL, LINE_COUNTED, UNITS, interpret, unreadable
from platform_app.step_text import GLYPHS, ONES, TENS

# How a food is handled or how large it is. It stays the same food.
NEUTRAL = frozenset(
    "small medium large extra virgin fresh freshly unsalted salted softened melted chopped minced sliced diced grated shredded "
    "crumbled beaten cubed halved quartered peeled unpeeled seeded pitted cored trimmed drained rinsed washed cooked uncooked "
    "raw prepared cooled chilled cold warm warmed toasted roughly finely thinly thickly coarsely lightly well packed "
    "sifted cut torn crushed mashed juiced zested soaked thawed frozen browned boneless skinless bone skin reserved remaining "
    "whisked strained measured kosher good quality organic tender".split())
# Said beside a name that does not have them, these may mean another food: fresh basil is not the dried basil.
KINDS = frozenset("fresh frozen raw salted unsalted virgin".split())
# Words of a name that do not name the food by themselves: "a heavy pan" is not heavy cream.
DESCRIBING = NEUTRAL | frozenset(
    "heavy light dark white black red green yellow brown blue pink purple golden orange whole half low full reduced fat free sodium lean plain sweet "
    "sweetened unsweetened sour bitter hot mild spicy strong all purpose self rising baking cooking frying grilling table cake bread "
    "pastry vegetable vegetables sea fine coarse flaky ground dried smoked roasted cured pickled canned tinned bottled jarred ripe baby "
    "young old new thick thin long short wide round flat big mini jumbo soft firm hard crisp crunchy creamy smooth natural pure "
    "dry real instant quick active regular standard style type grade a b ice water room temperature part parts mix mixed can cans piece "
    "pieces chunk chunks slice slices strips cubes wedges rounds rings leaf leaves stem stems top tops tip tips end ends inch cm mm "
    "bought store homemade leftover optional garnish serving serve taste needed desired pan bowl dish knife oven heat time minutes minute hours hour "
    "side sides batch batches step best your own favorite favourite choice other".split())
# Bare, these mostly mean something the cook has made: "the sauce" is not the soy sauce.
MADE = frozenset(
    "sauce mixture dough batter filling paste dressing mix water juice juices leaves seeds zest skin fat liquid pieces slices "
    "halves cubes strips sheets powder topping glaze syrup spread sprigs crust shells marinade brine rub crumbs crumb flakes "
    "wedges chunks rounds stalks stems tops whites yolks bones base blend puree spray seasoning dish pan bowl".split())
_FUNCTION = (
    "a an the this that these those your our my its their of and or plus then with without in into to from on onto over under at "
    "for by as until till while when once if before after through around between along inside outside off up down out back per each "
    "every all both any some no not only just also too so now next first finally is are was be been has have it them they which "
    "but than except about more again together aside together gently slowly gradually evenly well briefly carefully immediately "
    "completely thoroughly will should must can may goes go gets get stays stay there here where whose do does").split()
FUNCTION = frozenset(_FUNCTION)
# What may stand right before a name and leave it that food. "Brown", "roast" and "baking" may not: "brown sugar" is another one.
BEFORE = FUNCTION - {"not"} | frozenset(
    "add adds adding stir stirring mix combine combining melt melting heat warm pour pouring sprinkle sprinkling drizzle "
    "drizzling whisk whisking beat beating fold folding toss tossing place put arrange layer scatter spread cook boil simmer fry saute bake "
    "grill sear blanch poach chop dice slice grate peel cut crush drain rinse wash soak marinate rub brush dredge crack "
    "separate sift dissolve blend process knead reduce use using include including incorporate dot divide halve trim remove removing "
    "return transfer reserve reserving serve garnish scoop scrape spoon soften chill cool cover rest remaining "
    "leftover additional another extra other enough little few couple second last same much many most part bit "
    "half quarter third quarters thirds".split())
ADVERBS = frozenset(
    "slowly gradually gently evenly lightly quickly carefully thoroughly completely finely thinly roughly immediately generously occasionally "
    "constantly continuously frequently briefly vigorously firmly loosely tightly directly separately sparingly partially periodically".split())
FOLLOWING = FUNCTION - {"of"} | ADVERBS | frozenset("using halfway separately alternately first later whole overnight".split())
# "Butter the pan": the name is what the cook does.
_OBJECT = frozenset("the a an your each both it them every all one two three four".split())
_STARTS = frozenset("then now next first finally meanwhile lightly generously well liberally".split())
_POINTING = frozenset("the your this that these those".split())
_NAME_ENDS = frozenset("of in with at from for on without to as".split())

_WORD = re.compile(rf"(?:[^\W\d_{GLYPHS}]|[\u0300-\u036f])+(?:['’](?:s|t)\b)?")
_SENTENCE = re.compile(r"[.!?;:](?=\s|$)|\n")


class Word(NamedTuple):
    start: int
    end: int
    text: str
    forms: frozenset


def _folded(text):
    plain = "".join(each for each in unicodedata.normalize("NFKD", text) if not unicodedata.combining(each))
    plain = plain.casefold().split("'")[0].split("’")[0]
    return _SPELLINGS.get(plain, plain)


def _forms(word):
    """A word as it may be written for one or several: "berries" and "berry"."""
    found = {word}
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        found.add(word[:-1])
        if word.endswith("ies"):
            found.add(word[:-3] + "y")
        elif word.endswith("ves"):
            found |= {word[:-3] + "f", word[:-3] + "fe"}
        elif word.endswith("oes") or word.endswith(("ses", "xes", "zes", "ches", "shes")):
            found.add(word[:-2])
    return frozenset(found)


def words(text):
    return [Word(match.start(), match.end(), folded, _forms(folded))
            for match in _WORD.finditer(text) if (folded := _folded(match[0]))]


# Other words a step may use for the same thing.
_KNOWN_PARTS = {"egg": ("yolk", "yolks", "whites"), "garlic": ("clove", "cloves")}
_SPELLINGS = {"yoghurt": "yogurt", "yoghurts": "yogurts", "chilli": "chili", "chillies": "chilies", "chile": "chili", "chiles": "chilies",
              "chilis": "chilies"}


def _listed(text):
    return frozenset(form for word in text.split() for form in _forms(word))


# What a step may call a food instead of its name: "the cheese" for the mozzarella. A possible use, never a certain one.
_CALLED = [(frozenset(calls.split(", ")), _listed(foods)) for calls, foods in (
    ("cheese", "mozzarella parmesan parm parmigiano reggiano cheddar feta gruyere pecorino romano ricotta provolone asiago gouda brie havarti "
               "manchego halloumi gorgonzola stilton emmental fontina mascarpone cotija jack colby swiss paneer camembert burrata quark cheese"),
    ("herb", "basil parsley cilantro coriander thyme rosemary oregano sage mint dill chives tarragon marjoram bay chervil lemongrass herbs"),
    ("spice, seasoning", "salt pepper peppercorns cumin paprika turmeric cinnamon nutmeg cloves cardamom allspice cayenne chili coriander ginger "
                         "oregano thyme basil fennel mustard curry masala saffron sumac anise mace seasoning spices"),
    ("vegetable, veg, veggie, aromatic, produce",
     "onions shallots scallions leeks garlic ginger carrots celery potatoes tomatoes peppers chili jalapenos zucchini courgettes eggplant "
     "aubergine squash pumpkin broccoli cauliflower cabbage kale spinach chard lettuce arugula rocket mushrooms peas beans corn "
     "sweetcorn asparagus cucumber radishes beets beetroot turnips parsnips fennel okra artichokes sprouts capsicum yams greens vegetables"),
    ("green, salad", "spinach kale chard lettuce arugula rocket cabbage watercress scallions greens salad collards"),
    ("meat", "beef pork lamb veal chicken turkey duck bacon ham sausages pancetta prosciutto chorizo steak mince venison ribs brisket meat salami"),
    ("poultry, bird", "chicken turkey duck goose hen"),
    ("fish, seafood, shellfish", "salmon cod tuna halibut trout haddock tilapia bass snapper anchovies shrimp prawns scallops mussels clams crab "
                                 "lobster squid sardines mackerel fish monkfish"),
    ("pasta, noodle, macaroni", "spaghetti penne linguine fettuccine rigatoni macaroni fusilli farfalle orzo lasagna lasagne tagliatelle "
                                "pappardelle ravioli tortellini ziti orecchiette angel ramen udon soba vermicelli noodles pasta shells"),
    ("nut", "almonds walnuts pecans hazelnuts cashews pistachios peanuts macadamia pine nuts"),
    ("fruit, berry", "apples pears bananas berries strawberries blueberries raspberries blackberries cranberries cherries peaches plums apricots "
                     "mangoes pineapple grapes oranges lemons limes raisins currants dates figs fruit rhubarb"),
    ("bean, legume, pulse", "beans chickpeas garbanzo lentils peas edamame cannellini pinto kidney"),
    ("bread, toast", "baguette ciabatta sourdough brioche buns rolls bread toast"),
    ("chocolate, chip, morsel", "chocolate chips morsels cocoa"),
    ("sweetener", "sugar honey syrup molasses stevia agave"),
)]
# Two names for one food.
_SAME = [(frozenset(calls.split(", ")), _listed(foods)) for calls, foods in (
    ("scallion, green onion, spring onion", "scallions onions"), ("cilantro, coriander", "cilantro coriander"),
    ("stock, broth, bouillon", "stock broth bouillon"),
    ("eggplant, aubergine", "eggplant aubergine"), ("zucchini, courgette", "zucchini courgettes"), ("arugula, rocket", "arugula rocket"),
    ("shrimp, prawn", "shrimp prawns"), ("chickpea, garbanzo", "chickpeas garbanzo"), ("beet, beetroot", "beets beetroot"),
    ("cornstarch, cornflour", "cornstarch cornflour starch"), ("capsicum, pepper", "capsicum"), ("parmesan, parm, parmigiano", "parmesan parm parmigiano"),
    ("mayonnaise, mayo", "mayonnaise mayo"), ("bicarb, bicarbonate", "soda"), ("mince", "beef pork lamb turkey"), ("confectioner, icing", "sugar"),
    ("steak, roast, joint", "beef pork lamb steak"), ("chicken", "thighs breasts drumsticks wings"), ("corn", "sweetcorn"), ("jalapeno", "chili"),
)]
# Foods that no such word means. Any other food may be one of them.
_STAPLES = _listed(
    "flour sugar butter oil salt water milk cream eggs vinegar yeast soda powder vanilla honey syrup rice stock broth wine cornstarch starch sauce "
    "mustard ketchup mayonnaise paste extract crumbs breadcrumbs oats oatmeal chocolate cocoa yogurt lard shortening margarine molasses gelatin tofu beer "
    "coffee tea juice buttermilk sherry quinoa couscous coconut tahini miso tortillas").union(*(foods for _, foods in _CALLED))


class Name(NamedTuple):
    words: tuple  # The words that make the food what it is, as sets of forms. The last one is the head.
    extras: frozenset  # Words of the name that only describe it.
    whole: bool  # Whether the wording is plain enough to be recognized.
    unit: str | None = None  # The unit that is one of these words, as in "2 rosemary sprigs".


def _name(food):
    """The name in a food's wording, or None when it holds only descriptions."""
    front = re.split(r"[,;(]", food)[0]
    listed = words(re.sub(r"\d+(?:\.\d+)?\s*%", " ", front))
    joined = [bool(re.search(r"\w-$|\w‐$", front[:word.start]) or re.match(r"[-‐]\w", front[word.end:])) for word in words(front)]
    if len(joined) != len(listed):
        joined = [False] * len(listed)
    plain = not re.search(r"[\d/&]", re.sub(r"\d+(?:\.\d+)?\s*%", " ", front))
    for index, word in enumerate(listed):
        if word.text in _NAME_ENDS and not joined[index] and index:
            listed, joined, plain = listed[:index], joined[:index], False
            break
    kept = [word for word, linked in zip(listed, joined) if word.text not in NEUTRAL and (linked or word.text not in FUNCTION)]
    if any(word.text in ("and", "or") and not linked for word, linked in zip(listed, joined)):
        plain = False
    kept = [word for word in kept if not (word.text in ("in", "on", "off") and len(kept) > 1)]
    if not kept or (words(front) and words(front)[0].text in ("to", "as", "for")):
        return None
    return Name(tuple(word.forms for word in kept),
                frozenset(word.text for word in listed if word.text in NEUTRAL), plain)


class Ingredient(NamedTuple):
    identity: str
    names: tuple
    naming: frozenset  # Every other word that may stand for it.
    reading: dict | None  # What the line says, or None when nobody could read it.


# The units that a step says before a food. It has no "c", because "180 C" is a temperature.
_IN_STEPS = {*UNITS, *COUNTED, *COUNTED.values(), *INFORMAL}


def _with_unit(text, choice):
    """The name of a line's food with the unit beside it, where a step would not know that word for a unit."""
    amount, food = choice["amount"], choice["food"]
    unit = amount.get("unit")
    if not unit:
        return None
    written = {each for each in (unit, LINE_COUNTED.get(unit)) if each}
    after = re.search(rf"(?<!\w){re.escape(food)}\s+({'|'.join(map(re.escape, written))})(?!\w)", text, re.I)
    before = (amount.get("source_unit") or unit).casefold()
    if not after and before in _IN_STEPS:
        return None
    found = _name(f"{food} {after[1]}" if after else f"{before} {food}")
    return found and found._replace(unit=unit)


def ingredient(line):
    """What a step may call this line. It goes by its saved food and by the food its own words name."""
    text, saved = line["text"], line.get("interpretation") or {}
    current = bool(saved.get("requirements")) and not saved.get("needs_review") and saved.get("source_text") in (None, text)
    # The rules alone, as the diagram and its conversion read a line without a saved reading (B13-A21).
    read = interpret(text).model_dump()
    # Newer rules may find a second food in a line that was saved with one. Its saved reading counts.
    if current and len(read["requirements"]) > len(saved["requirements"]):
        read = None
    readings = [reading for reading in (saved if current else None, read) if reading and reading.get("requirements")]
    foods = [choice["food"] for reading in readings for requirement in reading["requirements"] for choice in requirement["choices"]]
    unread = unreadable(text) or not readings
    said = [name for food in dict.fromkeys(foods) if (name := _name(food))] if not unread else []
    if said and read:
        said += [name for need in read["requirements"] for choice in need["choices"] if (name := _with_unit(text, choice))]
    naming = {form for name in said for forms in name.words for form in forms}
    if not said:
        measures = {_folded(unit) for unit in (*UNITS, *COUNTED, *COUNTED.values(), *INFORMAL)}
        naming = {form for word in words(text) if word.text not in FUNCTION and word.text not in measures for form in word.forms}
    for food in foods if said else ():
        naming |= {form for word in words(food) if word.text not in FUNCTION for form in word.forms}
    # "Bread crumbs" may be written as one word.
    naming |= {"".join(each) for name in said for each in product(*name.words)} if said and max(len(name.words) for name in said) < 4 else set()
    for name in said:
        naming |= {part for head in name.words[-1] for part in _KNOWN_PARTS.get(head, ())}
    naming = {word for word in naming if word not in DESCRIBING and word not in ONES and word not in TENS and len(word) > 1}
    return Ingredient(line["id"], tuple(said), frozenset(naming), None if unread else readings[0])


class Mention(NamedTuple):
    first: int  # Positions in the step's list of words.
    last: int
    owners: frozenset
    certain: bool  # Names one ingredient, whole, and nothing around it makes it another food.
    single: bool  # Written for one, where the name of the line is for several.
    done: bool  # What the cook does with it, as in "Butter the pan".
    unit: str | None = None  # The unit that is one of its words, as in "2 rosemary sprigs".


class Book:
    """The names of a recipe's ingredients, ready to look up."""

    def __init__(self, ingredients):
        self.ingredients = ingredients
        self.called, self.same = defaultdict(set), defaultdict(set)
        for item in ingredients:
            for calls, foods in _CALLED:
                if item.naming & foods or not item.naming & _STAPLES:
                    for call in calls:
                        self.called[call].add(item.identity)
            for calls, foods in _SAME:
                if item.naming & foods:
                    for call in calls:
                        self.same[call].add(item.identity)
        self.heads, self.naming, self.unread = defaultdict(list), defaultdict(set), []
        for item in ingredients:
            for name in item.names:
                for form in name.words[-1]:
                    self.heads[form].append((item.identity, name))
            for word in item.naming:
                self.naming[word].add(item.identity)
            if not item.names:
                self.unread.append(item)

    def mentions(self, text, said):
        """Every mention in a step, and the other ingredients that a word of it may stand for."""
        spans = [span for index in range(len(said)) if (span := self._at(text, said, index))]
        # A mention ends at its own word, so a longer one around it starts no later and ends within a few words.
        kept = [span for n, span in enumerate(spans) if not any(
            other.first <= span.first and span.last < other.last for other in spans[n + 1:n + 12])]
        covered = {index for span in kept for index in range(span.first, span.last + 1)}
        possible = {identity for span in kept if not span.certain for identity in span.owners}
        # "The cheese" may be the parmesan too, and "the cheddar cheese" is not.
        sure = {index for span in kept if span.certain for index in range(span.first, span.last + 1)}
        long = {index for span in kept if span.first < span.last for index in range(span.first, span.last + 1)}
        for index, word in enumerate(said):
            if index not in long:
                possible |= self.meant(text, said, index, named=index in sure)
        possible -= {identity for span in kept if span.certain for identity in span.owners}
        for index, word in enumerate(said):
            if index not in covered:
                possible |= {identity for form in word.forms for identity in self.naming.get(form, ())}
                if index + 1 < len(said) and _joined(text, said, index):
                    possible |= {identity for form in said[index + 1].forms for identity in self.naming.get(word.text + form, ())}
        return kept, possible

    def meant(self, text, said, index, named=False):
        """The ingredients that an everyday word such as "cheese" or "green onions" may stand for, beside one it names."""
        last = said[index - 1].text + " " if index and _joined(text, said, index - 1) else ""
        return {identity for form in said[index].forms for call in (form, last + form)
                for calls in ((self.called,) if named else (self.called, self.same)) for identity in calls.get(call, ())}

    def _at(self, text, said, index):
        """The mention whose last word is at `index`."""
        head = said[index]
        listed = [entry for form in head.forms for entry in self.heads.get(form, ())]
        if not listed:
            return None
        owners = {identity for identity, _ in listed}
        best = []
        for identity, name in listed:
            size, first = 1, index
            while size < len(name.words) and first and name.words[-size - 1] & said[first - 1].forms and _joined(text, said, first - 1):
                size, first = size + 1, first - 1
            described = first
            while described and said[described - 1].text in NEUTRAL and _joined(text, said, described - 1):
                described -= 1
            extras = len({word.text for word in said[described:first]} & name.extras)
            best.append(((size, extras), size == len(name.words), identity, first, described, name))
        top = max(entry[0] for entry in best)
        leading = [entry for entry in best if entry[0] == top]
        winners = {entry[2] for entry in leading}
        whole = any(entry[1] for entry in leading)
        first, described = leading[0][3], leading[0][4]
        rivals = {item.identity for item in self.unread if all(word.forms & item.naming for word in said[first:index + 1])}
        clear = len(winners) == 1 and not rivals and (owners == winners or (whole and top > (1, 0)))
        if not clear:
            return Mention(first, index, frozenset((winners if whole and top[0] > 1 else owners) | rivals), False, False, False)
        names = [entry[5] for entry in leading]
        bare = not whole and top[0] == 1 and head.forms & MADE
        another = {word.text for word in said[described:first]} & KINDS - names[0].extras
        done = _done_to(text, said, described, index)
        certain = (not done and any(name.whole for name in names) and not bare and not another
                   and _opens(text, said, described) and _closes(text, said, index))
        single = not any(name.words[-1] <= head.forms for name in names)
        return Mention(first, index, frozenset(winners), certain, single, done, names[0].unit)


def gap(text, said, index):
    """What stands between a word and the next one."""
    return text[said[index].end:said[index + 1].start if index + 1 < len(said) else len(text)]


def _joined(text, said, index):
    return bool(re.fullmatch(r"\s+|\s*[-‐‑]\s*", gap(text, said, index)))


def _opens(text, said, index):
    """Whether what stands before a name leaves it a name: "the butter", not "peanut butter"."""
    before = text[said[index - 1].end if index else 0:said[index].start]
    if before.strip():
        return not re.search(r"[-‐‑'’%]\s*$", before)
    first = index
    while first and said[first - 1].text in _POINTING and not gap(text, said, first - 1).strip():
        first -= 1
    if first and said[first - 1].text == "of":
        # "A ladleful of stock" and "two-thirds of the sugar" are a part of it.
        source = said[first - 2].text if first > 1 and not gap(text, said, first - 2).strip() else ""
        return source in MEASURE_WORDS or source == "all"
    return not index or said[index - 1].text in BEFORE or said[index - 1].text in MEASURE_WORDS or bool(said[index - 1].forms & ONES.keys())


MEASURE_WORDS = frozenset(part for unit in (*UNITS, *COUNTED, *COUNTED.values(), *INFORMAL, "fl oz") for part in unit.split())


def _closes(text, said, index):
    """Whether what stands after a name ends it: "flour and", not "flour mixture"."""
    after = gap(text, said, index)
    if after.strip():
        return not re.match(r"\s*[-‐‑'’]\w", after + "x") and not re.match(r"\s*/", after)
    if index + 1 == len(said):
        return True
    word = said[index + 1].text
    return word in FOLLOWING or word in ONES


def _done_to(text, said, first, last):
    """Whether the name is what the cook does, as in "Butter the pan" or "butter and flour a tin"."""
    before = text[said[first - 1].end if first else 0:said[first].start]
    before_it = said[first - 1].text if first else ""
    opening = (not first and not before.strip(" \t([")) or bool(_SENTENCE.search(before)) or before_it in _STARTS
    if opening:
        return True
    joined = before_it in ("and", "or", "to") or "," in before
    after = said[last + 1].text if last + 1 < len(said) and not gap(text, said, last).strip() else ""
    number = re.match(rf"\s*[\d{GLYPHS}]", text[said[last].end:said[last].end + 9])
    return bool(joined and (after in _OBJECT or after in _STARTS or after.endswith("ly") or number))
