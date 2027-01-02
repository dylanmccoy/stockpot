import { useRef, type RefObject } from "react";
import type { Line } from "../api";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Sheet } from "../parts/Dialog";
import { focusInView } from "../steadyPage";
import { Part } from "./line/Part";
import type { Elsewhere } from "./line/useLeaving";
import type { Settling } from "./line/useSettling";
import { WhyUnsure, type Ways } from "./line/WhyUnsure";
import type { Reasons } from "./marks";
import { howRead } from "./readLine";

/** One line of a linked recipe. `paths` are the links that lead to it. */
export type LinkedLine = {
  line: Line;
  /** The line as the page shows it, for the servings there. */
  words: string;
  paths: string[][];
  /** The recipe that has the line. */
  recipeId: string;
  title: string;
};
type Props = LinkedLine & {
  reasons: Reasons;
  /** Kitchen view and an archived recipe only say why. */
  fixed: boolean;
  settling: Settling;
  /** Something else on the page settles it, so the sheet closes and the focus goes there. */
  onLeave: (to: Elsewhere) => void;
  onOpenRecipe?: (recipeId: string) => void;
};

/** Why a line of a linked recipe is “Not sure”. Its food and its words are changed in its own recipe. */
export function LinkedLineSheet({
  open,
  onClose,
  from,
  leadsTo,
  ...about
}: Props & {
  open: boolean;
  onClose: () => void;
  /** What opened it. */
  from: RefObject<HTMLElement | null>;
  /** Where the focus goes, if something in the sheet led there. */
  leadsTo: () => HTMLElement | null;
}) {
  /** The row of the line. It stays when the line is no control any more, because it is settled. */
  const row = useRef<HTMLElement | null>(null);
  row.current = from.current?.closest("li") ?? row.current;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={about.words}
      returnTo={() => {
        const elsewhere = leadsTo();
        if (elsewhere) return elsewhere;
        if (from.current?.isConnected) return from.current;
        row.current?.setAttribute("tabindex", "-1");
        return row.current;
      }}
    >
      <About {...about} />
    </Sheet>
  );
}

function About({
  line,
  paths,
  recipeId,
  title,
  reasons,
  fixed,
  settling,
  onLeave,
  onOpenRecipe,
}: Props) {
  const online = useOnline();
  const heading = useRef<HTMLHeadingElement>(null);
  // Uses of the same recipe share their lines, and then each says the same.
  const why = [
    ...new Map(
      paths
        .flatMap((path) => reasons(path, line.id ?? null))
        .map((each) => [each.cause + ":" + (each.food?.id ?? ""), each]),
    ).values(),
  ];
  // The units are those of its own recipe, so “Open” leads to them.
  const ways: Ways = {
    cook: { name: "Change what I use", press: () => onLeave("cook") },
    servings: { name: "Other servings", press: () => onLeave("servings") },
  };
  return (
    <>
      {!online && !fixed && (
        <Card tone="notice" className="p-4">
          <p role="status">
            You are offline. What there is of a food can be saved once there is
            a connection.
          </p>
        </Card>
      )}
      <Part title="In your kitchen" headingRef={heading}>
        <WhyUnsure
          {...{ reasons: why, line, fixed, settling }}
          unread={howRead(line, [], true)}
          ways={ways}
          onFocusLost={() => focusInView(heading.current)}
        />
      </Part>
      {onOpenRecipe && (
        <Button
          className="justify-self-start self-start"
          onClick={() => onOpenRecipe(recipeId)}
        >
          Open {title}
        </Button>
      )}
    </>
  );
}
