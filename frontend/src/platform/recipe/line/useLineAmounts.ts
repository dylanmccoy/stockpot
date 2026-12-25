import { useCallback, useEffect, useRef, useState } from "react";
import type { Line, Recipe, Reply } from "../../api";
import { errorText, usePanelRequest, whyRefused } from "../../usePanelRequest";
import { inMetric, numberWords, unitFor, unitNamed } from "../amountWords";
import { exact, isNone, mixed, written } from "../exact";
import type { PlannedLines } from "../lineTotal";
import { factorOf } from "../lineWords";

export type ShownAmount = Reply<"ShownAmount">;
type Shown = Reply<"ShownMeasurements">;
export type LineAmount = {
  id: string;
  food: string;
  /** Another food for the same thing comes before it. */
  or: boolean;
  optional: boolean;
  /** In metric and in US units, or once if both say the same. */
  texts: string[];
  /** For what else the line gives an amount, such as the size of a can. */
  additional: string[];
  units: string[];
  /** How each of them was worked out. */
  ways: ShownAmount[];
};
type Answer = {
  /** The revision and the servings that it is for. */
  of: string;
  amounts: LineAmount[];
  convention: Pick<Shown, "convention" | "basis"> | null;
};

const TERM = /^(about |approximately )?([\d./]+)(?:–([\d./]+))?(?: (.+))?$/i;
const NUMBER = /^\d+(?:\.\d+)?(?:\/[1-9]\d*)?$/;

/** Such as “US cup” for “us cup”. */
export const unitName = (unit: string) =>
  unit.replace(/^(us|uk) /, (country) => country.toUpperCase());

/** An amount from the server in a cook's words: “about 14.1 oz”, “2 cups” or “no amount”. */
export function sayAmount(text: string, estimated: boolean): string {
  if (text === "unspecified") return "no amount";
  let rounded = estimated;
  const said = text.split(" + ").map((term) => {
    const [, about, low, high, unit = ""] = TERM.exec(term) ?? [];
    const ends = [low, high].filter((end) => !isNone(end)) as string[];
    if (!ends.length || !ends.every((end) => NUMBER.test(end))) return term;
    rounded ||= !!about;
    const words = ends.map(exact).map((end) => {
      const word = numberWords(end, unit);
      rounded ||= word !== mixed(end) && word !== decimal(written(end));
      return word;
    });
    const last = exact(ends[ends.length - 1]);
    const known =
      unit && unitNamed(unit) ? unitFor(unit, last) : unitName(unit);
    return [words.join("–"), known !== "unit" && known]
      .filter(Boolean)
      .join(" ");
  });
  return (rounded ? "about " : "") + said.join(" + ");
}
const decimal = (raw: string) => {
  const [over, under = "1"] = raw.split("/");
  return String(Number(over) / Number(under));
};

/**
 * The amounts of one line in metric and US units, for the servings on the page. Each food has the
 * factor that the page's plan gives it, which is not the scale where a diagram fixes the amount.
 */
export function useLineAmounts({
  recipe,
  line,
  plan,
  waiting,
}: {
  recipe: Recipe;
  line: Line;
  plan: PlannedLines | null;
  /** The page is still working out its servings. */
  waiting: boolean;
}) {
  const { read } = usePanelRequest();
  const [units, setUnits] = useState<Record<string, string>>({});
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [problem, setProblem] = useState<{
    of: string;
    message: string;
    stale: boolean;
  } | null>(null);
  const needs = line.interpretation?.requirements ?? [];
  const factors = needs.map((need) =>
    written(
      factorOf(
        plan?.requirements?.find(
          (each) => each.ingredient_id === line.id && each.id === need.id,
        ),
      ),
    ),
  );
  const base = JSON.stringify([recipe.revision_id, line.id, factors]);
  const asked = base + JSON.stringify(units);
  const about = useRef({ recipe, line, needs, factors, units, base });
  about.current = { recipe, line, needs, factors, units, base };
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const { recipe, line, needs, factors, units, base } = about.current;
    setProblem(null);
    const ask = (mode: "metric" | "us", scale: string) =>
      read<Shown>(`/recipes/${encodeURIComponent(recipe.id)}/measurements`, {
        ...{ mode, scale, units, base_revision: recipe.revision_id },
      });
    try {
      const scales = [...new Set(factors)];
      const answers = await Promise.all(
        scales.map((scale) =>
          Promise.all([ask("metric", scale), ask("us", scale)]),
        ),
      );
      if (mine !== turn.current || answers.flat().includes(null)) return;
      const convention = answers[0]?.[0]?.convention;
      const amounts = needs.flatMap((need, n) => {
        const ways = answers[scales.indexOf(factors[n])].map((shown) =>
          (shown!.lines[line.id!] ?? []).filter(
            (each) => each.requirement_id === need.id,
          ),
        );
        return ways[0].map((metric, i): LineAmount => {
          const own = need.choices.find(({ id }) => id === metric.id)?.amount;
          const both = [metric, ways[1][i]].filter(Boolean);
          // The recipe's own kind of unit comes first.
          if (!inMetric(own?.unit ?? own?.sum?.[0].unit)) both.reverse();
          return {
            ...{ id: metric.id, food: metric.food, or: i > 0 },
            optional: metric.optional,
            texts: [
              ...new Set(
                both.map((v) => {
                  const words = sayAmount(v.text, v.estimated);
                  // The recipe's own cups are of another size.
                  return convention !== "us_customary" &&
                    v !== metric &&
                    /(cup|tbsp|tsp|fl oz|pint|quart|gallon)s?$/.test(words)
                    ? words + " (US)"
                    : words;
                }),
              ),
            ],
            additional: metric.additional.map(
              (more) =>
                `${more.purpose}: ${sayAmount(more.text, more.estimated)}`,
            ),
            units: [...new Set(both.flatMap((v) => v.units))],
            ways: both,
          };
        });
      });
      setAnswer({ of: base, amounts, convention: answers[0]?.[0] ?? null });
    } catch (e) {
      if (mine === turn.current)
        setProblem({
          ...{ of: asked, message: errorText(e) },
          stale: !!whyRefused(e)?.stale,
        });
    }
  }, [read, asked]);
  useEffect(() => {
    if (!waiting && factors.length) void load();
    // `asked` holds the factors.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, waiting]);

  return {
    /** What was worked out last. While another unit is on its way it stays. */
    answer: answer?.of === base ? answer : null,
    problem: problem?.of === asked ? problem : null,
    units,
    /** Shows one food in another unit. Nothing is saved. */
    pick: (id: string, unit: string) =>
      setUnits(({ [id]: _, ...others }) =>
        unit ? { ...others, [id]: unit } : others,
      ),
    again: load,
  };
}
export type LineAmounts = ReturnType<typeof useLineAmounts>;
