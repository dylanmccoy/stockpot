"""The lines of a recipe on its page, and what stands around them. Pure functions.

`cards` reads a page and its data. This module makes the two comparable before `card_lines.settle` compares them: it
puts the parts of one line together, finds the lists of a page in any language, and takes out what is not the recipe.
A rule here needs proof from the page or its data. Without it a line stays, and the import waits for a person.
`left_out` checks that afterwards: a line that was taken out and is nowhere in the recipe makes the import wait.
"""

from bisect import bisect_left
from collections import Counter
from collections.abc import Collection
from itertools import accumulate, groupby
import re
from typing import NamedTuple

from platform_app import card_lines
from platform_app.card_lines import key, numbers, wording
from platform_app.text_repair import repaired

NEAR = 8  # Spans between two lines of one list, such as a heading, a picture's text and an advertisement.
WORK = 300_000  # Comparisons in one search of a page, so that a hostile page cannot take minutes.
# A list of these only chooses the measures or servings of what follows it.
MEASURES = r"(?:(?:us|uk|imperial|metric)(?: customary)?|\d{1,2}x)"
CHOICE = re.compile(rf"{MEASURES}(?:[\s/|]+{MEASURES})*", re.I)
# A text that is only an amount, such as "2 1/2 cups", "ca. 200 g" or "1 can (400 g)".
AMOUNT = re.compile(r"(?:(?:ca|about|approx|circa)\W+)?\d[\d\s/.,x–-]*(?:[^\W\d_]+(?:\([^()]*\))?[\s.,]*){0,2}(?:\([^()]*\))?\W*")
# "Step 1", "Schritt 01" and "Étape 2:", or only a number.
STEP_WORD = r"(?:step|schritt|stap|[ée]tape|steg|paso|passo|passaggio|trinn|trin|krok|vaihe|lépés)"
STEP_NUMBER = re.compile(r"\W*(?:[^\W\d_]{2,12}\W{0,2})?(\d{1,2})\W*")
# The name of the whole method, which is no section of it.
METHOD = re.compile(
    r"(?:method|directions?|instructions?|preparation|steps|zubereitung|bereiding(?:swijze)?|werkwijze|(?:modo de )?prepara(?:ción|ção|zione)|"
    r"modo de preparo|elaboración|préparation|procedimento|procedimiento|fremgangsmåde|fremgangsmåte|tillagning|gör så här)", re.I)
LEADING_NUMBER = re.compile(r"\W*(?:[^\W\d_]{2,12}\s)?(\d{1,2})\s*[.):]")
# A word before the method, as in "Method: stir well".
NAME = re.compile(r"[^:.!?]{2,80}:\s*")
LEAD = re.compile(r"[^\W\d_][^:.!?\d]{1,30}:\s*")
# A word that makes numbers a time, as in "Cook Time 20 mins".
MINUTES = re.compile(r"\b(?:h|hrs?|hours?|m|mins?|minutes?|minuten|minuter|minuti|minutos|secs?|seconds?|std|stunden?|sek|(?:cook|prep|rest)\w*\s+time|(?:cook|prep):|"
                     r"total|time)(?:\b|(?<=:))", re.I)
# The headings of kitchen tools. No food has one of these names.
TOOLS = re.compile(
    r"(?:(?:special|kitchen|recommended|useful|required|needed|you.ll need)\s+)*"
    r"(?:equipment|tools|utensils|cookware|küchengeräte|küchenutensilien|utensilien|küchenhelfer|zubehör|ustensiles|matériel|"
    r"équipement|utensilios|utensílios|equipo|equipamiento|utensili|attrezzatura|attrezzi|keukengerei|"
    r"köksredskap|redskap|utstyr|kjøkkenutstyr|udstyr|køkkenudstyr)"
    r"(?:\s+(?:needed|required|used|list|de cuisine|de cocina|(?:for|you.ll need|you need|to make)\b.{0,40}))?", re.I)


# Such a section has mostly tools, but it can name food too.
EXTRAS = re.compile(r"benodigdheden|extra (?:nodig|benodigd)|(?:dit heb je )?(?:verder|ook|nog) nodig", re.I)


# "Ingredients for 6 cakes" above the first one.
OF_THE_LIST = re.compile(r"(?:ingredi[eë]n\w*|ingr[ée]dients?|zutaten)(?:\s+(?:for|per|für|voor|pour|para)\s.{1,30})?\s*:?", re.I)


class Line(NamedTuple):
    text: str
    group: str | None
    list: int | None  # The HTML list it is in.
    locators: tuple
    number: int | None = None  # The number that stood before its text.
    run: int = 0  # Counts up where the numbers or the lists start again without a heading.


class Found(NamedTuple):
    """One field of a recipe on its page."""
    lines: list
    around: list  # The other entries for the locators of a card.


def _letters(text):
    return re.search(r"[^\W\d_]", text) is not None


def _is_amount(text):
    said = card_lines.plain(text).strip()
    return len(said) <= 60 and AMOUNT.fullmatch(said) is not None  # A long line would take the pattern minutes.


def _starts_with_number(text):
    return re.match(r"\W*\d", card_lines.plain(text)) is not None


def bag(text):
    """The words and numbers of a line in any order."""
    return frozenset(Counter([*card_lines.tokens(text), *numbers(text)]).items())


def _one_part_moved(one, other):
    """Whether two lines with the same words differ only in where one part stands, as in "200 g flour" and "flour 200 g".

    In "1 cup milk plus 2 tbsp cream" and "2 cup milk plus 1 tbsp cream" two numbers changed places.
    """
    def said(text):
        return re.findall(r"[^\W\d_]+|\d[\d/.,]*", card_lines.plain(text).casefold())
    one, other = said(one), said(other)
    if len(one) != len(other):
        return len(numbers(" ".join(one))) < 2
    while one and one[0] == other[0]:
        one, other = one[1:], other[1:]
    while one and one[-1] == other[-1]:
        one, other = one[:-1], other[:-1]
    return not one or any(one[n:] + one[:n] == other for n in range(1, len(one)))


# One line from several parts

# What stands before a line of a list: "- ", "▢" or "1. ".
MARK = re.compile(r"^(?:[-*•]\s+|[▢☐□]\s*|\d+[.)]\s+|\d{1,2}[.)](?=[^\W\d_]))")


def line(span, group):
    """A line of a page as one of its spans gives it, or None if the span has no line."""
    whole = repaired(span["text"]).strip()
    text = MARK.sub("", whole)
    number = re.match(r"\d{1,2}(?=[.)])", whole)
    return Line(text, group, span.get("list"), (span["locator"],), int(number[0]) if number and text != whole else None) if (
        text and len(text) <= card_lines.LONGEST) else None


