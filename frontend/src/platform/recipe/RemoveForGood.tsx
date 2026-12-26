import {
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import type { Recipe, Reply } from "../api";
import { failedWords } from "../finish/words";
import { useMode } from "../mode";
import { counted } from "../namespaces";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { Close, Dialog } from "../parts/Dialog";
import { Problem, Section } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { savedDay, savedOn } from "./savedOn";
import { listed } from "./shoppingWords";

type Preview = Reply<"RemovalPreview">;
type Holding = Reply<"HoldingList">;
type Family = Array<Reply<"RelatedRecipe">>;
type Props = {
  recipe: Recipe;
  /** How many versions it has, and the recipes of its family by name. */
  versions: number;
  related: Family;
  /** Reads the recipe again, because someone changed it. */
  onReload: () => void;
  /** It is removed. `already` when somebody else did that. */
  onRemoved: (already: boolean) => void;
};

/** The server has no such record any more. */
const isGone = (e: unknown) =>
  ["not_found", "removed"].includes(whyRefused(e)?.code ?? "");
const NO_ANSWER = "The server gave no answer, so";

/** Somebody else removed the recipe for good. */
export const Gone = ({ onOpen }: { onOpen: () => void }) => (
  <>
    <Problem>This recipe is gone already.</Problem>
    <Button className="justify-self-start" onClick={onOpen}>
      Open Recipes
    </Button>
  </>
);

/** Removes an archived recipe, after showing what goes with it and what is in the way. */
export function RemoveForGood(props: Props) {
  const { recipe } = props;
  /** What someone else did meanwhile. It stays when that changes the recipe. */
  const [news, setNews] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const archived = !!recipe.archived;
  // What was said before it went into the archive again is old.
  useEffect(() => {
    if (archived) setNews("");
  }, [archived]);
  return (
    <Section title="Remove for good" headingRef={title}>
      <div role="status" className="empty:hidden">
        {news && <p className="font-semibold">{news}</p>}
      </div>
      {recipe.archived ? (
        <Archived
          key={recipe.revision_id}
          {...props}
          onNews={setNews}
          title={() => title.current}
        />
      ) : (
        <p>
          Archive it first. An archived recipe can be removed for good here.
        </p>
      )}
    </Section>
  );
}

function Archived({
  recipe,
  versions,
  related,
  onReload,
  onRemoved,
  onNews,
  title,
}: Props & {
  onNews: (words: string) => void;
  /** The heading, for the focus once the control that had it is gone. */
  title: () => HTMLElement | null;
}) {
  const path = "/recipes/" + encodeURIComponent(recipe.id) + "/purge";
  const { state, data, error, again } = useLoad(async (read) => {
    try {
      return await read<Preview>(path + "/preview", {
        base_revision: recipe.revision_id,
      });
    } catch (e) {
      if (whyRefused(e)?.stale) onReload();
      throw e;
    }
  });
  const { write, run, busy, error: failed } = usePanelRequest();
  /** The preview that was ticked. Another one takes the tick away. */
  const [ticked, setTicked] = useState("");

  if (state === "missing") return <Gone onOpen={() => onRemoved(true)} />;
  if (state === "failed")
    return (
      <Failed
        title="What goes with it could not load."
        onRetry={() => void again()}
      >
        <p>{error}</p>
      </Failed>
    );
  if (!data) return <Loading words="Looking at what goes with it…" />;

  const held = !!data.blocked_reason;
  const sure = ticked === data.preview_digest;
  const remove = () =>
    run(async () => {
      onNews("");
      try {
        const done = await write(path, "POST", {
          base_revision: recipe.revision_id,
          preview_digest: data.preview_digest,
        });
        if (done) onRemoved(false);
      } catch (e) {
        if (isGone(e)) return onRemoved(true);
        if (!isFinal(e))
          throw new Error(
            `${NO_ANSWER} the recipe may be removed. Press “Remove for good” again to find out.`,
          );
        setTicked("");
        onNews(
          "Something changed meanwhile, so nothing was removed. Look again before you do.",
        );
        title()?.focus();
        // Someone may have taken it out of the archive, which leaves the preview as it was.
        onReload();
        if (whyRefused(e)?.code !== "recipe_changed") await again();
      }
    });
  return (
    <>
      {error && (
        <Failed
          title="This may be out of date, because it could not load again."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      <Part title="In the way">
        {held && (
          <InTheWay
            data={data}
            recipe={recipe}
            related={related}
            title={title}
            onChanged={(words) => {
              onNews(words);
              void again();
            }}
          />
        )}
      </Part>
      <Part title="What goes">{goes(data, versions)}</Part>
      <Part title="What stays">{stays(data)}</Part>
      {!held && (
        <Checkbox
          checked={sure}
          disabled={busy}
          onChange={(event) =>
            setTicked(event.target.checked ? data.preview_digest : "")
          }
        >
          I know that this cannot be undone
        </Checkbox>
      )}
      <Button
        look="danger"
        disabled={held || !sure}
        focusableWhenDisabled
        aria-describedby={held || !sure ? "why-not-removed" : undefined}
        busy={busy && "Removing…"}
        onClick={() => void remove()}
      >
        Remove for good
      </Button>
      {(held || !sure) && (
        <p id="why-not-removed" className="text-sm text-quiet">
          {held ? "First settle what is in the way." : "Tick the box first."}
        </p>
      )}
      {failed && <Problem>{failed}</Problem>}
    </>
  );
}

/** One of the three lists. It is left out when nothing is on it. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className="grid w-full gap-1">
      <h3 className="font-bold">{title}</h3>
      <ul className="grid list-disc gap-2 pl-5 wrap-anywhere">{children}</ul>
    </div>
  );
}

const lines = (words: Array<string | false | undefined>) =>
  words.filter(Boolean).map((each) => <li key={String(each)}>{each}</li>);

function goes(data: Preview, versions: number) {
  const {
    picture,
    planned_meal_count: planned = 0,
    abandoned_cook_session_count: dropped = 0,
    food_proposal_count: foods = 0,
    challenge_candidate_count: examples = 0,
    challenge_review_count: judged = 0,
    finished_prompt_exchange_count: finished = 0,
  } = data;
  return lines([
    versions === 1 ? "The recipe" : `The recipe with its ${versions} versions`,
    picture && (picture.kind === "photo" ? "Its photo" : "Its drawing"),
    planned > 0 && counted(planned, "planned meal"),
    dropped > 0 && counted(dropped, "dropped cook"),
    foods > 0 && counted(foods, "check") + " of its foods and measurements",
    examples > 0 && counted(examples, "saved example") + " of unknown wording",
    judged > 0 && counted(judged, "check") + " of that wording",
    finished > 0 &&
      counted(finished, "piece") + " of finished work on its diagram",
  ]);
}

function stays(data: Preview) {
  const {
    shopping_item_count: items = 0,
    preserved_imports: imports,
    preserved_image_count: pictures = [],
  } = data;
  const found = lines([
    items > 0 &&
      counted(items, "shopping item") +
        ", without " +
        (items === 1 ? "its" : "their") +
        " link to this recipe",
    imports.length > 0 &&
      counted(imports.length, "import") + " that it came from",
    pictures.length > 0 &&
      counted(pictures.length, "picture") +
        " that it was read from, until you remove " +
        (pictures.length === 1 ? "it" : "them"),
  ]);
  return found.length > 0 && found;
}

const recipePage = (id: string) => "/recipes/" + encodeURIComponent(id);
const InlineLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link
    to={to}
    className="inline-flex min-h-7 items-center font-semibold underline underline-offset-4"
  >
    {children}
  </Link>
);

/** Everything that keeps the recipe, with what to do about it. */
function InTheWay({
  data,
  recipe,
  related,
  title,
  onChanged,
}: {
  data: Preview;
  recipe: Recipe;
  related: Family;
  title: () => HTMLElement | null;
  onChanged: (news: string) => void;
}) {
  const { dev, waiting } = useMode();
  const {
    dependent_cook_session_count: cooking = 0,
    dependent_cook_record_count: cooked = 0,
    dependent_cook_review_count: reviews = 0,
    dependent_cooking_plan_count: plans = 0,
    dependent_engineering_conversion_count: drafts = 0,
    private_grocery_list_count: others = 0,
  } = data;
  const work = drafts + data.dependent_prompt_exchanges.length;
  const items = [
    cooking > 0 && (
      <>
        {counted(cooking, "cook")} going on. Drop{" "}
        {cooking === 1 ? "it" : "them"} in the bar at the bottom. Once a cook is
        recorded, the recipe stays for good.
      </>
    ),
    cooked > 0 && (
      <>
        {counted(cooked, "recorded cook")}. The recipe stays in the archive, and
        nothing can change that.
      </>
    ),
    reviews > 0 && (
      <>
        {counted(reviews, "unfinished review")} of a cook. Whoever started it
        discards it in{" "}
        <InlineLink to={recipePage(recipe.id) + "/cooks"}>
          Past cooks
        </InlineLink>
        . The one of a cook that is going on goes when that is dropped.
      </>
    ),
    plans > 0 && (
      <>
        {counted(plans, "saved cooking plan")}
        {data.dependent_recipes?.length
          ? ", of this recipe or of one that uses it. Open “Change what I use” in the “…” menu of that recipe, unarchived,"
          : ". Unarchive the recipe, open “Change what I use” in its “…” menu"}{" "}
        and press “Go back to the recipe” under “More”. Each cook does that for
        their own.
      </>
    ),
    ...data.variants.map((id) => (
      <Fragment key={"variant " + id}>
        The variant{" "}
        <InlineLink to={recipePage(id)}>
          {related.find((each) => each.id === id)?.title ?? "of this recipe"}
        </InlineLink>
        . Remove it for good first.
      </Fragment>
    )),
    ...(data.dependent_recipes ?? []).map(({ id, title: name, current }) => (
      <Fragment key={"uses " + id}>
        <InlineLink to={recipePage(id)}>{name}</InlineLink>{" "}
        {current ? "links to it" : "linked to it in an earlier version"}. Its
        history needs this recipe, so it has to be removed for good first.
      </Fragment>
    )),
    ...(data.dependent_meals ?? []).map(({ id, name }) => (
      <Fragment key={"meal " + id}>
        The saved meal{" "}
        <InlineLink to={"/meals/" + encodeURIComponent(id)}>{name}</InlineLink>.
        Change or delete it in Meals.
      </Fragment>
    )),
    work > 0 && (
      <>
        {counted(work, "piece")} of open work on its diagram. Unarchive the
        recipe, then finish or cancel it under “Convert to engineering” in the
        “…” menu.
        {!dev &&
          !waiting &&
          " That is one of the technical tools. Dev mode in Settings shows them."}
      </>
    ),
    ...(data.grocery_lists ?? []).map((list) => (
      <OldList
        key={"list " + list.id}
        list={list}
        title={title}
        onChanged={onChanged}
      />
    )),
    others > 0 && (
      <>
        {counted(others, "old grocery list")} of someone else. Whoever made{" "}
        {others === 1 ? "it" : "them"} can remove {others === 1 ? "it" : "them"}{" "}
        on this page.
      </>
    ),
  ].filter(Boolean);
  return items.length ? (
    items.map((item, i) => (
      <li key={(isValidElement(item) && item.key) || i}>{item}</li>
    ))
  ) : (
    <li>{data.blocked_reason}.</li>
  );
}

/** One old grocery list, which nothing else can remove any more. */
function OldList({
  list,
  title,
  onChanged,
}: {
  list: Holding;
  title: () => HTMLElement | null;
  onChanged: (news: string) => void;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [asking, setAsking] = useState(false);
  /** The button goes too, so the focus goes to the heading. */
  const settled = useRef(false);
  const { meal } = list;
  const what = meal
    ? meal.name
      ? `the dinner “${meal.name}”`
      : listed(meal.dish_titles)
    : "this recipe";
  const words = `The old grocery list for ${what}, made on ${savedDay(list.created_at)}.`;
  if (list.received)
    return (
      <>
        {words} What was bought with it is part of the stock history, so the
        list stays, and the recipe stays in the archive.
      </>
    );
  const remove = () =>
    run(async () => {
      try {
        const done = await write(
          "/groceries/" + encodeURIComponent(list.id),
          "DELETE",
          { version: list.version },
        );
        if (!done) return;
        settled.current = true;
        setAsking(false);
        say("Old grocery list removed");
        onChanged("");
      } catch (e) {
        if (!isFinal(e))
          throw new Error(
            `${NO_ANSWER} the list may be removed. Press “Remove the old list” again to find out.`,
          );
        const why = whyRefused(e);
        settled.current = true;
        setAsking(false);
        onChanged(
          isGone(e)
            ? "That list was gone already."
            : why?.stale
              ? "That list changed meanwhile, so it was not removed."
              : failedWords(e),
        );
      }
    });
  return (
    <>
      <span className="block">{words}</span>
      <Dialog
        open={asking}
        onOpenChange={(open) => !busy && setAsking(open)}
        trigger={
          <Button
            className="mt-1"
            aria-label={`Remove the old list for ${what}, made on ${savedOn(list.created_at)}`}
          >
            Remove the old list
          </Button>
        }
        returnTo={() => (settled.current ? title() : null)}
        title="Remove this old grocery list?"
        description={`${words} This cannot be undone. Shopping stays as it is.`}
        actions={
          <>
            <Close>
              <Button disabled={busy}>Keep it</Button>
            </Close>
            <Button
              look="danger"
              busy={busy && "Removing…"}
              onClick={() => void remove()}
            >
              Remove the old list
            </Button>
          </>
        }
      >
        {error && <Problem>{error}</Problem>}
      </Dialog>
    </>
  );
}
