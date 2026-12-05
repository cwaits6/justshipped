// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import { z } from "zod";
import { fetchStory, type ShortcutClient, type Story } from "./api";

const ShortcutSourceSettings = z.object({
  /** Name of the env var holding a Shortcut API token. */
  token_env: z.string().min(1).default("SHORTCUT_API_TOKEN"),
  /**
   * The workspace's URL slug (`pebble` in `app.shortcut.com/pebble`). When set, a story link
   * counts only from this workspace; `sc-123` references count either way.
   */
  workspace: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, "Expected a workspace slug such as pebble")
    .optional(),
  /** The most stories looked up in one run; references past it are skipped with a warning. */
  max_tickets: z.number().int().min(1).max(500).default(50),
});
type ShortcutSourceSettings = z.infer<typeof ShortcutSourceSettings>;

/** A story reference (`sc-123`) and the id of the change that referenced it. */
export interface TicketReference {
  ref: string;
  changeId: string;
}

// `sc-123`, also inside brackets (`[sc-123]`) or a branch name (`cody/sc-123/streaks`).
const SC_REF = /(?<![A-Za-z0-9])sc-(\d{1,9})(?![A-Za-z0-9])/gi;
// A story link: `https://app.shortcut.com/<workspace>/story/<id>/<slug>`.
const STORY_URL = /(?<![\w.-])app\.shortcut\.com\/([A-Za-z0-9_-]+)\/story\/(\d{1,9})(?!\d)/gi;
const REF = /^sc-(\d{1,9})$/i;
const CONCURRENCY = 5;

/**
 * The story references a change names: `sc-123`, `[sc-123]`, and story links (only the
 * configured workspace's, when one is set). Lower-case `sc-<n>`, without repeats, in order.
 */
export function ticketRefs(
  change: Pick<CollectedChange, "title"> & Partial<Pick<CollectedChange, "body" | "hints">>,
  settings: Pick<ShortcutSourceSettings, "workspace">,
): string[] {
  const text = [change.title, change.body ?? "", ...(change.hints?.ticketRefs ?? [])].join("\n");
  const found: { index: number; id: number }[] = [];
  for (const match of text.matchAll(SC_REF)) {
    found.push({ index: match.index, id: Number(match[1]) });
  }
  const workspace = settings.workspace?.toLowerCase();
  for (const match of text.matchAll(STORY_URL)) {
    if (workspace !== undefined && match[1]?.toLowerCase() !== workspace) continue;
    found.push({ index: match.index, id: Number(match[2]) });
  }
  found.sort((a, b) => a.index - b.index);
  return [...new Set(found.filter(({ id }) => id > 0).map(({ id }) => `sc-${id}`))];
}

/**
 * Turns story references found in other sources' changes into ticket changes, each linked back
 * to the changes that referenced it. Stories Shortcut does not have are ignored. With no token
 * it warns and looks nothing up. Story text is untrusted data and is passed through unchanged.
 */
export async function resolveTickets(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  refs: readonly TicketReference[],
  settings: ShortcutSourceSettings,
): Promise<CollectedChange[]> {
  const wanted = new Map<number, Set<string>>();
  for (const { ref, changeId } of refs) {
    const match = REF.exec(ref.trim());
    const id = Number(match?.[1]);
    if (!Number.isSafeInteger(id) || id < 1) continue;
    wanted.set(id, (wanted.get(id) ?? new Set()).add(changeId));
  }
  if (wanted.size === 0) return [];

  const token = ctx.env(settings.token_env);
  if (!token) {
    ctx.logger.warn(
      `Shortcut stories are not looked up: set the ${settings.token_env} environment variable.`,
    );
    return [];
  }

  let ids = [...wanted.keys()];
  if (ids.length > settings.max_tickets) {
    ctx.logger.warn(
      `Shortcut: ${ids.length} stories are referenced; only the first ${settings.max_tickets} are looked up (max_tickets).`,
    );
    ids = ids.slice(0, settings.max_tickets);
  }
  const client: ShortcutClient = { token, tokenEnv: settings.token_env };
  const stories = await mapLimit(ids, CONCURRENCY, (id) => fetchStory(ctx, client, id));

  const changes: CollectedChange[] = [];
  ids.forEach((id, index) => {
    const story = stories[index];
    if (story === undefined || story.id !== id) return;
    changes.push(toChange(story, wanted.get(id) ?? new Set()));
  });
  ctx.logger.debug(`Shortcut: ${changes.length} of ${ids.length} referenced stories found.`);
  return changes;
}

const TYPES: Record<string, string> = { feature: "feat", bug: "fix", chore: "chore" };

function toChange(story: Story, changeIds: ReadonlySet<string>): CollectedChange {
  const change: CollectedChange = {
    id: `ticket:shortcut:sc-${story.id}`,
    source: "shortcut",
    title: story.name,
    url: story.app_url,
    labels: (story.labels ?? []).map((label) => label.name),
    paths: [],
    breaking: false,
    linked: [...changeIds],
    hints: { prNumbers: [], ticketRefs: [] },
  };
  if (story.description != null && story.description.trim() !== "") {
    change.body = story.description;
  }
  const type = TYPES[story.story_type ?? ""];
  if (type !== undefined) change.type = type;
  return change;
}

/** Maps in order with at most `limit` calls in flight; stops starting new ones after a failure. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Stories are found from references in other sources' changes, so `collect` has nothing to
 * return on its own: the pipeline calls `resolveTickets` with what `ticketRefs` found. It
 * claims the `SC` key, so a Jira or Linear `SC` project makes `sc-123` ambiguous and it is
 * looked up in neither.
 */
export const shortcutSource = defineSourcePlugin({
  id: "shortcut",
  kind: "source",
  version: "0.0.0",
  settings: ShortcutSourceSettings,
  collect: async () => [],
  resolveTickets,
  ticketRefs,
  ticketKeys: () => ["SC"],
});