def whole(parts, *, steps):
    """The lines of one list, from the spans and lines that `line` gave.

    A button around an ingredient or step is no part of it, nor is the caption of a picture between them. An amount and
    its food in two parts of a list item are one line.
    """
    result = []
    often = Counter(key(each.text) for span, each in parts if span.get("button"))
    parts = [part for part in parts if not part[0].get("caption")] or parts
    for item, group in groupby(parts, key=lambda part: part[0].get("item")):
        group = list(group)
        if item is None:
            result += [each for _, each in group]
            continue
        lines = _without_buttons(group, often)
        result += lines if steps else _with_amounts(lines)
    return result


def _join(lines):
    return lines[0]._replace(text=" ".join(each.text for each in lines), locators=tuple(n for each in lines for n in each.locators))


def _without_buttons(group, often):
    """`often` counts what the buttons of the list say."""
    own = [n for n, (span, _) in enumerate(group) if not span.get("button")]
    if len(own) in (0, len(group)):
        return [each for _, each in group]
    lines = [each for _, each in group]
    # "1 cup" or "or oat milk" in a button can be a part of the line.
    if any(n not in own and (numbers(each.text) or re.match(r"[^\W\d_]", each.text) and each.text[0].islower() and often[key(each.text)] < 3)
           for n, each in enumerate(lines)):
        return [_join(lines)]
    rest = card_lines.wording(" ".join(lines[n].text for n in own))
    # "200 g" and a button "flour". In "3 eggs" and "Add", the button that stands behind other lines too is none of it.
    if not rest or len(rest) == 1 and _is_amount(lines[own[0]].text) and not card_lines.UNIT.search(card_lines.plain(lines[own[0]].text)) and all(
            often[key(lines[n].text)] < 2 for n in range(len(lines)) if n not in own):
        return [_join(lines)]
    result = []
    for n, each in enumerate(lines):
        if n in own:
            # A button within a sentence is a word of it.
            word = n - 1 not in own and n - 2 in own and re.match(r"[^\W\d_A-Z]|[,;.)]", each.text) and not re.search(
                r"[.!?:]$", lines[n - 2].text)
            result.append(_join([result.pop(), lines[n - 1], each]) if word else each)
    return result


def _with_amounts(lines):
    amounts = [_is_amount(each.text) for each in lines]
    if len(lines) < 2 or not any(amounts) or all(amounts) or any(
            _starts_with_number(each.text) and not amount for each, amount in zip(lines, amounts)):
        return lines
    if sum(amounts) == 1:
        at = amounts.index(True)
        # "1", "cup" and "flour": as long as no food is named, the next part belongs to the amount.
        end = next((n for n in range(at + 1, len(lines) + 1) if not _is_amount(_join(lines[at:n]).text)), None)
        if at and (end is None or at == len(lines) - 1):
            start, end = at - 1, at + 1  # "flour" and "200 g".
        else:
            start, end = at, end or len(lines)
        return [*lines[:start], _join(lines[start:end]), *lines[end:]]
    if len(lines) % 2 == 0 and all(one != other for one, other in zip(amounts[::2], amounts[1::2])):
        return [_join(lines[n:n + 2]) for n in range(0, len(lines), 2)]
    return lines


def in_runs(lines, *, steps):
    """The same lines, with the places where the page starts another list or counts from one again."""
    result, run, last, before = [], 0, None, None
    for each in lines:
        number = each.number if steps else None
        if steps and number is None and (found := STEP_NUMBER.fullmatch(each.text) or LEADING_NUMBER.match(each.text)):
            number = int(found[1])
        again = number == 1 and last is not None and last >= 1
        other = before is not None and each.list != before.list and each.list is not None and before.list is not None
        if before is not None and (again or (other and not (number and last and number > last))):
            run += 1
        if number:
            last = number
        elif other:
            last = None
        result.append(each._replace(run=run))
        before = each
    return result


# The lists of a page whose headings we do not know

def find(spans, texts, *, steps, taken):
    """Where the page lists these lines of its data, or None. `taken` are locators that belong to something else."""
    places = _hits(spans, texts, steps=steps, taken=taken)
    regions, region = [], []
    for place in sorted(places):
        if region and place - region[-1] > NEAR:
            regions.append(region)
            region = []
        region.append(place)
    regions += [region] if region else []

    def worth(region):
        return len({n for place in region for n in places[place]}), sum(spans[place]["kind"] == "item" for place in region)
    if not steps:
        regions = [region for region in regions if not _is_prose(spans, region)]
    best = max(regions, key=worth, default=None)
    if best is None or not _enough(spans, texts, best, worth(best)[0]):
        return None
    if not steps:
        best = _one_copy(spans, texts, places, best)
    first, last = best[0], best[-1]
    items = 2 * sum(spans[place]["kind"] == "item" for place in best) > len(best)
    if items:
        first = _end_of_list(spans, first, -1)
        last = _end_of_list(spans, last, 1)
    label, start = _headings_before(spans, first, last)
    if items and steps and last - best[-1] > 1:
        # The data has only the first steps, so the page can have more sections of them.
        label, start, last = _more_sections(spans, label, start, first, last)
    headings = [] if label is None else [{"locator": spans[label]["locator"], "role": "heading"}]
    group, outer, parts = None, [], []
    english = ENGLISH.search(" ".join(texts)) is not None
    for span in spans[start:last + 1]:
        group = after_inner_list(span, outer, group)
        if span["kind"] == "heading":
            group, outer = section(span["text"]), []
            headings.append({"locator": span["locator"], "role": "group"})
            continue
        if span["locator"] in taken:
            continue
        item, leads = span["kind"] == "item", leads_a_list(spans, span["locator"])
        # The words of a sentence are only known in English.
        if span["locator"] not in places and (not steps and not item or leads) and (
                names_section(span["text"], steps=steps, item=item) or not (
                    english or steps or item or ENGLISH.search(span["text"])) and _short_label(span["text"])):
            outer = [*outer, (span.get("list"), group)] if item else []
            group = section(span["text"])  # "For the icing:" is a text between the ingredients.
            headings.append({"locator": span["locator"], "role": "name"})
        elif (item or not items) and (each := line(span, group)):
            parts.append((span, each))
        elif not item and items:
            if leads and may_name(span["text"]):
                group = None
            headings.append({"locator": span["locator"], "role": "beside"})
    if not steps and 4 * sum(_is_sentence(each.text) for _, each in parts) > len(parts):
        return None  # The list went on into the method.
    # The data's last step can go on into the text behind the list, such as "Links:" and a link.
    end = max((n for n in range(start, last + 1) if spans[n]["kind"] == "item"), default=last)
    behind = [own for span in spans[end + 1:end + 1 + NEAR] if steps and items and span["kind"] != "item" and len(own := key(span["text"][:4000])) >= 12]
    lines = _as_the_data_says(texts, whole(parts, steps=steps), items=items, steps=steps, behind=behind)
    if len({each.group for each in lines}) == 1:
        lines = [each._replace(group=None) for each in lines]  # The name of the whole list, such as "Procedure".
    kept = {locator for each in lines for locator in each.locators}
    headings += [{"locator": span["locator"], "role": "around"} for span, _ in parts if span["locator"] not in kept]
    return Found(lines, headings)


