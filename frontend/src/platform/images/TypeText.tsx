import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { useAnswerText } from "../chat/ChatHelp";
import { ChatText } from "../chat/ChatText";
import { DishDrawing } from "../dish/DishDrawing";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { TextArea } from "../parts/Field";
import { Problem } from "../parts/Section";
import { hasText, type Saved } from "./image";
import { SENDS } from "./Reading";
import { unusedReading } from "./readingState";
import type { TextDraft } from "./useImage";

const MOST = 100_000;
const number = (count: number) => count.toLocaleString("en-US");
const lengthOf = (text: string) => [...text].length;

export const OVER = "New recipe from an image";
export const titleOf = (saved: Saved) =>
  hasText(saved)
    ? (saved.transcript.reading.document.title as string)
    : "Recipe from an image";

/** The image beside a box for its text, or above it on a phone. */
export function TypeText({
  saved,
  draft,
  whole,
  local,
  progress,
  doing,
  error,
  onUse,
  onRead,
  onCancel,
  boxRef,
  titleRef,
  end,
}: {
  saved: Saved;
  draft: TextDraft;
  whole: ReactNode;
  /** Whether this page tells of the local AI at all. */
  local: boolean;
  progress: ReactNode;
  /** What is on its way, or "". */
  doing: string;
  error: string;
  onUse: () => void;
  onRead: () => void;
  onCancel: () => void;
  boxRef: Ref<HTMLTextAreaElement>;
  titleRef: Ref<HTMLHeadingElement>;
  end: ReactNode;
}) {
  const { source } = saved;
  const answer = useAnswerText("image:" + source.id);
  const text = draft.value ?? "";
  const latest = useRef(text);
  useLayoutEffect(() => {
    latest.current = text;
  });
  const length = lengthOf(text);
  const elsewhere = draft.latest?.transcript;
  // After a lost reply the server may hold either text.
  const typed = draft.changed || draft.unconfirmed || !!elsewhere;
  const why = elsewhere
    ? "Choose which text to keep first."
    : !text.trim()
      ? "Type the text first."
      : length > MOST
        ? `Shorten this text to ${number(MOST)} characters. It has ${number(length)}.`
        : "";
  const mayRead = local && source.local.can_recognize && !unusedReading(source);
  return (
    <main data-ui>
      <Band
        over={OVER}
        title={titleOf(saved)}
        titleRef={titleRef}
        drawn
        picture={
          <DishDrawing
            words={saved.transcript.drawing}
            className="w-full max-w-none"
          />
        }
      >
        <p className="max-w-text">
          Type what the image says. Put the name first, then “Ingredients” and
          “Steps” on lines of their own above theirs.
        </p>
      </Band>
      <div className="mx-auto grid max-w-page gap-6 px-4 py-6 md:px-6">
        {elsewhere && (
          <Card
            tone="notice"
            role="alert"
            aria-label="Text changed elsewhere"
            className="grid gap-3 p-4"
          >
            <p className="font-bold">
              Another text was saved for this image. Yours is still in the box.
            </p>
            <pre
              tabIndex={0}
              role="region"
              aria-label="The saved text"
              className="max-h-80 overflow-auto rounded-lg bg-card p-3 font-sans whitespace-pre-wrap wrap-anywhere"
            >
              {elsewhere.text || "It is empty."}
            </pre>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => draft.keep()}>Keep my text</Button>
              <Button onClick={() => draft.start(draft.latest!)}>
                Use the saved text
              </Button>
            </div>
          </Card>
        )}
        <div className="grid items-start gap-6 md:grid-cols-2">
          {whole}
          <div className="grid gap-4">
            <TextArea
              label="The text of the image"
              rows={14}
              ref={boxRef}
              value={text}
              readOnly={!!doing}
              onChange={(e) => draft.change(e.target.value)}
            />
            {!draft.stored && (
              <Problem>
                This browser could not keep your text. Use it before you leave
                this page.
              </Problem>
            )}
            {draft.unconfirmed && !doing && (
              <p>
                It is not known whether your text arrived. Press “Use this text”
                again to finish it.
              </p>
            )}
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  look="main"
                  busy={doing === "use" && "Saving…"}
                  disabled={!!doing || !!why}
                  focusableWhenDisabled
                  aria-describedby={why ? "use-text-why" : undefined}
                  onClick={onUse}
                >
                  Use this text
                </Button>
                {mayRead && (
                  <Button
                    busy={doing === "read" && "Asking…"}
                    disabled={!!doing || typed}
                    focusableWhenDisabled
                    aria-describedby={
                      (typed ? "read-image-why " : "") + "read-image-sends"
                    }
                    onClick={onRead}
                  >
                    {source.recognition ? "Read it again" : "Read it for me"}
                  </Button>
                )}
                {hasText(saved) && !draft.unconfirmed && !elsewhere && (
                  <Button
                    disabled={!!doing}
                    focusableWhenDisabled
                    onClick={onCancel}
                  >
                    Cancel
                  </Button>
                )}
              </div>
              {why && <p id="use-text-why">{why}</p>}
              {mayRead && typed && (
                <p id="read-image-why">Use or clear your text first.</p>
              )}
              {mayRead && (
                <p
                  id="read-image-sends"
                  className="max-w-text text-sm text-quiet"
                >
                  {SENDS}
                </p>
              )}
            </div>
            {error && <Problem>{error}</Problem>}
            {local && progress}
            <ChatText
              answer={answer}
              photo
              why={
                elsewhere
                  ? "Choose which text to keep first."
                  : doing
                    ? "Wait until the text is saved."
                    : ""
              }
              current={() => latest.current}
              put={draft.change}
            />
          </div>
        </div>
        {end}
      </div>
    </main>
  );
}
