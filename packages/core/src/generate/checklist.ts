// SPDX-License-Identifier: Apache-2.0
// The launch checklist: what still needs a person after the targets ran. Built from the
// bundle's state (its outputs, `published.json`, the approvals, the readiness findings), not
// from one run, so `publish`, `ship` and the studio, which runs one target at a time, all
// write the same list. It lists and links; nothing here posts, schedules or sends anything.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { ChecklistSection, Config, ReleaseOutputs } from "@justshipped/sdk";
import { refuseSymlinks } from "../bundle/bundle";
import { safeJoin } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";
import { launchFiles, launchPartLabel, launchPieceId } from "../outputs/launch";
import { needsPublicImages } from "../outputs/public-images";
import type { Finding } from "../readiness/readiness";
import { CLIPS_PIECE, type PieceOutputs, type ReviewPiece } from "../review/reviews";
import type { PublishedTargets } from "./publish";

export const LAUNCH_CHECKLIST_JSON = "launch-checklist.json";
export const LAUNCH_CHECKLIST_MD = "launch-checklist.md";

/** First line of the launch comment; `upsertComment` finds the comment by it. */
export const LAUNCH_MARKER = "<!-- justshipped:launch -->";

/** The most items one checklist holds; the rest are counted, never silently dropped. */
const MAX_ITEMS = 200;
/** GitHub rejects a comment over 65,536 characters; this leaves room to spare. */
const MARKDOWN_MAX = 60_000;
const LABEL_MAX = 300;

export const CHECKLIST_SECTIONS: readonly ChecklistSection[] = [
  "drafts",
  "copy",
  "store",
  "held_back",
  "warnings",
];

const SECTION_TITLES: Readonly<Record<ChecklistSection, string>> = {
  drafts: "Drafts to review and post",
  copy: "To paste or upload by hand",
  store: "Store submission",
  held_back: "Held back, not approved yet",
  warnings: "Open warnings",
};

/** How a section is headed, in the terminal, the comment and the studio. */
export function checklistSectionTitle(section: ChecklistSection): string {
  return SECTION_TITLES[section];
}

export interface ChecklistItem {
  /** Stable across runs, so a tick is kept: `draft:<target>:<what>`, `copy:slack`, ... */
  id: string;
  section: ChecklistSection;
  /** What to do, as plain words. It may hold text from a service or the bundle: show as text. */
  label: string;
  /** Where to do it. From a service: follow only when `safeLink` accepts it. */
  url?: string;
  /** The bundle file to paste or upload, as a bundle-relative path. */
  file?: string;
  /** One more line: the target that made the draft, or where to fix a warning. */
  note?: string;
}

export interface LaunchChecklist {
  schemaVersion: 1;
  items: ChecklistItem[];
  /** Items a person ticked, by id, with when. */
  done: Record<string, string>;
  /** Items past the cap that are not listed. */
  more?: number;
}

/** First-party targets whose links are not drafts for a person to post: nothing waits there. */
const NOT_DRAFTS: ReadonlySet<string> = new Set(["folder", "zip", "webhook"]);
/** First-party targets that make drafts some of which come back as ids with no link to open. */
const ID_ONLY_DRAFTS: ReadonlySet<string> = new Set([
  "buffer",
  "mixpost",
  "postiz",
  "publer",
  "typefully",
]);
const RELEASE_TARGETS: ReadonlySet<string> = new Set([
  "github-release",
  "gitlab-release",
  "gitea-release",
]);
const STORES = [
  {
    key: "appStore",
    piece: "app-store",
    plugin: "app-store",
    name: "App Store",
    console: "App Store Connect",
  },
  { key: "play", piece: "play", plugin: "play", name: "Google Play", console: "the Play Console" },
] as const;

/** Added to a draft's line when its images are linked from the changelog site. */
export const SITE_IMAGES_NOTE =
  "Its images are linked from the changelog site and load only once the site is built and deployed with this release: check them in the draft before you post.";

export interface LaunchChecklistInput {
  /** The first language's outputs: what there is to paste, upload or submit. */
  outputs: PieceOutputs & Pick<Partial<ReleaseOutputs>, "video">;
  /** What each target recorded in `published.json`. */
  published: PublishedTargets;
  /** The config's targets, to know which plugin made an entry of `published.json`. */
  targets: Config["targets"];
  /** The pieces `review.require_approval` holds back; none when it is off. */
  heldBack: readonly (Pick<ReviewPiece, "id" | "label"> & Pick<Partial<ReviewPiece>, "follows">)[];
  /** The open readiness findings (`checkReadiness`). */
  findings: readonly Pick<Finding, "id" | "message" | "where">[];
  /** The sections to list, in order (`publish.checklist.sections`). */
  sections: readonly ChecklistSection[];
  /**
   * Whether the release's images have an address on the changelog site (`hasSiteImages`). Then a
   * draft whose images are linked from the site says they load only once the site is deployed.
   * Left out: nothing is said.
   */
  siteImages?: boolean | undefined;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "item"
  );
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
}

