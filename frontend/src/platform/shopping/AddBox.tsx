import { useEffect, useRef, useState } from "react";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { useKept } from "../recipes/useKept";
import { useShoppingList } from "./ShoppingList";
import { addedNames } from "./waiting";

/** Types a thing onto the list. What the server refuses comes back into the box. */
export function AddBox() {
  const { add } = useShoppingList();
  const box = useRef<HTMLInputElement>(null);
  const { shown: words, latest, change } = useKept("shopping-box", "");
  const [error, setError] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  function submit() {
    const name = latest().trim();
    box.current?.focus();
    if (!name) return;
    setError("");
    change(() => "");
    add([{ name }], (why) => {
      if (!here.current) return false;
      // What was typed since stays, and the message says both.
      if (latest().trim()) {
        setError(`“${name}” was not added. ${why}`);
        return;
      }
      change(() => name);
      setError(why);
    });
  }
  return (
    <form
      className="flex w-full flex-wrap items-start gap-2 md:max-w-dialog md:justify-self-end"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Input
        ref={box}
        label="Add something"
        hideLabel
        placeholder="Add something"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={300}
        className="grow basis-40"
        error={error}
        value={words}
        onChange={(e) => {
          change(() => e.target.value);
          setError("");
        }}
      />
      <Button look="main" type="submit" className="min-h-12">
        Add
      </Button>
    </form>
  );
}

/** The things that were sent and have no answer yet. */
export function OnTheirWay() {
  const { waiting } = useShoppingList();
  const adds = waiting.flatMap((each) =>
    addedNames(each).map((name, i) => ({
      key: each.id + i,
      name,
      unsaved: each.state === "unanswered",
    })),
  );
  const others = waiting.filter(
    ({ kind, state }) =>
      state === "unanswered" && !["add", "tick", "receive"].includes(kind),
  );
  return (
    <>
      {adds.length > 0 && (
        <ul aria-label="Being added" className="grid">
          {adds.map(({ key, name, unsaved }) => (
            <li key={key} className="border-b border-line py-3">
              <p className="text-lg font-bold wrap-anywhere">{name}</p>
              <p className="text-sm text-quiet">
                {unsaved
                  ? "Not saved yet. It is sent again by itself."
                  : "Adding…"}
              </p>
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <p className="text-sm text-quiet">
          Your last change of the list is not saved yet. It is sent again by
          itself.
        </p>
      )}
    </>
  );
}