# "For the icing", "To serve" and "To make the icing" say themselves that they name a part.
FOR_PART = re.compile(
    r"(?:for|to (?:serve|garnish|decorate|finish|assemble|top|make|prepare|cook|bake|fry|roast|glaze|coat|dust|fill|dress|plate))\b", re.I)
# Without a colon an item says so only like this. "For frying" or "To serve crusty bread" can be a line of its list.
SURE_PART = re.compile(r"(?:for (?:the|your)\s.+|to \w+(?: (?:the|your)\s.+)?)", re.I)
OF_A_PART = re.compile(r"for (?:the\s|.*:\s*$)", re.I)
ARTICLES = {"the", "a", "an", "your", "some", "all"}
# What stands before an article within a name, as in "Filling for the pie". In "Toast the nuts" it is a verb.
JOINS = {"for", "of", "and", "with", "in", "on", "to"}
# A word that no name of a part has. It belongs to a sentence, a note, a comment or a fact about the whole recipe.
SENTENCE_WORDS = frozenset("""
    add advertisement after ahead allergens am are as at be been before best better but calories can categories category combine credit
    customary did do each easier else example first from get has have here how i if imperial is it it's keep let like made makes making may
    meanwhile metric more must need needed needs next not note now once or our photo please posted remember replied results said says see
    serves serving's servings should sponsored storage store sure take that then these they this those time times together try until up use
    using want was we well were what when where which while who why will wrote yield yields you you'll you're""".split())
# A name does not start with one of these unless "to" stands before it, as in "To serve".
VERBS = frozenset("""
    assemble bake beat blend boil bring broil brush chill choose chop coat cook cool cover crush cut dice drain drizzle fold fry garnish
    gather grate grease grill heat knead leave line marinate measure melt microwave mince mix peel place pour preheat prep prepare press
    pulse put reduce reserve rinse roast roll saute sauté scatter season serve set simmer slice soak sprinkle start stir stand strain toast toss
    turn wait wash whip whisk""".split())
# A whole text that says something of the lines behind it and names no part.
REMARK = re.compile(r"(?:optional|variations?|rest|serving)", re.I)
# "Black pepper", "Salt to taste" and "Lemon wedges to serve" are ingredients, also with a colon.
SEASONING = re.compile(r"(?:.*\b)?(?:salt|pepper)|.*\w\s+(?:to|for) (?:taste|serve|serving|garnish|garnishing|decorate|sprinkling|dusting)", re.I)
ENGLISH = re.compile(r"\b(?:the|and|with|in an?|first|your?|cups?|teaspoons?|tablespoons?|tsp|tbsp|chopped|fresh|flour|sugar|oil|eggs?|milk|garlic|onions?)\b", re.I)


def names_section(text, *, steps=False, parts: Collection[str] = (), item=False):
    """Whether a text or list item is the name of the part that follows it, such as "For the icing:" or "Icing:".

    A sentence with a colon, such as "Toast the nuts first:", is none. A page has more of those among its steps, so
    there a name says "for" or "to", or is one of `parts`, the keys of the names among the ingredients. An `item` can
    be a line of its list, so without a colon it has to say more.
    """
    if len(text) > 100:
        return False
    said = text.strip().strip("*•▢☐□ ")
    name = said.rstrip(" :")
    if part_key(name) in parts:
        return True
    name = re.sub(r"\s*\([^()\d]*\)$", "", name)  # "Green sauce (makes plenty):"
    colon, explicit = said.endswith(":"), FOR_PART.match(name)
    words = re.findall(r"[^\W\d_]+(?:['-][^\W\d_]+)*", name.casefold().replace("’", "'"))
    if not words or numbers(name) or re.search(r"[,.!?:;|]|\s[-–—]\s", name) or not (colon or explicit and (not item or SURE_PART.fullmatch(name))):
        return False
    if heads_tools(name):
        return not steps
    if (steps and not explicit) or len(wording(name)) > (8 if explicit and colon else 5) or card_lines.OTHER_SECTION.search(name):
        return False
    if REMARK.fullmatch(name) or not explicit and SEASONING.fullmatch(name):
        return False
    begins = 2 if explicit and words[0] == "to" else 0  # "To make" is no part of what the name says.
    if SENTENCE_WORDS & set(words[begins:]) or words[-1] in JOINS or words[0] in VERBS and words[:2] != ["stir", "fry"]:
        return False
    if words[0] in JOINS and not explicit or explicit and words[1:2] and words[1].endswith("ier"):
        return False  # "In a separate bowl" and "For crispier skin".
    if not colon and VERBS & set(words[3:]):
        return False  # "For the sauce blend everything"
    return all(word not in ARTICLES or n <= begins or words[n - 1] in JOINS for n, word in enumerate(words))


def _short_label(text):
    """Whether a text ends in a colon and has few words and no number, in any language."""
    return text.rstrip().endswith(":") and 0 < len(wording(text)) <= 5 and not numbers(text)


def may_name(text):
    """Whether a text straight before a list may say what that holds, so that the section before it may end there."""
    text = text.strip()
    return bool(text) and not CHOICE.fullmatch(text) and (
        text.endswith(":") or len(text) <= 60 and len(wording(text)) <= 5 and text[-1] not in ".!?" and not surely_no_line(text))


def part_key(name):
    """The key of the name of a part, the same for "For the icing:" and "Icing"."""
    return key(re.sub(r"^\W*(?:(?:for|to make)\s+)?(?:the\s+)?", "", name, flags=re.I))


def leads_a_list(spans, place):
    """Whether this text or whole list item stands straight before the lines of a list, as the name of a part does."""
    span = spans[place]
    behind = next((each for each in spans[place + 1:place + 1 + NEAR] if not each.get("caption")), None)
    if span.get("button") or span.get("caption") or behind is None or behind["kind"] != "item":
        return False
    if span["kind"] != "item":
        return True
    return span.get("list") != behind.get("list") and (place == 0 or spans[place - 1].get("item") != span.get("item"))


def after_inner_list(span, outer, group):
    """The section of this span. `outer` has each list whose item was the name of a list within it, with the section
    before that name. The items behind the inner list are in that one again."""
    if span["kind"] == "item":
        for n, (own, before) in enumerate(outer):
            if span.get("list") == own:
                del outer[n:]
                return before
    return group


def under_own_names(lines, data=(), *, steps):
    """The lines of a page, with one such as "For the icing:" in the middle of a list as the section of those behind it.

    There "Pepper:" can be an ingredient, so the name has to say "for" or "to". Data that has sections or such a name
    itself decides, so then the lines stay.
    """
    names = {n for n, (each, behind) in enumerate(zip(lines, lines[1:])) if (each.list, each.group) == (behind.list, behind.group)
             and FOR_PART.match(each.text) and names_section(each.text, steps=steps, item=True)}
    keys = tuple({key(lines[n].text) for n in names})
    if not names or any(each.get("group") or key(each["text"]).startswith(keys) for each in data):
        return lines
    result, group, of = [], None, None
    for n, each in enumerate(lines):
        if n in names:
            group, of = each.text[:300], each.group
        else:
            group = group if each.group == of else None
            result.append(each._replace(group=group) if group else each)
    return result


