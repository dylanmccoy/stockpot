import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cookingSessionsApi } from "../api/cookingSessions";
import type {
  CookingDish,
  CookingSession,
  SessionChange,
  SessionStart,
  IngredientSelections,
} from "../types";
import { formatAmount, formatQuantity } from "../lib/format";
import { Dialog } from "../components";
import { type TraceSelection } from "./EngineeringTable";
import { RecipeLayout } from "./RecipeLayout";
import styles from "./Cooking.module.css";
import { CookingSchedule } from "./CookingSchedule";
import { MealCompletionDialog } from "./MealCompletion";
import { PartialCompletionDialog } from "./PartialCompletion";
import { RecordingRecovery } from "./RecordingRecovery";
import { pendingRecordingIds, subscribeRecording } from "../api/recordingRetry";

function useWakeLock(active: boolean) {
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!active) return;
    let lock: WakeLockSentinel | null = null;
    let disposed = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible") return;
      if (!("wakeLock" in navigator)) {
        setUnavailable(true);
        return;
      }
      try {
        const acquired = await navigator.wakeLock.request("screen");
        if (disposed) await acquired.release();
        else {
          lock = acquired;
          setUnavailable(false);
        }
      } catch {
        if (!disposed) setUnavailable(true);
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", acquire);
      if (lock) void lock.release().catch(() => {});
    };
  }, [active]);
  return unavailable;
}

