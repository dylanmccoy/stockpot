"""The times in each step of a recipe and the amounts it uses.

Worked out from a document on each read and never saved. A cook follows an amount shown beside
a step, so anything uncertain gives none. `read` and `uses` are the whole interface.
"""
from bisect import bisect_left, bisect_right
from fractions import Fraction
import re
from typing import Any, NamedTuple, TypedDict

from platform_app.amount_evidence import REPEATED, SEVERAL
from platform_app.engineering import allocated, resolved_inputs
from platform_app.ingredient_models import Amount
from platform_app.ingredient_parser import COUNTED, UNITS, unreadable
from platform_app.plan_lines import factor, held_scale, recipe_factor, scale_amount, states_line
from platform_app.step_names import ADVERBS, DESCRIBING, FUNCTION, MADE, MEASURE_WORDS, NEUTRAL, Book, Mention, gap, ingredient, words
from platform_app.step_text import GLYPHS, OF_ITS_LINE, ONES, PARTS, TENS, Written, before, timed, times, written
from platform_app.units import unit_info

# "All the ingredients", "everything" and "the rest" may be any of them. "The remaining ingredients" are those no earlier step names.
_ANY = re.compile(r"\b(?P<rest>(?:remaining|other|rest\s+of(?:\s+(?:the|your))?)\s+(?:[\w-]+\s+){0,2}?)?"
                  r"(?:ingredients?|everything|toppings|garnishes|fixings|liquids)\b"
                  r"|\bthe\s+(?:rest|remainder)\b(?!\s+of\b)", re.I)
# Words that take a part of what they stand beside, or more of it.
_PARTS = frozenset("half halves third thirds quarter quarters fourth fourths fifth fifths sixth sixths eighth eighths "
                   "some little bit part portion most much many remaining rest leftover remainder reserved additional extra more another "
                   "few several couple enough last double twice triple".split())
_PART_OF = _PARTS | NEUTRAL | {"of", "the", "your", "this", "that", "these", "a", "an"}
# "Scatter the remaining herbs": a step before this one took only a part. A bit of something may as well be more of it.
_LEFT = frozenset("half halves third thirds quarter quarters fourth fourths rest leftover remainder remaining reserved".split())
_SOME = frozenset("some little bit few several couple".split())
_TAKEN = frozenset("on over onto for into aside back in with to and at".split())
# What such a word may stand beside without saying anything about an ingredient.
_NOT_FOOD = MADE | frozenset("time way side sides heat minute minutes hour hours second seconds batch batches tender thinly quickly slowly oven "
                             "surface excess layer layers top bottom edges step steps patties cookies pancakes balls meatballs tortillas "
                             "dumplings loaves rolls ingredient ingredients".split())
_ENOUGH = frozenset("cool cooled cold warm hot thick thin soft large big small long".split())
# In such a sentence nobody can tell whether the cook uses the whole amount.
_CONDITION = re.compile(
    r"\b(?:without|no(?!\s+longer)|never|(?:do|does|is|are|be|should|must|will)\s+not|not(?!\s+(?:only|just)\b)|omit\w*|skip\w*|"
    r"except\w*|unless|if|optional\w*|instead|avoid\w*|substitut\w*|swap\w*|leav(?:e|ing)\s+out|all\s+but|minus|adjust\w*|to\s+taste|"
    r"as\s+(?:needed|desired|required|necessary|you\s+like|much|many|little)|alternatively|either|only|up\s+to|at\s+(?:least|most)|"
    r"or(?!\s+(?:until|so|longer|overnight|just|by|as|when)\b))\b|\w+n['’]t\b|%", re.I)
# Said anywhere in a step, these repeat its amounts. The rest of `REPEATED` counts in its own sentence.
_WHOLE_STEP = re.compile(r"\b(?:repeat\w*|again|batch(?:es)?|likewise|similarly|ditto|do the same|(?:the )?same (?:for|with|to|in|on|into))\b", re.I)
# "Saving a handful for the top", "keep a few leaves", "set some aside": a part of what the step names is kept back.
_KEPT = re.compile(
    r"\b(?:(?P<verb>reserv|sav|keep|hold|withhold|retain|leav|set|sett|put|putt)(?:e|ing)?)\b(?:\s+(?:back|aside|out|over|just|only|about|roughly|maybe))*\s+"
    rf"(?P<much>(?:an?|some|half|few|several|enough|part|most|{'|'.join(ONES)}|{'|'.join(TENS)})\b|[\d{GLYPHS}])(?P<rest>[^.;!?\n]{{0,80}})", re.I)
_MIXTURES = "|".join(sorted(MADE - set("leaves sprigs slices halves pieces cubes strips flakes".split())))
_SOMETHING_ELSE = re.compile(rf"\bof\s+(?:the\s+|your\s+)?(?:\w+\s+)?(?:{_MIXTURES})\b"
                             r"|\b(?:eye|lid|border|gap|space|inch|cm)\b", re.I)
