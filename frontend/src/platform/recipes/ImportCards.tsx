import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";
import { Pot } from "../dish/Pot";
import { useGo } from "../pages/address";
import { Button, buttonLook } from "../parts/Button";
import { Card, type Tone } from "../parts/Card";
import { Problem } from "../parts/Section";
import { Failed } from "../parts/States";
import { say } from "../parts/Toast";
import { useFocusLost } from "../useFocusLost";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import { siteOf } from "./links";
import type { PanelFor } from "./PasteRecipe";
import type { Paste } from "./pastes";
import type { OpenImport, useImports } from "./useImports";
import { linkWords, sentence, type ImportLink } from "./words";
import { focusInView } from "../steadyPage";

/** More than these wait behind a press, so the recipes stay near the top. */
const SHOWN = 3;
const CHANGED =
  "This import was changed somewhere else. The page shows how it is now.";

type Imports = ReturnType<typeof useImports>;
type Props = {
  imports: Imports;
  /** Gets the focus once the card that had it is gone. */
  title: RefObject<HTMLElement | null>;
  /** Opens the panel for a text in place of a page that did not work. */
  onPasteText: (about: PanelFor) => void;
  /** Puts a refused address back in the box. */
  onCorrect: (url: string) => void;
};

/** What is being imported, what waits for the cook and what was just saved. */
export function ImportCards({ imports, title, onPasteText, onCorrect }: Props) {
  const { pastes, links, linksProblem, older, openProblem, look } = imports;
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const listed = all ? older : older.slice(0, SHOWN);
  const leave = () => focusInView(title.current);
  const hasCards = !!(pastes.length || links?.length || older.length);
  return (
    <section aria-label="Imports" className="grid gap-3 empty:hidden">
      {linksProblem && (
        <Failed
          title="Your imports could not load."
          onRetry={() => void look()}
        >
          <p>{linksProblem}</p>
        </Failed>
      )}
      {openProblem && (
        <Failed
          title="The imports that wait for a check could not load."
          onRetry={() => void look()}
        >
          <p>{openProblem}</p>
        </Failed>
      )}
      {hasCards && (
        <ul ref={list} className="grid gap-3">
          {pastes.map((paste) => (
            <PasteCard
              key={paste.id}
              paste={paste}
              imports={imports}
              onGone={leave}
              onPasteText={onPasteText}
              onCorrect={onCorrect}
            />
          ))}
          {links?.map((link) => (
            <LinkCard
              key={link.link_id}
              link={link}
              imports={imports}
              onGone={leave}
              onPasteText={onPasteText}
            />
          ))}
          {listed.map((item) => (
            <OpenCard key={item.id} item={item} onGone={leave} />
          ))}
        </ul>
      )}
      {older.length > listed.length && (
        <Button
          className="justify-self-start"
          onClick={() => {
            const shown = list.current?.childElementCount;
            flushSync(() => setAll(true));
            list.current?.children[shown ?? 0]?.querySelector("a")?.focus();
          }}
        >
          Show {older.length - listed.length} more
        </Button>
      )}
    </section>
  );
}

/** One import: what it says, and its controls below or beside that. */
function ImportCard({
  title,
  line,
  tone,
  stage,
  busy = false,
  problem,
  onGone,
  children,
}: {
  title: string;
  line: string;
  tone: Tone;
  /** The controls belong to it. With another one they are new. */
  stage: string;
  /** It works on this by itself. */
  busy?: boolean;
  problem?: string;
  onGone: () => void;
  children: ReactNode;
}) {
  const row = useFocusLost<HTMLLIElement>(onGone);
  const card = useRef<HTMLDivElement>(null);
  return (
    <li ref={row}>
      <Card
        ref={card}
        tabIndex={-1}
        role="group"
        aria-label={title}
        tone={tone}
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
      >
        <div className="flex min-w-0 grow basis-60 items-center gap-3 wrap-anywhere">
          <div className="min-w-0 grow">
            <p className="text-lg leading-snug font-bold">{title}</p>
            {line && <p>{line}</p>}
            {problem && <Problem>{problem}</Problem>}
          </div>
          {busy && <Pot does="simmer" className="w-14" />}
        </div>
        <Controls key={stage} onGone={() => focusInView(card.current)}>
          {children}
        </Controls>
      </Card>
    </li>
  );
}

function Controls({
  onGone,
  children,
}: {
  onGone: () => void;
  children: ReactNode;
}) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return (
    <div ref={box} className="flex flex-wrap gap-2 empty:hidden">
      {children}
    </div>
  );
}

function PasteCard({
  paste,
  imports,
  onGone,
  onPasteText,
  onCorrect,
}: {
  paste: Paste;
  imports: Imports;
  onGone: () => void;
} & Pick<Props, "onPasteText" | "onCorrect">) {
  const { id, url, state, reason = "" } = paste;
  const site = siteOf(url);
  const dismiss = (
    <Button aria-label={"Dismiss: " + site} onClick={() => imports.drop(id)}>
      Dismiss
    </Button>
  );
  const common = { stage: state, onGone };
  switch (state) {
    case "sending":
      return (
        <ImportCard
          {...common}
          title={"Sending the link to " + site}
          line="Carry on. It shows up here when it is done."
          tone="plain"
          busy
        >
          {null}
        </ImportCard>
      );
    case "unanswered":
      return (
        <ImportCard
          {...common}
          title={"No answer yet about " + site}
          line="The link is kept in this tab. It is sent again once the connection is back, and imported once."
          tone="notice"
        >
          <Button
            look="main"
            aria-label={"Try again: " + site}
            onClick={() => void imports.resend(id)}
          >
            Try again
          </Button>
          {dismiss}
        </ImportCard>
      );
    case "refused":
      return (
        <ImportCard
          {...common}
          title="This address cannot be imported"
          line={[site, reason].join(". ")}
          tone="bad"
        >
          <Button
            look="main"
            aria-label={"Correct the address: " + site}
            onClick={() => {
              imports.drop(id);
              onCorrect(url);
            }}
          >
            Correct the address
          </Button>
          <Button
            aria-label={"Paste the text: " + site}
            onClick={() => onPasteText({ paste: id, site })}
          >
            Paste the text
          </Button>
          {dismiss}
        </ImportCard>
      );
    case "gone":
      return (
        <ImportCard
          {...common}
          title={"The import of " + site + " was removed meanwhile"}
          line="Paste the link again if you still want the recipe."
          tone="notice"
        >
          {dismiss}
        </ImportCard>
      );
  }
}