function SessionList() {
  const pending = useSyncExternalStore(
    subscribeRecording,
    () => pendingRecordingIds().join(","),
    () => "",
  );
  const query = useQuery({
    queryKey: ["cooking-sessions"],
    queryFn: ({ signal }) => cookingSessionsApi.list(signal),
  });
  return (
    <section className={styles.page}>
      <h1>Cooking sessions</h1>
      {pending && (
        <section>
          <h2>Pending recordings</h2>
          <ul>
            {pending.split(",").map((id) => (
              <li key={id}>
                <Link to={`/cooking/${id}`}>
                  Recover recording for session {id}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {query.isPending && <p role="status">Loading sessions…</p>}
      {query.isError && (
        <p role="alert">
          Could not load sessions.{" "}
          <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      )}
      {query.data &&
        (query.data.length ? (
          <ul>
            {query.data.map((session) => (
              <li key={session.id}>
                <Link to={`/cooking/${session.id}`}>
                  {session.snapshot.title}
                </Link>
                {" · "}
                {session.progress.status}
              </li>
            ))}
          </ul>
        ) : (
          <p>
            No active or paused sessions. Start cooking from a recipe or meal.
          </p>
        ))}
      <Link to="/">Browse recipes</Link>
    </section>
  );
}

function StartSession() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const recipe = Number(params.get("recipe"));
  const meal = Number(params.get("meal"));
  const multiplier = Number(params.get("multiplier") ?? 1);
  let selections: IngredientSelections = {};
  let valid = Number.isFinite(multiplier) && multiplier > 0;
  try {
    const value: unknown = JSON.parse(params.get("selections") ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value))
      valid = false;
    else selections = value as IngredientSelections;
  } catch {
    valid = false;
  }
  const source: SessionStart | null =
    Number.isInteger(recipe) && recipe > 0 && !meal
      ? { recipe_id: recipe, multiplier, selections }
      : Number.isInteger(meal) && meal > 0 && !recipe
        ? { meal_id: meal, multiplier }
        : null;
  const start = useMutation({
    mutationFn: () => cookingSessionsApi.start(source!),
    onSuccess: (session) =>
      navigate(`/cooking/${session.id}`, { replace: true }),
  });
  return (
    <section className={styles.page}>
      <h1>Start self-paced cooking</h1>
      <p>
        A snapshot of your selections will be saved. You can resume it on
        another signed-in device.
      </p>
      {!source || !valid ? (
        <p role="alert">Choose a valid recipe or meal first.</p>
      ) : (
        <button disabled={start.isPending} onClick={() => start.mutate()}>
          Start cooking
        </button>
      )}
      {start.isError && <p role="alert">{start.error.message}</p>}
      <p>
        <Link to="/cooking">View cooking sessions</Link>
      </p>
    </section>
  );
}

function remaining(deadline: string | null, now: number) {
  return deadline
    ? Math.max(0, Math.ceil((Date.parse(deadline) - now) / 1000))
    : 0;
}

function clockLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function ActionDetails({
  dish,
  step,
}: {
  dish: CookingDish;
  step: CookingDish["steps"][number];
}) {
  const action = step.action;
  if (!action) return null;
  const sourceName = (source: "ingredient" | "result", id: number) =>
    source === "ingredient"
      ? (dish.ingredients.find((row) => row.id === id)?.item ??
        `Ingredient ${id}`)
      : (dish.steps.find((row) => row.id === id)?.action?.output_name ??
        `Step ${id}`);
  return (
    <div className={styles.meta}>
      <p>
        {[
          action.label,
          ...action.equipment,
          action.temperature,
          action.active_minutes === null
            ? null
            : `${action.active_minutes} min active`,
          action.passive_minutes === null
            ? null
            : `${action.passive_minutes} min passive`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {action.output_name && (
        <p>
          Produces {action.output_name}
          {action.output_quantity !== null &&
            ` · ${formatQuantity(action.output_quantity, action.output_unit)} ${action.output_unit ?? ""}`}
        </p>
      )}
      {action.allocations.length > 0 && (
        <ul>
          {action.allocations.map((allocation) => (
            <li key={`${allocation.source}:${allocation.source_id}`}>
              {sourceName(allocation.source, allocation.source_id)} ·{" "}
              {allocation.mode === "amount"
                ? `${formatQuantity(allocation.amount, allocation.unit)} ${allocation.unit ?? ""}`
                : allocation.mode === "proportion"
                  ? `${formatQuantity(allocation.amount, null)} proportion`
                  : allocation.mode.replace("_", " ")}
            </li>
          ))}
        </ul>
      )}
      {action.input_step_ids.length > 0 && (
        <p>
          Uses{" "}
          {action.input_step_ids
            .map((id) => sourceName("result", id))
            .join(", ")}
        </p>
      )}
      {action.prerequisite_step_ids.length > 0 && (
        <p>
          After{" "}
          {action.prerequisite_step_ids
            .map((id) => dish.steps.findIndex((row) => row.id === id) + 1)
            .join(", ")}
        </p>
      )}
    </div>
  );
}

function snapshotTableRecipe(dish: CookingDish) {
  const ids = dish.steps.map((step) => step.id);
  const balances = (dish.source.allocation_balances ?? []).flatMap(
    (balance) => {
      if (!ids.includes(balance.step_id)) return [];
      if (balance.source === "result") {
        const original =
          dish.source.step_actions[
            dish.source.step_ids.indexOf(balance.source_id)
          ]?.output_quantity;
        const chosen = dish.steps.find((step) => step.id === balance.source_id)
          ?.action?.output_quantity;
        return ids.includes(balance.source_id)
          ? [
              {
                ...balance,
                remaining:
                  balance.remaining *
                  (original && chosen !== null && chosen !== undefined
                    ? chosen / original
                    : dish.multiplier),
              },
            ]
          : [];
      }
      const original = dish.source.ingredients.find(
        (row) => row.id === balance.source_id,
      );
      const chosen = dish.ingredients.find(
        (row) => row.id === balance.source_id,
      );
      if (!original?.quantity || !chosen || chosen.quantity === null) return [];
      return [
        {
          ...balance,
          remaining: (balance.remaining * chosen.quantity) / original.quantity,
          unit: chosen.unit,
        },
      ];
    },
  );
  return {
    ...dish.source,
    ingredients: dish.ingredients,
    steps: dish.steps.map((step) => step.text),
    step_ids: ids,
    step_actions: dish.steps.map((step) => step.action),
    allocation_balances: balances,
  };
}

function PreparedComponentsSection({
  snapshot,
  progress,
  active,
  disabled,
  onAct,
}: {
  snapshot: CookingSession["snapshot"];
  progress: CookingSession["progress"];
  active: boolean;
  disabled: boolean;
  onAct: (body: Omit<SessionChange, "revision">) => void;
}) {
  if (!snapshot.components?.length) return null;
  return (
    <section className={styles.dish}>
      <h2>Prepared components</h2>
      <ul>
        {snapshot.components.map((line) => {
          const recorded =
            progress.prepared_used?.includes(line.key) ||
            snapshot.recordable?.some(
              (component) =>
                component.stock_keys.includes(line.key) &&
                progress.recorded_components?.includes(component.key),
            );
          return (
            <li key={line.key}>
              <strong>{line.title}</strong> · Use {line.used} {line.unit} · Make{" "}
              {line.make} · Buy {line.purchase}
              {line.used > 0 &&
                (recorded ? (
                  <span> · Use recorded</span>
                ) : (
                  <button
                    disabled={!active || disabled}
                    onClick={() =>
                      onAct({ action: "prepared_use", item: line.key })
                    }
                  >
                    Record stock use
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TimersSection({
  timers,
  now,
  closed,
  active,
  disabled,
  onAct,
}: {
  timers: CookingSession["progress"]["timers"];
  now: number;
  closed: boolean;
  active: boolean;
  disabled: boolean;
  onAct: (body: Omit<SessionChange, "revision">) => void;
}) {
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState("5");
  return (
    <section className={styles.dish}>
      <h2>Timers</h2>
      {!closed && (
        <form
          className={styles.controls}
          onSubmit={(event) => {
            event.preventDefault();
            const seconds = Math.round(Number(minutes) * 60);
            if (
              label.trim() &&
              Number.isInteger(seconds) &&
              seconds > 0 &&
              seconds <= 604800
            )
              onAct({ action: "timer_start", label: label.trim(), seconds });
          }}
        >
          <label>
            Timer name{" "}
            <input
              required
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label>
            Minutes{" "}
            <input
              required
              type="number"
              min="0.02"
              max="10080"
              step="any"
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </label>
          <button disabled={!active || disabled} type="submit">
            Start timer
          </button>
        </form>
      )}
      <ul>
        {timers.map((timer) => {
          const seconds =
            timer.status === "paused"
              ? (timer.remaining_seconds ?? 0)
              : remaining(timer.deadline, now);
          return (
            <li key={timer.id}>
              <strong>{timer.label}</strong>
              {" · "}
              {timer.status === "running" && seconds === 0
                ? "Elapsed"
                : clockLabel(seconds)}
              {timer.status === "paused" && " (paused)"}
              {!closed && (
                <span className={styles.controls}>
                  <button
                    disabled={disabled}
                    onClick={() =>
                      onAct({
                        action:
                          timer.status === "running"
                            ? "timer_pause"
                            : "timer_resume",
                        timer_id: timer.id,
                      })
                    }
                  >
                    {timer.status === "running"
                      ? "Pause timer"
                      : "Resume timer"}
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() =>
                      onAct({ action: "timer_cancel", timer_id: timer.id })
                    }
                  >
                    Cancel timer
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SessionView({ id }: { id: number }) {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["cooking-session", id],
    queryFn: ({ signal }) => cookingSessionsApi.get(id, signal),
  });
  const [now, setNow] = useState(Date.now);
  const [recordingNotice, setRecordingNotice] = useState("");
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmPartial, setConfirmPartial] = useState(false);
  const [showEngineering, setShowEngineering] = useState(false);
  const [traceSelections, setTraceSelections] = useState<
    Record<number, TraceSelection | null>
  >({});
  const [pendingControl, setPendingControl] = useState<Omit<
    SessionChange,
    "revision"
  > | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterClose = useRef(false);
  useEffect(() => {
    setPendingControl(null);
    if (
      focusAfterClose.current &&
      (query.data?.progress.status === "abandoned" ||
        query.data?.progress.status === "completed")
    ) {
      heading.current?.focus();
      focusAfterClose.current = false;
    }
  }, [query.data]);
  const active = query.data?.progress.status === "active";
  const wakeUnavailable = useWakeLock(active);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);
  const change = useMutation({
    mutationFn: (body: Omit<SessionChange, "revision">) =>
      cookingSessionsApi.change(id, {
        ...body,
        revision: query.data!.revision,
      }),
    onError: () => setPendingControl(null),
    onSuccess: (session: CookingSession) => {
      if (session.progress.status === "abandoned")
        focusAfterClose.current = true;
      cache.setQueryData(["cooking-session", id], session);
      void cache.invalidateQueries({ queryKey: ["cooking-sessions"] });
      setConfirmAbandon(false);
    },
  });
  const act = (body: Omit<SessionChange, "revision">) => {
    if (["check", "uncheck", "guidance"].includes(body.action))
      setPendingControl(body);
    change.mutate(body);
  };
  if (query.isPending) return <p role="status">Loading session…</p>;
  if (query.isError || !query.data)
    return (
      <p role="alert">
        Could not load session.{" "}
        <button onClick={() => void query.refetch()}>Retry</button>
      </p>
    );
  const { snapshot } = query.data;
  const progress = { ...query.data.progress };
  if (pendingControl?.action === "guidance")
    progress.guidance = pendingControl.enabled ?? false;
  else if (pendingControl?.item) {
    const item = pendingControl.item;
    progress.checks =
      pendingControl.action === "check"
        ? [...progress.checks, item]
        : progress.checks.filter((entry) => entry !== item);
  }
  const closed =
    progress.status === "abandoned" || progress.status === "completed";
  const disabled = change.isPending || closed;
  const completionDialogProps = (close: () => void, focusHeading = false) => ({
    id,
    onClose: close,
    onConflict: (message: string) => {
      setRecordingNotice(message + " Session refreshed.");
      close();
      void query.refetch();
    },
    onRecorded: () => {
      setRecordingNotice("Recording saved.");
      if (focusHeading) focusAfterClose.current = true;
      close();
      void query.refetch();
    },
  });
  return (
    <section className={styles.page}>
      <p>
        <Link to="/cooking">All cooking sessions</Link>
      </p>
      <h1 ref={heading} tabIndex={-1}>
        {snapshot.title}
      </h1>
      <p role="status">Session {progress.status}</p>
      {recordingNotice && <p role="status">{recordingNotice}</p>}
      <RecordingRecovery
        id={id}
        onRecovered={() => {
          setRecordingNotice("Recording recovered.");
          heading.current?.focus();
          void query.refetch();
        }}
      />
      {wakeUnavailable && active && (
        <p>Screen wake lock is unavailable on this device.</p>
      )}
      {change.isError && (
        <div role="alert">
          <p>{change.error.message}</p>
          <button
            onClick={() => {
              change.reset();
              void query.refetch();
            }}
          >
            Reload session
          </button>
        </div>
      )}
      {!closed && (
        <div className={styles.controls}>
          <button
            disabled={disabled}
            onClick={() => act({ action: active ? "pause" : "resume" })}
          >
            {active ? "Pause session" : "Resume session"}
          </button>
          <label>
            <input
              type="checkbox"
              checked={progress.guidance}
              disabled={disabled}
              onChange={(event) =>
                act({ action: "guidance", enabled: event.target.checked })
              }
            />{" "}
            Track optional checks
          </label>
          <button disabled={disabled} onClick={() => setConfirmAbandon(true)}>
            Abandon session
          </button>
          <button
            disabled={disabled}
            onClick={() => {
              setRecordingNotice("");
              setConfirmPartial(true);
            }}
          >
            Record finished components
          </button>
          <button
            disabled={disabled}
            onClick={() => {
              setRecordingNotice("");
              setConfirmComplete(true);
            }}
          >
            Mark as cooked
          </button>
        </div>
      )}
      {confirmPartial && (
        <PartialCompletionDialog
          {...completionDialogProps(() => setConfirmPartial(false))}
        />
      )}
      {confirmComplete && (
        <MealCompletionDialog
          {...completionDialogProps(() => setConfirmComplete(false), true)}
        />
      )}
      <Dialog
        open={confirmAbandon}
        onClose={() => setConfirmAbandon(false)}
        title="Abandon cooking session"
      >
        <div className={styles.controls}>
          <p>
            Abandon this session? Recorded inventory use will remain recorded.
            Cooking history will stay unchanged.
          </p>
          <button
            disabled={disabled}
            onClick={() => act({ action: "abandon" })}
          >
            Confirm abandonment
          </button>
          <button onClick={() => setConfirmAbandon(false)}>Cancel</button>
        </div>
      </Dialog>
      <PreparedComponentsSection
        snapshot={snapshot}
        progress={progress}
        active={active}
        disabled={disabled}
        onAct={act}
      />
      {!closed && (
        <CookingSchedule
          schedule={query.data.schedule}
          dishes={snapshot.dishes}
          request={progress.schedule_request}
          timings={progress.task_timings}
          disabled={!active || disabled}
          onChange={act}
        />
      )}
      {snapshot.dishes.map((dish, dishIndex) => (
        <section key={dishIndex} className={styles.dish}>
          <h2>{dish.title}</h2>
          {progress.recorded_components?.includes(`dish:${dishIndex}`) && (
            <p role="status">Component recorded</p>
          )}
          {dish.component_parent_index !== null &&
            dish.component_parent_index !== undefined &&
            snapshot.dishes[dish.component_parent_index] && (
              <p>
                Linked preparation
                {dish.component_path
                  ? " · " + dish.component_path
                  : ""} for {snapshot.dishes[dish.component_parent_index].title}
              </p>
            )}
          <Link to={`/recipes/${dish.recipe_id}`}>Open current recipe</Link>
          {dish.steps.some((step) => step.action) && (
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={showEngineering}
                  onChange={(event) => setShowEngineering(event.target.checked)}
                />{" "}
                Show engineering view
              </label>
              {showEngineering && (
                <RecipeLayout
                  recipe={snapshotTableRecipe(dish)}
                  multiplier={1}
                  selection={traceSelections[dishIndex] ?? null}
                  onSelectionChange={(selection) =>
                    setTraceSelections((current) => ({
                      ...current,
                      [dishIndex]: selection,
                    }))
                  }
                  referenceScope={
                    snapshot.dishes.length > 1
                      ? String(dishIndex + 1)
                      : undefined
                  }
                  quantityLabel={(row, multiplier) =>
                    row.quantity === null
                      ? ""
                      : formatAmount(row.quantity * multiplier, row.unit)
                  }
                />
              )}
            </div>
          )}
          <h3>Ingredients</h3>
          <ul>
            {dish.ingredients.map((ingredient, index) => {
              const key = `${dishIndex}:ingredient:${index}`;
              const checked = progress.checks.includes(key);
              const text = [
                ingredient.quantity === null
                  ? "to taste"
                  : formatAmount(ingredient.quantity, ingredient.unit),
                ingredient.item,
                ingredient.note,
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li key={key}>
                  {progress.guidance ? (
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!active || disabled}
                        onChange={() =>
                          act({
                            action: checked ? "uncheck" : "check",
                            item: key,
                          })
                        }
                      />{" "}
                      {text}
                    </label>
                  ) : (
                    text
                  )}
                </li>
              );
            })}
          </ul>
          <h3>Instructions</h3>
          <ol>
            {dish.steps.map((step, index) => {
              const key = `${dishIndex}:step:${index}`;
              const checked = progress.checks.includes(key);
              return (
                <li key={key}>
                  {progress.guidance ? (
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!active || disabled}
                        onChange={() =>
                          act({
                            action: checked ? "uncheck" : "check",
                            item: key,
                          })
                        }
                      />{" "}
                      {step.text}
                    </label>
                  ) : (
                    step.text
                  )}
                  <ActionDetails dish={dish} step={step} />
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <TimersSection
        timers={progress.timers}
        now={now}
        closed={closed}
        active={active}
        disabled={disabled}
        onAct={act}
      />
    </section>
  );
}

export default function Cooking() {
  const { sessionId } = useParams();
  const [params] = useSearchParams();
  if (sessionId === "new") return <StartSession key={params.toString()} />;
  if (sessionId) {
    const id = Number(sessionId);
    if (!Number.isInteger(id) || id <= 0)
      return <p role="alert">Invalid session.</p>;
    return <SessionView key={id} id={id} />;
  }
  return <SessionList />;
}