# "A half-cup of sugar" is an amount that `written` leaves out, because "a 2-cup dish" is a size.
_HYPHENED = re.compile(rf"(?:[\d{GLYPHS}]|\b(?:{'|'.join((*ONES, *PARTS))}))-"
                       rf"(?:{'|'.join(map(re.escape, sorted(MEASURE_WORDS, key=len, reverse=True)))})\b", re.I)
_SEVERAL = re.compile(rf"\b(?:both|{SEVERAL})\b", re.I)
_SIDES = re.compile(r"\b(?:on\s+)?(?:per|each|every|both|a)\s+sides?\b", re.I)
_STOP = re.compile(r"[.!?](?=\s+[^a-z\s]|\s*$)|[;\n]")
_AT_A_TIME = re.compile(r"\s*(?:or\s+so\s+)?at\s+a\s+time\b", re.I)
# "Reduced to 1 cup" and "makes 2 cups" say what the step gives.
_RESULT = re.compile(r"\b(?:to|into|until|by|is|are|measures?|makes?|yields?|have|holds?)\s+(?:(?:about|you|roughly|a|the)\s+)*$", re.I)
_ABOUT = re.compile(r"(?:\b(?:about|around|roughly|approximately|approx\.?|nearly|almost)|~)\s*$", re.I)
# What may join an amount to the name before it: "the flour (2 cups)", "flour plus 2 tbsp".
_BESIDE = re.compile(r"\s*[,(:–—-]?\s*(?:(?:about|plus|minus|less|and|or|another)\s+)*", re.I)
_EXTRA = r"extra(?![\s-]+(?:virgin|large|small|firm|lean|fine|sharp|dry|light|dark|thick|thin|ripe|long|wide|creamy|crunchy|old|soft)\b)"
# A line that keeps some back, or leaves its amount to the cook, has no one amount for a step.
_OPEN_LINE = re.compile(
    r"\b(?:divided|half(?!\s*-?\s*(?:and|&)\b)|third|quarter|rest|some|part|more|additional|reserved?|separated|remaining|"
    r"plus\s+(?:some|a\b|extra)|to\s+taste|(?:as|if|or|when)\s+(?:needed|desired|required|necessary)|"
    rf"optional\w*\s+for|{_EXTRA})\b", re.I)
# What may stand after the first comma, bracket or joining word of a line that says how much there is in all: "softened",
# "peeled and cut into 1-inch chunks", "divided". Anything else, such as "plus some for the pan", may mean more of it.
_TAIL = re.compile(r"[,(;+]|\b(?:plus|and|with|for|as|to|or)\b(?!\s*\d)", re.I)
_HANDLED = (DESCRIBING - {"extra", "leftover", "optional", "other"}) | ADVERBS | MEASURE_WORDS | {"divided", "separated", "and", "into", "at", "in"}
# "(240 ml)", "(about 480 ml)" and "(14 oz)" say the amount again or the size of a can. That is not more of it.
_SAID_AGAIN = re.compile(rf"\((?:(?:about|around|roughly|approximately|approx\.?)\s+|~\s*)?[\d{GLYPHS}][\d{GLYPHS}\s./–-]*"
                         rf"(?:{'|'.join(map(re.escape, sorted(MEASURE_WORDS, key=len, reverse=True)))})\.?\)", re.I)


# Said in a later step, these repeat the steps before it. Only a veto: what proves an amount is in `_Recipe._scaling`.
_REPEATS_EARLIER = re.compile(r"\b(?:repeat\w*|likewise|similarly|ditto|(?:do|in|make)\s+the\s+same|the\s+same\s+(?:way|with|for)|same\s+way|"
                              r"continue\s+(?:with|making|until\s+all))\b", re.I)
# The words of plain cooking. Among nothing else, an amount is for the whole batch. No word for a dish, a piece, a serving,
# a part or a repeat is one of them.
_PLAIN = ((FUNCTION - {"each", "every", "per", "both", "any", "some", "again", "once", "all"})
          | (NEUTRAL - {"remaining", "reserved", "halved", "quartered"}) | ADVERBS | MEASURE_WORDS) | frozenset(
    "add adding stir stirring mix mixing combine combining melt melting heat heating warm warming pour pouring whisk whisking beat beating cook cooking "
    "bring boil boiling simmer simmering fry frying saute sauteing toss tossing cream creaming blend blending whip whipping brown browning sear searing "
    "soften softening sweat season deglaze dissolve bloom toast reduce reducing fold folding knead kneading sift process pulse puree marinate drain cover "
    "remove set preheat swirl incorporate serve "
    "pan saucepan skillet pot stockpot wok bowl oven dutch blender processor food mixer stand casserole jug fitted paddle hook attachment electric "
    "medium high low moderate heavy bottomed based nonstick non stick deep wide cast iron clean dry hot smooth combined golden "
    "translucent soft fragrant shimmering thick thickened light fluffy frothy creamy foamy dissolved incorporated bubbling pale stiff peaks "
    "about mixture batter dough sauce soup water minutes minute hours hour".split())
