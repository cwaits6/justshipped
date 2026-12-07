// SPDX-License-Identifier: Apache-2.0
import { type Change, Importance, type Item, ItemKind } from "@justshipped/sdk";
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

const GroupReply = z.object({
  groups: z.array(
    z.object({
      changeIds: z.array(z.string()),
      kind: ItemKind,
      importance: Importance,
      // A default keeps the key required in the schema a provider is sent (some refuse an
      // optional key) while a reply without it still parses.
      screenshot: z.object({ route: z.string() }).nullable().default(null),
    }),
  ),
});

const SYSTEM_LINES = [
  "You group the public changes in a software release into items for its release notes.",
  "Changes that describe one user-visible feature or fix belong in one group; a change that stands alone is a group of one.",
  "Put every change id in exactly one group.",
  'Give each group a kind ("new", "improved" or "fixed") and an importance from 1 (barely noticeable) to 5 (the headline of the release).',
  'Set "screenshot" to null, except for a group of importance 3 or higher whose changes clearly name one page of the app\'s UI: then set its "route" to that page\'s URL path, starting with "/".',
];
const SYSTEM = [...SYSTEM_LINES, UNTRUSTED_NOTICE].join("\n");
/** With `model.send_diffs`: the same prompt, saying what a diff is. */
const SYSTEM_WITH_DIFFS = [...SYSTEM_LINES, DIFF_NOTICE, UNTRUSTED_NOTICE].join("\n");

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
  let groups: z.infer<typeof GroupReply>["groups"];
  try {
    const reply = await carrying(diffs, listed, () =>
      callModel(session, {
        stage: "group",
        model,
        system: diffs === undefined ? SYSTEM : SYSTEM_WITH_DIFFS,
        prompt: `Group the changes in the data block.\n${dataBlock(
          "changes",
          listed.map((change) => ({
            ...promptChange(change, excluded, diffs),
            kind: change.classification.kind,
            importance: change.classification.importance,
          })),
        )}`,
        schema: GroupReply,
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
  const drafts: { ids: string[]; kind: Item["kind"]; importance: number; route?: string }[] = [];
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
    });
  }
  for (const change of listed) {
    if (placed.has(change.id)) continue;
    const { kind, importance } = change.classification;
    drafts.push({ ids: [change.id], kind: kind === "other" ? "improved" : kind, importance });
  }
  drafts.sort((a, b) => (position.get(a.ids[0] ?? "") ?? 0) - (position.get(b.ids[0] ?? "") ?? 0));

  const itemIdOf = new Map<string, string>();
  const items = drafts.map(({ ids, kind, importance, route }): Item => {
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
