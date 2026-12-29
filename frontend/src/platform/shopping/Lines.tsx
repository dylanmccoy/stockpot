import { useId, type RefObject } from "react";
import { Button } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { useFocusLost } from "../useFocusLost";
import {
  headingOf,
  isPartly,
  isTicked,
  openText,
  titleOf,
  type Aisle as OneAisle,
  type Line as OneLine,
} from "./lines";
import { reasonsOf } from "./recipeWords";
import { useShoppingList } from "./ShoppingList";
import { focusInView } from "../steadyPage";

const headingId = (aisle: string) => "aisle-" + aisle;

/** The things of one kind, under its name. */
export function Aisle({
  aisle: { id, name, lines },
  me,
  edited,
  title,
  onOpen,
}: {
  aisle: OneAisle;
  /** Who looks at it. */
  me: string;
  /** The items with changes that were not saved. */
  edited: Set<string>;
  /** Takes the focus once the whole section is gone. */
  title: RefObject<HTMLElement | null>;
  onOpen: (line: OneLine) => void;
}) {
  const box = useFocusLost<HTMLElement>(() => focusInView(title.current));
  return (
    <section ref={box} aria-labelledby={headingId(id)}>
      <h2
        id={headingId(id)}
        tabIndex={-1}
        className="text-xl leading-snug font-bold"
      >
        {name}
      </h2>
      <ul>
        {lines.map((line) => (
          <Line
            key={line.id}
            line={line}
            me={me}
            edited={line.items.some((item) => edited.has(item.id))}
            aisle={id}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </section>
  );
}

function Line({
  line,
  me,
  edited,
  aisle,
  onOpen,
}: {
  line: OneLine;
  me: string;
  edited: boolean;
  aisle: string;
  onOpen: (line: OneLine) => void;
}) {
  const { tick, waiting } = useShoppingList();
  const box = useFocusLost<HTMLLIElement>(() =>
    document.getElementById(headingId(aisle))?.focus(),
  );
  const about = useId();
  const { items } = line;
  const title = headingOf(items);
  const ticked = isTicked(line);
  const ids = new Set(items.map(({ id }) => id));
  const buying = waiting.some(
    (each) =>
      each.kind === "receive" && each.items.some(({ id }) => ids.has(id)),
  );
  const notes = [
    isPartly(line) && openText(line),
    items.some(({ unsaved }) => unsaved) && "Not saved yet",
    edited && "You changed something and did not save it",
  ].filter(Boolean);
  return (
    <li ref={box} className="flex items-center border-b border-line">
      <Checkbox
        row
        className="grow"
        aria-label={"Tick " + titleOf(items)}
        aria-describedby={about}
        checked={ticked}
        disabled={buying}
        onChange={() =>
          tick(
            items.filter((item) => item.ticked === ticked),
            !ticked,
          )
        }
      >
        <span
          className={
            "block text-lg leading-snug font-bold wrap-anywhere " +
            (ticked ? "text-quiet" : "")
          }
        >
          {title}
        </span>
        <span id={about} className="block text-sm wrap-anywhere text-quiet">
          {reasonsOf(items, me).join(" · ")}
          {notes.map((note) => (
            <strong key={String(note)} className="block text-ink">
              {note}
            </strong>
          ))}
        </span>
      </Checkbox>
      <Button
        look="bare"
        icon
        aria-label={"Details of " + titleOf(items)}
        onClick={() => onOpen(line)}
      >
        ⋯
      </Button>
    </li>
  );
}