# What "a" or a number may stand before in a step without being a part of an ingredient: things to cook with and what a cook makes.
_THINGS = frozenset(
    "pan saucepan skillet pot stockpot wok bowl oven blender processor mixer casserole jug dish tray sheet rack tin plate platter board surface "
    "spoon fork whisk spatula knife lid towel cloth foil colander sieve ladle thermometer paddle hook "
    "side boil simmer well mound hole ball dough paste batter sauce mixture disc disk log rectangle circle crust stir foam peak peaks crumb crumbs temperature "
    "minute minutes hour hours time while bit".split())
# What may stand between the amounts of one list.
_LISTING = NEUTRAL | {"and", "with", "plus", "of", "the"}
_ONE = re.compile(rf"\b(?:an?|{'|'.join((*ONES, *TENS))})\b|(?<![\w.])[\d{GLYPHS}]+", re.I)
_HEAT = re.compile(r"\d+\s*(?:°|º|degrees?\b)\s*[CF]?\b|\bstep\s+\d+|\d+\s*[x×]\s*\d+", re.I)
# "In a pan" and "over a flame" say where.
_PLACED = frozenset("in into onto on over under until around through inside".split())
_NOT_ALL = re.compile(r"\bnot\s+(?:need|use|want|require)\b", re.I)
_SIZES = frozenset("inch inches cm mm centimeter centimeters centimetre centimetres".split())


# What the recipe page reads. These only document, as in measurement_evidence.py.
class StepTime(TypedDict):
    start: int
    end: int
    min_seconds: int
    max_seconds: int


class WrittenAmount(TypedDict):
    """`start` and `end` count code points of the step. With `as_written` the words keep the recipe's own amount."""
    start: int
    end: int
    as_written: bool
    ingredient_id: str | None
    amount: dict[str, Any] | None


class StepIngredient(TypedDict):
    ingredient_id: str
    amount: dict[str, Any] | None


class StepDetails(TypedDict):
    step_id: str
    times: list[StepTime]
    written_amounts: list[WrittenAmount]
    ingredients: list[StepIngredient]


class _Place(NamedTuple):
    """An amount written in a step."""
    amount: Written
    identity: str | None  # The ingredient it is tied to.
    listed: int  # The same number for the amounts of one list.


class _Step(NamedTuple):
    identity: str
    text: str
    times: list
    amounts: list
    named: dict  # Ingredients the step names for certain, with one of the mentions.
    possible: frozenset
    unsure: frozenset  # Ingredients whose whole amount this step may not take.
    doubted: frozenset  # Ingredients with a written amount that nobody can tell, so the others may be a part of it.
    rest: bool  # Whether it uses what no earlier step names.
    repeats: bool  # Whether it does the steps before it again.
    plain: bool  # Whether the whole step is plain cooking.


def _blank(text, spans):
    """The text with some places blank, so that every other place stays where it was."""
    for start, end in spans:
        text = text[:start] + " " * (end - start) + text[end:]
    return text