def section(heading):
    """The section that a heading of the page names. "Step 2" names none."""
    name = repaired(heading)[:300]
    return None if is_step_number(name) else name


def _as_the_data_says(texts, page, *, items, steps, behind=()):
    """The lines of a list that only its likeness to the data found, so its parts can be badly divided.

    A line that says less than its data, or other words beside the same amounts, stands for the data. What stays
    different is an amount that the data lacks, a list item that the data does not have, and the text
    `behind` the list that the data has in its last step.
    """
    result, done = [], 0
    for ours, theirs in [*card_lines.pairs(texts, [each.text for each in page]), (range(0), range(len(page), len(page)))]:
        result += [each for each in page[done:theirs.start] if items]
        done = theirs.stop
        if not ours:
            continue
        lines = page[theirs.start:theirs.stop]
        told, shown = " ".join(texts[n] for n in ours), " ".join(each.text for each in lines)
        lead = LEAD.match(told) if steps else None
        if lead and key(told[lead.end():]) == key(shown):
            result += lines
        elif key(told) == key(shown) and (steps or len(ours) == len(lines)):
            result += lines if len(lines) != len(ours) else [
                each._replace(text=texts[n]) for n, each in zip(ours, lines)] if _amounts(told) == _amounts(shown) else lines
        elif (len(ours) > 1 or _differs(told, shown) or steps and _says_more(shown, told)
              or any(own in key(told) and own not in key(shown) for own in behind)):
            result += lines if len(ours) > 1 or steps else [_join(lines)]
        else:
            result.append(_join(lines)._replace(text=told))
    return result


def _says_more(shown, told):
    """Whether a step on the page has a word or number that the data lacks, such as "not" or "at 180°C"."""
    shown = LEADING_NUMBER.sub("", GLUED_NUMBER.sub("", shown), count=1) if numbers(shown) else shown
    return bool(Counter(card_lines.tokens(shown)) - Counter(card_lines.tokens(told))) or bool(_amounts(shown) - _amounts(told))


def _amounts(text):
    """The numbers of a line by value, so that "0,5", "0.50" and "1/2" are the same."""
    def value(number):
        whole, _, part = number.rpartition(" ") if "/" in number else ("", "", number)
        top, _, bottom = part.partition("/")
        exact = float(top.replace(",", ".")) / (float(bottom) if bottom else 1) if not bottom or int(bottom) else 0
        return round(exact + int(whole or 0), 2)
    return Counter(value(number) for number in numbers(text))


def _differs(told, shown):
    """Whether a line of the page has another amount than its data, or one more, such as "plus 20 g for dusting"."""
    ours, theirs = _amounts(told), _amounts(shown)
    # "500 carrots" can be "500 g carrots" on the page.
    units = [card_lines.UNIT.search(card_lines.plain(text)) for text in (told, shown)]
    more = theirs - ours and (ours - theirs or not ours or numbers(told)[0] == numbers(shown)[0])
    return bool(more) or bool(ours and ours == theirs and units[1] and not units[0])


def _hits(spans, texts, *, steps, taken):
    """The spans that say one of these lines, each with the lines it says."""
    keys = [key(text)[:400] for text in texts]
    exact, words = {}, {}
    for n, (text, own) in enumerate(zip(texts, keys)):
        exact.setdefault(own, set()).add(n)
        for word in () if steps else set(wording(text[:200])):
            words.setdefault(word, []).append(n)
    begins = {own[:60]: n for n, own in enumerate(keys) if len(own) >= 60} if steps else {}
    starts, joined = [], ""
    for own in keys:
        starts.append(len(joined))
        joined += own + "\n"
    food = [set(wording(text[:200])) for text in texts]
    left, found = WORK, {}
    for place, span in enumerate(spans):
        own = key(span["text"][:1000])[:400]
        if span["kind"] == "heading" or span["locator"] in taken or not own:
            continue
        said = set(exact.get(own, ()))
        if not said and steps and (counted := LINE_NUMBER.match(span["text"])):
            own = key(span["text"][counted.end():1000])[:400] or own  # "4 Stir well": the page numbers its steps.
            said = set(exact.get(own, ()))
        if not said and len(own) >= (12 if steps else 5) and (at := joined.find(own)) >= 0:
            said = {bisect_left(starts, at + 1) - 1}  # A part of a longer line.
        if not said and own[:60] in begins:
            said = {begins[own[:60]]}
        if not said and not steps and len(span["text"]) <= 200 and left > 0:
            here = set(wording(span["text"]))
            near = [n for word in here for n in words.get(word, ())]
            left -= len(near)
            said = {n for n in near if food[n] <= here and len(here) <= len(food[n]) + 8} if not _is_sentence(span["text"]) else set()
        if said:
            found[place] = said
    return found


def _one_copy(spans, texts, places, region):
    """The part of a region that says every line once, if the rest only repeats it, as for another number of servings."""
    keys = [key(text) for text in texts]
    if len(set(keys)) < len(texts):
        return region  # Which of two equal lines a place shows is not certain.
    every = {n for place in region for n in places[place]}
    shown = {place: key(spans[place]["text"]) for place in region}
    exact = {place: {n for n in places[place] if keys[n] == shown[place]} for place in region}
    for said in (exact, {place: places[place] for place in region}):
        if set().union(*said.values()) != every:
            continue
        seen, best, start = Counter(), [], 0
        for end, place in enumerate(region):
            seen.update(said[place])
            while all(seen[n] > 1 for n in said[region[start]]):
                seen.subtract(said[region[start]])
                start += 1
            if len(+seen) == len(every) and (not best or region[end] - region[start] < best[-1] - best[0]):
                best = region[start:end + 1]
        others = [place for place in range(region[0], region[-1] + 1) if spans[place]["kind"] == "item"
                  and not best[0] <= place <= best[-1] and place not in places]
        return region if others else best
    return region


def _is_sentence(text):
    count = len(wording(text))
    return count > 12 or count > 5 and text.rstrip()[-1] in ".!?"


def _is_prose(spans, region):
    """Whether a list of ingredients would be the text of the steps, which names them too."""
    return 4 * sum(_is_sentence(spans[place]["text"]) for place in range(region[0], region[-1] + 1)) > len(region)


def _enough(spans, texts, region, lines):
    if lines * 2 >= len(texts) and len(texts) > 1:
        return True
    # One text for the whole method, which the page has in several paragraphs.
    said = sum(len(key(spans[place]["text"])) for place in region)
    return said * 2 >= sum(len(key(text)) for text in texts)


