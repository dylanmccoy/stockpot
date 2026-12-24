import { useLayoutEffect, useRef, useState } from "react";
import { useLoad } from "./pages/useLoad";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";

type Household = { version: number; dinner_at: string };
const PATH = "/preferences/household";
const same = (time: string) => time;

const clock = new Intl.DateTimeFormat(undefined, {
  timeStyle: "short",
  timeZone: "UTC",
});
const shown = (time: string) => clock.format(new Date(`2000-01-01T${time}Z`));

/** When this household usually eats. Whoever saves later is told and keeps what they typed. */
export function DinnerTime() {
  const { state, data, error, again, set } = useLoad((read) =>
    read<Household>(PATH),
  );
  const { write, run, busy, error: problem, setError } = usePanelRequest();
  const [empty, setEmpty] = useState(false);
  /** What the server said last. Only `send` learns it. */
  const [outcome, setOutcome] = useState<{ saved: string } | "refused" | null>(
    null,
  );
  const typed = useRef<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Save was pressed, and the form is gone while the last change is checked. */
  const pressed = useRef(false);
  const draft = useRecoverableDraft<Household, string>({
    scope: () => "household",
    revision: ({ version }) => String(version),
    value: ({ dinner_at }) => dinner_at,
    prepare: same,
    adopt: same,
    merge: same,
    send: async ({ id, revision, value }) => {
      try {
        const reply = await write<Household>(PATH, "PUT", {
          operation_id: id,
          version: Number(revision),
          dinner_at: value,
        });
        if (reply) setOutcome({ saved: reply.dinner_at });
        return reply;
      } catch (e) {
        if (whyRefused(e)?.stale) setOutcome("refused");
        throw e;
      }
    },
  });
  const { value, latest, changed, unconfirmed } = draft;
  typed.current = value;
  /** Someone else's time is saved, and which one is not known yet. */
  const unseen = outcome === "refused" && !!error && !latest;
  const saved = outcome && outcome !== "refused" ? outcome.saved : null;

  /** Shows the time the server has, beside one typed here that is not saved. */
  async function open(household: Household) {
    try {
      // Only this browser changed it, so there is nothing to choose.
      if (await draft.open(household)) draft.keep();
    } catch (e) {
      setError(errorText(e));
    }
  }
  useLayoutEffect(() => {
    if (!data) return;
    if (changed && !unconfirmed) {
      if (String(data.version) === draft.revision) return;
      if (value !== data.dinner_at) return draft.review(data);
    }
    void open(data);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const checking = value === null;
  useLayoutEffect(() => {
    if (checking || !pressed.current) return;
    pressed.current = false;
    // Someone may be typing in another field by now.
    if (document.activeElement === document.body) button.current?.focus();
  }, [checking]);

  const save = () =>
    run(async () => {
      setOutcome(null);
      if (!value) return setEmpty(true);
      try {
        let reply: Awaited<ReturnType<typeof draft.save>> = null;
        if (unconfirmed && latest) {
          // Whether it arrived comes first. Then the time typed since, unless a person must choose.
          pressed.current = true;
          if (await draft.open(latest)) {
            draft.keep();
            reply = await draft.save();
          }
        } else {
          if (latest) draft.keep();
          reply = await draft.save();
          if (!reply) return;
          draft.keep();
          // That was the earlier time, sent again. This press meant another one.
          if (reply.saved.dinner_at !== value && typed.current === value)
            reply = await draft.save();
        }
        if (reply?.edited) draft.keep();
        // An answer to a repeated save can be older than what the household has now.
        if (unconfirmed) await again();
        else if (reply) set(reply.saved);
      } catch (e) {
        if (!whyRefused(e)?.stale) throw e;
        await again();
      }
    });

  return (
    <Section title="Dinner time">
      <p>When your household usually eats. Everyone here shares it.</p>
      {state === "loading" && <Loading words="Loading the dinner time…" />}
      {state === "failed" && (
        <Failed
          title="The dinner time could not load."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      {data && value === null && <Loading words="Checking your last change…" />}
      {data && value !== null && (
        <form
          noValidate
          aria-label="Dinner time"
          className="grid w-full justify-items-start gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            label="We eat at"
            type="time"
            ref={field}
            value={value}
            error={empty && "Enter a time"}
            onChange={(e) => {
              setEmpty(false);
              if (saved) setOutcome(null);
              setError("");
              draft.change(e.target.value);
            }}
          />
          {latest && !unconfirmed && (
            <Card
              role="alert"
              tone="notice"
              className="grid w-full justify-items-start gap-3 p-4"
            >
              <p>
                Someone changed it to {shown(latest.dinner_at)}. Save to use{" "}
                {value ? shown(value) : "your time"} instead.
              </p>
              <Button
                disabled={busy}
                onClick={() => {
                  setOutcome(null);
                  draft.start(latest);
                  // This button is about to go.
                  field.current?.focus();
                }}
              >
                Use {shown(latest.dinner_at)}
              </Button>
            </Card>
          )}
          <Button
            type="submit"
            busy={busy && "Saving…"}
            ref={button}
            disabled={!changed && !latest && !unconfirmed && !unseen}
            focusableWhenDisabled
          >
            Save dinner time
          </Button>
          {!busy && unconfirmed && (
            <Problem>
              The app does not know whether this was saved. Press “Save dinner
              time” again.
            </Problem>
          )}
          {!busy && !unconfirmed && (problem || error) && (
            <Problem>
              {unseen
                ? `Someone changed the dinner time, so yours was not saved. The new time could not load. ${error}`
                : problem || error}
            </Problem>
          )}
          <p role="status" className="empty:hidden">
            {outcome === "refused" &&
              !(busy || latest || unconfirmed || changed || error) &&
              `Someone already changed it to ${shown(value)}.`}
            {saved &&
              !(busy || latest || unconfirmed) &&
              (changed
                ? `${shown(saved)} was saved, but not what you typed since.`
                : saved === value
                  ? "Saved."
                  : `${shown(saved)} was saved. Then someone changed it to ${shown(value)}.`)}
          </p>
        </form>
      )}
    </Section>
  );
}