/**
 * The checklist for a bundle as it stands: every draft `published.json` records, each piece
 * to paste or upload by hand, the store submission, the pieces held back and the open
 * warnings. Pure: it reads nothing and keeps no tick state (`writeLaunchChecklist` does).
 */
export function launchChecklist(input: LaunchChecklistInput): LaunchChecklist {
  const held = new Set(input.heldBack.map((piece) => piece.id));
  const pluginOf = (id: string): string =>
    input.targets.find((target) => (target.id ?? target.plugin) === id)?.plugin ?? id;
  // Nothing is fetched to check: the site is built and deployed after the drafts are made.
  const noteOf = (id: string): string => {
    const entry = input.targets.find((target) => (target.id ?? target.plugin) === id);
    const linked =
      input.siteImages === true && entry !== undefined && needsPublicImages(entry) !== undefined;
    return linked ? `${id}. ${SITE_IMAGES_NOTE}` : id;
  };
  const bySection: Record<ChecklistSection, ChecklistItem[]> = {
    drafts: [],
    copy: [],
    store: [],
    held_back: [],
    warnings: [],
  };
  const stores = STORES.map((store) => ({
    ...store,
    target: Object.keys(input.published).find((id) => pluginOf(id) === store.plugin),
  }));

  for (const [target, entry] of Object.entries(input.published)) {
    const plugin = pluginOf(target);
    // A store's draft text is the store step's own line.
    if (NOT_DRAFTS.has(plugin) || stores.some((store) => store.plugin === plugin)) continue;
    const links = RELEASE_TARGETS.has(plugin)
      ? // A Release the tool only updated is already public: only a draft one waits for a person.
        entry.links.filter((link) => /^draft\b/i.test(link.label))
      : entry.links;
    for (const link of links) {
      bySection.drafts.push({
        id: `draft:${target}:${slug(link.label)}`,
        section: "drafts",
        label: oneLine(link.label),
        url: link.url,
        note: noteOf(target),
      });
    }
    if (links.length === 0 && ID_ONLY_DRAFTS.has(plugin)) {
      // A scheduler that gave ids and no link: still drafts a person has to find and post.
      const keys = Object.keys(entry.ids).filter((key) => !key.startsWith("requester:"));
      if (keys.length > 0) {
        bySection.drafts.push({
          id: `draft:${target}:all`,
          section: "drafts",
          label: oneLine(
            `${keys.length === 1 ? "1 draft" : `${keys.length} drafts`} in ${target}: ${keys.join(", ")}`,
          ),
          note: noteOf(target),
        });
      }
    }
  }

  const { outputs } = input;
  for (const platform of ["slack", "discord"] as const) {
    const file = outputs.chat?.[platform];
    if (file === undefined || held.has(platform)) continue;
    bySection.copy.push({
      id: `copy:${platform}`,
      section: "copy",
      label: `Paste the ${platform === "slack" ? "Slack" : "Discord"} message`,
      file: file.path,
    });
  }
  for (const file of launchFiles(outputs.launch)) {
    const piece = launchPieceId(file);
    if (held.has(piece)) continue;
    bySection.copy.push({
      id: `copy:${piece}`,
      section: "copy",
      label: `Paste the ${launchPartLabel(file)}`,
      file: file.path,
    });
  }
  if (!held.has(CLIPS_PIECE)) {
    for (const clip of outputs.video ?? []) {
      bySection.copy.push({
        id: `copy:video-${clip.shape}`,
        section: "copy",
        label: `Upload the ${clip.shape} clip`,
        file: clip.path,
      });
    }
  }

  for (const store of stores) {
    const file = outputs.store?.[store.key];
    if (held.has(store.piece) || (file === undefined && store.target === undefined)) continue;
    const link = store.target === undefined ? undefined : input.published[store.target]?.links[0];
    bySection.store.push({
      id: `store:${store.piece}`,
      section: "store",
      label:
        store.target === undefined
          ? `Paste the ${store.name} text and submit the version for review in ${store.console}`
          : `Submit the version for review in ${store.console}: the ${store.name} text is set as a draft`,
      ...(link === undefined ? {} : { url: link.url }),
      ...(file === undefined || store.target !== undefined ? {} : { file: file.path }),
    });
  }

  for (const piece of input.heldBack) {
    bySection.held_back.push({
      id: `held:${piece.id}`,
      section: "held_back",
      // A piece that follows another has no approval of its own to give.
      label: oneLine(
        piece.follows === undefined
          ? `Approve the ${piece.label}, then run publish again`
          : `Approve the ${piece.follows} again (the ${piece.label} follows its approval), then run publish again`,
      ),
    });
  }

  const counts = new Map<string, number>();
  for (const finding of input.findings) {
    const nth = (counts.get(finding.id) ?? 0) + 1;
    counts.set(finding.id, nth);
    bySection.warnings.push({
      id: `warning:${finding.id}${nth === 1 ? "" : `:${nth}`}`,
      section: "warnings",
      label: oneLine(finding.message),
      note: oneLine(finding.where),
    });
  }

  const seen = new Set<string>();
  const all = input.sections
    .filter((section, index, list) => list.indexOf(section) === index)
    .flatMap((section) => bySection[section])
    // A value shaped like a credential (a signed link) is neither stored nor shown.
    .filter(
      (item) =>
        !looksLikeSecret([item.label, item.url ?? "", item.file ?? "", item.note ?? ""].join("\n")),
    )
    .map((item) => {
      // Two links with one label on one target: the later ones are numbered.
      let id = item.id;
      for (let n = 2; seen.has(id); n++) id = `${item.id}:${n}`;
      seen.add(id);
      return id === item.id ? item : { ...item, id };
    });
  const items = all.slice(0, MAX_ITEMS);
  return {
    schemaVersion: 1,
    items,
    done: {},
    ...(all.length > items.length ? { more: all.length - items.length } : {}),
  };
}

