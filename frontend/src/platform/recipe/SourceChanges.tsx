import type { ReactNode } from "react";
import type { Reply } from "../api";
import { Button } from "../parts/Button";
import { Radio } from "../parts/Radio";
import { listed } from "./shoppingWords";

export type Compared = Reply<"ComparedField">;
export type Side = "incoming" | "household";
/** What the cook chose. A field that they did not touch is not in it. */
export type Choices = Partial<Record<Compared["field"], Side>>;

const LABELS: Record<Compared["field"], string> = {
  title: "Title",
  servings: "Servings",
  total_minutes: "Total time",
  convention: "Measurements",
  ingredients: "Ingredients",
  steps: "Steps",
  engineering: "Diagram",
};
const NOTES: Record<Compared["status"], string> = {
  unchanged: "No change",
  household: "Only your household changed this, so it stays.",
  same: "The web page and your recipe say the same now.",
  incoming: "The web page changed this.",
  conflict: "The web page and your household both changed this. Choose one.",
};

/** What holds for a field: the cook's own choice, or the default. */
export const chosen = (field: Compared, choices: Choices): Side | null => {
  const own = choices[field.field];
  return own && field.choices.includes(own) ? own : field.default;
};
const open = (fields: Compared[], choices: Choices) =>
  fields.filter((each) => !chosen(each, choices));

type Props = {
  fields: Compared[];
  choices: Choices;
  onChoose: (choices: Choices) => void;
  /** What this form does now, such as “Applying…”. */
  busy: string | false;
  /** Something else on the page works, so nothing here can start. */
  waits: boolean;
  onApply: () => void;
  onCancel: () => void;
};

/** What the web page changed, beside what the household has. Each field takes one side. */
export function SourceChanges({
  fields,
  choices,
  onChoose,
  busy,
  waits,
  onApply,
  onCancel,
}: Props) {
  const missing = open(fields, choices);
  return (
    <form
      aria-label="Changes from the web page"
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onApply();
      }}
    >
      {fields
        .filter((each) => each.status !== "unchanged")
        .map((each) => (
          <FieldChoice
            key={each.field}
            field={each}
            value={chosen(each, choices)}
            onChoose={(side) => onChoose({ ...choices, [each.field]: side })}
          />
        ))}
      <Missing id="refresh-missing" fields={missing} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          look="main"
          disabled={missing.length > 0 || waits}
          focusableWhenDisabled
          aria-describedby={missing.length ? "refresh-missing" : undefined}
          busy={busy}
        >
          Apply the changes
        </Button>
        <Button disabled={!!busy || waits} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const Missing = ({ id, fields }: { id: string; fields: Compared[] }) => (
  <p id={id} role="status" className="font-semibold empty:hidden">
    {fields.length > 0 &&
      `Choose for: ${listed(fields.map((each) => LABELS[each.field]))}`}
  </p>
);

function FieldChoice({
  field,
  value,
  onChoose,
}: {
  field: Compared;
  value: Side | null;
  onChoose: (side: Side) => void;
}) {
  const { status, incoming, household } = field;
  const [page, shared] = split(incoming, household);
  const [own, alsoShared] = split(household, incoming);
  // Without a line of its own on either side, only the order or the details differ.
  const alike = page.length === 0 && own.length === 0;
  const both = alike ? 0 : shared.length;
  const moved = shared.some((line, i) => line !== alsoShared[i]);
  const side = (which: Side, all: string[], lines: string[], label: string) => (
    <div className="grid content-start gap-1">
      {field.choices.includes("incoming") ? (
        <Radio
          name={"use-" + field.field}
          checked={value === which}
          onChange={() => onChoose(which)}
        >
          {which === "incoming" ? "Take the web page" : "Keep yours"}
        </Radio>
      ) : (
        <p className="font-semibold">{label}</p>
      )}
      <Lines>
        {alike || !both ? all : lines}
        {all.length > 0 && !lines.length && !alike ? "Leaves this out" : null}
        {!all.length ? "Not given" : null}
      </Lines>
    </div>
  );
  return (
    <fieldset className="min-w-0 rounded-xl border border-line p-4">
      <legend className="px-1 text-lg font-bold">{LABELS[field.field]}</legend>
      <p className="text-sm text-quiet">{NOTES[status]}</p>
      {status === "same" ? (
        <Lines>{household}</Lines>
      ) : (
        <div className="mt-2 grid gap-4 md:grid-cols-2">
          {side("incoming", incoming, page, "The web page")}
          {side("household", household, own, "Your recipe")}
        </div>
      )}
      {status !== "same" && alike && (
        <p className="mt-2 text-sm text-quiet">
          The words are the same. Their order or details differ.
        </p>
      )}
      {both > 0 && (
        <p className="mt-2 text-sm text-quiet">
          {both === 1
            ? "1 other line has the same words."
            : `${both} other lines have the same words${moved ? ", in another order" : ""}.`}
        </p>
      )}
    </fieldset>
  );
}

