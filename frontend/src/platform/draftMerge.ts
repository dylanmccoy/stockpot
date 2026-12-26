/** A value as text, whatever order the server listed its keys in. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, part: unknown) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort())
      : part,
  );

export const sameValue = (a: unknown, b: unknown) =>
  canonical(a) === canonical(b);

/**
 * Two versions of one value. `local` counts if it differs from any of `bases`, the versions that its
 * edits can have started from. `both` says that the other side changed it too, to something else.
 */
export function mergeValue<T>(
  bases: T[],
  local: T,
  remote: T,
  plain: (value: T) => unknown = (value) => value,
): { value: T; both: boolean } {
  const same = (a: T, b: T) => sameValue(plain(a), plain(b));
  if (bases.every((base) => same(base, local)))
    return { value: remote, both: false };
  return {
    value: local,
    both: !same(local, remote) && !bases.every((base) => same(base, remote)),
  };
}

export function mergeChecks(
  bases: string[][],
  local: string[],
  remote: string[],
): string[] {
  return [...new Set([...bases.flat(), ...local, ...remote])].filter((id) =>
    bases.some((base) => local.includes(id) !== base.includes(id))
      ? local.includes(id)
      : remote.includes(id),
  );
}