/**
 * A link a person may follow: a plain `https:` address with no credentials in it. Anything
 * else a service handed back (`http:`, `javascript:`, `data:`, a relative path) is shown as
 * text, never as a link.
 */
export function safeLink(url: string | undefined): string | undefined {
  if (url === undefined || /[\p{Cc}\p{Cf}\s]/u.test(url)) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SECTION_SET: ReadonlySet<string> = new Set(CHECKLIST_SECTIONS);

/** The checklist a `launch-checklist.json` text holds, well-formed items only; `undefined` when it is not one. */
export function parseLaunchChecklist(text: string): LaunchChecklist | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(file) || file.schemaVersion !== 1 || !Array.isArray(file.items)) return undefined;
  const text_ = (value: unknown): string | undefined =>
    typeof value === "string" && value !== "" ? value : undefined;
  const items = file.items.flatMap((entry): ChecklistItem[] => {
    if (!isRecord(entry)) return [];
    const id = text_(entry.id);
    const label = text_(entry.label);
    if (id === undefined || label === undefined || !SECTION_SET.has(String(entry.section))) {
      return [];
    }
    const url = text_(entry.url);
    const path = text_(entry.file);
    const note = text_(entry.note);
    return [
      {
        id,
        section: entry.section as ChecklistSection,
        label,
        ...(url === undefined ? {} : { url }),
        ...(path === undefined ? {} : { file: path }),
        ...(note === undefined ? {} : { note }),
      },
    ];
  });
  const ids = new Set(items.map((item) => item.id));
  // Copied as own entries, so a "__proto__" key in the file stays plain data.
  const done = Object.fromEntries(
    Object.entries(isRecord(file.done) ? file.done : {}).filter(
      ([id, at]) => ids.has(id) && typeof at === "string",
    ),
  ) as Record<string, string>;
  return {
    schemaVersion: 1,
    items,
    done,
    ...(typeof file.more === "number" && file.more > 0 ? { more: file.more } : {}),
  };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The bundle's stored checklist; `undefined` when there is none or it cannot be used. */