/** The lines that the other side does not have, and those it has. A line that stands twice needs two there. */
function split(lines: string[], other: string[]) {
  const left = [...other];
  const [own, shared]: [string[], string[]] = [[], []];
  for (const line of lines) {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    (at < 0 ? own : shared).push(line);
  }
  return [own, shared];
}

const Lines = ({ children }: { children: ReactNode }) => (
  <ul className="grid gap-1 wrap-anywhere">
    {[children].flat(2).map((line, i) => line && <li key={i}>{line}</li>)}
  </ul>
);

/** The same for the saved copy that was read again, with what the app read in it before. Dev mode. */
export function RegeneratedChanges({
  fields,
  choices,
  onChoose,
  busy,
  waits,
  onApply,
  onCancel,
  blocked,
}: Props & { blocked: string | null }) {
  const missing = open(fields, choices);
  const cell = (label: string, lines: string[]) => (
    <td
      data-label={label}
      className="p-1 align-top max-md:block max-md:before:font-semibold max-md:before:content-[attr(data-label)_':_']"
    >
      {lines.join(" · ") || "—"}
    </td>
  );
  const radio = (field: Compared, side: Side, words: string) => (
    <Radio
      name={"regenerated-" + field.field}
      aria-label={`${words} ${LABELS[field.field]}`}
      checked={chosen(field, choices) === side}
      onChange={() => onChoose({ ...choices, [field.field]: side })}
    >
      {words}
    </Radio>
  );
  return (
    <form
      aria-label="Regenerated extraction"
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply();
      }}
    >
      <p>Extracted again from the saved source. Nothing was fetched.</p>
      <table className="w-full text-left wrap-anywhere">
        <thead className="max-md:hidden">
          <tr>
            {[
              "Field",
              "Status",
              "Previous",
              "Proposed",
              "Household",
              "Use",
            ].map((name) => (
              <th key={name} scope="col" className="p-1">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields
            .filter((each) => each.status !== "unchanged")
            .map((each) => (
              <tr
                key={each.field}
                className="border-t border-line max-md:block max-md:py-2"
              >
                <th scope="row" className="p-1 align-top max-md:block">
                  {LABELS[each.field]}
                </th>
                <td className="p-1 align-top max-md:block">
                  {REGENERATED[each.status]}
                </td>
                {cell("Previous", each.previous)}
                {cell("Proposed", each.incoming)}
                {cell("Household", each.household)}
                <td className="p-1 align-top max-md:block">
                  <fieldset>
                    <legend className="sr-only">
                      What to use for {LABELS[each.field]}
                    </legend>
                    {each.choices.includes("incoming") &&
                      radio(each, "incoming", "Use regenerated")}
                    {radio(each, "household", "Keep household")}
                  </fieldset>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      <Missing id="regenerated-missing" fields={missing} />
      {blocked && <p id="regenerated-blocked">{blocked}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          look="main"
          disabled={missing.length > 0 || !!blocked || waits}
          focusableWhenDisabled
          aria-describedby={
            blocked
              ? "regenerated-blocked"
              : missing.length
                ? "regenerated-missing"
                : undefined
          }
          busy={busy}
        >
          Apply regenerated fields
        </Button>
        <Button disabled={!!busy || waits} onClick={onCancel}>
          Cancel regeneration proposal
        </Button>
      </div>
    </form>
  );
}
const REGENERATED: Record<Compared["status"], string> = {
  unchanged: "No change from source",
  household: "Kept household edit",
  same: "Already matches source",
  incoming: "Source changed",
  conflict: "Source and household both changed. Choose one.",
};