def _end_of_list(spans, place, way):
    """The furthest line of the same list."""
    end = place
    for other in range(place + way, place + way * 200, way):
        if not 0 <= other < len(spans) or other - end > NEAR or end - other > NEAR:
            break
        if spans[other]["kind"] == "item" and spans[other].get("list") == spans[place].get("list"):
            end = other
    return end


def _heading_above(spans, place, within):
    return next((n for n in range(place - 1, max(-1, place - within), -1) if spans[n]["kind"] == "heading"), None)


def _headings_before(spans, first, last):
    """The heading of the whole field, or None, and where its sections start."""
    own = _heading_above(spans, first, 5)
    if own is None:
        before = spans[first - 1] if first else None
        return (first - 1 if before and before["kind"] == "text" and len(before["text"]) <= 40 else None), first
    if spans[own]["level"] in [span["level"] for span in spans[first:last + 1] if span["kind"] == "heading"]:
        return _heading_above(spans, own, 4), own
    return own, first


def _more_sections(spans, label, start, first, last):
    """The same with the lists that follow below headings of the level of the first section, up to a higher one."""
    own = label if start == first else start
    if own is None or spans[own]["kind"] != "heading":
        return label, start, last
    level, end = spans[own]["level"], last
    above = _heading_above(spans, own, 4)
    if above is None or not 1 < spans[above]["level"] < level:
        return label, start, last
    for place in range(last + 1, len(spans)):
        if spans[place]["kind"] == "item":
            end = place
        elif spans[place]["kind"] == "heading" and (spans[place]["level"] < level or spans[place + 1:place + 2] and (
                spans[place + 1]["kind"] != "item") or card_lines.OTHER_SECTION.search(spans[place]["text"])):
            break
    return (above, own, end) if end > last else (label, start, last)


# What is not the recipe

def heads_tools(heading):
    """Whether a heading is surely one of kitchen tools."""
    return bool(TOOLS.fullmatch(heading.strip(" :.!*")))


def names_tools(heading):
    """Whether a heading is one of kitchen tools, or of things that are mostly tools."""
    return heads_tools(heading) or bool(EXTRAS.fullmatch(heading.strip(" :.!*")))


def tools(spans, texts):
    """The keys of these lines that the page lists as kitchen tools and nowhere else, and those that may be tools.

    Only the list straight under the heading is surely one of tools.
    """
    wanted = {key(text) for text in texts} - {""}
    below, unsure, elsewhere, inside, under = set(), set(), set(), False, None
    for span in spans:
        text = repaired(span["text"])
        if heads_tools(text):
            inside, under = True, "heading"
            continue
        if span["kind"] == "heading" or key(text) in ENDS_TOOLS:
            inside = False
        if under == "heading":
            under = span.get("list")
        elif under is not None and span.get("list") != under:
            under = None
        if (own := key(line_text(text))) in wanted:
            (below if inside and under is not None else unsure if inside else elsewhere).add(own)
    # Without another line of the recipe on the page, nothing shows that these are only the tools.
    sure = below - elsewhere - unsure if elsewhere else set()
    return sure, (below | unsure) - elsewhere - sure


def all_said(spans):
    """How often the page says each of its lines, in its lists and beside them."""
    return Counter(key(line_text(repaired(span["text"]))) for span in spans)


ENDS_TOOLS = {"ingredients", "ingredient", "method", "directions", "instructions", "steps", "preparation", "notes", "nutrition"}


def line_text(text):
    return MARK.sub("", text.strip())


def ingredients(data, page, tools, said):
    """The data's ingredients and the page's, each without what the other proves to be no line of its own."""
    data = [each for each in data if key(each["text"]) not in tools]
    page = [each for each in page if key(each.text) not in tools and not OF_THE_LIST.fullmatch(each.text)]
    page = without_tools(page)
    data = _joined_at_commas(data, page)
    data = under_headings(data, {key(each.group) for each in page if each.group} - {key(each.text) for each in page})
    page = _page_under_headings(page, {key(each["group"]) for each in data if each.get("group")} - {key(each["text"]) for each in data})
    data, page = _in_the_same_words(data, page)
    return _shown_once(data, page, said), page


def without_tools(page):
    """The page's lines without the first list under a heading of tools. Below it there can be food again."""
    result, first = [], {}
    for each in page:
        if not each.group or not heads_tools(each.group):
            result.append(each)
        elif first.setdefault(each.group, each.list) != each.list or each.list is None:
            result.append(each._replace(group=None))
    return result


def _joined_at_commas(data, page):
    """Data that was divided at its commas, as in "2" and "5 tsp salt", in the lines of its page."""
    shown = {(key(each.text), tuple(numbers(each.text))) for each in page}
    result, n = [], 0
    while n < len(data):
        size, longest = 1, n + 1
        while longest < len(data) and longest < n + 8 and _continues(data[longest - 1]["text"], data[longest]["text"]):
            longest += 1
        for end in range(longest, n + 1, -1):
            text = ",".join(each["text"] for each in data[n:end])
            if key(text) and (key(text), tuple(numbers(text))) in shown:
                size = end - n
                break
        text = ", ".join(each["text"] for each in data[n:n + size])
        # "2, 5 tsp" is "2,5 tsp" again.
        result.append({**data[n], "text": re.sub(r"(?<=\d), (?=\d)", ",", text)} if size > 1 else data[n])
        n += size
    return result


def _continues(before, after):
    """Whether a line may be the rest of the one before it. A line with an amount of its own is not."""
    return not numbers(after) or re.search(r"\d\s*$", before) is not None and re.match(r"\s*\d", after) is not None


def under_headings(data, headings: Collection[str] = (), longest=300):
    """Data that lists its section names as lines, with each line in its section."""
    if any(each.get("group") for each in data):
        return data

    def is_heading(text):
        return not numbers(text) and _letters(text) and (
            text.rstrip().endswith(":") and len(wording(text)) <= longest or key(text) in headings)
    last = max((n for n, each in enumerate(data) if not is_heading(each["text"])), default=-1)
    result, group, above = [], None, ""
    for each in data[:last + 1]:
        if is_heading(each["text"]):
            # "Second version" straight above "Dough" names both.
            above = f"{above} · {each['text']}" if above else each["text"]
            group = above[:300]
        else:
            above = ""
            result.append({**each, "group": group} if group else each)
    return result + data[last + 1:]


def _page_under_headings(page, names):
    """The same for the lines of a page. `names` are the keys of the sections that the data has."""
    if any(each.group for each in page):
        return _with_names(page, names)
    result, group = [], None
    for each in page:
        if key(each.text) in names:
            group = each.text[:300]
        else:
            result.append((each, group))
    if group:
        return [each._replace(group=group) for each, group in result]
    named = under_headings([{"text": each.text, "n": n} for n, each in enumerate(page)])
    return [page[each["n"]]._replace(group=each.get("group")) for each in named]