class _Reader:
    """Reads one step's text against the names of a recipe."""

    def __init__(self, book, step, references):
        self.book, self.everyone = book, frozenset(item.identity for item in book.ingredients)
        self.step = step
        text = step["text"]
        self.text = _blank(text, [match.span() for match in re.finditer(r"\[([A-Za-z0-9_-]{1,12})\]", text) if match[1] in references])
        self.times, self.waits = times(self.text), timed(self.text)
        # Without the times, what is left of "for the last 5 minutes" is not about food. "1 tbsp. oil" is one phrase.
        short = [match.span("period") for match in re.finditer(r"\b(?P<word>[a-z]{1,6})(?P<period>\.)(?=\s+[a-z])", self.text)
                 if match["word"] in MEASURE_WORDS]
        self.prose = _blank(self.text, [*self.waits, *short])
        self.said = words(self.prose)
        self.mentions, self.possible = book.mentions(self.prose, self.said)
        self.unsure, self.doubted = set(), set()
        self.leftover = False  # Whether it takes what is left of something that nobody names.
        self.starts, self.firsts = [word.start for word in self.said], {mention.first: mention for mention in self.mentions}
        self.stops = [stop.span() for stop in _STOP.finditer(self.prose)]
        # Said anywhere in the step, these change every amount in it.
        self.repeats = bool(_WHOLE_STEP.search(self.prose))

    def read(self):
        if unreadable(self.step["text"]):
            return _Step(self.step["id"], self.text, times=[], amounts=[], named={}, possible=self.everyone, unsure=self.everyone,
                         doubted=self.everyone, rest=False, repeats=False, plain=False)
        amounts = [found for each in written(self.text) if (found := self._place(each))]
        self._parts(amounts)
        self._conditions()
        self._kept(amounts)
        self._loose(amounts)
        named = {}
        for mention in self.mentions:
            if mention.certain:
                named.setdefault(next(iter(mention.owners)), mention)
            elif mention.done:
                self.unsure |= mention.owners
        whole = [match for match in _ANY.finditer(self.prose)]
        rest = any(match["rest"] for match in whole)
        possible = self.everyone if self.leftover or any(not match["rest"] for match in whole) else frozenset(self.possible)
        return _Step(self.step["id"], self.text, times=self.times,
                     amounts=[_Place(amount, identity, listed) for (amount, identity), listed in zip(amounts, self._lists(amounts))],
                     named=named, possible=possible, unsure=frozenset(self.unsure | self.doubted), doubted=frozenset(self.doubted), rest=rest,
                     repeats=bool(_REPEATS_EARLIER.search(self.prose)), plain=self._is_plain(amounts))

    def _sentence(self, start, end):
        """The sentence around a place."""
        first = bisect_right(self.stops, start, key=lambda stop: stop[1])
        last = bisect_left(self.stops, end, key=lambda stop: stop[0])
        return self.stops[first - 1][1] if first else 0, self.stops[last][0] if last < len(self.stops) else len(self.prose)

    def _after(self, index, skipped, near=True):
        """The mention that starts at a word or after it, past words that keep the phrase going, and where that stops."""
        while index < len(self.said):
            if not near and gap(self.prose, self.said, index - 1).strip():
                break
            near = False
            found = self.firsts.get(index)
            if found:
                return found, index
            if self.said[index].text not in skipped:
                break
            index += 1
        return None, index

    def _place(self, amount):
        """An amount with the ingredient it belongs to, or None where it is only a number."""
        prose, said = self.prose, self.said
        index = bisect_left(self.starts, amount.end)
        close = index < len(said) and re.fullmatch(r"\.?\s+(?:\(?of\b)?" if not amount.counted else r"\s+", prose[amount.end:said[index].start])
        target, stopped = self._after(index, NEUTRAL if amount.counted else NEUTRAL | {"of", "the", "your"}) if close else (None, index)
        first, last = self._sentence(amount.start, amount.end)
        if target:
            tied = self._ties(amount, target, prose[first:last])
            if tied:
                if amount.counted and target.unit and target.unit in self._line_units(target):
                    # "2 rosemary sprigs" are sprigs, though the number stands before the name.
                    amount = amount._replace(amounts=tuple((low, high, target.unit, None) for low, high, *_ in amount.amounts))
                return amount, next(iter(target.owners))
            made = target.last + 1 < len(said) and said[target.last + 1].text in MADE and not gap(prose, said, target.last).strip()
            if target.certain or not made:
                (self.doubted if target.certain else self.unsure).update(target.owners)
            part = amount.counted and amount.amounts and amount.amounts[0][0] < 1
            return None if part or (amount.article and amount.counted) else (amount._replace(amounts=()), None)
        if amount.counted:
            # "Half the butter", "2 of the eggs": a part, and no amount of its own.
            part = close and self._after(index, _PART_OF)[0]
            if part:
                self.unsure |= part.owners
            return None
        if amount.article and prose[amount.start:amount.end].split()[-1].casefold() in (*COUNTED, "can", "box", "block", "slice"):
            return None
        named = max((each for each in self.mentions if said[each.last].end <= amount.start), key=lambda each: each.last, default=None)
        beside = named and _BESIDE.fullmatch(prose, said[named.last].end, amount.start)
        if _AT_A_TIME.match(prose, amount.end):
            return amount._replace(amounts=()), None
        nameless = not close or stopped >= len(said) or said[stopped].text in FUNCTION or said[stopped].text in _PARTS
        if nameless and named and beside:
            self.doubted |= named.owners
        elif nameless and not _RESULT.search(before(prose, amount.start)):
            self.doubted |= self.everyone
        return amount._replace(amounts=()), None

    def _ties(self, amount, target, sentence):
        if not amount.amounts or not target.certain:
            return False
        if any(unit in OF_ITS_LINE.values() and unit not in self._line_units(target) for _, _, unit, _ in amount.amounts):
            return False
        if amount.counted:
            low, high = amount.amounts[0][:2]
            word = self.said[target.last]
            # "1/3 flour" is a part of it, and "1/2 onion" is an amount.
            if (low < 1 and len(word.forms) > 1) or ((amount.article or low < 1) and not self._counts(target)):
                return False
        sentence = _SIDES.sub(" ", sentence)
        return not (REPEATED.search(sentence) or _SEVERAL.search(sentence) or self.repeats)

    def _counts(self, target):
        """Whether the line of a mention counts its food, as in "3 eggs" or "3 rosemary sprigs"."""
        return not self._line_units(target).isdisjoint({None, "unit", "dozen", *([target.unit] if target.unit else [])})

    def _line_units(self, target):
        """The units that the line of a mention gives a number of."""
        identity = next(iter(target.owners))
        reading = next(item.reading for item in self.book.ingredients if item.identity == identity) or {}
        return {choice["amount"].get("unit") for requirement in reading.get("requirements") or [] for choice in requirement["choices"]
                if choice["amount"].get("value") or choice["amount"].get("min")}

    def _parts(self, amounts):
        """"Half the butter", "Reserve some": what takes a part, or more, of an ingredient."""
        inside = {index for mention in self.mentions for index in range(mention.first, mention.last + 1)}
        tied = {amount.start: identity for amount, identity in amounts if identity}
        for index, word in enumerate(self.said):
            if word.text not in _PARTS or index in inside or self._says_no_part(index, amounts):
                continue
            following = len(self.prose) - len(self.prose[word.end:].lstrip())
            if following in tied:
                # "The remaining 1 tbsp oil" is an amount of its own.
                self.unsure.add(tied[following])
                continue
            target, stopped = self._after(index + 1, _PART_OF, near=False)
            closed = stopped >= len(self.said) or bool(gap(self.prose, self.said, stopped - 1).strip())
            if target:
                _, end = self._sentence(word.start, word.end)
                self.unsure |= {owner for mention in self.mentions if mention.first >= target.first
                                and self.said[mention.last].end <= end for owner in mention.owners}
            elif not closed and (meant := self.book.meant(self.prose, self.said, stopped)):
                self.unsure |= meant
            elif closed or self.said[stopped].text not in _NOT_FOOD:
                self.unsure |= self.everyone
                after = self.said[index + 1].text if index + 1 < len(self.said) else ""
                if word.text in _LEFT or (word.text in _SOME and after in _TAKEN and (closed or self.said[stopped].text in FUNCTION)):
                    self.leftover = True

    def _says_no_part(self, index, amounts):
        """Whether such a word is about a time, a cut or a written amount, not about an ingredient."""
        word = self.said[index]
        last = self.said[index - 1].text if index and not gap(self.prose, self.said, index - 1).strip() else ""
        wait = bisect_left(self.waits, (word.end, 0))
        return (
            # "For the last 5 minutes"
            (wait < len(self.waits) and not self.prose[word.end:self.waits[wait][0]].strip())
            # "Cut in half"
            or (last in ("in", "into", "by") and word.text not in ("some", "several", "enough", "few"))
            # "Half-moons"
            or self.prose[word.end:word.end + 1] == "-"
            # "Cool enough"
            or (word.text == "enough" and last in _ENOUGH)
            # "Half a cup"
            or (word.text != "another" and any(amount.start <= word.start < amount.end for amount, _ in amounts)))

    def _lists(self, amounts):
        """Numbers the amounts, the same number for those in one list: "2 cups flour, 1 tsp salt and an egg"."""
        named, found = self._named(), []
        for n, (amount, identity) in enumerate(amounts):
            last = amounts[n - 1] if n else None
            joined = last and last[1] and identity and not re.search(r"[^\w\s,'’-]", self.prose[last[0].end:amount.start]) and all(
                index in named or word.text in _LISTING for index, word in enumerate(self.said) if last[0].end <= word.start < amount.start)
            found.append(found[-1] if joined else n)
        return found

    def _named(self):
        """The words that name an ingredient for certain, and all of it."""
        return {index for mention in self.mentions if mention.certain and not mention.single for index in range(mention.first, mention.last + 1)}

    def _without(self, amounts):
        """The text with its amounts, temperatures and sizes blank."""
        return _HEAT.sub(lambda match: " " * len(match[0]), _blank(self.prose, [(amount.start, amount.end) for amount, _ in amounts]))

    def _is_plain(self, amounts):
        """Whether the step is nothing more than plain cooking of what is listed."""
        # "1/4 cup batter" is a part of what the cook made.
        if any(not identity and not amount.counted for amount, identity in amounts):
            return False
        named, rest = self._named(), self._without(amounts)
        return not re.search(rf"[\d{GLYPHS}]", rest) and all(
            index in named or word.text in _PLAIN or not rest[word.start:word.end].strip() for index, word in enumerate(self.said))

    def _loose(self, amounts):
        """"Leaving a spoonful in the bag": a quantity of nothing that is named may be a part of what is."""
        rest = self._without(amounts)
        for match in re.finditer(r"\bwhat\b|\w+fuls\b", rest, re.I):
            self._unsure_before(match.start())
        for match in _ONE.finditer(rest):
            first = bisect_left(self.starts, match.end())
            if first >= len(self.said) or self.prose[match.end():self.said[first].start].strip():
                continue
            place = bisect_left(self.starts, match.start())
            # "1/4 inch thick" is a size.
            if self.said[first].text in _PARTS or self.said[first].text in _SIZES or (place and self.said[place - 1].text in _PLACED):
                continue
            last = first
            while last < len(self.said) and self.said[last].text not in FUNCTION and (
                    last == first or not gap(self.prose, self.said, last - 1).strip()):
                last += 1
            named = any(index in self.firsts for index in range(first, last))
            if last == first or named or self.said[last - 1].forms & _THINGS:
                continue
            # "A bunch of thyme" is of something else.
            if last + 1 < len(self.said) and self.said[last].text == "of" and self.said[last + 1].text not in ("it", "them", "this", "that", "these"):
                continue
            self._unsure_before(self._sentence(match.start(), match.end())[1])
        for match in _NOT_ALL.finditer(self.prose):
            self._unsure_before(match.start())

    def _unsure_before(self, place):
        self.unsure |= {owner for mention in self.mentions if self.said[mention.first].start < place for owner in mention.owners}

    def _kept(self, amounts):
        """"Saving a handful for the top": what the step names before it is not all used."""
        places = {amount.start for amount, _ in amounts}
        for match in _KEPT.finditer(self.prose):
            if match.start("much") in places or _SOMETHING_ELSE.search(match["rest"]):
                continue
            verb = match["verb"].casefold()
            if verb not in ("reserv", "sav", "keep", "hold", "withhold", "retain") and not re.search(
                    r"\b(?:back|aside|out|for)\b" if verb == "leav" else r"\baside\b", match[0], re.I):
                continue
            named = {owner for mention in self.mentions if self.said[mention.first].start < match.end() for owner in mention.owners}
            self.unsure |= named or self.everyone
            self.leftover = self.leftover or not named
        for match in _HYPHENED.finditer(self.prose):
            target, _ = self._after(bisect_left(self.starts, match.end()), NEUTRAL | {"of", "the", "your"})
            if target:
                self.unsure |= target.owners

    def _conditions(self):
        for match in _CONDITION.finditer(self.prose):
            first, last = self._sentence(match.start(), match.end())
            self.unsure |= {owner for mention in self.mentions if first <= self.said[mention.first].start
                            and self.said[mention.last].end <= last for owner in mention.owners}


