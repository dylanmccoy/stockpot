// Throwaway comparison: ?variant=table | vertical | traditional on /dev/recipe-prototype.
import { useEffect, useMemo, useState } from "react";
import { clock, dinner, dishes } from "./prototypeDinner";
import { useSearchParams } from "react-router-dom";
import { recipes, type Action } from "./prototypeRecipes";
import s from "./RecipePrototype.module.css";

const views = ["table", "vertical", "traditional"];
const names = ["Engineering table", "Vertical stages", "Traditional"];
const colors = {
  prep: "Prep",
  heat: "Heat",
  mix: "Combine",
  rest: "Rest",
  finish: "Finish",
};
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

export default function RecipePrototype() {
  const [params, setParams] = useSearchParams();
  const [portions, setPortions] = useState([4, 4, 4, 4]);
  const [ready, setReady] = useState("18:30");
  const [panel, setPanel] = useState("");
  const [saved, setSaved] = useState<
    Array<{ name: string; portions: number[]; ready: string }>
  >([]);
  const meal = useMemo(() => dinner(portions), [portions]);
  const examples = [...recipes, meal.recipe];
  const recipe =
    examples.find((r) => r.id === params.get("recipe")) ?? recipes[1];
  const isMeal = recipe === meal.recipe;
  const assemblyStage = isMeal ? 4 : 3;
  function resizeMeal(next: number[]) {
    clear();
    setPortions(next);
  }
  const [narrow, setNarrow] = useState(
    () => matchMedia("(max-width: 680px)").matches,
  );
  const requested = params.get("variant") ?? "";
  const view = views.includes(requested)
    ? requested
    : narrow
      ? "vertical"
      : "table";
  const [scale, setScale] = useState(1);
  const [picked, pick] = useState<number | null>(null);
  const [active, select] = useState<Action | null>(null);
  const [mono, setMono] = useState(false);
  const [large, setLarge] = useState(false);
  const [dark, setDark] = useState(false);
  const [kitchen, setKitchen] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [awake, setAwake] = useState(false);
  const [wakeError, setWakeError] = useState(false);
  const [lastFormat, setLastFormat] = useState(narrow ? "vertical" : "table");
  const { ingredients, actions, stages } = recipe;
  const replace = (text: string) =>
    text.replace("{water}", number.format(150 * scale) + " ml");
  const amount = (i: number) =>
    number.format(ingredients[i][1] * scale) + " " + ingredients[i][2];
  const matches = (a: Action) =>
    picked !== null && a.start <= picked && a.end >= picked;
  const related = (a: Action) =>
    a === active || (active?.link && a.link === active.link);
  function changeView(next: string) {
    if (next !== "traditional") setLastFormat(next);
    setParams({ recipe: recipe.id, variant: next }, { replace: true });
  }
  function cycle(delta: number) {
    changeView(
      views[(views.indexOf(view) + delta + views.length) % views.length],
    );
  }
  function clear() {
    pick(null);
    select(null);
  }
  useEffect(() => {
    const media = matchMedia("(max-width: 680px)");
    const resize = () => setNarrow(media.matches);
    media.addEventListener("change", resize);
    const exit = () => {
      if (!document.fullscreenElement) setKitchen(false);
    };
    document.addEventListener("fullscreenchange", exit);
    return () => {
      media.removeEventListener("change", resize);
      document.removeEventListener("fullscreenchange", exit);
    };
  }, []);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target as HTMLElement).closest(
          "input,textarea,select,[contenteditable=true],summary",
        )
      )
        return;
      if (e.key === "Escape") {
        clear();
        setKitchen(false);
      }
      if (
        !kitchen &&
        !(e.target as HTMLElement).matches('[role="region"]') &&
        ["ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        cycle(e.key === "ArrowRight" ? 1 : -1);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  useEffect(() => {
    if (!awake) return;
    let disposed = false;
    let lock: WakeLockSentinel | undefined;
    async function request() {
      if (document.hidden) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (disposed) void next.release();
        else lock = next;
      } catch {
        if (!disposed) {
          setWakeError(true);
          setAwake(false);
        }
      }
    }
    void request();
    document.addEventListener("visibilitychange", request);
    return () => {
      disposed = true;
      void lock?.release();
      document.removeEventListener("visibilitychange", request);
    };
  }, [awake]);
  function toggleKitchen() {
    if (kitchen && document.fullscreenElement) void document.exitFullscreen();
    else if (!kitchen)
      void document.documentElement.requestFullscreen?.().catch(() => {});
    setKitchen(!kitchen);
  }
  function ingredient(i: number) {
    return (
      <button
        key={i}
        className={s.ingredient}
        aria-pressed={picked === i}
        onClick={() => {
          select(null);
          pick(picked === i ? null : i);
        }}
      >
        <span>{ingredients[i][0]}</span>
        <b>{amount(i)}</b>
      </button>
    );
  }
  function action(a: Action, full = false) {
    return (
      <button
        key={a.label}
        className={s.action}
        data-kind={a.kind}
        aria-pressed={!!related(a) || matches(a)}
        onClick={() => {
          pick(null);
          select(active === a ? null : a);
        }}
      >
        {isMeal && (full || view === "vertical") && a.stage < assemblyStage && (
          <span>{meal.schedule.find((row) => row.action === a)?.dish}</span>
        )}
        <strong>
          {a.label} {a.link && <em>[{a.link}]</em>}
        </strong>
        <span>{replace(a.note)}</span>
        {full && <p>{replace(a.detail)}</p>}
      </button>
    );
  }
  function table(start: number, end: number, first: number, last: number) {
    const columns = stages.map((_, i) => i).slice(first, last);
    return (
      <div
        className={s.scroll}
        tabIndex={0}
        role="region"
        aria-label="Scrollable recipe table"
      >
        <table
          style={{
            minWidth:
              (narrow ? 146 : 225) + columns.length * (large ? 165 : 128),
          }}
        >
          <thead>
            <tr>
              <th>Ingredients</th>
              {columns.map((c) => (
                <th key={c}>{stages[c]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ingredients.map(
              (item, i) =>
                i >= start &&
                i <= end && (
                  <tr key={item[0] + i}>
                    <th scope="row">
                      {isMeal &&
                        !grouped &&
                        recipe.groups?.map(
                          ([name, from]) =>
                            from === i && (
                              <small className={s.dishName} key={name}>
                                {name}
                              </small>
                            ),
                        )}
                      {ingredient(i)}
                    </th>
                    {columns.map((c) => {
                      const a = actions.find(
                        (x) => x.stage === c && x.start <= i && x.end >= i,
                      );
                      if (!a)
                        return (
                          <td
                            key={c}
                            className={s.wait}
                            data-path={picked === i}
                          />
                        );
                      if (a.start !== i) return null;
                      return (
                        <td
                          key={c}
                          rowSpan={a.end - a.start + 1}
                          data-kind={a.kind}
                        >
                          {action(a)}
                        </td>
                      );
                    })}
                  </tr>
                ),
            )}
          </tbody>
        </table>
      </div>
    );
  }
  const steps = (
    <ol className={s.steps}>
      {actions.map((a) => (
        <li key={a.label}>{action(a, true)}</li>
      ))}
    </ol>
  );
  return (
    <main
      className={s.page}
      data-theme={dark ? "dark" : "light"}
      data-mono={mono}
      data-large={large}
      data-kitchen={kitchen}
    >
      <div className={s.wrap}>
        {!kitchen && (
          <header className={s.header}>
            <div className={s.brand}>
              <i />
              Recipe book
            </div>
            <nav>
              {examples.map((r) => (
                <button
                  key={r.id}
                  aria-pressed={r === recipe}
                  onClick={() => {
                    clear();
                    setScale(1);
                    setGrouped(false);
                    setPanel("");
                    setParams(
                      { recipe: r.id, variant: view },
                      { replace: true },
                    );
                  }}
                >
                  {r.tab}
                </button>
              ))}
            </nav>
            <button className={s.print} onClick={() => window.print()}>
              Print / PDF
            </button>
          </header>
        )}
        <section className={s.title}>
          <div>
            <h1>{recipe.title}</h1>
            <div className={s.meta}>
              <span>{recipe.time}</span> ·{" "}
              <span>
                {isMeal ? meal.totals.length : ingredients.length} ingredients
              </span>{" "}
              ·{" "}
              <span>
                {isMeal
                  ? meal.recipe.groups?.length + " dishes"
                  : "Serves " + recipe.serves * scale}
              </span>
            </div>
          </div>
          <div className={s.tools}>
            <div className={s.scale}>
              <button
                aria-label="Halve recipe"
                disabled={
                  isMeal ? portions.some((n) => n % 2 !== 0) : scale <= 0.5
                }
                onClick={() =>
                  isMeal
                    ? resizeMeal(portions.map((n) => n / 2))
                    : setScale(scale / 2)
                }
              >
                −
              </button>
              <b>
                {isMeal
                  ? portions[0] + (portions[0] === 1 ? " steak" : " steaks")
                  : scale + "×"}
              </b>
              <button
                aria-label="Double recipe"
                disabled={isMeal ? Math.max(...portions) > 8 : scale >= 4}
                onClick={() =>
                  isMeal
                    ? resizeMeal(portions.map((n) => n * 2))
                    : setScale(scale * 2)
                }
              >
                +
              </button>
            </div>
            <button className={s.kitchen} onClick={toggleKitchen}>
              {kitchen ? "Exit kitchen" : "Kitchen view"}
            </button>
          </div>
        </section>
        <div className={s.controls}>
          {!kitchen && (
            <div className={s.switches}>
              <div className={s.segment}>
                <button
                  aria-pressed={view !== "traditional"}
                  onClick={() =>
                    changeView(view === "traditional" ? lastFormat : view)
                  }
                >
                  Engineering
                </button>
                <button
                  aria-pressed={view === "traditional"}
                  onClick={() => changeView("traditional")}
                >
                  Traditional
                </button>
              </div>
              {view !== "traditional" && (
                <select
                  aria-label="Engineering layout"
                  value={view}
                  onChange={(e) => changeView(e.target.value)}
                >
                  <option value="table">Table</option>
                  <option value="vertical">Vertical</option>
                </select>
              )}
              {recipe.groups && view === "table" && (
                <button
                  aria-pressed={grouped}
                  onClick={() => setGrouped(!grouped)}
                >
                  {grouped
                    ? "Unified table"
                    : isMeal
                      ? "Group dishes"
                      : "Group components"}
                </button>
              )}
            </div>
          )}
          <details className={s.options}>
            <summary>Display</summary>
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={large}
                  onChange={() => setLarge(!large)}
                />{" "}
                Large text
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={mono}
                  onChange={() => setMono(!mono)}
                />{" "}
                Monochrome
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={dark}
                  onChange={() => setDark(!dark)}
                />{" "}
                Dark mode
              </label>
              {"wakeLock" in navigator && (
                <label>
                  <input
                    type="checkbox"
                    checked={awake}
                    onChange={() => {
                      setWakeError(false);
                      setAwake(!awake);
                    }}
                  />{" "}
                  Keep awake
                </label>
              )}
              {wakeError && <small>Screen wake lock unavailable.</small>}
            </div>
          </details>
        </div>
        {isMeal && !kitchen && (
          <section className={s.meal}>
            <div className={s.mealTabs}>
              {["Dishes", "Combined ingredients", "Schedule"].map((name) => (
                <button
                  key={name}
                  aria-expanded={panel === name}
                  onClick={() => setPanel(panel === name ? "" : name)}
                >
                  {name}
                </button>
              ))}
              <span>
                {clock(ready, meal.schedule[0].minutes)} → {ready}
              </span>
            </div>
            {panel === "Dishes" && (
              <div className={s.mealBody}>
                {dishes.map((dish, i) => (
                  <label key={dish.name}>
                    {dish.name}
                    <select
                      value={portions[i]}
                      onChange={(e) =>
                        resizeMeal(
                          portions.map((n, j) =>
                            i === j ? Number(e.target.value) : n,
                          ),
                        )
                      }
                    >
                      {Array.from({ length: 17 }, (_, n) => n)
                        .filter((n) => i !== 0 || n > 0)
                        .map((n) => (
                          <option key={n} value={n}>
                            {n === 0
                              ? "Omit"
                              : n === 1
                                ? "1 serving"
                                : n + " servings"}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(
                      new FormData(e.currentTarget).get("name"),
                    ).trim();
                    if (!name) return;
                    setSaved([
                      ...saved.filter((plan) => plan.name !== name),
                      { name, portions, ready },
                    ]);
                    e.currentTarget.reset();
                  }}
                >
                  <input
                    required
                    name="name"
                    placeholder="Meal name"
                    aria-label="Meal name"
                  />
                  <button>Save for this session</button>
                </form>
                {saved.length > 0 && (
                  <div>
                    Load meal{" "}
                    {saved.map((plan) => (
                      <button
                        key={plan.name}
                        onClick={() => {
                          resizeMeal(plan.portions);
                          setReady(plan.ready);
                        }}
                      >
                        {plan.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {panel === "Combined ingredients" && (
              <ul className={s.totals}>
                {meal.totals.map(([name, q, unit]) => (
                  <li key={name}>
                    {name}
                    <b>
                      {number.format(q)} {unit}
                    </b>
                  </li>
                ))}
              </ul>
            )}
            {panel === "Schedule" && (
              <div className={s.plan}>
                <label>
                  Ready by{" "}
                  <input
                    type="time"
                    value={ready}
                    onChange={(e) => {
                      if (e.target.value) setReady(e.target.value);
                    }}
                  />
                </label>
                <p>
                  Sample timing for one batch. Allow extra time for multiple
                  pans or batches.
                </p>
                <p>
                  {dishes
                    .filter((_, i) => portions[i])
                    .map((d) => d.equipment)
                    .join("  /  ")}
                </p>
                {meal.schedule.map(({ action: a, dish, minutes }) => (
                  <div key={a.label}>
                    <time>{clock(ready, minutes)}</time>
                    <span>{dish}</span>
                    <b>{a.label}</b>
                    <span>{a.note}</span>
                  </div>
                ))}
                <div>
                  <time>{ready}</time>
                  <b>Plate together</b>
                </div>
              </div>
            )}
          </section>
        )}
        {view !== "traditional" && !mono && (
          <div className={s.legend}>
            {Object.entries(colors)
              .filter(([key]) => actions.some((a) => a.kind === key))
              .map(([key, label]) => (
                <span key={key}>
                  <i data-kind={key} />
                  {label}
                </span>
              ))}
            {view === "table" && (
              <span>
                <i className={s.wait} />
                Waiting
              </span>
            )}
          </div>
        )}
        {view === "table" &&
          (grouped && recipe.groups ? (
            <>
              {recipe.groups.map(([name, from, to]) => (
                <details className={s.group} open key={name}>
                  <summary>{name}</summary>
                  {table(from, to, 0, assemblyStage)}
                </details>
              ))}
              <h2>Assembly</h2>
              <div className={s.assembly}>
                {actions
                  .filter((a) => a.stage >= assemblyStage)
                  .map((a) => action(a, true))}
              </div>
            </>
          ) : (
            table(0, ingredients.length - 1, 0, stages.length)
          ))}
        {view === "vertical" && (
          <div className={s.vertical}>
            {stages.map((stage, c) => (
              <section key={stage}>
                <h2>{stage}</h2>
                {actions
                  .filter((a) => a.stage === c)
                  .map((a) => (
                    <div key={a.label} className={s.pair}>
                      <div>
                        {ingredients.map((_, i) => {
                          if (i < a.start || i > a.end) return null;
                          const prior = actions
                            .filter(
                              (x) => x.stage < c && x.start <= i && x.end >= i,
                            )
                            .sort((x, y) => y.stage - x.stage)[0];
                          if (!prior) return ingredient(i);
                          return prior.start === i ? (
                            <button
                              className={s.source}
                              key={i}
                              onClick={() => {
                                pick(null);
                                select(prior);
                              }}
                            >
                              {prior.label} {prior.link && "[A]"}
                            </button>
                          ) : null;
                        })}
                      </div>
                      {action(a)}
                    </div>
                  ))}
              </section>
            ))}
          </div>
        )}
        {view === "traditional" && (
          <div className={s.traditional}>
            <section>
              <h2>Ingredients</h2>
              {isMeal
                ? recipe.groups?.map(([name, from, to]) => (
                    <div key={name}>
                      <h3>{name}</h3>
                      {ingredients.map(
                        (_, i) => i >= from && i <= to && ingredient(i),
                      )}
                    </div>
                  ))
                : ingredients.map((_, i) => ingredient(i))}
            </section>
            <section>
              <h2>Method</h2>
              {steps}
            </section>
          </div>
        )}
        {active || picked !== null ? (
          <aside className={s.info} aria-live="polite">
            <button onClick={clear} aria-label="Close details">
              ×
            </button>
            {active && (
              <>
                <b>{active.label}</b> · {replace(active.note)}
                <p>{replace(active.detail)}</p>
                {active.link &&
                  actions
                    .filter((a) => a !== active && a.link === active.link)
                    .map((a) => (
                      <button key={a.label} onClick={() => select(a)}>
                        [{a.link}] {a.label} →
                      </button>
                    ))}
              </>
            )}
            {picked !== null && (
              <>
                <b>{ingredients[picked][0]}</b>
                <p>
                  {actions
                    .filter(matches)
                    .sort((a, b) => a.stage - b.stage)
                    .map((a) => a.label)
                    .join(" → ")}
                </p>
              </>
            )}
          </aside>
        ) : (
          view !== "traditional" && (
            <p className={s.hint}>
              Select an ingredient to trace its path or a step for details.
              {actions.some((a) => a.link) &&
                " [A] links a reserved portion to its next use."}
            </p>
          )
        )}
      </div>
      {!kitchen && (
        <div className={s.bar}>
          <button aria-label="Previous layout" onClick={() => cycle(-1)}>
            ←
          </button>
          <span>{names[views.indexOf(view)]}</span>
          <button aria-label="Next layout" onClick={() => cycle(1)}>
            →
          </button>
        </div>
      )}
    </main>
  );
}