def _with_names(page, names):
    """The lines of a page, with a line that is one of these names as the section of the lines behind it in its list."""
    result, group, of = [], None, None
    for each in page:
        if key(each.text) in names:
            group, of = each.text[:300], (each.list, each.group)
        else:
            if (each.list, each.group) != of:
                group = None
            result.append(each._replace(group=group) if group else each)
    return result


def _in_the_same_words(data, page):
    """Both in one wording where they say the same: in another order, in parts, or with an amount twice on the page."""
    known = {key(each["text"]): each["text"] for each in reversed(data)}
    bags = {bag(each["text"]): each["text"] for each in reversed(data) if _letters(each["text"])}
    better = {}
    result, n = [], 0
    while n < len(page):
        if key(page[n].text) in known:
            result.append(page[n])
            n += 1
            continue
        for size in range(1, 5):
            parts = page[n:n + size]
            if len(parts) < size or any(part.group != parts[0].group for part in parts):
                size = 0
                break
            whole = " ".join(part.text for part in parts)
            if (text := bags.get(bag(whole))) and _one_part_moved(text, whole):
                if size == 1 and _starts_with_number(parts[0].text) >= _starts_with_number(text):
                    better[text] = parts[0].text
                    text = parts[0].text
                result.append(_join(parts)._replace(text=text))
                break
        else:
            size = 0
        if not size:
            result.append(page[n]._replace(text=_without_second_amount(page[n].text, known)))
        n += size or 1
    return [{**each, "text": better.get(each["text"], each["text"])} for each in data], result


# An amount that stands in its line twice, as in "2 cups 2 cups flour".
SECOND_AMOUNT = re.compile(r"(?P<amount>\d[\d/.,]*(?:\s+\d+/\d+)?)(?P<unit>(?:\s*[^\W\d_]+\.?)?)\s+(?P=amount)(?=\s)(?P<rest>.*)", re.S)


def _without_second_amount(text, known):
    """ "2 cups 2 flour" in the words of the data, if that says "2 cups flour". In "2 2-inch sticks" the second number is no amount."""
    found = SECOND_AMOUNT.fullmatch(card_lines.plain(text))
    if not found or re.match(rf"\s*{card_lines.UNIT.pattern}|\s*(?:inch|cm|mm)\b", found["rest"], re.I):
        return text
    once = f"{found['amount']}{found['unit']} {found['rest'].strip()}"
    return known.get(key(once), text)


def _written_twice(data, page):
    """How many lines the first of two copies has, when the data is a whole list and then the same list again, and the
    page shows it once."""
    def said(lines):
        text = " ".join(each["text"] for each in lines)
        return key(text), numbers(text)
    lengths = [0, *accumulate(len(key(each["text"])) for each in data)]
    if not lengths[-1] < 3 * sum(len(key(each.text)) for each in page) < 2.25 * lengths[-1]:
        return 0
    # Between two sections, equal lines are no copy.
    return next((n for n in range(2, len(data) - 1) if 2 * lengths[n] == lengths[-1] and said(data[:n]) == said(data[n:])
                 and not any(each.get("group") for each in data)), 0)


def _shown_once(data, page, said):
    """The data without the lines that it repeats and the page shows once, also beside its lists.

    Only two or more such lines side by side are surely a repeat. One "1 tsp salt" can belong to another part.
    """
    if any(each.get("group") for each in data):
        return data
    if once := _written_twice(data, page):
        return data[:once]
    keys = [key(each.text) for each in page]
    seen, again = set(), [False]
    for each in data:
        own = key(each["text"]), tuple(numbers(each["text"]))
        # The page can have a step in several parts.
        again.append(own in seen and said[own[0]] < 2 and sum(
            bool(first) and own[0].startswith(first) and card_lines.makes_up(own[0], keys[n:n + 20]) > 0 for n, first in enumerate(keys)) == 1)
        seen.add(own)
    again.append(False)
    return [each for n, each in enumerate(data, 1) if not (again[n] and (again[n - 1] or again[n + 1]))]


def steps(data, page, names, ingredients, said):
    """The data's steps and the page's, without what stands around them. `names` are the keys of step and section names,
    `ingredients` those of the recipe's ingredients, and `said` counts what the whole page says."""
    data = [{**each, "text": text} for each in data if (text := ADVERTISEMENT.sub("", each["text"]).strip())]
    page = [each for each in page if not ADVERTISEMENT.fullmatch(each.text)]
    page = [each._replace(text=line["text"]) for each, line in zip(page, without_numbers([{"text": each.text} for each in page]))]
    counts = counting([each["text"] for each in data] + [each.text for each in page])
    data = [each for each in data if not is_step_number(each["text"], counts)] or data
    # A long step can end with a colon.
    groups = {key(each.group) for each in page if each.group}
    grouped = under_headings(data, groups - {key(each.text) for each in page}, longest=5)
    names = names | {key(each["group"]) for each in grouped if each.get("group")}
    only = {each.get("group") for each in grouped}
    if len(only) == 1 and only != {data[0].get("group")}:
        # "Method:" above all steps names no section. "Mix the dough:" there can be the first step, so it stays and waits.
        grouped = [{**each, "group": None} for each in grouped] if METHOD.fullmatch(grouped[0]["group"].strip(" :")) else data
    page = _with_names(page, {key(each["group"]) for each in grouped if each.get("group")} - {key(each["text"]) for each in grouped}
                       ) if grouped is not data else page
    # A few equal steps are the author's, such as folding a dough twice.
    if once := _written_twice(grouped, page):
        grouped = grouped[:once]
    data = grouped
    own = {key(each["text"]) for each in data}
    page = [each if key(each.text) in own else each._replace(text=GLUED_NUMBER.sub("", each.text)) for each in page]
    data = _without_leads(data, page, said)
    names = names | {key(each["group"]) for each in data if each.get("group")}
    keys = [key(each.text) for each in page]
    often = Counter(keys)
    # One step can stand on several lines, such as "for" and "3-4 hours."
    own = {key(each["text"]) for each in data}
    inside = {m for said in own for n, first in enumerate(keys) if first and said.startswith(first)
              for m in range(n, n + card_lines.makes_up(said, keys[n:n + 200]))}
    kept = []
    for n, each in enumerate(page):
        said, bare = key(each.text), key(LEADING_NUMBER.sub("", each.text) if numbers(each.text) else each.text)
        around = (not _letters(each.text) or is_step_number(each.text, counts) or _is_time(each.text) or said in names or bare in names
                  or said in ingredients or (often[said] > 2 and len(wording(each.text)) < 5))
        if n in inside or not around:
            kept.append(each)
    return data, kept


# "Step 2Meanwhile" is a number and a step without a space. In "Step 25 eggs" the number could be the step's.
GLUED_NUMBER = re.compile(rf"^\W*(?i:{STEP_WORD})\s*\d{{1,2}}\s*[.:)]?\s*(?=[^\W\d_])(?-i:(?=[A-ZÀ-ÖØ-Þ]))")


