import { useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Card, CardButton } from "../parts/Card";
import { Sheet } from "../parts/Dialog";
import { Select } from "../parts/Field";
import { Failed, Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { LineChoice } from "./LineChoice";
import { openWords, type OpenRecipe, type OpenWord } from "./openLines";
import { RowLink } from "./RowLink";

/** More than these wait behind a button. */
const FIRST = 12;

/** The ingredients that name no food yet, most used first, with the choice for each one press away. */
export function NeedsAttention() {
  const { key } = useLocation();
  const { state, data, error, again } = useLoad(
    async (read) => {
      const found = await read<{ recipes: OpenRecipe[] }>("/catalog/attention");
      return found && openWords(found.recipes);
    },
    { key },
  );
  const [all, setAll] = useState(false);
  /** The word being chosen for, as it was when it was pressed. */
  const [chosen, setChosen] = useState<OpenWord | null>(null);
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const saved = useRef(false);
  const words = data?.words ?? [];
  const shown = all ? words : words.slice(0, FIRST);
  return (
    <section aria-labelledby="attention" className="grid gap-3">
      <h2
        id="attention"
        ref={heading}
        tabIndex={-1}
        className="text-xl font-bold"
      >
        Needs attention
      </h2>
      {state === "loading" && <Loading words="Loading ingredients…" />}
      {error && (
        <Failed
          title="The ingredients without a food could not load."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      {data && !words.length && !data.unread.length && (
        <p>No ingredient is waiting for a food.</p>
      )}
      {!!words.length && (
        <>
          <p>
            Your recipes use these words, and no food is chosen for them yet.
            Until then, their stock is not checked and cooking takes nothing
            from it.
          </p>
          <ul aria-label="Words without a food" className="grid gap-2">
            {shown.map((word) => (
              <li key={word.word}>
                <Card
                  opens
                  className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 px-4 py-2"
                >
                  <CardButton
                    aria-haspopup="dialog"
                    onClick={() => {
                      saved.current = false;
                      setChosen(word);
                      setOpen(true);
                    }}
                  >
                    {word.word}
                  </CardButton>
                  <span className="text-sm text-quiet">
                    {word.recipes === 1
                      ? "1 recipe"
                      : word.recipes + " recipes"}
                  </span>
                </Card>
              </li>
            ))}
          </ul>
          {shown.length < words.length && (
            <Button className="justify-self-start" onClick={() => setAll(true)}>
              Show all {words.length}
            </Button>
          )}
        </>
      )}
      {!!data?.unread.length && (
        <section aria-labelledby="unread" className="grid gap-3 pt-2">
          <h3 id="unread" className="text-lg font-bold">
            To check in the recipe
          </h3>
          <p>These lines were not understood in full.</p>
          <ul className="grid gap-2">
            {data.unread.map((recipe) => (
              <li key={recipe.id}>
                <RowLink
                  to={"/recipes/" + encodeURIComponent(recipe.id)}
                  name={recipe.title}
                >
                  <ul>
                    {recipe.lines.map((line) => (
                      <li key={line.id}>{line.text}</li>
                    ))}
                  </ul>
                </RowLink>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Sheet
        title={"Choose a food for “" + (chosen?.word ?? "") + "”"}
        open={open}
        onOpenChange={setOpen}
        // Its row can be gone with the last ingredient that was open.
        returnTo={() => (saved.current ? heading.current : null)}
      >
        {chosen && (
          <WordChoice
            word={chosen}
            onChanged={() => void again()}
            onSaved={(message) => {
              saved.current = true;
              setOpen(false);
              say(message);
            }}
          />
        )}
      </Sheet>
    </section>
  );
}

/** One line of the word at a time. The first is by recipe and by its place there. */
function WordChoice({
  word: { places },
  onChanged,
  onSaved,
}: {
  word: OpenWord;
  onChanged: () => void;
  onSaved: (message: string) => void;
}) {
  const [at, setAt] = useState(0);
  const place = places[at];
  return (
    <div className="grid gap-4">
      {places.length > 1 && (
        <Select
          label={`Which of the ${places.length} lines`}
          value={at}
          onChange={(e) => setAt(Number(e.target.value))}
        >
          {places.map(({ recipe, line }, n) => (
            <option key={n} value={n}>
              {recipe.title} · {line.text}
            </option>
          ))}
        </Select>
      )}
      <LineChoice
        key={at}
        place={place}
        onChanged={onChanged}
        onSaved={(food) =>
          onSaved(
            `${food} is now the food for “${place.line.text}” in ${place.recipe.title}.`,
          )
        }
      />
    </div>
  );
}
