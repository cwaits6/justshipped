// SPDX-License-Identifier: Apache-2.0
// The ranking nudge from the learned file (`outputs.learn_from_engagement`): at most one step up
// or down per item, recorded as a fixed sentence in its changes' classification reasons.
import type { Change, Item } from "@justshipped/sdk";
import { compareItems } from "../generate/group";
import type { LearnedFile } from "./file";

const MIN_IMPORTANCE = 1;
const MAX_IMPORTANCE = 5;

/** What earlier releases showed about the item: the areas and kind with an up or down verdict. */
function signalsOf(item: Item, learned: Pick<LearnedFile, "areas" | "kinds">) {
  const up: string[] = [];
  const down: string[] = [];
  for (const id of item.areas ?? []) {
    const verdict = Object.hasOwn(learned.areas, id) ? learned.areas[id]?.verdict : undefined;
    if (verdict === "up") up.push(`the ${id} area`);
    if (verdict === "down") down.push(`the ${id} area`);
  }
  const kind = learned.kinds[item.kind]?.verdict;
  if (kind === "up") up.push(`${item.kind} items`);
  if (kind === "down") down.push(`${item.kind} items`);
  return { up, down };
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The sentence added to each change's reason when the learned file moved its item. Built from
 * area ids (`AreaId`) and item kinds only, never model or collected text.
 */
export function learnedReason(direction: "up" | "down", names: readonly string[]): string {
  return direction === "up"
    ? `Ranked one step higher from earlier releases: ${listed(names)} did well.`
    : `Ranked one step lower from earlier releases: ${listed(names)} did poorly.`;
}

/**
 * Moves each item at most one step from the learned file's verdicts for its kind and areas: up
 * when one is `up` and none `down`, down the mirror, never past 1..5, and never an item any of
 * whose changes a person or a label decided. A moved item's changes get `learnedReason` after
 * their reason. Items are re-sorted (stably) only when one moved. Runs before feature usage,
 * which may add its own one step: learning alone never moves an item more than one.
 */
export function applyLearned(input: {
  items: readonly Item[];
  changes: readonly Change[];
  learned: Pick<LearnedFile, "areas" | "kinds">;
}): { items: Item[]; changes: Change[] } {
  const byId = new Map(input.changes.map((change) => [change.id, change]));
  const reasons = new Map<string, string>();
  let moved = false;
  const items = input.items.map((item) => {
    const decided = item.changeIds.some((id) => {
      const by = byId.get(id)?.classification.decidedBy;
      return by === "human" || by === "label";
    });
    if (decided) return item;
    const { up, down } = signalsOf(item, input.learned);
    const step =
      up.length > 0 && down.length === 0 ? 1 : down.length > 0 && up.length === 0 ? -1 : 0;
    const importance = Math.min(MAX_IMPORTANCE, Math.max(MIN_IMPORTANCE, item.importance + step));
    if (importance === item.importance) return item;
    moved = true;
    const sentence = learnedReason(step > 0 ? "up" : "down", step > 0 ? up : down);
    for (const id of item.changeIds) reasons.set(id, sentence);
    return { ...item, importance: importance as Item["importance"] };
  });
  if (!moved) return { items: [...input.items], changes: [...input.changes] };
  const changes = input.changes.map((change) => {
    const sentence = reasons.get(change.id);
    if (sentence === undefined) return change;
    return {
      ...change,
      classification: {
        ...change.classification,
        reason: `${change.classification.reason} ${sentence}`,
      },
    };
  });
  return { items: [...items].sort(compareItems), changes };
}