const TONES: Record<ImportLink["stage"], Tone> = {
  waiting: "plain",
  reading: "plain",
  question: "notice",
  failed: "bad",
  ready_to_check: "notice",
  saved: "good",
};

function LinkCard({
  link,
  imports,
  onGone,
  onPasteText,
}: {
  link: ImportLink;
  imports: Imports;
  onGone: () => void;
} & Pick<Props, "onPasteText">) {
  const { link_id, job_id, stage, site, import_id, recipe_id } = link;
  const { put, look } = imports;
  const go = useGo();
  const { write, run, error, setError } = usePanelRequest();
  const [pressed, setPressed] = useState("");
  const [title, line] = linkWords(link);
  /** Which import a control is about, for whoever only hears its name. */
  const name =
    link.title || (stage === "question" && link.matches[0]?.title) || site;
  const state = [stage, job_id].join(" ");
  // What went wrong was about the stage before.
  useLayoutEffect(() => setError(""), [state, setError]);

  /** Sends what a control does, and says so on that control. */
  const act = (words: string, action: () => Promise<void>) =>
    void run(async () => {
      setPressed(words);
      try {
        await action();
      } catch (e) {
        const why = whyRefused(e);
        if (
          !why?.stale &&
          !["wrong_state", "not_found"].includes(why?.code ?? "")
        )
          throw e;
        say(CHANGED);
        await look();
      } finally {
        setPressed("");
      }
    });
  const send = <T,>(action: string, body: object = {}) =>
    write<T>(`/imports/links/${link_id}/${action}`, "POST", {
      job_id,
      ...body,
    });
  const again = (words: string, action: string, body?: object) =>
    act(words, async () => {
      const next = await send<ImportLink>(action, body);
      if (next) put(link_id, next);
    });
  const remove = (words: string, action: "cancel" | "dismiss") =>
    act(words, async () => {
      if (await send(action)) put(link_id, null);
    });
  const undo = () =>
    act("Undo", async () => {
      const gone = await write(`/imports/${import_id}/undo`, "POST", {});
      if (gone) put(link_id, null);
    });

  const control = (
    words: string,
    busy: string,
    onClick: () => void,
    look?: "main",
  ) => (
    <Button
      look={look}
      aria-label={`${pressed === words ? busy : words}: ${name}`}
      busy={pressed === words && busy}
      onClick={onClick}
    >
      {words}
    </Button>
  );
  const way = (words: string, address: string, look?: "main") => (
    <Link
      to={address}
      aria-label={`${words}: ${name}`}
      className={buttonLook({ look })}
    >
      {words}
    </Link>
  );
  const dismiss = () =>
    control("Dismiss", "Dismissing…", () => remove("Dismiss", "dismiss"));

  function controls() {
    const [match] = link.matches;
    switch (stage) {
      case "waiting":
      case "reading":
        return control("Cancel", "Cancelling…", () =>
          remove("Cancel", "cancel"),
        );
      case "question":
        return (
          <>
            {match &&
              control(
                "Open it",
                "Opening…",
                () => {
                  // The question is answered. If nobody hears so, it is only asked again.
                  void send("dismiss").catch(() => undefined);
                  go(
                    match.recipe_id
                      ? "/recipes/" + match.recipe_id
                      : "/imports/" + match.id,
                  );
                },
                "main",
              )}
            {control("Check it again", "Starting…", () =>
              again("Check it again", "answer", { decision: "recheck" }),
            )}
            {control("Make a copy", "Starting…", () =>
              again("Make a copy", "answer", { decision: "copy" }),
            )}
            {dismiss()}
          </>
        );
      case "failed":
        return (
          <>
            {!!link.retries_left &&
              control(
                "Try again",
                "Starting…",
                () => again("Try again", "retry"),
                "main",
              )}
            {control("Paste the text", "", () =>
              onPasteText({ link: link_id, job: job_id, site }),
            )}
            {dismiss()}
          </>
        );
      case "ready_to_check":
        return way("Check", "/imports/" + import_id, "main");
      case "saved":
        return (
          <>
            {way("Open it", "/recipes/" + recipe_id)}
            {control("Undo", "Undoing…", undo)}
            {dismiss()}
          </>
        );
    }
  }
  return (
    <ImportCard
      title={title}
      line={line}
      tone={TONES[stage]}
      stage={state}
      busy={!link.done}
      problem={error && sentence(error)}
      onGone={onGone}
    >
      {controls()}
    </ImportCard>
  );
}

function OpenCard({ item, onGone }: { item: OpenImport; onGone: () => void }) {
  const title = item.title || "Recipe without a name";
  return (
    <ImportCard
      title={title}
      line="Waiting to be checked"
      tone="notice"
      stage=""
      onGone={onGone}
    >
      <Link
        to={"/imports/" + item.id}
        aria-label={"Check: " + title}
        className={buttonLook({ look: "main" })}
      >
        Check
      </Link>
    </ImportCard>
  );
}
