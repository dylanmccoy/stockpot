import { useState } from "react";
import { ChatHelp, type useAnswerText } from "../chat/ChatHelp";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Question, type Asked } from "../Question";
import { answered } from "./draft";
import type { Review } from "./useReview";
import { things } from "./words";

/** Has ChatGPT or Claude read the original, and puts the recipe of its answer on the page. */
export function AskChat({
  review,
  answer,
  onTaken,
}: {
  review: Review;
  answer: ReturnType<typeof useAnswerText>;
  onTaken: () => void;
}) {
  const { newest, newer, saving, hasWork, readAnswer, takeAnswer } = review;
  const [asked, setAsked] = useState<Asked | null>(null);
  const page = newest.source.media_type === "text/html" ? "page" : "text";

  async function use(text: string) {
    if (review.unread())
      throw new Error("Close the open line in the recipe first.");
    const reading = await readAnswer(text);
    if (!reading) return;
    const act = () => {
      takeAnswer(text, reading);
      onTaken();
    };
    if (!hasWork()) act();
    else
      setAsked({
        title: "Replace your edits?",
        words:
          "The recipe of the answer takes the place of this one, with the edits and answers you made. You can go back to them until you save.",
        yes: "Replace them",
        act,
      });
  }
  return (
    <>
      <ChatHelp
        title="Let ChatGPT or Claude read it"
        path={`/imports/${newest.id}/chat-request`}
        sends={`Stockpot sends nothing itself. The request holds the words of this ${page}, and the chat you paste it into gets them.`}
        answer={answer}
        why={
          newer
            ? "Choose which version to keep first."
            : saving
              ? "The recipe is being saved."
              : ""
        }
        onUse={use}
      />
      <Question asked={asked} onClose={() => setAsked(null)} />
    </>
  );
}

/** Says that the recipe is that of an answer, what of it was not used and how to go back. */
export function FromChat({ review }: { review: Review }) {
  const { draft, found, view, hasWork, leaveAnswer, changeWithUndo } = review;
  const [asked, setAsked] = useState<Asked | null>(null);
  if (!draft?.chat) return null;
  const { not_used: unused } = draft.chat.reading;
  // Also those that the page and its data disagree about.
  const lacking = found.doubts.filter((doubt) =>
    doubt.answers.includes("leave_out"),
  );
  return (
    <Card
      role="region"
      aria-label="From the answer of a chat"
      className="grid justify-items-start gap-2 p-4"
    >
      <p className="max-w-text">
        This recipe is from the answer of a chat. Each line was compared with
        the original.
      </p>
      {unused.length > 0 && (
        <div>
          <p>Not used, because the original does not say it:</p>
          <ul className="grid list-disc gap-1 pl-6">
            {unused.map((text, at) => (
              <li key={at} className="wrap-anywhere">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {lacking.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p>
            {things(lacking.length, "line")} of the original are not in the
            answer.
          </p>
          <Button
            look="link"
            className="-ml-2"
            onClick={() =>
              changeWithUndo(
                `Left out ${things(lacking.length, "line")}`,
                (now) =>
                  lacking.reduce(
                    (all, doubt) => answered(all, doubt, "leave_out", view),
                    now,
                  ),
              )
            }
          >
            Leave out all {lacking.length}
          </Button>
        </div>
      )}
      <Button
        onClick={() => {
          if (!hasWork()) leaveAnswer();
          else
            setAsked({
              title: "Go back to the recipe before the answer?",
              words:
                "The edits and answers you made since go. The answer of the chat stays in its box.",
              yes: "Go back",
              act: leaveAnswer,
            });
        }}
      >
        Go back to the recipe before the answer
      </Button>
      <Question asked={asked} onClose={() => setAsked(null)} />
    </Card>
  );
}
