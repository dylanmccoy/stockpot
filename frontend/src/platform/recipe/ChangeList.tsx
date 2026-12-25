import { More } from "../parts/More";

/** How many show before someone asks for the others. */
const FIRST = 6;

/** Changes in words. A long list shows its start. */
export function ChangeList({ changes }: { changes: string[] }) {
  const list = (some: string[]) => (
    <ul className="grid list-disc gap-1 pl-5 wrap-anywhere">
      {some.map((each, i) => (
        <li key={i}>{each}</li>
      ))}
    </ul>
  );
  // One more is no longer than the words that would hide it.
  if (changes.length <= FIRST + 1) return list(changes);
  return (
    <div className="grid gap-1">
      {list(changes.slice(0, FIRST))}
      <More title={`${changes.length - FIRST} more changes`}>
        {list(changes.slice(FIRST))}
      </More>
    </div>
  );
}