def _units(amount):
    """What an amount states as ((low, high, unit), …)."""
    return tuple((Fraction(term.get("value") or term["min"]), Fraction(term.get("value") or term["max"]), term.get("unit"))
                 for term in amount.get("sum") or [amount])


def _total(terms, convention):
    """Terms as one (kind, low, high), so that 9 tsp is 3 tbsp. None when they do not add up."""
    kinds, low, high = set(), Fraction(), Fraction()
    for least, most, unit in terms:
        known = unit_info(unit or "unit", convention)
        kinds.add(known[1] if known else unit)
        low, high = low + least * (known[2] if known else 1), high + most * (known[2] if known else 1)
    return (kinds.pop(), low, high) if len(kinds) == 1 else None


def _amount(terms, about=False):
    """The reply for some (low, high, unit, word) terms, or None where the numbers are out of range."""
    def one(low, high, unit, word=None):
        ends = {"value": str(low)} if low == high else {"min": str(low), "max": str(high)}
        plain = (word or "").rstrip(".")
        source = plain if plain != unit and (plain.casefold() in UNITS or plain.casefold() in COUNTED.values()) else None
        return {**ends, "unit": unit, "source_unit": source, "approximate": about}
    try:
        return Amount.model_validate(one(*terms[0]) if len(terms) == 1 else {"sum": [one(*term) for term in terms]}).model_dump()
    except ValueError:
        return None


