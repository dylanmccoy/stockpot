import { useEffect, useId, useRef, useState } from "react";
import type { Recipe } from "../api";
import { Button } from "../parts/Button";
import { Chip, Chips } from "../parts/Chip";
import { Sheet } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Failed } from "../parts/States";
import { Tag as Label } from "../parts/Tag";
import { KeepsFocus } from "../recipes/PickedFoods";
import { plainLetters } from "../recipes/words";
import { sameName, useHouseholdTags, type RecipeTag } from "./tags";
import { useTagsOfRecipe } from "./useTagsOfRecipe";

/** As many as the server takes. */
const MOST_TAGS = 20;

/** The tags of a recipe, and the sheet that changes them. */
export function TagsOfRecipe({
  recipe,
  hidden,
  onTags,
  onReload,
}: {
  recipe: Recipe;
  hidden: boolean;
  onTags: (tags: RecipeTag[]) => void;
  onReload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const change = useTagsOfRecipe(recipe, onTags, onReload);
  const button = useRef<HTMLButtonElement>(null);
  const tags = recipe.tags ?? [];
  const typed = change.typed.trim();
  const has = tags.some(({ name }) => sameName(name, typed));
  const { setTyped } = change;
  useEffect(() => {
    // It may be there since, after a lost answer or from someone else.
    if (!open && typed && has) setTyped("");
  });
  const shown = !hidden && (!!tags.length || !recipe.archived);
  return (
    <>
      {shown && (
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {!!tags.length && (
            <ul aria-label="Tags" className="contents">
              {tags.map(({ id, name }) => (
                <li key={id} className="grid max-w-full">
                  <Label>{name}</Label>
                </li>
              ))}
            </ul>
          )}
          {!recipe.archived && (
            <Button ref={button} look="link" onClick={() => setOpen(true)}>
              {tags.length ? "Change tags" : "Add tags"}
            </Button>
          )}
          {!recipe.archived && !open && typed && !has && (
            <p className="basis-full wrap-anywhere">
              “{typed}” {change.unsure ? "may not be" : "is not"} added yet.
            </p>
          )}
        </div>
      )}
      <Sheet
        title="Tags"
        description="Words of your own to find this recipe by, for everyone in your household."
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) change.quiet();
        }}
        returnTo={() => button.current}
      >
        <Change tags={tags} change={change} open={open} />
      </Sheet>
    </>
  );
}

function Change({
  tags,
  change,
  open,
}: {
  tags: RecipeTag[];
  change: ReturnType<typeof useTagsOfRecipe>;
  open: boolean;
}) {
  const { typed, said, saving } = change;
  const { tags: all, problem, look } = useHouseholdTags(open);
  const add = useRef<HTMLButtonElement>(null);
  const was = useRef(saving);
  useEffect(() => {
    // A tag that was taken off can be offered again, unless no recipe has it.
    if (was.current && !saving) void look();
    was.current = saving;
  }, [saving, look]);
  const letters = plainLetters(typed).trim();
  const offered = all?.filter(
    ({ id, name }) =>
      !tags.some((tag) => tag.id === id) &&
      plainLetters(name).includes(letters),
  );
  const full = tags.length >= MOST_TAGS;
  const words = saving ? "Saving…" : said.words;
  const wrong = !saving && said.failed;
  const about = useId();
  return (
    <>
      {!!tags.length && (
        <Chips label="Tags of this recipe" wrap>
          {tags.map((tag) => (
            <KeepsFocus key={tag.id} to={add}>
              <Chip
                aria-label={"Take off " + tag.name}
                onClick={() => change.takeOff(tag)}
              >
                <span className="wrap-anywhere">{tag.name}</span>
                <span aria-hidden>×</span>
              </Chip>
            </KeepsFocus>
          ))}
        </Chips>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          change.addTyped();
        }}
      >
        <Input
          label="New tag"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="Such as Weeknight"
          className="grow basis-40"
          value={typed}
          aria-invalid={wrong === "typed" || undefined}
          aria-describedby={wrong === "typed" ? about : undefined}
          onChange={(e) => change.setTyped(e.target.value)}
        />
        <Button ref={add} type="submit" look="main" size="field">
          Add
        </Button>
      </form>
      <p
        id={about}
        role="status"
        className={"empty:hidden " + (wrong ? "font-semibold text-bad" : "")}
      >
        {words}
      </p>
      {full && (
        <p>That is {MOST_TAGS} tags. Take one off before you add another.</p>
      )}
      {!full && !!offered?.length && (
        <Chips label="Tags to add" wrap>
          {offered.map((tag) => (
            <KeepsFocus key={tag.id} to={add}>
              <Chip
                aria-label={"Add " + tag.name}
                onClick={() => change.add(tag)}
              >
                <span aria-hidden>+</span>
                <span className="wrap-anywhere">{tag.name}</span>
              </Chip>
            </KeepsFocus>
          ))}
        </Chips>
      )}
      {!full && !all && !problem && (
        <p role="status" className="text-quiet">
          Loading your other tags…
        </p>
      )}
      {!full && problem && (
        <Failed
          title="Your other tags could not load."
          onRetry={() => void look()}
        >
          <p>{problem} You can still type a tag and add it.</p>
        </Failed>
      )}
    </>
  );
}
