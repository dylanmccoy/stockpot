export type DraftConflict = { label: string; local: string; remote: string };

export function mergeValue<T>(base: T, local: T, remote: T, label: string, conflicts: DraftConflict[],
  describe: (value: T) => string = value => String(value)): T {
  const equal = (a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  conflicts.push({ label, local: describe(local), remote: describe(remote) });
  return local;
}

export function mergeChecks(base: string[], local: string[], remote: string[]): string[] {
  return [...new Set([...base, ...local, ...remote])].filter(id =>
    local.includes(id) !== base.includes(id) ? local.includes(id) : remote.includes(id));
}
