import type { ReactNode } from "react";
import { Button } from "../parts/Button";
import {
  answered,
  below,
  numbered,
  closeBox,
  fineAt,
  lineOf,
  typedOver,
  without,
  wordsOf,
  EFFECTS,
  divided,
  type Answer,
  type Doubt,
  type OpenReason,
} from "./draft";
import type { Review } from "./useReview";
import {
  answeredText,
  answerText,
  doubtText,
  reasonOf,
  shortened,
  type Offer,
} from "./words";

/** What the page offers its checks beside the draft itself. */
export type Ways = {
  review: Review;
  showOriginal: () => void;
  showEarlier: () => void;
  openRecipe: () => void;
  openBox: (at: string, written?: (text: string) => string) => void;
};

/** One thing to check: its words, then its answers. `name` is what the number leads to. */
export function Check({
  name,
  words,
  about = "",
  children,
}: {
  /** Left out for a further line of something that already counts once. */
  name?: string;
  words: string;
  /** The line it is about, for whoever cannot see where it stands. */
  about?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={[words, about].filter(Boolean).join(" ")}
      data-check={name}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-x-2 rounded-lg px-2 text-sm focus:outline-3 focus:outline-offset-2 focus:outline-focus"
    >
      <p className="py-1">{words}</p>
      <div className="-ml-2 flex flex-wrap">{children}</div>
    </div>
  );
}

function Way({
  words,
  about,
  off,
  onPress,
}: {
  words: string;
  about: string;
  off?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      look="link"
      aria-label={about ? `${words}: ${about}` : undefined}
      disabled={off}
      focusableWhenDisabled
      onClick={onPress}
    >
      {words}
    </Button>
  );
}

/** A doubt and its answers. An answer changes the recipe on the page, and Undo takes it back. */
export function DoubtCheck({ doubt, ways }: { doubt: Doubt; ways: Ways }) {
  const { view, draft, changeWithUndo } = ways.review;
  const text = lineOf(draft!.document, doubt.line_id)?.text ?? wordsOf(doubt);
  const split = view.split_lines[doubt.id];
  const both = doubt.answers.includes("page");
  const press = (answer: Answer) => {
    const mine = doubt.line_id;
    // The parts are those of the words that were read, not of any typed since.
    if (answer === "split" && (!split || typedOver(draft!, mine)))
      return ways.openBox(mine!);
    changeWithUndo(
      (after) =>
        answeredText(
          doubt,
          answer,
          (answer === "keep" && lineOf(after, mine)?.text) || text,
        ),
      (now) => answered(now, doubt, answer, view),
    );
  };
  return (
    <Check
      name={"doubt " + doubt.id}
      words={doubtText(doubt, text, split)}
      about={text}
    >
      {both ? (
        <ul className="grid gap-1 pl-2">
          {(["page", "data"] as const).map((answer) => {
            const said = answer === "page" ? doubt.page_text : doubt.data_text;
            return (
              <li key={answer} className="flex flex-wrap items-center">
                <q className="wrap-anywhere">{said}</q>
                <Way
                  words={answerText(doubt, answer)}
                  about={said ?? ""}
                  onPress={() => press(answer)}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        doubt.answers.map((answer) => (
          <Way
            key={answer}
            words={answerText(doubt, answer)}
            about={text}
            onPress={() => press(answer)}
          />
        ))
      )}
    </Check>
  );
}

/** These say something about their lines together. The others say it of each line alone. */
const TOGETHER = ["repeated_lines", "numbers_before_steps"];
export const isTogether = (code: string) => TOGETHER.includes(code);

/** What asks the server first. */
const ASKS: Offer[] = ["section", "unrepeated"];

/** A reason to look, with what helps against it. `line` is the one that it stands under. */
export function ReasonCheck({
  reason: { code, lines },
  line,
  ways,
}: {
  reason: OpenReason;
  line?: string;
  ways: Ways;
}) {
  const { view, draft, busy } = ways.review;
  const { change, changeWithUndo, changeNamed } = ways.review;
  const { words, offers } = reasonOf(code, view);
  const text = line ? (lineOf(draft!.document, line)?.text ?? "") : "";
  const mine = line && !isTogether(code) ? [line] : lines;
  const name = shortened(text);
  const offer: Record<Offer, [words: string, press: () => void]> = {
    original: ["Show original", ways.showOriginal],
    recipe: ["Open the recipe", ways.openRecipe],
    earlier: ["Show the earlier one", ways.showEarlier],
    title: ["Write a name", () => ways.openBox("title")],
    add: [
      "Add",
      () =>
        ways.openBox(
          code === "steps_missing" ? "new:steps" : "new:ingredients",
        ),
    ],
    edit: ["Edit it", () => ways.openBox(line!)],
    remove: [
      "Remove it",
      () =>
        changeWithUndo("Removed: " + name, (now) => ({
          ...now,
          document: without(now.document, mine),
        })),
    ],
    section: [
      "Make it a section name",
      () =>
        void changeNamed(
          code,
          line,
          EFFECTS.section,
          (before) =>
            (below(before, line!).length
              ? "Now the name of a section: "
              : "Removed: ") + shortened(lineOf(before, line!)!.text),
        ),
    ],
    unrepeated: [
      "Remove the repeats",
      () =>
        void changeNamed(
          code,
          undefined,
          EFFECTS.unrepeated,
          () => "Removed the repeats",
        ),
    ],
    unnumbered: [
      "Remove the numbers",
      () =>
        changeWithUndo(
          (after) => {
            const left = numbered(after, mine).map(({ text }) => text);
            return left.length
              ? "These may be amounts, so look at them: " +
                  shortened(left.join(", "))
              : "Removed the numbers";
          },
          (now) => {
            const settled = closeBox(now);
            const { document } = settled;
            return {
              ...settled,
              document: EFFECTS.unnumbered(document, mine, view),
            };
          },
        ),
    ],
    divide: ["Divide it", () => ways.openBox(line!, divided)],
  };
  const first = !line || lines[0] === line;
  return (
    <Check
      name={first ? "reason " + code : undefined}
      words={words}
      about={text}
    >
      {offers.map((each) => (
        <Way
          key={each}
          words={offer[each][0]}
          about={text}
          off={busy && ASKS.includes(each)}
          onPress={offer[each][1]}
        />
      ))}
      <Way
        words="It is fine"
        about={text || words}
        onPress={() =>
          change((now) => ({
            ...now,
            fine: [
              ...now.fine,
              ...(line ? mine.map((id) => fineAt(code, id)) : [code]),
            ],
          }))
        }
      />
    </Check>
  );
}
