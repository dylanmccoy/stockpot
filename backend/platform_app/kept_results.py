"""What reads worked out and can use again, in the memory of the server and nowhere else.

A place holds one value that nobody changes. Who reads it compares it with their own snapshot before using it, so an
old value costs time and is never wrong. What was used longest ago goes first when it takes too much memory.
"""
from collections import OrderedDict
from threading import Lock

LIMIT = 100_000_000  # bytes, as `questions.weight` counts them, for all households and members together. It counts too many.


class KeptResults:
    def __init__(self, limit=LIMIT):
        self.limit = limit
        self._kept, self._lock = OrderedDict(), Lock()

    def get(self, *place):
        """What this place holds, or None."""
        with self._lock:
            if place not in self._kept:
                return None
            self._kept.move_to_end(place)
            return self._kept[place][0]

    def put(self, *place, value, size):
        with self._lock:
            self._kept.pop(place, None)
            if size > self.limit:
                return  # It would push out all the others and then not fit either.
            self._kept[place] = value, size
            while self._size() > self.limit:
                self._kept.popitem(last=False)

    def places(self, *start):
        """Every place that starts like this."""
        with self._lock:
            return [place for place in self._kept if place[:len(start)] == start]

    def clear(self):
        with self._lock:
            self._kept.clear()

    def size(self):
        with self._lock:
            return self._size()

    def _size(self):
        return sum(size for _, size in self._kept.values())
