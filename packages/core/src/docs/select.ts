// SPDX-License-Identifier: Apache-2.0
// Which docs pages each public item affects. Rules only, so it is cheap and can run anywhere.
import type { Change, Item } from "@justshipped/sdk";
import picomatch from "picomatch";
import { isListed } from "../generate/group";
import type { DocsPage } from "./pages";

/** A page picked for an item, with what made it match. */
export interface PickedPage {
  page: DocsPage;
  /** The items that point at the page, most relevant first. */
  itemIds: string[];
  score: number;
}

export interface SelectOptions {
  /** `release.docs_paths`: globs of code paths whose changes may need a docs update. */
  docsPaths: readonly string[];
  /** The most pages picked in all. */
  maxPages: number;
  /** The most pages picked for one item. */
  perItem?: number;
}

/** Words too common to tell pages apart. */
const STOP_WORDS = new Set(
  (
    "about above after again also back been before being below between both cannot change changes " +
    "could does doing down during each early either every from further have having here into " +
    "just less like longer made make makes many more most much must need needs never newer only " +
    "other over same should show shows some such than that their them then there these they " +
    "this those through under until used uses using very what when where which while will with " +
    "would your youre added adds fixed fixes improved improves update updated updates support " +
    "supports work works working new now no not can set sets"
  ).split(" "),
);

/** Folder names too common in code paths to say anything about a docs page. */
const GENERIC_SEGMENTS = new Set([
  "src",
  "app",
  "apps",
  "lib",
  "libs",
  "packages",
  "components",
  "index",
  "main",
  "source",
  "internal",
  "pkg",
  "test",
  "tests",
]);

const MIN_SCORE = 3;

/** Lower-case words of at least four letters or digits, stop words left out. */
export function titleTerms(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length >= 4 && !STOP_WORDS.has(word)))];
}

/** The literal folder and file names of a glob, such as `settings` for `app/settings/**`. */
export function globTerms(glob: string): string[] {
  return [
    ...new Set(
      glob
        .toLowerCase()
        .split("/")
        .filter((segment) => segment !== "" && !/[*?[\]{}!()]/.test(segment))
        .map((segment) => segment.replace(/\.[a-z0-9]+$/, ""))
        .filter((segment) => segment.length >= 3 && !GENERIC_SEGMENTS.has(segment)),
    ),
  ];
}

/**
 * The changes of `item` that may be shown: public, listed on their own, not security,
 * excluded or embargoed. Nothing else about an item is used to find its pages.
 */
export function shownChangesOf(item: Item, changes: readonly Change[]): Change[] {
  const ids = new Set(item.changeIds);
  return changes.filter(
    (change) =>
      (ids.has(change.id) || change.itemId === item.id) &&
      isListed(change) &&
      !change.classification.embargoed,
  );
}

interface Terms {
  /** Each weighs as much as a title word. */
  words: string[];
  /** The item's area: the conventional scopes and the docs-path segments its changes touch. */
  areas: string[];
}

/** What to search the docs for, for one item: its area and title words. */
export function itemTerms(
  item: Item,
  shown: readonly Change[],
  docsPaths: readonly string[],
): Terms {
  const areas = new Set<string>();
  for (const change of shown) {
    for (const term of titleTerms(change.scope ?? "")) areas.add(term);
    const scope = change.scope?.toLowerCase().trim();
    if (scope !== undefined && /^[\p{L}\p{N}-]{3,}$/u.test(scope)) areas.add(scope);
  }
  // The parts of the app the item touches (`app.areas` ids) are its area too.
  for (const id of item.areas ?? []) {
    for (const term of titleTerms(id.replace(/[-_]+/g, " "))) areas.add(term);
    if (id.length >= 3) areas.add(id);
  }
  for (const glob of docsPaths) {
    // A folder or a glob, as `justshipped check` reads `release.docs_paths`.
    const matches = picomatch([glob, `${glob.replace(/\/+$/, "")}/**`], { dot: true });
    if (shown.some((change) => change.paths.some((path) => matches(path)))) {
      for (const term of globTerms(glob)) areas.add(term);
    }
  }
  return { words: titleTerms(item.title), areas: [...areas] };
}

interface Indexed {
  page: DocsPage;
  path: string;
  headings: string;
  body: string;
}

function indexPage(page: DocsPage): Indexed {
  const lines = page.text.split(/\r?\n/);
  const headings = lines
    .filter((line) => /^ {0,3}#{1,6}\s/.test(line) || /^title:\s/i.test(line))
    .join("\n")
    .toLowerCase();
  return {
    page,
    path: page.path.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " "),
    headings,
    body: page.text.toLowerCase(),
  };
}

const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;

/** Whether `word` occurs in `haystack` at the start or right after a non-letter, non-digit. */
function hasWord(haystack: string, word: string): boolean {
  if (word === "") return true;
  for (let at = haystack.indexOf(word); at !== -1; at = haystack.indexOf(word, at + 1)) {
    if (at === 0) return true;
    const before = Array.from(haystack.slice(Math.max(0, at - 2), at)).pop() ?? "";
    if (!LETTER_OR_DIGIT.test(before)) return true;
  }
  return false;
}

/** How well a page matches an item's terms: a path hit weighs most, then a heading, then the text. */
function scorePage(page: Indexed, terms: Terms): number {
  let score = 0;
  const weigh = (term: string, factor: number) => {
    if (hasWord(page.path, term)) score += 4 * factor;
    else if (hasWord(page.headings, term)) score += 3 * factor;
    else if (hasWord(page.body, term)) score += 1 * factor;
  };
  for (const term of terms.areas) weigh(term, 2);
  for (const term of terms.words) weigh(term, 1);
  return score;
}

/**
 * The docs pages the public items affect, best first: for each item that has a change that may
 * be shown, the pages matching its area (conventional scopes, and the literal names of each
 * `release.docs_paths` glob its changes touch) and its title words, at most `perItem` each and
 * `maxPages` in all. An item made only of security, embargoed, excluded or folded changes finds
 * nothing.
 */
export function pagesForItems(
  items: readonly Item[],
  changes: readonly Change[],
  pages: readonly DocsPage[],
  options: SelectOptions,
): PickedPage[] {
  const perItem = options.perItem ?? 3;
  const indexed = pages.map(indexPage);
  const picked = new Map<string, PickedPage & { best: Map<string, number> }>();
  for (const item of items) {
    if (item.audience !== "public") continue;
    const shown = shownChangesOf(item, changes);
    if (shown.length === 0) continue;
    const terms = itemTerms(item, shown, options.docsPaths);
    if (terms.words.length === 0 && terms.areas.length === 0) continue;
    const scored = indexed
      .map((page) => ({ page, score: scorePage(page, terms) }))
      .filter(({ score }) => score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score || (a.page.page.path < b.page.page.path ? -1 : 1))
      .slice(0, perItem);
    for (const { page, score } of scored) {
      const entry = picked.get(page.page.path) ?? {
        page: page.page,
        itemIds: [],
        score: 0,
        best: new Map<string, number>(),
      };
      entry.best.set(item.id, score);
      entry.score = Math.max(entry.score, score);
      picked.set(page.page.path, entry);
    }
  }
  return [...picked.values()]
    .sort((a, b) => b.score - a.score || (a.page.path < b.page.path ? -1 : 1))
    .slice(0, options.maxPages)
    .map(({ page, best, score }) => ({
      page,
      score,
      itemIds: [...best.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id),
    }));
}
