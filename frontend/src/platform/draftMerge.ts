export type DraftConflict = { label: string; local: string; remote: string };

/** A value as text, whatever order the server listed its keys in. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, part: unknown) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort())
      : part,
  );

export const sameValue = (a: unknown, b: unknown) =>
  canonical(a) === canonical(b);

export function mergeValue<T>(
  base: T,
  local: T,
  remote: T,
  label: string,
  conflicts: DraftConflict[],
  describe: (value: T) => string = (value) => String(value),
): T {
  if (sameValue(local, base)) return remote;
  if (sameValue(remote, base) || sameValue(local, remote)) return local;
  conflicts.push({ label, local: describe(local), remote: describe(remote) });
  return local;
}

export function mergeChecks(
  base: string[],
  local: string[],
  remote: string[],
): string[] {
  return [...new Set([...base, ...local, ...remote])].filter((id) =>
    local.includes(id) !== base.includes(id)
      ? local.includes(id)
      : remote.includes(id),
  );
}
