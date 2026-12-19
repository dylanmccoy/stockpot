export type Group = { id: string | null; title: string };
export type Line = {
  id: string | null;
  text: string;
  group?: string | null;
  unresolved?: boolean;
  optional?: boolean;
};
export type Document = {
  version: 1;
  title: string;
  ingredient_groups?: Group[];
  ingredients: Line[];
  instruction_groups?: Group[];
  steps: Line[];
};

export function groupTitle(
  doc: Document,
  field: "ingredients" | "steps",
  line: Line,
): string {
  if (!line.group) return "";
  const groupField =
    field === "ingredients" ? "ingredient_groups" : "instruction_groups";
  const match = (doc[groupField] ?? []).find((g) => g.id === line.group);
  return match?.title ?? "";
}

export function updateLineGroup(
  doc: Document,
  field: "ingredients" | "steps",
  index: number,
  rawTitle: string,
): Document {
  const groupField =
    field === "ingredients" ? "ingredient_groups" : "instruction_groups";
  const existingGroups = [...(doc[groupField] ?? [])];
  const trimmed = rawTitle.trim();
  let groupId: string | null = null;
  if (trimmed) {
    const match = existingGroups.find((g) => g.title === rawTitle);
    if (match?.id) {
      groupId = match.id;
    } else {
      groupId = `temp:${crypto.randomUUID()}`;
      existingGroups.push({ id: groupId, title: rawTitle });
    }
  }
  const updatedLines = doc[field].map((item, i) =>
    i === index ? { ...item, group: groupId } : item,
  );
  const usedIds = new Set(updatedLines.map((l) => l.group).filter(Boolean));
  const keptGroups = existingGroups.filter((g) => g.id && usedIds.has(g.id));
  return {
    ...doc,
    [groupField]: keptGroups,
    [field]: updatedLines,
  };
}
export type Recipe = {
  id: string;
  revision_id: string;
  source_import_id?: string;
  number: number;
  document: Document;
};

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  code?: string,
): Promise<T> {
  const token = sessionStorage.getItem("platform-token");
  const response = await fetch("/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(code ? { "X-Registration-Code": code } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok)
    throw new RequestError(
      response.status === 409
        ? "This recipe changed. Your edits are preserved. Reopen the latest version to continue."
        : typeof data.detail === "string"
          ? data.detail
          : "Request failed",
      response.status,
      data.detail,
    );
  return data as T;
}
