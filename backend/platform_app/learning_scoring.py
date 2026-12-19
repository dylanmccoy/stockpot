"""Chronological, deterministic scoring of captured choices."""
from dataclasses import dataclass
from datetime import datetime
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Rule(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    deliberate_weight: float = Field(default=1, gt=0, le=10)
    passive_weight: float = Field(default=0.25, ge=0, lt=1)
    minimum_deliberate: int = Field(default=2, ge=1, le=1000)
    confidence: float = Field(default=0.6, gt=0.5, le=1)
    half_life_days: float = Field(default=180, gt=0, le=36500)

    @model_validator(mode="after")
    def passive_is_weaker(self):
        if self.passive_weight >= self.deliberate_weight:
            raise ValueError("Passive evidence must weigh less than deliberate evidence")
        return self


@dataclass(frozen=True)
class Evidence:
    subject: str
    value: str | None
    available: list[str] | None
    baseline: str | None
    time: datetime
    choice: Literal["automatic", "passive", "deliberate"]
    observation_id: str
    unconstrained: bool = False
    reference: str | None = None
    supersedes: str | None = None
    excluded: bool = False


class Scores:
    def __init__(self, rule):
        self.rule = rule
        self.subjects = {}

    def current(self, subject, time=None):
        state = self.subjects.get(subject)
        if not state:
            return {}
        weights = state["weights"].copy()
        if time is not None:
            days = max(0, (time - state["time"]).total_seconds() / 86400)
            factor = math.pow(0.5, days / self.rule.half_life_days)
            weights = {value: weight * factor for value, weight in weights.items()}
        return weights

    def prediction(self, subject, available=None, time=None):
        weights = self.current(subject, time)
        if available is not None:
            weights = {v: w for v, w in weights.items() if v in available}
        state = self.subjects.get(subject)
        if not state or not weights:
            return None, 0
        total = sum(weights.values())
        if not total:
            return None, 0
        ranked = sorted(weights.items(), key=lambda pair: (-pair[1], pair[0]))
        confidence = ranked[0][1] / total
        if (state["deliberate"] < self.rule.minimum_deliberate or
                (len(ranked) > 1 and ranked[0][1] == ranked[1][1]) or confidence < self.rule.confidence):
            return None, confidence
        return ranked[0][0], confidence

    def add(self, item):
        weights = self.current(item.subject, item.time)
        state = self.subjects.setdefault(item.subject, {"weights": {}, "deliberate": 0, "passive": 0})
        weight = self.rule.deliberate_weight if item.choice == "deliberate" else self.rule.passive_weight
        weights[item.value] = weights.get(item.value, 0) + weight
        state.update(weights=weights, time=item.time)
        state[item.choice] += 1

    def preferences(self):
        result = []
        for subject, state in sorted(self.subjects.items()):
            value, confidence = self.prediction(subject)
            result.append({"subject": subject, "value": value, "confidence": round(confidence, 4),
                "counts": {"deliberate": state["deliberate"], "passive": state["passive"]},
                "origin": "learned" if value is not None else "insufficient"})
        return result


def replay(items, rule):
    scores = Scores(rule)
    counts = dict(total=0, scored=0, correct=0, baseline_correct=0, baseline_scored=0,
                  baseline_abstained=0, abstained=0, constrained=0, unknown=0, automatic=0, passive=0, deliberate=0,
                  overrides=0, reset_violations=0, superseded=0)
    active_items = []
    for item in items:
        if item.supersedes and any(prior.reference == item.supersedes for prior in active_items):
            active_items = [prior for prior in active_items if prior.reference != item.supersedes]
            counts["superseded"] += 1
            scores = Scores(rule)
            for prior in active_items:
                scores.add(prior)
        if item.excluded:
            continue
        counts["total"] += 1
        counts[item.choice] += 1
        if item.choice == "automatic":
            continue
        if item.value is None:
            counts["unknown"] += 1
            continue
        if not item.unconstrained:
            if item.available is None or item.value not in item.available:
                counts["unknown"] += 1
                continue
            if len(set(item.available)) < 2:
                counts["constrained"] += 1
                continue
        if item.choice == "deliberate":
            predicted, _ = scores.prediction(item.subject, item.available, item.time)
            counts["scored"] += 1
            if item.baseline is not None and (item.unconstrained or item.baseline in (item.available or [])):
                counts["baseline_scored"] += 1
                counts["baseline_correct"] += int(item.baseline == item.value)
            else:
                counts["baseline_abstained"] += 1
            if predicted is None:
                counts["abstained"] += 1
            elif predicted == item.value:
                counts["correct"] += 1
            else:
                counts["overrides"] += 1
        scores.add(item)
        active_items.append(item)
    return {"score": counts, "preferences": scores.preferences()}