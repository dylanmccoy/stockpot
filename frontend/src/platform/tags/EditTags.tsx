import { useEffect, useRef, useState } from "react";
import type { Body, Reply } from "../api";
import { Button } from "../parts/Button";
import { Close, Dialog } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { useKept } from "../recipes/useKept";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import {
  type useHouseholdTags,
  type HouseholdTag,
  type RecipeTag,
} from "./tags";
import type { TagChange } from "./usePickedTags";

type All = ReturnType<typeof useHouseholdTags> & { tags: HouseholdTag[] };
/** A new name that is not saved, also after a reload. */
type Draft = { id: string; version: number; name: string };
type Asked =
  | { kind: "join"; tag: HouseholdTag; into: Taken }
  | { kind: "delete"; tag: HouseholdTag };
type Taken = RecipeTag & { version: number };
type Sent<T> = Omit<T, "operation_id">;

const recipes = (count: number) =>
  count === 1 ? "1 recipe has" : `${count} recipes have`;

/** Renames, joins and deletes tags on every recipe at once. */
export function EditTags({
  all: { tags, look, show },
  onChanged,
}: {
  all: All;
  onChanged: (change: TagChange) => void;
}) {
  const { write, run, busy } = usePanelRequest();
  const { shown: draft, change: keep } = useKept<Draft | null>(
    "rename-tag",
    null,
  );
  const [asked, setAsked] = useState<Asked | null>(null);
  const [said, setSaid] = useState("");
  /** Why nothing was saved, for the new name or for the question that is open. */
  const [problem, setProblem] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const editing = draft && tags.find(({ id }) => id === draft.id);

  const send = <T extends object>(
    { id }: HouseholdTag,
    [method, path]: [string, string],
    body: Sent<T>,
    now: (tags: HouseholdTag[]) => RecipeTag | null,
  ) =>
    write<Reply<"HouseholdTags">>(
      `/tags/${encodeURIComponent(id)}${path}`,
      method,
      body,
      (reply) => onChanged({ id, now: now(reply.tags) }),
    );

  /**
   * A join or delete that got no answer, so the server may have done it. Sent again it is the same
   * request, and the server then says which.
   */
  const lost = useRef<Asked | null>(null);
  /** Says what became of a tag that is not there any more. */
  async function gone(tag: HouseholdTag) {
    const unsure = lost.current?.tag.id === tag.id ? lost.current : null;
    if (unsure) lost.current = null;
    setAsked(null);
    setProblem("");
    keep((draft) => (draft?.id === tag.id ? null : draft));
    if (unsure) return unsure.kind === "join" ? join(unsure) : remove(unsure);
    onChanged({ id: tag.id, now: null });
    setSaid(`“${tag.name}” is gone already, so nothing was changed.`);
  }
  /**
   * The tag as it is now, after a refusal, for one more press. Null after it said why there is
   * nothing to press for.
   */
  async function changedMeanwhile(tag: HouseholdTag, e: unknown) {
    const fresh = await look();
    const now = fresh?.find(({ id }) => id === tag.id);
    if (now) return now;
    if (fresh) await gone(tag);
    else
      setProblem(
        (whyRefused(e)?.code === "tag_gone"
          ? "The tag is gone, so nothing was saved."
          : "Someone changed this tag, so nothing was saved.") +
          " What is there now could not load.",
      );
    return null;
  }
  /** Clears what was unknown about a tag once the server answered for it. */
  const known = ({ id }: HouseholdTag) => {
    if (lost.current?.tag.id === id) lost.current = null;
  };
  const isOld = (e: unknown) =>
    ["tag_changed", "tag_gone"].includes(whyRefused(e)?.code ?? "");

  const act = (action: () => Promise<void>) =>
    void run(async () => {
      setSaid("");
      setProblem("");
      try {
        await action();
      } catch (e) {
        setProblem(errorText(e));
      }
    });

  const rename = (tag: HouseholdTag, { name, version }: Draft) =>
    act(async () => {
      try {
        const reply = await send<Body<"RenameTag">>(
          tag,
          ["PATCH", ""],
          { version, name },
          (tags) => tags.find(({ id }) => id === tag.id) ?? null,
        );
        if (!reply) return;
        const now = reply.tags.find(({ id }) => id === tag.id);
        known(tag);
        show(reply.tags);
        keep(() => null);
        setSaid(`“${tag.name}” is “${now?.name ?? name.trim()}” now.`);
      } catch (e) {
        const refusal = whyRefused(e);
        if (refusal?.code === "tag_name_taken" && refusal.other)
          return setAsked({ kind: "join", tag, into: refusal.other });
        if (!isOld(e)) throw e;
        const now = await changedMeanwhile(tag, e);
        if (!now) return;
        keep(() => ({ id: tag.id, version: now.version, name }));
        setProblem(
          `Someone changed this tag. It is “${now.name}” now. Press Save again to rename it.`,
        );
      }
    });

  async function join(asked: Asked & { kind: "join" }) {
    const { tag, into } = asked;
    try {
      const reply = await send<Body<"JoinTags">>(
        tag,
        ["POST", "/join"],
        { version: tag.version, into_id: into.id, into_version: into.version },
        (tags) => tags.find(({ id }) => id === into.id) ?? null,
      );
      if (!reply) return;
      known(tag);
      show(reply.tags);
      setAsked(null);
      keep((draft) => (draft?.id === tag.id ? null : draft));
      setSaid(
        reply.tags.some(({ id }) => id === into.id)
          ? `“${tag.name}” is part of “${into.name}” now.`
          : `“${tag.name}” became part of “${into.name}”, which is gone now too.`,
      );
    } catch (e) {
      if (!whyRefused(e)) lost.current = asked;
      if (!isOld(e)) throw e;
      // The same request again proves that it was not done. Another one before it may have been.
      if (lost.current === asked) lost.current = null;
      setAsked(null);
      const now = await changedMeanwhile(tag, e);
      if (!now) return;
      keep((draft) => draft && { ...draft, version: now.version });
      setProblem(
        `Someone changed one of the two tags. This one is “${now.name}” now. Press Save again to rename it.`,
      );
    }
  }

  async function remove(asked: Asked & { kind: "delete" }) {
    const { tag } = asked;
    try {
      const reply = await send<Body<"DeleteTag">>(
        tag,
        ["DELETE", ""],
        { version: tag.version, recipe_count: tag.recipe_count },
        () => null,
      );
      if (!reply) return;
      known(tag);
      show(reply.tags);
      setAsked(null);
      setSaid(`“${tag.name}” was deleted.`);
    } catch (e) {
      if (!whyRefused(e)) lost.current = asked;
      if (!isOld(e)) throw e;
      // The same request again proves that it was not done. Another one before it may have been.
      if (lost.current === asked) lost.current = null;
      const now = await changedMeanwhile(tag, e);
      if (!now) return;
      setAsked({ kind: "delete", tag: now });
      setProblem("Someone changed this tag meanwhile. This is how it is now.");
    }
  }

  const shut = () => {
    if (busy) return;
    const unsure = !!asked && lost.current?.tag.id === asked.tag.id;
    setAsked(null);
    setProblem("");
    if (unsure)
      act(async () => {
        if (!(await look()))
          setProblem(
            `The server gave no answer, so nobody knows what became of “${asked.tag.name}”.`,
          );
      });
  };
  // Whenever the tags come in without one that nobody was sure of, the server is asked about it once.
  const settled = useRef<HouseholdTag[] | null>(null);
  const settle = useRef(() => {});
  settle.current = () => {
    const tag = lost.current?.tag;
    if (!tag || asked || busy || settled.current === tags) return;
    if (tags.some(({ id }) => id === tag.id)) return;
    settled.current = tags;
    act(() => gone(tag));
  };
  useEffect(() => settle.current(), [tags, asked, busy]);
  // Its words stay while it fades.
  const last = useRef(asked);
  if (asked) last.current = asked;
  const question = last.current;
  return (
    <>
      <p role="status" className="empty:hidden">
        {said}
      </p>
      {problem && !asked && !editing && <Problem>{problem}</Problem>}
      <ul
        ref={list}
        tabIndex={-1}
        aria-label="Your tags"
        className="grid gap-3"
      >
        {tags.map((tag) => (
          <li
            key={tag.id}
            className="grid gap-2 border-b border-line pb-3 last:border-0"
          >
            {editing?.id === tag.id ? (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  rename(tag, draft!);
                }}
              >
                <Input
                  label={`New name for “${tag.name}”`}
                  autoFocus
                  autoComplete="off"
                  enterKeyHint="done"
                  value={draft!.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setProblem("");
                    keep((draft) => draft && { ...draft, name });
                  }}
                />
                {problem && !asked && <Problem>{problem}</Problem>}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    look="main"
                    busy={busy && !asked && "Saving…"}
                  >
                    Save
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => {
                      // Without an answer it may be saved.
                      if (problem) void look();
                      setProblem("");
                      keep(() => null);
                      list.current?.focus({ preventScroll: true });
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <div>
                  <p className="font-semibold wrap-anywhere">{tag.name}</p>
                  <p className="text-sm text-quiet">
                    {recipes(tag.recipe_count)} it
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    aria-label={"Rename " + tag.name}
                    onClick={() => {
                      setSaid("");
                      setProblem("");
                      keep(() => ({
                        id: tag.id,
                        version: tag.version,
                        name: tag.name,
                      }));
                    }}
                  >
                    Rename
                  </Button>
                  <Button
                    look="danger"
                    disabled={busy}
                    aria-label={"Delete " + tag.name}
                    onClick={() => {
                      setSaid("");
                      setProblem("");
                      setAsked({ kind: "delete", tag });
                    }}
                  >
                    Delete
                  </Button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={!!asked}
        onOpenChange={(open) => open || shut()}
        title={
          question?.kind === "join"
            ? "Make them one tag?"
            : `Delete “${question?.tag.name}”?`
        }
        description={
          question?.kind === "join"
            ? `Another tag is “${question.into.name}” already. Each recipe with “${question.tag.name}” gets “${question.into.name}” instead, archived ones too.`
            : question &&
              `${recipes(question.tag.recipe_count)} this tag, archived ones included. The recipes stay.`
        }
        // The button that asked goes with its tag.
        returnTo={() =>
          document.activeElement === document.body ? list.current : null
        }
        actions={
          <>
            <Close>
              <Button disabled={busy}>
                {question?.kind === "join" ? "Keep both" : "Keep it"}
              </Button>
            </Close>
            <Button
              look={question?.kind === "join" ? "main" : "danger"}
              busy={
                busy && (question?.kind === "join" ? "Joining…" : "Deleting…")
              }
              onClick={() => {
                if (asked?.kind === "join") act(() => join(asked));
                else if (asked) act(() => remove(asked));
              }}
            >
              {question?.kind === "join" ? "Make them one" : "Delete it"}
            </Button>
          </>
        }
      >
        {asked && problem && <Problem>{problem}</Problem>}
      </Dialog>
    </>
  );
}
