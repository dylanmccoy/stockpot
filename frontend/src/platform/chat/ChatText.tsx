import { useState } from "react";
import type { Reply } from "../api";
import { say } from "../parts/Toast";
import { Question, type Asked } from "../Question";
import { usePanelRequest } from "../usePanelRequest";
import { ChatHelp, type useAnswerText } from "./ChatHelp";

/**
 * The same for a photo, a link or a text that only the cook has. The recipe of the answer goes into
 * a box of the page, where it is checked and used like any other text.
 */
export function ChatText({
  answer,
  photo,
  why,
  current,
  put,
}: {
  answer: ReturnType<typeof useAnswerText>;
  /** Whether it is about the photo on the page. */
  photo?: boolean;
  why?: string;
  /** What stands in the box now. */
  current: () => string;
  /** Puts a text in the box and returns what brings back what stood there. */
  put: (text: string) => () => void;
}) {
  const { read } = usePanelRequest();
  const [asked, setAsked] = useState<Asked | null>(null);

  async function use(pasted: string) {
    const reply = await read<Reply<"RecipeText">>("/chat-answers/preview", {
      chat_answer: pasted,
    });
    if (!reply) return;
    const act = () => {
      say("The recipe of the answer is in the box.", put(reply.text));
    };
    const before = current();
    if (!before.trim() || before === reply.text) act();
    else
      setAsked({
        title: "Replace the text in the box?",
        words: "The recipe of the answer takes its place.",
        yes: "Replace it",
        act,
      });
  }
  return (
    <>
      <ChatHelp
        title={
          photo
            ? "Let ChatGPT or Claude read the photo"
            : "Let ChatGPT or Claude read a photo, link or text"
        }
        path="/chat-request"
        sends={
          photo
            ? "Stockpot does not send the photo, or anything else. Copy the request, and give it to the chat together with the photo. The request holds no words of yours."
            : "Stockpot sends nothing itself. Copy the request, and give it to the chat together with your photo, link or text. The request holds no words of yours."
        }
        answer={answer}
        why={why}
        onUse={use}
      />
      <Question asked={asked} onClose={() => setAsked(null)} />
    </>
  );
}
