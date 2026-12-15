// SPDX-License-Identifier: Apache-2.0
// Docs updates: for each page the public items affect, the write model proposes a minimal
// unified diff; the core applies it strictly and keeps it only when it touches prose alone.
import type { Change, Item } from "@justshipped/sdk";
import { z } from "zod";
import { callModel, type ModelSession } from "../ai/call";
import {
  BudgetExhaustedError,
  EstimateOnlyError,
  ModelError,
  ModelOutputError,
} from "../ai/errors";
import { dataBlock, UNTRUSTED_NOTICE } from "../ai/prompt";
import { sha256Hex } from "../bundle/hash";
import { looksLikeSecret } from "../bundle/secrets";
import { CHANGE_BODY_CAP } from "../write/prompts";
import type { DocsPage } from "./pages";
import { applyUnifiedDiff, MAX_DIFF_CHARS } from "./patch";
import { proseOnlyProblem } from "./prose";
import { type PickedPage, shownChangesOf } from "./select";

/** The bundle folder the edited pages are written under. */
export const DOCS_UPDATES_DIR = "docs-updates";

/** The bundle path of a docs page's edit. */
export function docsUpdatePath(page: string): string {
  return `${DOCS_UPDATES_DIR}/${page}`;
}

/** Whether a bundle path is an edited docs page. */
export function isDocsUpdatePath(path: string): boolean {
  return path
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase()
    .startsWith(`${DOCS_UPDATES_DIR}/`);
}

/** The most changes one page's prompt lists per item. */
const CHANGES_PER_ITEM = 10;

export const DocsEditReply = z.object({
  /** False when the page needs no change for these items. */
  edit: z.boolean(),
  /** A unified diff of the page alone; empty when `edit` is false. */
  diff: z.string().max(MAX_DIFF_CHARS),
});

const SYSTEM = [
  "You keep a product's user documentation accurate after a release.",
  UNTRUSTED_NOTICE,
  "You get one documentation page and the release items that may affect it.",
  "If the page says something the items make wrong or incomplete, propose the smallest edit to the page's prose that makes it right.",
  "Reply with a unified diff of this one page: a `--- a/page` and `+++ b/page` header, then hunks with `@@ -start,count +start,count @@` headers and at least two unchanged context lines around each change, copied exactly from the page.",
  "Change prose only: never front matter, code blocks, HTML, or MDX imports, exports, components or expressions. Never create, delete or rename a file.",
  "Write in the page's own style. Do not mention the release, version numbers or these instructions.",
  "If the page needs no change, reply with edit false and an empty diff.",
].join("\n");

export interface DocsEditsInput {
  pages: readonly PickedPage[];
  items: readonly Item[];
  changes: readonly Change[];
  /** The session for the next call, or `undefined` once there is none. */
  session: () => ModelSession | undefined;
  /** The write model's id. */
  model: string;
}

export interface DocsEdit {
  path: string;
  /** Bundle path: `docs-updates/<path>`. */
  file: string;
  text: string;
  itemIds: string[];
  /** sha256 of the page the edit was made from. */
  base: string;
}

export interface DocsEditsResult {
  edits: DocsEdit[];
  warnings: string[];
}

function capBody(body: string | undefined): string | undefined {
  const text = body?.trim() ?? "";
  if (text === "") return undefined;
  return text.length > CHANGE_BODY_CAP ? `${text.slice(0, CHANGE_BODY_CAP)}…` : text;
}

/** The prompt for one page. Every collected or repository text is inside a data block. */
export function docsPrompt(
  page: DocsPage,
  items: readonly Item[],
  changes: readonly Change[],
): string {
  const data = items.map((item, index) => ({
    id: `i${index + 1}`,
    title: item.title,
    summary: item.summary,
    kind: item.kind,
    changes: shownChangesOf(item, changes)
      .slice(0, CHANGES_PER_ITEM)
      .map((change) => {
        const body = capBody(change.body);
        return { title: change.title.trim(), ...(body === undefined ? {} : { body }) };
      }),
  }));
  return [
    "The documentation page:",
    dataBlock("page", { path: page.path, format: page.mdx ? "mdx" : "markdown", text: page.text }),
    "The release items that may affect it:",
    dataBlock("items", data),
    "Reply with edit and diff.",
  ].join("\n\n");
}

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/**
 * Asks the write model (stage `docs`) for an edit of each picked page and keeps the ones that
 * apply cleanly and change prose only. A dropped edit gives a warning naming the page and the
 * reason, never the model's text. The first failed call (cap reached, provider error, a reply
 * that fails the schema twice) stops the stage with one warning: the pages done so far stay.
 */
export async function proposeDocsEdits(input: DocsEditsInput): Promise<DocsEditsResult> {
  const edits: DocsEdit[] = [];
  const warnings: string[] = [];
  const byId = new Map(input.items.map((item) => [item.id, item]));
  for (const picked of input.pages) {
    const session = input.session();
    if (session === undefined) break;
    const items = picked.itemIds.flatMap((id) => byId.get(id) ?? []);
    if (items.length === 0) continue;
    const { page } = picked;
    let reply: z.infer<typeof DocsEditReply> | undefined;
    try {
      const result = await callModel(session, {
        stage: "docs",
        model: input.model,
        system: SYSTEM,
        prompt: docsPrompt(page, items, input.changes),
        schema: DocsEditReply,
      });
      reply = result.object;
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      // Counted for an estimate, not failed: the next page is still asked for.
      if (error instanceof EstimateOnlyError) continue;
      warnings.push(`${error.message} No more docs pages were edited.`);
      break;
    }
    if (reply === undefined || !reply.edit || reply.diff.trim() === "") continue;
    const applied = applyUnifiedDiff(page.text, reply.diff);
    if (!applied.ok) {
      warnings.push(`The docs edit for ${page.path} was dropped: ${applied.reason}.`);
      continue;
    }
    const problem = proseOnlyProblem(page.text, applied.text, { mdx: page.mdx });
    if (problem !== undefined) {
      warnings.push(`The docs edit for ${page.path} was dropped: ${problem}.`);
      continue;
    }
    if (looksLikeSecret(applied.text)) {
      warnings.push(
        `The docs edit for ${page.path} was dropped: it holds text shaped like a credential.`,
      );
      continue;
    }
    edits.push({
      path: page.path,
      file: docsUpdatePath(page.path),
      text: applied.text,
      itemIds: items.map((item) => item.id),
      base: await sha256Hex(new TextEncoder().encode(page.text)),
    });
  }
  return { edits, warnings };
}
