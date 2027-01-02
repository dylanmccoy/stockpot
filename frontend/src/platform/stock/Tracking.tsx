import { useState } from "react";
import type { Body, Reply } from "../api";
import { Button } from "../parts/Button";
import { Radio } from "../parts/Radio";
import { Problem } from "../parts/Section";
import { sentence } from "../recipes/words";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import { MODES, type StockedFood } from "./words";

type Mode = StockedFood["mode"];
type Preview = Reply<"TrackingPreview">;
type Asked = Body<"platform_app__stock_settings__Preview">;
/** Told of each food that is tracked another way now. */
export type Tracked = (foods: string[]) => void;

const INHERIT = "inherit";
const ORIGINS: Record<StockedFood["origin"], string> = {
  food: "Your household chose this for this food.",
  category: "Your household chose this for its kind of food.",
  manual: "You chose this in What it learned.",
  manual_category: "You chose this for its kind of food.",
  learned: "It follows what you chose before.",
  learned_category: "It follows what you chose for its kind of food.",
  curated: "The app chose this.",
  unknown: "Nobody chose this yet.",
};

/**
 * Asks what a choice would change, and saves it. The same press again repeats the same request.
 * `save` returns false if something changed since the preview. It then shows a new one.
 */
function useTracking(onTracked: Tracked) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [preview, setPreview] = useState<{ of: Asked; is: Preview } | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const look = async (asked: Asked) => {
    const is = await read<Preview>("/stock/settings/preview", asked);
    if (is) setPreview({ of: asked, is });
    return is;
  };
  const save = async (asked: Asked, shown: Preview) => {
    let saved = false;
    try {
      await write(
        "/stock/settings",
        "POST",
        {
          ...asked,
          preview_digest: shown.preview_digest,
        } satisfies Body<"SettingChange">,
        () => {
          saved = true;
        },
      );
    } catch (e) {
      if (!whyRefused(e)?.stale) throw e;
      await look(asked);
      setNotice(
        "Something changed meanwhile, so nothing was saved. Look again.",
      );
    }
    if (!saved) return;
    // Also once this is closed, because the page shows it too.
    setPreview(null);
    onTracked(
      shown.affected
        .filter(({ mode, next_mode }) => mode !== next_mode)
        .map(({ id }) => id),
    );
  };
  const act = (action: () => Promise<unknown>) =>
    run(async () => {
      setNotice("");
      await action();
    });
  const reset = () => {
    setPreview(null);
    setNotice("");
    setError("");
  };
  return { preview, notice, busy, error, look, save, act, reset };
}

function Changes({ of, is: preview }: { of: Asked; is: Preview }) {
  const moved = preview.affected.filter((f) => f.mode !== f.next_mode);
  const stay = preview.affected.filter(
    // The one that was asked about is no exception to itself.
    (f) => of.scope === "category" && f.overridden && f.mode === f.next_mode,
  );
  return (
    <>
      {!moved.length && <p>No food is tracked another way after this.</p>}
      {!!moved.length && (
        <ul aria-label="What changes" className="grid gap-1">
          {moved.map((f) => (
            <li key={f.id}>
              <b className="font-semibold">{f.name}</b>: {MODES[f.mode]} →{" "}
              {MODES[f.next_mode]}
              {f.balance_count > 0 &&
                ["quantity", "presence"].includes(f.next_mode) &&
                ". Needs a new count"}
            </li>
          ))}
        </ul>
      )}
      {!!stay.length && (
        <p>
          These have a setting of their own and stay:{" "}
          {stay.map(({ name }) => name).join(", ")}.
        </p>
      )}
    </>
  );
}

