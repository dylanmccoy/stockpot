import { useState } from "react";
import type { Reply } from "../api";
import { failedWords } from "../finish/words";
import { Button } from "../parts/Button";
import { Select } from "../parts/Field";
import { Problem, Section } from "../parts/Section";
import { usePanelRequest } from "../usePanelRequest";
import { ChangeList } from "./ChangeList";
import { changesInWords } from "./changeWords";
import type { Version } from "./Lifecycle";
import { savedOn } from "./savedOn";

/** What an answer is about. Another pair takes it away, also one that is still on its way. */
type Answer = { of: string; changes?: string[]; failed?: string };

/** What changed between any two versions. It starts with the two newest, given newest first. */
export function CompareVersions({
  recipeId,
  versions,
}: {
  recipeId: string;
  versions: Version[];
}) {
  const { read } = usePanelRequest();
  const [chosen, setChosen] = useState({ from: "", to: "" });
  const [answer, setAnswer] = useState<Answer | null>(null);
  if (versions.length < 2)
    return (
      <Section title="Compare two versions">
        <p>There is only one version, so there is nothing to compare.</p>
      </Section>
    );
  const find = (id: string) => versions.find((each) => each.id === id);
  const from = find(chosen.from) ?? versions[1];
  const to = find(chosen.to) ?? versions[0];
  const pair = from.id + " " + to.id;
  const same = from === to;
  const shown = answer?.of === pair ? answer : null;

  async function compare() {
    const settle = (found: Omit<Answer, "of">) =>
      setAnswer((now) => (now?.of === pair ? { of: pair, ...found } : now));
    setAnswer({ of: pair });
    try {
      const found = await read<Reply<"RecipeChanges">>(
        `/recipes/${encodeURIComponent(recipeId)}/compare?before=${encodeURIComponent(from.id)}&after=${encodeURIComponent(to.id)}`,
      );
      if (found)
        settle({
          changes: changesInWords(found.changes, from.document, to.document),
        });
    } catch (e) {
      settle({ failed: failedWords(e) });
    }
  }

  const choice = (side: "from" | "to", label: string, value: Version) => (
    <Select
      label={label}
      className="grow basis-60"
      value={value.id}
      onChange={(event) => {
        setAnswer(null);
        setChosen({ from: from.id, to: to.id, [side]: event.target.value });
      }}
    >
      {versions.map((each) => (
        <option key={each.id} value={each.id}>
          Version {each.number} · {savedOn(each.created_at)}
        </option>
      ))}
    </Select>
  );
  return (
    <Section title="Compare two versions">
      <div className="flex w-full flex-wrap gap-3">
        {choice("from", "From", from)}
        {choice("to", "To", to)}
      </div>
      <Button
        disabled={same}
        focusableWhenDisabled
        aria-describedby={same ? "compare-same" : undefined}
        busy={!!shown && !shown.changes && !shown.failed && "Comparing…"}
        onClick={() => void compare()}
      >
        Compare
      </Button>
      {same && (
        <p id="compare-same" className="text-sm text-quiet">
          Choose two different versions.
        </p>
      )}
      {shown?.failed && <Problem>{shown.failed}</Problem>}
      <div role="status" className="w-full empty:hidden">
        {shown?.changes && (
          <section aria-label="What changed" className="grid gap-2">
            <h3 className="font-bold">
              From version {from.number} to version {to.number}
            </h3>
            {shown.changes.length ? (
              <ChangeList changes={shown.changes} />
            ) : (
              <p>Both are the same.</p>
            )}
          </section>
        )}
      </div>
    </Section>
  );
}
