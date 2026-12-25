import { useEffect, useRef } from "react";
import { Button } from "../../parts/Button";
import { Card } from "../../parts/Card";
import { Problem } from "../../parts/Section";
import type { Doubts, Picked, Trouble } from "./useLineFood";

/** What the web page and its data each said of a line. */
export function Disagreement({
  visible,
  structured,
}: NonNullable<Doubts["conflict"]>) {
  return (
    <>
      <p>The page says “{visible}”.</p>
      <p>Its data says {structured.map((text) => `“${text}”`).join(", ")}.</p>
    </>
  );
}

/** Why a line is asked about before its food is saved. */
function Doubt({ conflict, unsure, unread_amount }: Doubts) {
  return (
    <>
      {conflict && (
        <div className="grid gap-1">
          <p>
            The web page and its data disagree about this line, and nobody has
            looked at that yet.
          </p>
          <Disagreement {...conflict} />
        </div>
      )}
      {unsure && (
        <p>
          Nobody was sure about this line.
          {/* Without an amount it stays “Not sure”. */}
          {!unread_amount &&
            " Saving the food says that the line is right, and then it counts."}
        </p>
      )}
      {unread_amount && (
        <p>
          “{unread_amount}” is not an amount Stockpot can read. The food is
          saved without an amount, and the line stays “Not sure” until someone
          edits it.
        </p>
      )}
    </>
  );
}

/** The chosen food that is not saved yet, why not, and what can be done. */
export function Question({
  picked,
  trouble,
  busy,
  offline,
  onSave,
  onCancel,
  onEdit,
}: {
  picked: Picked;
  /** Null while a food that was searched for is being saved. */
  trouble: Trouble | null;
  busy: boolean;
  offline: boolean;
  onSave: () => void;
  onCancel: () => void;
  onEdit: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const kind = trouble?.kind;
  // The button that chose the food is gone, and what to look at comes before the buttons.
  useEffect(() => box.current?.focus(), [kind]);
  const { name } = picked;
  return (
    <Card
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={"Save " + name + "?"}
      tone="notice"
      className="grid gap-3 p-4"
    >
      <p className="font-bold">
        {kind === "lost" ? `Was ${name} saved?` : `${name} is not saved yet`}
      </p>
      {trouble?.kind === "ask" && <Doubt {...trouble.doubts} />}
      {trouble?.kind === "changed" && (
        <Problem>
          {trouble.own
            ? `${trouble.own} ${name} is not saved yet, because the recipe is newer now.`
            : "Someone else changed this recipe, so nothing was saved. The page shows their version now. This line is still the same."}
        </Problem>
      )}
      {trouble?.kind === "lost" && (
        <Problem>
          No answer came, so {name} may be saved already. Save it again to be
          sure. That never saves it twice.
        </Problem>
      )}
      {trouble?.kind === "refused" && <Problem>{trouble.message}</Problem>}
      <div className="flex flex-wrap gap-2">
        {trouble?.kind === "refused" && trouble.editor ? (
          <Button look="main" onClick={onEdit}>
            Open the editor
          </Button>
        ) : (
          <Button
            look="main"
            busy={busy && "Saving…"}
            disabled={offline}
            onClick={onSave}
          >
            Save {name}
          </Button>
        )}
        {!busy && <Button onClick={onCancel}>Cancel</Button>}
      </div>
    </Card>
  );
}
