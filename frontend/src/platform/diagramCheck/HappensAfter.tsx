import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../parts/Button";
import { Select } from "../parts/Field";
import { Problem } from "../parts/Section";
import { listed } from "../recipe/shoppingWords";
import type { Document } from "../api";
import { canFollow, happensAfter, type Earlier } from "./happensAfter";
import { LOOP, type Check } from "./useCheck";

const numberOf = (doc: Document, id: string) =>
  doc.steps.findIndex((line) => line.id === id) + 1;

/** “step 1 (takes Stock)” */
const entryWords = (doc: Document, { step, takes }: Earlier) =>
  `step ${numberOf(doc, step)}` +
  (takes.length ? ` (takes ${listed(takes.map(({ label }) => label))})` : "");

export const afterWords = (doc: Document, all: Earlier[]) =>
  all.length ? listed(all.map((each) => entryWords(doc, each))) : "Nothing";

/** What one step waits for, and the way to change that. One step at a time is open. */
export function HappensAfter({
  check,
  step,
  open,
  onOpen,
  onClose,
  why,
}: {
  check: Check;
  step: string;
  open: boolean;
  /** Left out where nothing can be changed. */
  onOpen?: () => void;
  onClose: () => void;
  /** Why another step cannot be opened now. */
  why: string;
}) {
  const id = useId();
  const [said, setSaid] = useState("");
  const box = useRef<HTMLFieldSetElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const was = useRef(open);
  /** A press here can take away the control that had the focus. */
  const pressed = useRef(false);
  useLayoutEffect(() => {
    const lost = document.activeElement === document.body;
    if (was.current !== open || (pressed.current && lost))
      (open ? box : button).current?.focus({ preventScroll: true });
    was.current = open;
    pressed.current = false;
  });
  const { edited, busy } = check;
  const number = numberOf(edited, step);
  const all = happensAfter(open ? edited : check.drawn, step);
  if (!open)
    return (
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-5">
          <p>
            <b className="font-bold">Happens after</b> {afterWords(edited, all)}
          </p>
          {onOpen && (
            <Button
              ref={button}
              look="link"
              className="-ml-2"
              aria-label={`Change what step ${number} happens after`}
              onClick={() => {
                setSaid(why);
                if (!why) onOpen();
              }}
            >
              Change
            </Button>
          )}
        </div>
        {said && why && <Problem>{said}</Problem>}
      </div>
    );
  const more = canFollow(edited, step);
  const changed = check.step === step;
  const loops = changed && check.loops;
  return (
    <fieldset
      ref={box}
      tabIndex={-1}
      className="grid justify-items-start gap-3 rounded-lg border border-edge p-3"
    >
      <legend className="px-1 font-bold">Step {number} happens after</legend>
      {all.length ? (
        <ul className="grid w-full gap-1">
          {all.map((each) => {
            const words = entryWords(edited, each);
            return (
              <li
                key={each.step}
                className="flex flex-wrap items-center justify-between gap-x-3"
              >
                <span className="first-letter:uppercase">{words}</span>
                <Button
                  look="link"
                  disabled={busy}
                  focusableWhenDisabled
                  aria-label={`Remove step ${numberOf(edited, each.step)} from what step ${number} happens after`}
                  onClick={() => {
                    pressed.current = true;
                    check.remove(step, each.step);
                  }}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>Nothing. It can start at any time.</p>
      )}
      {more.length > 0 && (
        <Select
          label="Add a step"
          className="w-full"
          value=""
          disabled={busy}
          onChange={(e) => {
            pressed.current = true;
            if (e.target.value) check.add(step, e.target.value);
          }}
        >
          <option value="">Choose a step</option>
          {more.map((each) => {
            const at = numberOf(edited, each);
            return (
              <option key={each} value={each}>
                {at}. {edited.steps[at - 1].text}
              </option>
            );
          })}
        </Select>
      )}
      <div id={id} className="empty:hidden">
        {loops && <Problem>{LOOP}</Problem>}
      </div>
      {!check.stored && (
        <p className="text-sm">
          This browser cannot keep the change. Save it before you leave.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          look="main"
          busy={busy && "Saving…"}
          disabled={loops || !changed}
          focusableWhenDisabled
          aria-describedby={loops ? id : undefined}
          onClick={() => void check.save(onClose)}
        >
          Save step
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            if (changed) check.drop();
            onClose();
          }}
        >
          Cancel
        </Button>
      </div>
      {!changed && (
        <p className="text-sm text-quiet">Nothing is changed yet.</p>
      )}
    </fieldset>
  );
}