def _scaled(amount, multiplier):
    try:
        return Amount.model_validate(scale_amount(amount, multiplier)).model_dump()
    except ValueError:
        return None


def _stated(line, item):
    """The one amount a line gives, or None when it gives none or several."""
    saved = line.get("interpretation") or {}
    if (line.get("unresolved") or saved.get("needs_review") or saved.get("source_text") not in (None, line["text"])
            or not item.reading or len(item.reading["requirements"]) != 1):
        return None
    amounts = [choice["amount"] for choice in item.reading["requirements"][0]["choices"]]
    if any(amount.get("kind", "measured") != "measured" for amount in amounts):
        return None
    # "1 cup milk or 2 cups cream" is two amounts, whatever the units are called.
    return amounts[0] if all(_units(amount) == _units(amounts[0]) for amount in amounts) else None


def _in_all(line, item, convention):
    """What a line comes to in all, as `_total` gives it, or None where there may be more of it."""
    text, amount = _SAID_AGAIN.sub(" ", line["text"]), _stated(line, item)
    tail = _TAIL.search(text)
    if not amount or (tail and any(word.text not in _HANDLED and not word.text.endswith("ed") for word in words(text[tail.start():]))):
        return None
    return _total(_units(amount), convention)


def _whole_line(line, item):
    """The amount of a line that one step can take whole. "Divided" and "plus more" leave it open."""
    amount = _stated(line, item)
    if not amount or not item.reading:
        return None
    need = item.reading["requirements"][0]
    if (_OPEN_LINE.search(line["text"]) or need.get("divided") or any(choice.get("additional") for choice in need["choices"])
            or any(re.search(r"\d|[½¼¾⅓⅔⅛]", part) for part in item.reading.get("unresolved") or [])):
        return None
    return amount