/** How one food or one kind of food is tracked, with what a choice changes before it is saved. */
export function Tracking({
  scope,
  target,
  mode,
  origin,
  waits = false,
  onTracked,
}: {
  scope: Asked["scope"];
  target: string;
  /** As it is now. Not known for a kind of food until a preview says it. */
  mode?: Mode;
  origin?: StockedFood["origin"];
  /** A change of its stock has no answer yet. It would be refused after this one. */
  waits?: boolean;
  onTracked: Tracked;
}) {
  const [choice, setChoice] = useState("");
  const tracking = useTracking((foods) => {
    setChoice("");
    onTracked(foods);
  });
  const { preview, notice, busy, error, look, save, act, reset } = tracking;
  const asked: Asked = {
    scope,
    target,
    mode: choice === INHERIT ? null : (choice as Mode),
  };
  const options = [
    ...Object.entries(MODES),
    [
      INHERIT,
      scope === "food" ? "As its kind of food" : "As the app does by itself",
    ],
  ];
  return (
    <div className="grid justify-items-start gap-3">
      {mode && origin && (
        <p>
          {MODES[mode]}. {ORIGINS[origin]}
        </p>
      )}
      <fieldset disabled={busy} className="grid">
        <legend className="font-semibold">Track it</legend>
        {options.map(([value, words]) => (
          <Radio
            key={value}
            name={"track-" + target}
            value={value}
            checked={choice === value}
            onChange={() => {
              reset();
              setChoice(value);
            }}
          >
            {words}
          </Radio>
        ))}
      </fieldset>
      {notice && (
        <p role="status" className="font-semibold">
          {notice}
        </p>
      )}
      {preview && <Changes {...preview} />}
      {!choice && (
        <p className="text-sm text-quiet">Choose how to track it first.</p>
      )}
      {waits && preview && <Waits />}
      <div className="flex flex-wrap gap-2">
        {preview ? (
          <>
            <Button
              look="main"
              disabled={waits}
              busy={busy && "Saving…"}
              onClick={() => void act(() => save(preview.of, preview.is))}
            >
              Confirm
            </Button>
            <Button disabled={busy} onClick={reset}>
              Leave it
            </Button>
          </>
        ) : (
          <Button
            disabled={!choice}
            busy={busy && "Looking…"}
            onClick={() => void act(() => look(asked))}
          >
            Show what changes
          </Button>
        )}
      </div>
      {error && <Problem>{sentence(error)}</Problem>}
    </div>
  );
}

const Waits = () => (
  <p className="text-sm text-quiet">Another change of it has no answer yet.</p>
);

/** Asks how to track a food that has no level or amount. One press saves it if nothing is lost by that. */
export function StartTracking({
  food,
  waits,
  offline = false,
  onTracked,
}: {
  food: StockedFood;
  waits: boolean;
  offline?: boolean;
  onTracked: Tracked;
}) {
  const { preview, notice, busy, error, look, save, act, reset } =
    useTracking(onTracked);
  const [going, setGoing] = useState<Mode | null>(null);
  const start = (mode: Mode) => {
    setGoing(mode);
    const asked: Asked = { scope: "food", target: food.id, mode };
    void act(async () => {
      // A press after a lost reply repeats the same request.
      const shown = preview?.of.mode === mode ? preview.is : await look(asked);
      const own = shown?.affected.find(({ id }) => id === food.id);
      if (shown && !own?.balance_count) await save(asked, shown);
    });
  };
  const asksFirst = preview?.is.affected.some((f) => f.balance_count > 0);
  return (
    <div className="grid justify-items-start gap-3">
      <p>
        {food.mode === "always"
          ? `The app takes it that you always have ${food.name}. To follow how much there is, choose how.`
          : `How do you want to track ${food.name}?`}
      </p>
      <div className="flex flex-wrap gap-2">
        {(["presence", "quantity"] as const).map((mode) => (
          <Button
            key={mode}
            disabled={waits || offline || (busy && going !== mode)}
            busy={busy && going === mode && "Saving…"}
            onClick={() => start(mode)}
          >
            {MODES[mode]}
          </Button>
        ))}
      </div>
      {waits && <Waits />}
      {notice && (
        <p role="status" className="font-semibold">
          {notice}
        </p>
      )}
      {asksFirst && preview && (
        <>
          <Changes {...preview} />
          <div className="flex flex-wrap gap-2">
            <Button
              look="main"
              disabled={waits || offline}
              busy={busy && "Saving…"}
              onClick={() => void act(() => save(preview.of, preview.is))}
            >
              Confirm
            </Button>
            <Button disabled={busy} onClick={reset}>
              Leave it
            </Button>
          </div>
        </>
      )}
      {error && <Problem>{sentence(error)}</Problem>}
    </div>
  );
}
