import type { Line } from "../../api";
import { Button } from "../../parts/Button";
import { Select } from "../../parts/Field";
import { Failed, Loading } from "../../parts/States";
import { wellRead } from "../readLine";
import { Part } from "./Part";
import type { LineAmounts as State } from "./useLineAmounts";

/** Such as “US cup” for “us cup”. */
const unitName = (unit: string) =>
  unit.replace(/^(us|uk) /, (country) => country.toUpperCase());

/** How much of each food the line takes, in metric and US units, for the servings on the page. */
export function LineAmounts({
  line,
  amounts,
  servings,
  onRefresh,
}: {
  line: Line;
  amounts: State;
  /** Such as “8 servings”. */
  servings: string;
  /** Reads the recipe again, because someone changed it. */
  onRefresh: () => void;
}) {
  const { answer, problem, units, pick, again } = amounts;
  const list = answer?.amounts ?? [];
  return (
    <Part title={"How much for " + servings}>
      {!wellRead(line) ? (
        <p className="text-quiet">
          Other units come with its food, once the line is sure.
        </p>
      ) : (
        <>
          {problem && (
            <Failed
              title="The amounts could not be worked out."
              onRetry={problem.stale ? undefined : () => void again()}
            >
              <p>{problem.message}</p>
              {problem.stale && (
                <Button onClick={onRefresh}>Refresh recipe</Button>
              )}
            </Failed>
          )}
          {!answer && !problem && (
            <Loading words="Working out the other units…" />
          )}
          <ul className="grid gap-4">
            {list.map((each) => (
              <li key={each.id} className="grid gap-2">
                {list.length > 1 && (
                  <p className="text-quiet">
                    {each.or && "Or "}
                    {each.food}
                    {each.optional && ", optional"}
                  </p>
                )}
                <p className="text-xl font-bold">{each.texts.join(" · ")}</p>
                {each.additional.map((more) => (
                  <p key={more}>{more}</p>
                ))}
                {each.units.length > 0 && (
                  <Select
                    label={"Unit for " + each.food}
                    value={units[each.id] ?? ""}
                    onChange={(e) => pick(each.id, e.target.value)}
                  >
                    <option value="">Metric and US</option>
                    {each.units.map((unit) => (
                      <option key={unit} value={unit}>
                        {unitName(unit)}
                      </option>
                    ))}
                  </Select>
                )}
                {units[each.id] &&
                  each.ways.some(
                    ({ resolution: how }) =>
                      how && !["exact", "estimated"].includes(how.status),
                  ) && (
                    <p role="status">
                      This cannot be shown in {unitName(units[each.id])}, so the
                      recipe&apos;s own amount stays.
                    </p>
                  )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Part>
  );
}
