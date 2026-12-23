/** A recipe as `GET /recipes` lists it. */
export const listed = ({
  document,
  ...recipe
}: {
  id?: string;
  archived?: boolean;
  document: { title?: unknown; outputs?: unknown };
}) => ({
  archived: false,
  ...recipe,
  title: document.title,
  outputs: document.outputs ?? [],
  family_id: recipe.id,
  family_title: document.title,
});
