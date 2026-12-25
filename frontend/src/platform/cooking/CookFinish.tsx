import type { Part, StoredCookSession } from "../cookSessionApi";
import { MealCompletion } from "../MealCompletion";
import { MealRecord } from "../MealRecord";
import type { useCookSession } from "../useCookSession";

type Cook = ReturnType<typeof useCookSession>;
const namesOf = (parts: Part[]) =>
  Object.fromEntries(parts.map(({ scope, name }) => [scope.scope_id, name]));

/** What was recorded of a cook so far. */
export function CookRecords({
  cook,
  session: { cook_records: records },
  parts,
}: {
  cook: Cook;
  session: StoredCookSession;
  parts: Part[];
}) {
  return records.map(({ id }, index) => (
    <MealRecord
      key={id}
      id={id}
      saved={cook.records[id]}
      names={namesOf(parts)}
      title={
        records.length > 1
          ? `Cook record ${index + 1} of ${records.length}`
          : undefined
      }
    />
  ));
}

/** The form that records a cook, on the cook's own page. “Finish” anywhere else opens it. */
export function CookFinish({
  cook,
  parts,
  blocked,
  onRecorded,
}: {
  cook: Cook;
  parts: Part[];
  /** Why nothing can be recorded yet, or "". */
  blocked: string;
  onRecorded: () => void;
}) {
  return (
    <MealCompletion
      cook={cook}
      names={namesOf(parts)}
      blocked={blocked}
      onRecorded={onRecorded}
    />
  );
}
