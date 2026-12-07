// SPDX-License-Identifier: Apache-2.0
import { type Change, Importance, type Item, ItemKind } from "@justshipped/sdk";
import { z } from "zod";
import { knownAreas } from "../generate/areas";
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

/** The reply when `app.areas` is set: each group also names the areas it touches. */
const GroupWithAreasReply = z.object({
  groups: z.array(Group.extend({ areas: z.array(z.string()).default([]) })),
});

type ReplyGroup = z.infer<typeof Group> & { areas?: string[] };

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

const AREAS_RULE =
  'Set "areas" to the ids from the "areas" data block of the parts of the app a group\'s changes touch, and to [] when none fits. Use only ids from that block.';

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
  const areas = config.app.areas;
  // Only with `app.areas` set is the model asked for areas, so a run without them sends what
  // it always did.
  const withAreas = Object.keys(areas).length > 0;
  const changesBlock = dataBlock(
    "changes",
    listed.map((change) => ({
      ...promptChange(change, excluded, diffs),
      kind: change.classification.kind,
      importance: change.classification.importance,
    })),
  );
  let groups: ReplyGroup[];
  try {
    const request = { stage: "group" as const, model };
    const system = diffs === undefined ? SYSTEM : SYSTEM_WITH_DIFFS;
    if (withAreas) {
      const reply = await carrying(diffs, listed, () =>
        callModel(session, {
          ...request,
          system: `${system}\n${AREAS_RULE}`,
          prompt: `Group the changes in the data block.\n${changesBlock}\n${dataBlock(
            "areas",
            Object.entries(areas).map(([id, area]) => ({
              id,
              ...(area.name === undefined ? {} : { name: area.name }),
            })),
          )}`,
          schema: GroupWithAreasReply,
        }),
      );
      groups = reply.object?.groups ?? [];
    } else {
      const reply = await carrying(diffs, listed, () =>
        callModel(session, {
          ...request,
          system,
          prompt: `Group the changes in the data block.\n${changesBlock}`,
          schema: GroupReply,
        }),
      );
      groups = reply.object?.groups ?? [];
    }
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
    areas?: string[];
  }[] = [];
  for (const group of groups) {
    const ids = [...new Set(group.changeIds)].filter((id) => byId.has(id) && !placed.has(id));
    if (ids.length === 0) continue;
    for (const id of ids) placed.add(id);
    // Collected order, so the item id does not depend on the order the model listed members in.
    ids.sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
    // Only ids `app.areas` lists: the model names none of its own.
    const named = knownAreas(group.areas ?? [], areas);
    drafts.push({
      ids,
      kind: group.kind,
      importance: group.importance,
      ...(group.screenshot ? { route: group.screenshot.route } : {}),
      ...(named.length > 0 ? { areas: named } : {}),
    });
  }
  for (const change of listed) {
    if (placed.has(change.id)) continue;
    const { kind, importance } = change.classification;
    drafts.push({ ids: [change.id], kind: kind === "other" ? "improved" : kind, importance });
  }
  drafts.sort((a, b) => (position.get(a.ids[0] ?? "") ?? 0) - (position.get(b.ids[0] ?? "") ?? 0));

  const itemIdOf = new Map<string, string>();
  const items = drafts.map(({ ids, kind, importance, route, areas: named }): Item => {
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
      // Joined with the areas its changes touch by rule in `applyAreas`.
      ...(named === undefined ? {} : { areas: named }),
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