export async function readLaunchChecklist(dir: string): Promise<LaunchChecklist | undefined> {
  try {
    await refuseSymlinks(dir, LAUNCH_CHECKLIST_JSON);
    return parseLaunchChecklist(await readFile(safeJoin(dir, LAUNCH_CHECKLIST_JSON), "utf8"));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function writeAtomic(dir: string, name: string, text: string): Promise<void> {
  await refuseSymlinks(dir, name);
  const path = safeJoin(dir, name);
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function store(dir: string, checklist: LaunchChecklist): Promise<void> {
  await writeAtomic(dir, LAUNCH_CHECKLIST_JSON, `${JSON.stringify(checklist, null, 2)}\n`);
  await writeAtomic(dir, LAUNCH_CHECKLIST_MD, checklistMarkdown(checklist));
}

/**
 * Writes `launch-checklist.json` and `launch-checklist.md` into the bundle folder, keeping the
 * ticks of items that are still on the list. Neither file is handed to a target or put in a
 * download. Returns the checklist as stored, ticks included.
 */
export async function writeLaunchChecklist(
  dir: string,
  checklist: LaunchChecklist,
): Promise<LaunchChecklist> {
  const earlier = await readLaunchChecklist(dir).catch(() => undefined);
  const ids = new Set(checklist.items.map((item) => item.id));
  const stored: LaunchChecklist = {
    ...checklist,
    done: Object.fromEntries(
      Object.entries({ ...earlier?.done, ...checklist.done }).filter(([id]) => ids.has(id)),
    ),
  };
  await store(dir, stored);
  return stored;
}

/** The stored checklist has no such item: the tick is refused, nothing is written. */
export class ChecklistError extends Error {
  override readonly name = "ChecklistError";
}

/** Ticks or unticks one item of the stored checklist, by its id as stored. */
export async function setChecklistItem(
  dir: string,
  id: string,
  done: boolean,
  now: () => Date,
): Promise<LaunchChecklist> {
  const checklist = await readLaunchChecklist(dir);
  if (checklist === undefined) {
    throw new ChecklistError("This bundle has no launch checklist yet: share it first.");
  }
  if (!checklist.items.some((item) => item.id === id)) {
    throw new ChecklistError("The launch checklist has no such item.");
  }
  const ticks = Object.fromEntries(Object.entries(checklist.done).filter(([key]) => key !== id));
  const stored: LaunchChecklist = {
    ...checklist,
    done: done ? { ...ticks, [id]: now().toISOString() } : ticks,
  };
  await store(dir, stored);
  return stored;
}

/**
 * Service or bundle text as plain words on a Markdown list line: one line, HTML and comment
 * marks neutralised, every Markdown mark escaped, and `@name` kept from notifying anyone.
 */
function plain(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_[\](){}~#!|]/g, "\\$&")
    .replace(/@(?=[A-Za-z0-9])/g, "@​");
}

/** A path or URL in a code span, which nothing inside can leave. */
function code(value: string): string {
  return `\`${value.replace(/\s+/g, " ").replace(/`/g, "'")}\``;
}

/**
 * The checklist as Markdown, for `launch-checklist.md` and the pull request comment. Labels
 * and notes are escaped (`plain`); a link is made only from an `http(s)` URL, in angle
 * brackets so nothing in it ends the link early, and any other is shown as text.
 */
export function checklistMarkdown(checklist: LaunchChecklist, options: { marker?: string } = {}) {
  const lines: string[] = [];
  if (options.marker !== undefined) lines.push(options.marker);
  lines.push("## Launch checklist", "");
  lines.push("What still needs a person: nothing is posted until you post it.", "");
  if (checklist.items.length === 0) lines.push("Nothing is left to do.", "");
  const sections = checklist.items
    .map((item) => item.section)
    .filter((section, index, list) => list.indexOf(section) === index);
  let length = lines.join("\n").length;
  let cut = 0;
  for (const section of sections) {
    const block = [`### ${SECTION_TITLES[section]}`, ""];
    for (const item of checklist.items.filter((entry) => entry.section === section)) {
      const tick = Object.hasOwn(checklist.done, item.id) ? "x" : " ";
      const link = safeLink(item.url);
      // `<` and `>` are percent-encoded by `URL`, so the href cannot leave its brackets.
      const where =
        link !== undefined
          ? ` [open](<${link}>)`
          : item.url !== undefined
            ? ` ${code(item.url)}`
            : "";
      const file = item.file === undefined ? "" : ` ${code(item.file)}`;
      const note = item.note === undefined ? "" : ` (${plain(item.note)})`;
      const line = `- [${tick}] ${plain(item.label)}${file}${where}${note}`;
      if (length + line.length > MARKDOWN_MAX) {
        cut++;
        continue;
      }
      length += line.length + 1;
      block.push(line);
    }
    if (block.length > 2) lines.push(...block, "");
  }
  const more = (checklist.more ?? 0) + cut;
  if (more > 0)
    lines.push(`_${more} more not listed. See ${LAUNCH_CHECKLIST_JSON} in the bundle._`, "");
  return `${lines.join("\n").trimEnd()}\n`;
}
