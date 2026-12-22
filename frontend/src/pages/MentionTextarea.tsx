import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Textarea } from "../components";
import type { IngredientDraft, StepDraft } from "./RecipeForm";
import type { MentionDraft } from "./RecipeActionEditor";
import {
  editMentions,
  editMentionsAtSelection,
  insertMention,
} from "./stepMentions";
import styles from "./RecipeForm.module.css";

interface Props {
  step: StepDraft;
  number: number;
  ingredients: IngredientDraft[];
  steps: StepDraft[];
  error?: string;
  onEdit: (text: string, mentions: MentionDraft[]) => void;
  onMention: (
    text: string,
    mentions: MentionDraft[],
    selected: MentionDraft,
  ) => void;
}

export function MentionTextarea({
  step,
  number,
  ingredients,
  steps,
  error,
  onEdit,
  onMention,
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | null>(null);
  const selectionBefore = useRef<{ start: number; end: number } | null>(null);
  function rememberSelection(el: HTMLTextAreaElement) {
    selectionBefore.current = {
      start: el.selectionStart,
      end: el.selectionEnd,
    };
  }
  const [query, setQuery] = useState<{
    start: number;
    end: number;
    text: string;
  } | null>(null);
  const [active, setActive] = useState(0);
  const options = [
    ...ingredients
      .filter((r) => r.item.trim())
      .map((r) => ({
        source: "ingredient" as const,
        uid: r.uid,
        name: r.item.trim(),
        detail:
          `Ingredient ${ingredients.indexOf(r) + 1}` +
          (r.quantity ? ` - ${r.quantity} ${r.unit}`.trimEnd() : ""),
      })),
    ...steps
      .slice(0, number - 1)
      .filter((s) => s.text.trim() && s.action?.outputName.trim())
      .map((s) => ({
        source: "result" as const,
        uid: s.uid,
        name: s.action!.outputName.trim(),
        detail: `Result of step ${steps.indexOf(s) + 1}`,
      })),
  ].filter(
    (o) =>
      query &&
      o.name.toLocaleLowerCase().includes(query.text.toLocaleLowerCase()),
  );
  const listId = `mentions-${step.uid}`;
  function updateQuery(text: string, caret: number) {
    const match = /(?:^|\s)@([^@\n]*)$/.exec(text.slice(0, caret));
    const next = match
      ? {
          start: caret - match[1].length - 1,
          end:
            caret +
            (/^[\p{L}\p{N}_-]*/u.exec(text.slice(caret))?.[0].length ?? 0),
          text: match[1],
        }
      : null;
    if (
      next?.start === query?.start &&
      next?.end === query?.end &&
      next?.text === query?.text
    )
      return;
    setQuery(next);
    setActive(0);
  }
  useLayoutEffect(() => {
    if (caretAfter.current !== null && ref.current) {
      ref.current.focus();
      ref.current.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  });
  function select(index: number) {
    const option = options[index];
    if (!query || !option) return;
    const next = insertMention(
      step.text,
      step.action?.mentions ?? [],
      query.start,
      query.end,
      option.source,
      option.uid,
      option.name,
    );
    const selected = next.mentions.find(
      (m) =>
        m.start === query.start &&
        m.uid === option.uid &&
        m.source === option.source,
    )!;
    caretAfter.current = query.start + option.name.length;
    onMention(next.text, next.mentions, selected);
    setQuery(null);
  }
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    rememberSelection(e.currentTarget);
    if (!query) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setQuery(null);
    } else if (
      options.length &&
      (e.key === "ArrowDown" || e.key === "ArrowUp")
    ) {
      e.preventDefault();
      setActive(
        (i) =>
          (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) %
          options.length,
      );
    } else if (options.length && e.key === "Enter") {
      e.preventDefault();
      select(active);
    }
  }
  return (
    <div>
      <Textarea
        ref={ref}
        aria-label={`Step ${number}`}
        rows={2}
        aria-autocomplete="list"
        aria-controls={query && options.length ? listId : undefined}
        aria-activedescendant={
          query && options.length ? `${listId}-${active}` : undefined
        }
        aria-invalid={error ? true : undefined}
        aria-describedby={
          `mention-help-${step.uid}` + (error ? ` step-error-${step.uid}` : "")
        }
        value={step.text}
        onChange={(e) => {
          const text = e.target.value;
          const mentions = step.action?.mentions ?? [];
          const selection = selectionBefore.current;
          selectionBefore.current = null;
          onEdit(
            text,
            selection
              ? editMentionsAtSelection(
                  step.text,
                  text,
                  mentions,
                  selection,
                  e.target.selectionStart,
                )
              : editMentions(step.text, text, mentions),
          );
          updateQuery(text, e.target.selectionStart);
        }}
        onBeforeInput={(e) => rememberSelection(e.currentTarget)}
        onPaste={(e) => rememberSelection(e.currentTarget)}
        onSelect={(e) =>
          updateQuery(e.currentTarget.value, e.currentTarget.selectionStart)
        }
        onBlur={() => setQuery(null)}
        onKeyDown={keyDown}
      />
      <small id={`mention-help-${step.uid}`}>
        Type @ to link an ingredient or earlier result. Use arrow keys and Enter
        to select.
      </small>
      {query && options.length > 0 && (
        <div
          className={styles.mentionList}
          role="listbox"
          aria-label="Available inputs"
          id={listId}
        >
          {options.map((o, i) => (
            <div
              key={o.source + o.uid}
              role="option"
              id={`${listId}-${i}`}
              aria-selected={active === i}
              className={active === i ? styles.mentionActive : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => select(i)}
            >
              {o.name} ({o.detail})
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