class _Drawn:
    """What an approved diagram gives each step of one ingredient, as the cooking plan works it out."""

    def __init__(self, document, line, item, inputs, multiplier):
        graph, self.multiplier = document["engineering"], multiplier
        convention = document.get("convention") or "us_customary"
        self.inputs = [each for _, each in inputs]
        self.steps = {step for step, _ in inputs}
        self.held = held_scale(self.inputs)
        self.total = next((each for each in graph["totals"] if each["ingredient_id"] == line["id"]), None)
        self.line = {**line, "interpretation": item.reading or {}}
        self.whole, self.stated = _whole_line(line, item), _stated(line, item)
        self.unstated = {step for step, each in inputs if not each.get("remainder") and allocated(each, Fraction(1)) is None}
        # A total that is not the line's own amount belongs to an older line.
        self.sound = bool(self.stated and (not self.total or states_line(self.total, self.line, convention)))
        self.shares = {}  # Step to (amount before scaling, scaled amount).
        if self.sound and self.total:
            self._divide(graph, inputs, self.total, recipe_factor(self.line, self.inputs, self.total, multiplier, convention))

    def _divide(self, graph, inputs, stated, usual):
        total = Fraction(stated["quantity"])
        before = [allocated(each, total) for each in self.inputs]
        left = total - sum((amount for amount in before if amount is not None), Fraction())
        before = [left if each.get("remainder") else amount for each, amount in zip(self.inputs, before)]
        alone = {"complete": graph["complete"], "totals": [stated],
                 "actions": [{"id": str(n), "inputs": [each], "outputs": []} for n, each in enumerate(self.inputs)]}
        try:
            after = [each["resolved_quantity"] for each in resolved_inputs(
                alone, str(self.multiplier), {self.line["id"]: usual} if self.held is not None else {})]
        except ValueError:
            return
        rests = [amount for each, amount in zip(self.inputs, after) if each.get("remainder")]
        if left < 0 or len(rests) > 1 or any(amount is None or Fraction(amount) <= 0 for amount in rests):
            return
        for step in self.steps - self.unstated:
            parts = [(Fraction(first or 0), Fraction(last or 0)) for (each, _), first, last in zip(inputs, before, after) if each == step]
            first, last = (sum(side, Fraction()) for side in zip(*parts))
            if first > 0 and last > 0:
                self.shares[step] = first, last

    def factor_of_share(self, step, terms, convention):
        """How an amount written in a step scales where it is the step's share, or None where it is not."""
        share = self.shares.get(step)
        if share and self.total and _total(terms, convention) == _total([(share[0], share[0], self.total["unit"])], convention):
            return share[1] / share[0]
        return None

    def common_factor(self):
        """How any other amount of this ingredient scales, or None when its shares differ."""
        if all(each.get("scale_mode", "proportional") == "proportional" for each in self.inputs):
            return self.multiplier
        return Fraction(1) if self.held == "fixed" else self.held

    def even(self):
        return self.held is not None or all(each.get("scale_mode", "proportional") == "proportional" for each in self.inputs)


