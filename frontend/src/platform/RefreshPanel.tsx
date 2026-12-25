import { useCallback, useEffect, useRef, useState } from "react";
import type { Recipe, Reply } from "./api";
import { failedWords } from "./finish/words";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Problem } from "./parts/Section";
import {
  chosen,
  RegeneratedChanges,
  SourceChanges,
  type Choices,
} from "./recipe/SourceChanges";
import { RegenerateStage, type Regenerated } from "./RegenerateStage";
import { usePanelRequest, whyRefused } from "./usePanelRequest";

type Proposal = Reply<"PageProposal">;
type Loaded = Reply<"PageProposals">;
/** An open comparison, with what the cook chose in it. */
type Open<T> = { proposal: T; choices: Choices };

/** What runs. The saved copy that was read again has a form of its own. */
type Doing = "check" | "apply" | "cancel" | "applyAgain" | "cancelAgain";

/** Choices already made on this proposal stay, so a refused merge loses nothing. */
const kept = <T extends Proposal>(
  next: T,
  before: Open<T> | null,
): Open<T> => ({
  proposal: next,
  choices: before?.proposal.import.id === next.import.id ? before.choices : {},
});

/** Checks the web page of a recipe again, and takes over what the cook chooses. */
export function RefreshPanel({
  recipe,
  onChange,
  onRefresh,
}: {
  recipe: Recipe;
  onChange: (recipe: Recipe) => void;
  /** Reads the recipe again, because someone changed it. */
  onRefresh: () => void;
}) {
  const { dev } = useMode();
  const [page, setPage] = useState<Open<Proposal> | null>(null);
  const [regenerated, setRegenerated] = useState<Open<
    NonNullable<Loaded["regenerated"]>
  > | null>(null);
  const [message, setMessage] = useState("");
  /** What runs now, for the button that started it. */
  const [doing, setDoing] = useState<Doing>();
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const said = useRef<HTMLDivElement>(null);
  const moves = useRef(false);
  const base = "/recipes/" + encodeURIComponent(recipe.id);

  const load = useCallback(() => read<Loaded>(base + "/refresh"), [read, base]);
  const adopt = useCallback((data: Loaded | null) => {
    if (!data) return;
    const { proposal, regenerated: again } = data;
    setPage((before) => proposal && kept(proposal, before));
    setRegenerated((before) => (again ? kept(again, before) : null));
  }, []);

  useEffect(() => {
    let active = true;
    load().then(
      (data) => active && adopt(data),
      (e) => active && setError(failedWords(e)),
    );
    return () => {
      active = false;
    };
  }, [load, adopt, setError, recipe.revision_id]);

  /** One thing at a time. The words of the browser say nothing about a lost reply. */
  const act = (what: Doing, action: () => Promise<void>) => {
    if (busy) return;
    setDoing(what);
    void run(async () => {
      setMessage("");
      try {
        await action();
      } catch (e) {
        // Only a request without any answer fails with this.
        if (!(e instanceof TypeError)) throw e;
        throw new Error(
          "The server gave no answer. Press again to go on where this stopped.",
        );
      }
    });
  };
  /** The words of the form whose own button was pressed. */
  const words = (apply: Doing, cancel: Doing) =>
    busy &&
    (doing === apply ? "Applying…" : doing === cancel ? "Cancelling…" : false);
  /** The control that was pressed is gone, so the focus goes to what this says. */
  function settle(words: string) {
    setMessage(words);
    moves.current = true;
  }
  // Only once the words are there. Without any, nothing here can take the focus.
  useEffect(() => {
    if (!message || !moves.current) return;
    moves.current = false;
    said.current?.focus();
  }, [message]);

  const check = () =>
    act("check", async () => {
      const result = await write<Reply<"PageCheck">>(
        base + "/refresh",
        "POST",
        {},
      );
      if (!result) return;
      const { outcome, preview } = result;
      if (outcome === "proposed" && result.import && preview) {
        setPage((before) => kept({ import: result.import!, preview }, before));
        return settle("The web page changed. Choose what to take over.");
      }
      setPage(null);
      setMessage(
        outcome === "unchanged"
          ? "The web page is still the same."
          : "The web page changed, but not this recipe.",
      );
    });

  const apply = (
    { proposal, choices }: Open<Proposal>,
    what: "apply" | "applyAgain",
    done: () => void,
  ) =>
    act(what, async () => {
      const { fields, base_revision } = proposal.preview;
      try {
        const result = await write<Reply<"MergedImport">>(
          "/imports/" + proposal.import.id + "/merge",
          "POST",
          {
            ...{ draft_id: proposal.import.draft_id, base_revision },
            choices: Object.fromEntries(
              fields.map((each) => [each.field, chosen(each, choices)]),
            ),
          },
        );
        if (!result) return;
        done();
        settle(
          result.outcome === "merged"
            ? "The changes are in your recipe, as a new version."
            : "Your recipe stays as it was.",
        );
        if (result.recipe) onChange(result.recipe as Recipe);
      } catch (e) {
        const why = whyRefused(e);
        if (why?.stale) onRefresh();
        let loaded = true;
        // A closed or blocked proposal reads differently once reloaded, too.
        if (
          why?.stale ||
          why?.code === "already_closed" ||
          why?.code === "blocked"
        )
          await load().then(adopt, () => {
            loaded = false;
          });
        if (why?.code === "recipe_changed")
          throw new Error(
            "Someone changed this recipe meanwhile, so nothing was applied. Your choices are kept. " +
              (loaded
                ? "This compares with their version."
                : "Their version could not load yet, so this still compares with the old one."),
          );
        throw e;
      }
    });

  const cancel = (
    { proposal }: Open<Proposal>,
    what: "cancel" | "cancelAgain",
    done: () => void,
  ) =>
    act(what, async () => {
      const rejected = await write(
        "/imports/" + proposal.import.id + "/reject",
        "POST",
        { draft_id: proposal.import.draft_id },
      );
      if (!rejected) return;
      done();
      settle("Cancelled. Your recipe stays as it was.");
    });

  async function readAgain(result: Regenerated) {
    setError("");
    setMessage(
      result.outcome === "proposed"
        ? "Extraction regenerated. Review the proposal."
        : "The current extractor reads the saved source the same way.",
    );
    try {
      adopt(await load());
    } catch (e) {
      setError(failedWords(e));
    }
  }

  return (
    <div className="grid justify-items-start gap-4">
      <p>
        This fetches the web page that the recipe came from. Nothing in your
        recipe changes until you decide.
      </p>
      {!page && (
        <Button
          busy={busy && doing === "check" && "Checking…"}
          disabled={busy}
          onClick={check}
        >
          Check the web page
        </Button>
      )}
      <div ref={said} role="status" tabIndex={-1} className="empty:hidden">
        {message && <p className="font-semibold">{message}</p>}
      </div>
      {error && <Problem>{error}</Problem>}
      {page && (
        <div className="w-full">
          <SourceChanges
            fields={page.proposal.preview.fields}
            choices={page.choices}
            onChoose={(choices) => setPage({ ...page, choices })}
            busy={words("apply", "cancel")}
            waits={busy && !words("apply", "cancel")}
            onApply={() => apply(page, "apply", () => setPage(null))}
            onCancel={() => cancel(page, "cancel", () => setPage(null))}
          />
        </div>
      )}
      {dev && recipe.source_import_id && (
        <RegenerateStage
          // A preview of an earlier recipe revision, and its late replies, are dropped.
          key={recipe.revision_id}
          importId={recipe.source_import_id}
          stage="extraction"
          onRegenerated={(result) => void readAgain(result)}
        />
      )}
      {dev && regenerated && (
        <div className="w-full">
          <RegeneratedChanges
            fields={regenerated.proposal.preview.fields}
            blocked={regenerated.proposal.blocked_reason}
            choices={regenerated.choices}
            onChoose={(choices) => setRegenerated({ ...regenerated, choices })}
            busy={words("applyAgain", "cancelAgain")}
            waits={busy && !words("applyAgain", "cancelAgain")}
            onApply={() =>
              apply(regenerated, "applyAgain", () => setRegenerated(null))
            }
            onCancel={() =>
              cancel(regenerated, "cancelAgain", () => setRegenerated(null))
            }
          />
        </div>
      )}
    </div>
  );
}
