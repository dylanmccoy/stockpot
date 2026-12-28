import { RequestError, type Reply } from "../api";
import { asImport, isImage, pathOf, readSaved } from "../images/image";
import type { PendingSave } from "../useRecoverableDraft";
import { whyRefused, type usePanelRequest } from "../usePanelRequest";
import type { Draft, Import } from "./draft";

type Ask = Pick<ReturnType<typeof usePanelRequest>, "read" | "write">;
type Asks = {
  path: string;
  /** Names the copy of the edits that this tab keeps. */
  scope: string;
  look: (read: Ask["read"]) => Promise<Import | null>;
  save: (
    write: Ask["write"],
    save: PendingSave<Draft>,
    item: Import,
  ) => Promise<Import | null>;
  /** Whether the server refused because it has something newer, so that reading it says why. */
  moved: (e: unknown) => boolean;
  /** What a refusal says here, if not the server's own words. */
  explained: (e: unknown) => unknown;
};

const ofImport = (id: string): Asks => {
  const path = "/imports/" + id;
  return {
    path,
    scope: "import-review:" + id,
    look: (read) => read<Import>(path),
    save(write, { id: key, revision, value }) {
      const { document, sent, chat } = value;
      const body = { operation_id: key, draft_id: revision, document };
      return sent
        ? write<Import>(path + "/approve", "POST", {
            ...body,
            doubts: sent,
            ...(chat && { chat_answer: chat.text }),
          })
        : write<Import>(path, "PUT", body);
    },
    moved: (e) =>
      ["import_changed", "already_closed"].includes(whyRefused(e)?.code ?? ""),
    explained: (e) => e,
  };
};

/** The text of an image has a version in place of a draft, and no edits are kept on the server. */
const ofImage = (id: string): Asks => {
  const path = pathOf(id);
  return {
    path,
    scope: "image-review:" + id,
    async look(read) {
      const saved = await readSaved(read, id);
      return saved && asImport(saved);
    },
    async save(write, { id: key, revision, value }, item) {
      const { document, sent } = value;
      const done = await write<Reply<"ApprovedImage">>(
        path + "/approve",
        "POST",
        {
          operation_id: key,
          version: Number(revision),
          document,
          doubts: sent ?? [],
        },
      );
      // The reply names only the recipe, which is what was sent.
      return (
        done && {
          ...item,
          state: done.state,
          draft_id: String(done.version),
          recipe_id: done.recipe_id,
          recipe_removed: false,
          document,
        }
      );
    },
    // It is blocked once the recipe that was made of it is gone.
    moved: (e) =>
      ["transcript_changed", "already_closed", "blocked"].includes(
        whyRefused(e)?.code ?? "",
      ),
    explained: (e) =>
      e instanceof RequestError && e.status === 404
        ? new Error(
            "This image was removed on another device. Your edits are still here, so copy what you need.",
          )
        : e,
  };
};

export const asksFor = (item: Import) =>
  isImage(item) ? ofImage(item.id) : ofImport(item.id);
