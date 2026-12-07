// SPDX-License-Identifier: Apache-2.0
import { type Change, type Config, Importance, type Item, ItemKind } from "@justshipped/sdk";
import { z } from "zod";
import {
  attachTickets,
  compareItems,
  type Grouped,
  groupWithoutAi,
  isListed,
  isTicketChange,
  itemTitle,
} from "../generate/group";
import { callModel } from "./call";
import {
  type AiStageOptions,
  DIFF_NOTICE,
  excludedPathMatcher,
  isModelFailure,
  promptChange,
} from "./classify";
import { carrying } from "./diffs";
import { dataBlock, UNTRUSTED_NOTICE } from "./prompt";

export interface AiGrouped extends Grouped {
  warnings: string[];
}

const Group = z.object({
  changeIds: z.array(z.string()),
  kind: ItemKind,
  importance: Importance,
  // A default keeps the key required in the schema a provider is sent (some refuse an
  // optional key) while a reply without it still parses.
  screenshot: z.object({ route: z.string() }).nullable().default(null),
});
const GroupReply = z.object({ groups: z.array(Group) });
/** With configured flows, a group may also name one by id: an id only, never a step. */
const GroupReplyWithDemo = z.object({
  groups: z.array(Group.extend({ demo: z.object({ flow: z.string() }).nullable().default(null) })),
});
type GroupDraft = z.infer<typeof Group> & { demo?: { flow: string } | null };

const SYSTEM_LINES = [
  "You group the public changes in a software release into items for its release notes.",
  "Changes that describe one user-visible feature or fix belong in one group; a change that stands alone is a group of one.",
  "Put every change id in exactly one group.",
  'Give each group a kind ("new", "improved" or "fixed") and an importance from 1 (barely noticeable) to 5 (the headline of the release).',
  'Set "screenshot" to null, except for a group of importance 3 or higher whose changes clearly name one page of the app\'s UI: then set its "route" to that page\'s URL path, starting with "/".',
];

/**
 * The system prompt. With configured flows (trusted config, written by the owner), it lists
 * their ids and descriptions so the model may name the one that shows a group, or none.
 * With `model.send_diffs`, it also says what a diff is.
 */
function systemFor(config: Config, withDiffs: boolean): string {
  const flows = config.outputs.demos.flows;
  const lines = [...SYSTEM_LINES];
  if (flows.length > 0) {
    lines.push(
      'Set "demo" to null, except for a group whose changes clearly add or change what one of these recorded demos shows: then set its "flow" to that demo\'s id. Only these ids are valid:',
      ...flows.map(
        (flow) =>
          `- ${flow.id}${flow.description === undefined ? "" : `: ${flow.description.replace(/\s+/g, " ")}`}`,
      ),
    );
  }
  if (withDiffs) lines.push(DIFF_NOTICE);
  lines.push(UNTRUSTED_NOTICE);
  return lines.join("\n");
}

/**
 * The AI half of Group: listed public changes that describe one feature become one item.
 * Whatever the model replies, every listed change ends up in exactly one item; when the
 * model fails, the result is `groupWithoutAi`'s. A ticket is never sent to the model and never
 * makes an item: it joins the item of the change it links to, as in `groupWithoutAi`.
 */
export async function groupWithAi(
  changes: readonly Change[],
  { session, model, config, diffs }: AiStageOptions,
): Promise<AiGrouped> {
  const listed = changes.filter((change) => isListed(change) && !isTicketChange(change));
  if (listed.length < 2) return { ...groupWithoutAi(changes), warnings: [] };

  const excluded = excludedPathMatcher(config.model.exclude_paths);
  const flowIds = new Set(config.outputs.demos.flows.map((flow) => flow.id));
  let groups: GroupDraft[];
  try {
    const reply = await carrying(diffs, listed, () =>
      callModel<{ groups: GroupDraft[] }>(session, {
        stage: "group",
        model,
        system: systemFor(config, diffs !== undefined),
        prompt: `Group the changes in the data block.\n${dataBlock(
          "changes",
          listed.map((change) => ({
            ...promptChange(change, excluded, diffs),
            kind: change.classification.kind,
            importance: change.classification.importance,
          })),
        )}`,
        schema: flowIds.size > 0 ? GroupReplyWithDemo : GroupReply,
      }),
    );
    groups = reply.object?.groups ?? [];
  } catch (error) {
    if (!isModelFailure(error)) throw error;
    return {
      ...groupWithoutAi(changes),
      warnings: [`AI grouping failed (${error.name}); each listed change became its own item.`],
    };
  }

  const position = new Map(listed.map((change, index) => [change.id, index]));
  const byId = new Map(listed.map((change) => [change.id, change]));
  const placed = new Set<string>();
  const drafts: {
    ids: string[];
    kind: Item["kind"];
    importance: number;
    route?: string;
    flow?: string;
  }[] = [];
  for (const group of groups) {
    const ids = [...new Set(group.changeIds)].filter((id) => byId.has(id) && !placed.has(id));
    if (ids.length === 0) continue;
    for (const id of ids) placed.add(id);
    // Collected order, so the item id does not depend on the order the model listed members in.
    ids.sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
    drafts.push({
      ids,
      kind: group.kind,
      importance: group.importance,
      ...(group.screenshot ? { route: group.screenshot.route } : {}),
      // Only an id the config has: anything else the model says is dropped.
      ...(group.demo && flowIds.has(group.demo.flow) ? { flow: group.demo.flow } : {}),
    });
  }
  for (const change of listed) {
    if (placed.has(change.id)) continue;
    const { kind, importance } = change.classification;
    drafts.push({ ids: [change.id], kind: kind === "other" ? "improved" : kind, importance });
  }
  drafts.sort((a, b) => (position.get(a.ids[0] ?? "") ?? 0) - (position.get(b.ids[0] ?? "") ?? 0));

  const itemIdOf = new Map<string, string>();
  const items = drafts.map(({ ids, kind, importance, route, flow }): Item => {
    const first = byId.get(ids[0] ?? "") as Change;
    const id = `item:${first.id}`;
    for (const changeId of ids) itemIdOf.set(changeId, id);
    return {
      id,
      title: itemTitle(first.title),
      summary: "",
      kind,
      importance,
      audience: first.classification.audience,
      changeIds: ids,
      // Checked again by `assignScreenshots`, whatever the model says.
      ...(route === undefined ? {} : { screenshot: { route } }),
      // Checked again by `assignDemos`: a flow id from the config, never steps.
      ...(flow === undefined ? {} : { demo: { flow } }),
    };
  });
  items.sort(compareItems);

  const leftover = listed.length - placed.size;
  return {
    changes: attachTickets(
      changes.map((change) => {
        const itemId = itemIdOf.get(change.id);
        return itemId === undefined ? change : { ...change, itemId };
      }),
      items,
    ),
    items,
    warnings:
      leftover > 0
        ? [`The model left ${leftover} change(s) out of its groups; each became its own item.`]
        : [],
  };
}
