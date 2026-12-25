import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { LEVELS } from "../stockLevels";
import { exactWords } from "./ExactChange";
import type { Corrections, Entry } from "./useCorrections";
import { unitName } from "./units";

/** What a row says beside its stock while this tab keeps something of the food. */
export const entryNote = ({ change }: Entry, sending: boolean) =>
  change ? (sending ? "Saving…" : "Not certain") : "Not saved";

function keptWords({ change, level, typed, exact }: Entry) {
  if (change) return "sent, but no answer came";
  const chosen = [
    level && LEVELS[level.value],
    ...Object.values(typed ?? {}).map(({ value, unit }) =>
      [value, unit && unitName(unit)].filter(Boolean).join(" "),
    ),
    exact && exactWords(exact.fields),
  ].filter(Boolean);
  return chosen.length
    ? `${chosen.join(", ")}, not saved`
    : "a change that is not saved";
}

/** What this tab still keeps of the foods that are closed, apart from what the server has. */
export function Unsaved({
  corrections: { entries, sending },
  open,
  onOpen,
}: {
  corrections: Corrections;
  open: string | null;
  onOpen: (id: string) => void;
}) {
  const waiting = Object.entries(entries).filter(
    ([id]) => id !== open && !sending.has(id),
  );
  if (!waiting.length) return null;
  return (
    <Card
      tone="notice"
      role="region"
      aria-label="Not saved yet"
      className="grid gap-2 p-4"
    >
      <h2 className="font-bold">Not saved yet</h2>
      <ul className="grid gap-2">
        {waiting.map(([id, entry]) => (
          <li
            key={id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              {entry.name}: {keptWords(entry)}
            </span>
            <Button onClick={() => onOpen(id)}>
              Look<span className="sr-only"> at {entry.name}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
