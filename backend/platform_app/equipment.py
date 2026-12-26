"""Which tasks of a cook session use one tool, and what the cook answered about it.

Pure. The recipe's own words are all there is: they hold no count and no capacity. So tools are compared
only when their labels are alike or both name an oven, and an overlap waits for an answer. An answer
covers its own tasks and nothing else. `schedule` keeps apart what `kept_apart` returns.
"""
from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations
import re

from platform_app import schedule
from platform_app.measurements import temperature

OVEN = object()
# Celsius and Fahrenheit dials rarely say the same, such as 350 °F for 180 °C.
CLOSE = 5
# One item of a list that is an oven and nothing else. A Dutch or toaster oven is another tool.
_OVEN = re.compile(r"(?:(?:the|an|a|your|preheated|heated|hot|warm|cool|low|moderate|conventional|convection|fan|gas|electric) )*oven")
_ITEMS = re.compile(r"[,;+&]| and | with ")
_HEAT = re.compile(r"([0-9]+(?:\.[0-9]+)?) ?(?:(?:°|º|˚|degrees?|deg) ?(c|f|celsius|fahrenheit)|(c|f|celsius|fahrenheit)|(℃|℉))")


def names_oven(text):
    return any(_OVEN.fullmatch(" ".join(item.split())) for item in _ITEMS.split(text.casefold()))


def heat(text):
    """The number and unit, C or F, when the whole text is one temperature. None for all else."""
    found = _HEAT.fullmatch((text or "").strip().casefold())
    if not found:
        return None
    unit = found[2] or found[3] or {"℃": "c", "℉": "f"}[found[4]]
    return Fraction(found[1]), unit[0].upper()


def _clash(one, other):
    """Whether two clear temperatures cannot share an oven."""
    if None in (one, other):
        return False
    if one[1] == other[1]:
        return one != other
    return abs(temperature(one[0], one[1], "C") - temperature(other[0], other[1], "C")) > CLOSE


@dataclass(frozen=True)
class Use:
    """What one recorded action says about its equipment, in the recipe's words."""

    dish_id: str
    equipment: str
    temperature: str | None

    @property
    def tool_key(self):
        """Equal for two uses that are compared. The words themselves are `equipment`."""
        return OVEN if names_oven(self.equipment) else self.equipment.strip().casefold()


def uses(snapshot):
    """Every action of a cook session that names a tool, by its task ID. This includes recorded dishes."""
    return {schedule.task_id(scope_id, "action", action["id"]): Use(dish["dish_id"], action["equipment"], action.get("temperature"))
            for dish in snapshot["dishes"]
            for scope_id, part in ((dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"]))
            for action in (part["document"].get("engineering") or {}).get("actions", [])
            if (action.get("equipment") or "").strip()}


def unclear(found):
    """The oven tasks whose temperature only the cook can tell."""
    return sorted(name for name, each in found.items() if each.tool_key is OVEN and heat(each.temperature) is None)


def check(answers, found):
    """Refuse an answer that these uses cannot have. Raises `ValueError` with what to tell the cook."""
    for answer in answers:
        tools = {found[name].tool_key if name in found else None for name in answer["task_ids"]}
        if None in tools:
            raise ValueError("Answer only for actions of this cook session that name their equipment")
        if len(tools) > 1:
            raise ValueError("Answer only for actions with the same equipment, or that all name an oven")
        if answer["temperature"] is not None and tools != {OVEN}:
            raise ValueError("Give a temperature only for an oven")


def _heats(names, found, given=None):
    """The oven temperature of each task. What the cook gave stands in for one that is unclear."""
    return [heat(found[name].temperature) or given for name in names]


def kept_apart(answers, found):
    """The groups of tasks that must not overlap: each exclusive answer, and two temperatures in one oven."""
    groups = set()
    for answer in answers:
        names = answer["task_ids"]
        if answer["use"] == "exclusive":
            groups.add(frozenset(names))
        elif found[names[0]].tool_key is OVEN:
            heats = _heats(names, found, heat(answer["temperature"]))
            groups |= {frozenset((one, other)) for (one, hot), (other, cold) in combinations(zip(names, heats), 2)
                       if _clash(hot, cold)}
    return groups


def turns(answers, found):
    """Each group that `kept_apart` gives, with why: the cook's answer or the temperatures."""
    said = {frozenset(answer["task_ids"]) for answer in answers if answer["use"] == "exclusive"}
    return [{"task_ids": sorted(group), "because": "answer" if group in said else "temperature"}
            for group in sorted(kept_apart(answers, found), key=sorted)]


def _confirmed(names, answers, found):
    """Whether the cook said that there is room for all of these at once, at temperatures that are all clear."""
    return any(answer["use"] == "shared" and names <= set(answer["task_ids"]) and (
        found[min(names)].tool_key is not OVEN or None not in _heats(names, found, heat(answer["temperature"])))
        for answer in answers)


def _cause(names, found):
    if found[names[0]].tool_key is not OVEN:
        return "same_tool"
    heats = _heats(names, found)
    if any(_clash(one, other) for one, other in combinations(heats, 2)):
        return "temperature"
    return "unclear_temperature" if None in heats else "capacity"


def conflicts(answers, found, tasks):
    """Each largest set of `tasks` that need one tool at one moment, unless the cook confirmed it.

    Two that `kept_apart` names are never confirmed. They overlap only when the cook started both.
    `tasks` are the solver's. One with a `reason` has no finish or only an earliest one, so it is not compared.
    A tool is held from the start of a task
    until just before its finish, so one that starts at that moment does not overlap.
    """
    times = {task["id"]: (Fraction(task["start"]), Fraction(task["finish"]))
             for task in tasks if task["id"] in found and task["reason"] is None}
    moments = {}
    for name, (start, finish) in times.items():
        if start < finish:
            # At one moment, what finishes comes first.
            moments.setdefault(found[name].tool_key, []).extend(((finish, 0, name), (start, 1, name)))
    listed, apart = [], kept_apart(answers, found)
    for events in moments.values():
        using, grown = set(), False
        for at, starts, name in sorted(events):
            if starts:
                using.add(name)
                grown = True
                continue
            if grown and len(using) > 1 and (any(len(group & using) > 1 for group in apart)
                                             or not _confirmed(using, answers, found)):
                names = sorted(using, key=lambda each: (times[each][0], each))
                listed.append({"cause": _cause(names, found), "task_ids": names, "start": times[names[-1]][0], "finish": at})
            using.remove(name)
            grown = False
    return sorted(listed, key=lambda each: (each["start"], each["task_ids"]))
