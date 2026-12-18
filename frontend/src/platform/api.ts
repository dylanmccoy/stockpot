export type Group = { id: string | null; title: string };
export type Line = { id: string | null; text: string; group?: string | null; unresolved?: boolean; optional?: boolean };
export type Document = {
  version: 1;
  title: string;
  ingredient_groups?: Group[];
  ingredients: Line[];
  instruction_groups?: Group[];
  steps: Line[];
};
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
