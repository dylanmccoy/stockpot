import { useState, type RefObject } from "react";
import { Button } from "../parts/Button";
import { Chip, Chips } from "../parts/Chip";
import { Sheet } from "../parts/Dialog";
import { Failed, Loading } from "../parts/States";
import { KeepsFocus } from "../recipes/PickedFoods";
import { EditTags } from "./EditTags";
import { useHouseholdTags } from "./tags";
import type { PickedTags as Picked, TagChange } from "./usePickedTags";

/** Picks one more tag that the listed recipes have to have, and changes a tag on every recipe. */
export function PickTag({
  tags,
  button,
  onChanged,
}: {
  tags: Picked;
  button: RefObject<HTMLButtonElement | null>;
  onChanged: (change: TagChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const all = useHouseholdTags(open);
  const left = all.tags?.filter(
    ({ id }) => !tags.picked.some((tag) => tag.id === id),
  );
  return (
    <Sheet
      title={editing ? "Rename or delete tags" : "Recipes with the tag…"}
      description={
        editing
          ? "This changes a tag on every recipe that has it. The recipes stay."
          : "Pick a tag. Only recipes that have every picked tag then show."
      }
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setEditing(false);
      }}
      returnTo={() => button.current}
      trigger={<Button ref={button}>Tags…</Button>}
    >
      {!all.tags && !all.problem && <Loading words="Loading your tags…" />}
      {all.problem && (
        <Failed
          title="Your tags could not load."
          onRetry={() => void all.look()}
        >
          <p>{all.problem}</p>
        </Failed>
      )}
      {all.tags?.length === 0 && (
        <p>
          No recipe has a tag. Open a recipe and press “Add tags” to give it
          one.
        </p>
      )}
      {editing && all.tags ? (
        <EditTags all={{ ...all, tags: all.tags }} onChanged={onChanged} />
      ) : (
        !!all.tags?.length && (
          <>
            {left?.length ? (
              <Chips label="Your tags" wrap>
                {left.map((tag) => (
                  <Chip
                    key={tag.id}
                    onClick={() => {
                      setOpen(false);
                      tags.pick(tag);
                    }}
                  >
                    <span className="wrap-anywhere">{tag.name}</span>
                  </Chip>
                ))}
              </Chips>
            ) : (
              <p>Every tag is picked already.</p>
            )}
            <Button
              className="justify-self-start"
              onClick={() => setEditing(true)}
            >
              Rename or delete tags
            </Button>
          </>
        )
      )}
    </Sheet>
  );
}

/** Each tag goes with one press. */
export function PickedTags({
  tags,
  button,
}: {
  tags: Picked;
  button: RefObject<HTMLButtonElement | null>;
}) {
  if (!tags.picked.length) return null;
  return (
    <Chips label="Picked tags" wrap className="mt-3">
      {tags.picked.map(({ id, name }) => (
        <KeepsFocus key={id} to={button}>
          <Chip aria-label={"Take away " + name} onClick={() => tags.drop(id)}>
            <span className="wrap-anywhere">{name}</span>
            <span aria-hidden>×</span>
          </Chip>
        </KeepsFocus>
      ))}
    </Chips>
  );
}