class _Recipe:
    def __init__(self, document, multiplier=Fraction(1)):
        self.document, self.multiplier = document, multiplier
        self.convention = document.get("convention") or "us_customary"
        self.lines = document.get("ingredients") or []
        self.items = {line["id"]: ingredient(line) for line in self.lines}
        graph = document.get("engineering") or {}
        references = {each["reference"] for action in graph.get("actions", [])
                      for each in (*action.get("inputs", []), *action.get("outputs", [])) if each.get("reference")}
        book = Book(list(self.items.values()))
        self.steps = [_Reader(book, step, references).read() for step in document.get("steps") or []]
        self.drawn = self._draw(graph)
        self.used = self._uses()
        # What each line comes to in all, where it says so.
        self.totals = {line["id"]: total for line in self.lines if (total := _in_all(line, self.items[line["id"]], self.convention))}
        self.accounted = self._accounted()
        # The lists that hold most of a line, as (step, list).
        self.taken = {(step.identity, place.listed) for step in self.steps for place in step.amounts
                      if place.identity and self._most(place.identity, [each[:3] for each in place.amount.amounts])}
        repeating = [n for n, step in enumerate(self.steps) if step.repeats]
        self.repeated = {step.identity for step in self.steps[:repeating[-1]]} if repeating else set()
        partial = {place.identity for step in self.steps for place in step.amounts if place.identity} - self.accounted
        # Nothing in the recipe is more than plain cooking, and one amount at most leaves some of its line.
        self.plain = all(step.plain for step in self.steps) and len(partial) < 2

    def _draw(self, graph):
        places = {}
        for action in graph.get("actions", []):
            for each in action.get("inputs", []):
                if each["source"] == "ingredient":
                    places.setdefault(each["source_id"], []).append((action["step_id"], each))
        return {line["id"]: _Drawn(self.document, line, self.items[line["id"]], places[line["id"]], self.multiplier)
                for line in self.lines if line["id"] in places}

    def _uses(self):
        """The steps that name each ingredient, or may use it, in order."""
        found, earlier = {identity: [] for identity in self.items}, set()
        for step in self.steps:
            for identity in self.items:
                if identity in step.named or identity in step.possible or (step.rest and identity not in earlier):
                    found[identity].append(step.identity)
            earlier |= step.named.keys()
        return found

    def _accounted(self):
        """The ingredients whose written amounts add up to the whole line, so each of them is for the whole batch."""
        terms = {}
        for step in self.steps:
            for place in step.amounts:
                if place.identity:
                    terms.setdefault(place.identity, []).extend(each[:3] for each in place.amount.amounts)
        return {identity for identity, said in terms.items()
                if identity in self.totals and _total(said, self.convention) == self.totals[identity]}

    def _most(self, identity, terms):
        """Whether an amount is more than half of its line, so that no cook takes it twice."""
        whole, part = self.totals.get(identity), _total(terms, self.convention)
        return bool(whole and part and whole[0] == part[0] and part[1] * 2 > whole[2])

    def _scaling(self, step, place, terms):
        """How an amount written in a step scales, or None where nobody can tell.

        "Melt 1 tbsp butter" reads the same when it is done once and when it is done for each omelet. So
        the numbers prove that it is done once, or the whole recipe is plain cooking. A diagram proves it
        only for the step's own share.
        """
        identity, repeated = place.identity, step.identity in self.repeated
        drawn = self.drawn.get(identity)
        if identity in step.doubted:
            return None
        if drawn:
            share = drawn.factor_of_share(step.identity, terms, self.convention)
            if share is not None:
                return share
        usual = drawn.common_factor() if drawn else self.multiplier
        if identity in self.accounted or self.plain or self._most(identity, terms):
            return usual
        # What stands in one list with most of another line goes in with it, once.
        return usual if not repeated and (step.identity, place.listed) in self.taken else None

    def _own(self, step, line):
        """The amount of one ingredient that a step takes, before and after scaling, or None."""
        identity, drawn = line["id"], self.drawn.get(line["id"])
        whole = drawn.whole if drawn else _whole_line(line, self.items[identity])
        if drawn and step.identity in drawn.steps and step.identity not in drawn.unstated:
            if not (share := drawn.shares.get(step.identity)) or not drawn.total:
                return None
            unit, about = drawn.total["unit"], bool((drawn.stated or {}).get("approximate"))
            return ((share[0], share[0], unit),), _amount([(share[1], share[1], unit)], about)
        if drawn and not (drawn.sound and drawn.even() and drawn.steps == {step.identity}):
            return None
        mention = step.named.get(identity)
        if (not whole or not mention or identity in step.unsure or self.used[identity] != [step.identity]
                or self._is_one_of_more(mention, whole)):
            return None
        scaling = recipe_factor(drawn.line, drawn.inputs, drawn.total, self.multiplier, self.convention) if drawn else self.multiplier
        return _units(whole), _scaled(whole, scaling)

    @staticmethod
    def _is_one_of_more(mention: Mention, whole):
        """"The egg" where the line has three."""
        return mention.single and whole.get("unit") in (None, mention.unit) and any(high > 1 for _, high, _ in _units(whole))

    def _written(self, step):
        """The amounts written in a step, and what they say of each ingredient before scaling."""
        found, said = [], {}
        for place in step.amounts:
            amount, identity, reply = place.amount, place.identity, None
            if identity:
                terms = [(low, high, unit) for low, high, unit, _ in amount.amounts]
                if (scaling := self._scaling(step, place, terms)) is not None:
                    reply = _amount([(low * scaling, high * scaling, None if amount.counted else unit, word)
                                     for low, high, unit, word in amount.amounts],
                                    bool(_ABOUT.search(before(step.text, amount.start))))
                said.setdefault(identity, []).append(terms)
                if not reply and amount.counted and amount.article:
                    continue
            found.append({"start": amount.start, "end": amount.end, "as_written": reply is None,
                          "ingredient_id": identity if reply else None, "amount": reply})
        return found, said

    def details(self):
        found = []
        for step in self.steps:
            amounts, said = self._written(step)
            listed = []
            for line in self.lines:
                identity = line["id"]
                if identity not in step.named and not (identity in self.drawn and step.identity in self.drawn[identity].steps):
                    continue
                own, terms = self._own(step, line), said.get(identity, [])
                # What the step itself writes comes first, so another amount beside it would mislead.
                if own and terms and (len(terms) > 1 or _total(terms[0], self.convention) != _total(own[0], self.convention)):
                    own = None
                listed.append({"ingredient_id": identity, "amount": own[1] if own else None})
            found.append({"step_id": step.identity,
                          "times": [{"start": each.start, "end": each.end, "min_seconds": int(each.low), "max_seconds": int(each.high)}
                                    for each in step.times],
                          "written_amounts": amounts, "ingredients": listed})
        return found


def read(document, scale="1"):
    """For each step, its times, the amounts written in it and what it takes of each ingredient.

    Amounts are already scaled, in the recipe's own units. `ingredients` holds what the step names for
    certain or the diagram draws there, and `amount` is None when nobody can tell how much. A written
    amount that is `as_written` never scales: it belongs to no known ingredient, or it may be for one piece.
    """
    return _Recipe(document, factor(scale)).details()


def uses(document):
    """The steps that use each ingredient, or may use it. None where nobody could read the line."""
    recipe = _Recipe(document)
    order = {step.identity: n for n, step in enumerate(recipe.steps)}
    found = {}
    for line in recipe.lines:
        drawn = recipe.drawn.get(line["id"])
        steps = {*recipe.used[line["id"]], *(drawn.steps if drawn else ())} & order.keys()
        unread = line.get("unresolved") or recipe.items[line["id"]].reading is None
        found[line["id"]] = None if unread else sorted(steps, key=order.__getitem__)
    return found
