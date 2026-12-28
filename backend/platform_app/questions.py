"""The questions that judging a recipe asks of its household, written down with their answers.

What was worked out from them holds for as long as each question has the same answer, also where that was "nothing".
Nobody lists what a result depends on: whoever judges a recipe can reach the household only through `Asked`.
"""
from collections.abc import Callable, Mapping
from fractions import Fraction
import sys
from typing import Any


class Asked:
    """A dictionary that only says what one key has, since each look is a question. It never says how much it holds."""

    __slots__ = ("_look",)

    def __init__(self, look: Callable[[Any], Any]):
        """`look` gives what a key has, or None."""
        self._look = look

    def get(self, key, default=None):
        found = self._look(key)
        return default if found is None else found

    def __getitem__(self, key):
        found = self._look(key)
        if found is None:
            raise KeyError(key)
        return found

    def __contains__(self, key):
        return self._look(key) is not None

    def __bool__(self):
        # An empty one would be skipped without a question, and nothing would notice its first entry.
        return True

    __iter__ = None


class Fact:
    """One question, the answer it had and about how many bytes both take."""

    __slots__ = ("question", "answer", "size")

    def __init__(self, question, answer):
        self.question, self.answer = question, answer
        self.size = sys.getsizeof(self) + weight(question) + weight(answer)


class Answers:
    """What one snapshot answers, each question worked out once.

    `kinds` has a function for each kind of question. It gets the key of a question and gives the answer, or None.
    """

    def __init__(self, kinds: Mapping[str, Callable[[Any], Any]]):
        self._kinds = kinds
        self._facts: dict[tuple, Fact] = {}
        self._noted: set[Fact] = set()

    def ask(self, kind, key):
        """The answer, noted for `noted`."""
        question = kind, key
        fact = self._facts.get(question)
        if fact is None:
            fact = self._facts[question] = Fact(question, self._kinds[kind](key))
        self._noted.add(fact)
        return fact.answer

    def noted(self):
        """Every fact asked for since the last call."""
        noted, self._noted = self._noted, set()
        return tuple(noted)

    def changed(self, facts, known=()):
        """The facts whose question has another answer here. The others are used again, so equal ones are kept once.

        `known` names the kinds whose answers are certain to be the same.
        """
        found = set()
        for fact in facts:
            now = self._facts.get(fact.question)
            if now is None and fact.question[0] in known:
                now = self._facts[fact.question] = fact
            if now is None:
                answer = self._kinds[fact.question[0]](fact.question[1])
                now = self._facts[fact.question] = fact if answer == fact.answer else Fact(fact.question, answer)
            if now is not fact and now.answer != fact.answer:
                found.add(fact)
        return found


def weight(value):
    """About how many bytes a value takes. What it shares with others counts again, so this is never too low."""
    size = sys.getsizeof(value)
    if isinstance(value, Mapping):
        return size + sum(map(weight, value.values()))  # Every row shares the names of its columns.
    if isinstance(value, (list, tuple, set, frozenset)):
        return size + sum(map(weight, value))
    return size + 2 * sys.getsizeof(1) if isinstance(value, Fraction) else size