# The word "advertisement" where one stood between two steps.
ADVERTISEMENT = re.compile(r"(?:(?<=[.!?])\s*|^\s*)(?:Advertisement|Pubblicità|Publicité|Publicidad|Publicidade|Anzeige|Werbung|Advertentie|Annon[cs]er?)"
                           r"(?=\s*$|\s+[A-ZÀ-Þ])")


def is_step_number(text, counting: Collection[str] = ()):
    """Whether a line only counts the steps. `counting` are words that do so on this page, beside those of STEP_WORD."""
    if not STEP_NUMBER.fullmatch(text):
        return False
    return not _letters(text) or re.match(rf"\W*{STEP_WORD}\b", text, re.I) is not None or "".join(card_lines.tokens(text)) in counting


def counting(texts):
    """The words that stand alone with 1 and with 2, each above a step, as in "Fase 1" and "Fase 2". "Repeat 3." is a step."""
    alone = [(" ".join(card_lines.tokens(text)), int(found[1])) if (found := STEP_NUMBER.fullmatch(text)) else ("", 0) for text in texts]
    listed = {word for (word, _), (after, _) in zip(alone, alone[1:]) if word == after}
    return {word for word, number in alone if word and number == 1 and (word, 2) in alone} - listed


def without_numbers(lines):
    """The steps without their own numbers, such as "1. " or "2) ", when these count from 1 to the last step or the one
    before it. A number with only a space behind it can be an amount and stays."""
    found = _counted(lines)
    if not found or any(each and not re.search(r"[.):]", each[0][each.end(1) - each.start():]) for each in found):
        return lines
    return [{**line, "text": line["text"][each.end():]} if each else line for line, each in zip(lines, found)]


def perhaps_numbered(lines, ingredients):
    """Whether "1 Mix it" and "2 Bake it" may be step numbers. "1 egg goes in" and "2 cups go in" are amounts when the
    ingredients have "egg" and "cups" behind a number too."""
    counted = {word for text in ingredients for word in re.findall(r"\d\W*([^\W\d_]+)", card_lines.plain(text))}
    return any(each and not counted & set(re.findall(r"^[^\W\d_]+", card_lines.plain(line["text"][each.end():])))
               for line, each in zip(lines, _counted(lines)))


def numbered(lines):
    """The lines with a number in front that may count them."""
    return [line for line, each in zip(lines, _counted(lines)) if each]


def _counted(lines):
    """What stands before each step, when that counts up from 1 to the last step or the one before it. Otherwise nothing."""
    found = [LINE_NUMBER.match(each["text"]) for each in lines]
    count = next((n for n, each in enumerate(found) if not each or int(each[1]) != n + 1), len(found))
    return [] if count < 3 or count < len(lines) - 1 or any(found[count:]) else found


LINE_NUMBER = re.compile(r"\W*(\d{1,2})(?:\s*[.):]\s*|\s+)(?=[^\W\d_])")


def around(text, often=1):
    """Whether a line that only the page has is surely no step: a time, or a few words such as a button or what the page
    says `often`."""
    return _is_time(text) or len(wording(text)) < 5 and (often > 2 or not text.rstrip().endswith((".", "!", ":")))


def _is_time(text):
    """Whether a line is only an amount or a time, such as "20 min"."""
    return bool(numbers(text)) and (_is_amount(text) and len(wording(text)) < 2 or not re.search(
        r"[^\W\d_]", MINUTES.sub("", text)))


def _without_leads(data, page, said):
    """The steps without a name before them that the page shows apart from its step.

    One such name is that of the whole method, as in "Method: stir well". Several are the names of their steps. A name
    that the page shows nowhere stays.
    """
    keys = [key(each.text) for each in page]
    found = {}
    for n, each in enumerate(data):
        if lead := NAME.match(each["text"]):
            rest = key(each["text"][lead.end():])
            if any(first and rest.startswith(first) and card_lines.makes_up(rest, keys[m:m + 200])
                   and (LEAD.fullmatch(lead[0]) and said[key(lead[0])] or m and keys[m - 1] == key(lead[0])) for m, first in enumerate(keys)):
                found[n] = lead
    return [{**each, "text": each["text"][found[n].end():],
             **({"group": found[n][0].strip(" :")} if len(found) > 1 and not each.get("group") else {})} if n in found else each
            for n, each in enumerate(data)]


def beside_one_text(data, page):
    """Of the page's lines beside one text for all steps, those that say it or may be a step too."""
    if len(data) != 1:
        return page
    text = key(data[0]["text"])
    keys = [key(each.text) for each in page]
    for n, first in enumerate(keys):
        if first and text.startswith(first) and (size := card_lines.makes_up(text, keys[n:n + 200])):
            return [each for m, each in enumerate(page)
                    if n <= m < n + size or card_lines.may_belong(each.text, each.group, steps=True)]
    return page


def holds_all(lines, others, page):
    """Whether these lines are all on the page and say everything that a shorter list says, in any order."""
    if len(lines) < len(others) or len(others) > 100 or len(lines) > 200:
        return False
    if not all(own and own in page for own in map(key, lines)):
        return False
    said = [(set(wording(each)), set(numbers(each))) for each in lines]
    return all(any(set(wording(other)) <= words and set(numbers(other)) <= amounts for words, amounts in said) for other in others)


def run_together(steps):
    """Whether one text holds the whole method and two of its sentences stand without a space, as in "salt.Bake"."""
    return len(steps) == 1 and any(found[1].islower() and found[2].istitle() for found in re.finditer(
        r"([^\W\d_]{2})[.!?](?=([^\W\d_]{2}))", steps[0]["text"]))


# Nothing goes missing without a word

def left_out(before, after, *, tools):
    """Whether a line that was taken out is neither elsewhere in the recipe nor surely no line of it.

    `before` are the texts that were taken out, and `after` all that the recipe or its doubts say.
    """
    everything = "".join(map(key, after))
    said = [(set(card_lines.tokens(text)), set(numbers(text))) for text in after]

    def is_there(text):
        words, amounts = set(card_lines.tokens(text)), set(numbers(text))
        return key(text) in everything or any(words <= line and amounts <= own for line, own in said)
    before = [text[lead.end():] or text if (lead := NAME.match(text)) and not is_there(text) else text for text in before]
    return any(not (surely_no_line(text) or key(text) in tools or is_there(text)) for text in before)


