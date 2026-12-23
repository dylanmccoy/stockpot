import {
  useEngineeringRenderer,
  type EngineeringReadingProps,
} from "./EngineeringTable";

export function VerticalStages(props: EngineeringReadingProps) {
  const { scaled, scale } = props;
  const r = useEngineeringRenderer(props);
  if (!r.graph?.complete || !r.layout) return null;
  const stages = [...new Set(r.layout.actions.map((s) => s.column))].sort(
    (a, b) => a - b,
  );
  return (
    <section aria-label="Vertical phases" className="vertical-stages">
      <h3>Vertical phases</h3>
      {scaled && !props.scope && <p>Amounts for scale {scale ?? "1"}.</p>}
      {stages.map((column) => (
        <section
          key={column}
          aria-label={"Phase " + (column + 1)}
          className="vertical-stage"
        >
          <h4>Phase {column + 1}</h4>
          {r
            .layout!.actions.filter((s) => s.column === column)
            .flatMap((s) => s.actionIds)
            .map((id) => r.renderAction(id, true))}
        </section>
      ))}
      <section aria-label="Ingredients">
        <h4>Ingredients</h4>
        {r
          .layout!.rows.filter(
            (row) => row.ingredientId !== null || row.groupId,
          )
          .map((row) => (
            <div key={row.groupId ?? row.ingredientId}>
              {r.renderIngredientHeader(row)}
            </div>
          ))}
      </section>
      {r.renderLoose()}
    </section>
  );
}