def beside(spans, own, others, *, steps):
    """The texts that stand where the page has the lines of this field, each with whether it is one of the lines.

    Between two of the lines it is any text, whatever it says. Around them it is a text in the same kind of block, up to
    a heading of their level, and other text that reads like a line. List items with an amount count further, under other
    headings too: down to the first step, and up to the first text that is in no list.

    `own` are the locators of these lines, and `others` those of the other field, where the look around ends.
    """
    if not own:
        return []
    first, last = min(own), max(own)
    listed = 2 * sum(spans[n]["kind"] == "item" for n in own) > len(own)
    tags = {spans[n]["tag"] for n in own if (spans[n]["kind"] == "item") == listed}
    lists = {spans[n].get("list") for n in own}  # Loose text is in none.
    above = _heading_above(spans, first, NEAR)
    level = spans[above]["level"] if above is not None else 6

    def ends(span):
        # A heading below that of the lines starts another part of them.
        return span["kind"] == "heading" and span["level"] <= level or heads_tools(span["text"]) or (
            len(span["text"]) <= 60 and card_lines.OTHER_SECTION.search(span["text"]))

    def next_to(places, behind):
        for place in places:
            span = spans[place]
            if place in others or ends(span):
                return
            alike = (span["kind"] == "item") == listed and span["tag"] in tags and (
                span.get("list") in lists or card_lines.may_belong(span["text"], None, steps=steps))
            # Other text behind the lines is most often a note, unless it has a number or is a sentence behind loose steps.
            text = span["text"][:card_lines.LONGEST]
            other = (behind or not steps) and span["kind"] == "text" and (
                LINE_NUMBER.match(text) or not listed and len(wording(text)) >= 5 and text.rstrip()[-1] in ".!"
                if steps else FOOD.fullmatch(card_lines.plain(text[:200]).strip()))
            if alike or other:
                yield span
    # Another section of ingredients can stand under a heading of its own.
    further = [] if steps else spans[last + 1:next((n for n in sorted(others) if n > last), last)]
    section = []
    for span in reversed(spans[:first]) if not steps else ():
        if span["kind"] == "text" or span["locator"] in others:
            break
        section.append(span)
        if span["kind"] == "heading":
            further, section = further + ([] if heads_tools(span["text"]) else section), []
    further += section
    further = [span for span in further if span["kind"] == "item" and wording(span["text"][:200])
               and FOOD.fullmatch(card_lines.plain(span["text"][:200]).strip())]
    near = {span["locator"]: span for span in (
        *next_to(range(first - 1, max(-1, first - 1 - NEAR), -1), False), *spans[first:last + 1],
        *next_to(range(last + 1, min(len(spans), last + 1 + NEAR)), True), *further)}
    return [(span["text"][:card_lines.LONGEST], place in own | others) for place, span in sorted(near.items())
            if span["kind"] != "heading" and (first < place < last or not span.get("button") and not span.get("caption"))]


def lacks(found, lines, names):
    """Whether one of the texts that `beside` found may be a line of the recipe that it does not have. `lines` are the
    recipe's lines in order, and `names` its other texts.

    A text can be several of its lines, and several short texts one line.
    """
    names = {key(name) for name in names}
    bags = {bag(text) for text in lines}
    keys = [own for text in lines if (own := key(text))]
    starts = {}
    for n, own in enumerate(keys):
        starts.setdefault(own[:2], []).append(n)
    left = WORK

    def is_said(text):
        nonlocal left
        own = key(text)
        if own in names or bag(text) in bags:
            return True
        near = [*starts.get(own[:2], ()), *starts.get(own[:1], ())]
        left -= len(near)
        return left > 0 and any(card_lines.makes_up(own, keys[n:n + 20]) for n in near)

    def is_part(n):
        return any(is_said(" ".join(text for text, _ in found[start:end])) for start in range(max(0, n - 3), n + 1)
                   for end in range(n + 1, start + 5) if all(len(text) <= 300 for text, _ in found[start:end]))
    return any(not (known or surely_no_line(text) or not _letters(MINUTES.sub("", text)) or is_said(text)
                    or is_said(LINE_NUMBER.sub("", GLUED_NUMBER.sub("", text), count=1)) or is_part(n))
               for n, (text, known) in enumerate(found))


def lost_amount(spans, each):
    """Whether the page has an amount in this ingredient that the line, in the words of its data, has not."""
    shown = " ".join(line_text(repaired(spans[n]["text"])) for n in each.locators)
    return bool(_amounts(shown).keys() - _amounts(each.text).keys())


# FURNITURE takes any words behind these, but "Print the template and cut it out." is a step.
BUTTON = re.compile(r"(?:cook mode|jump to|print)\b(?!.*\bscreen\b)", re.S)


def surely_no_line(text):
    """Whether a text is surely no line of a recipe, such as "Step 2" or "Advertisement"."""
    said = card_lines.plain(text).strip()
    return (is_step_number(text) or not _letters(text) or ADVERTISEMENT.fullmatch(text) or OF_THE_LIST.fullmatch(text)
            or METHOD.fullmatch(text.strip(" :")) or card_lines.FURNITURE.fullmatch(said) and not (BUTTON.match(said) and len(said.split()) > 3))


# "2 eggs", "150 g cream" and "Olive oil (1 tbsp)". "Serves 4" and "Calories 193kcal" are none.
FOOD = re.compile(r"\d[\d\s/.,–-]*[^\W\d_].*|[^\W\d_][^\d]*\(\d[^()]*[^\W\d_]\)", re.S)


# Two recipes in one list

def apart(data, page):
    """The parts of a recipe whose data holds two, each as its data and page lines by field, and whether it seems to hold
    two that the page cannot tell apart."""
    runs, stray = {}, {}
    for field, lines in page.items():
        own = {key(each["text"]) for each in data[field]}
        known = [each for each in lines if key(each.text) in own]
        if any(each.group for each in known) or any(each.get("group") for each in data[field]) or not known:
            return None, False
        runs[field] = [list(group) for _, group in groupby(known, key=lambda each: each.run)]
        stray[field] = [each for each in lines if key(each.text) not in own]
    count = len(runs["ingredients"])
    if count < 2 or count > 5 or len(runs["steps"]) != count:
        return None, False
    first, *others = ([set(wording(each.text)) for each in run] for run in runs["ingredients"])
    if not all(_foods_alike(first, other) for other in others):
        return None, all(_foods_alike(first, other, letters=1, share=0.5) for other in others)
    parts = [({}, {}) for _ in range(count)]
    for field, found in runs.items():
        own = [each for each in data[field]]
        if [key(each["text"]) for each in own] != [key(each.text) for run in found for each in run]:
            return None, True
        for n, run in enumerate(found):
            # What only the page says belongs to the part that it stands in or behind.
            last = found[n + 1][0].locators[0] if n + 1 < count else None
            here = [each for each in stray[field] if (last is None or each.locators[0] < last)
                    and (n == 0 or each.locators[0] >= run[0].locators[0])]
            parts[n][0][field], own = own[:len(run)], own[len(run):]
            parts[n][1][field] = sorted([*run, *here], key=lambda each: each.locators[0])
    return parts, False


def _foods_alike(one, other, letters=4, share=0.6):
    small, large = sorted((one, other), key=len)
    words = {word for each in large for word in each if len(word) >= letters}
    return sum(bool(each & words) for each in small) >= share * len(small)
