// SPDX-License-Identifier: Apache-2.0
// The release written for other readers than the app's users (`outputs.versions`): the support
// memo, `internal/support.md`, for the people who answer customers, and the developer notes,
// `developer.md`, for people who build on the app. Each is one write call on the write model.
// Neither is ever given a security, embargoed or excluded change: the memo carries the fixed
// security line word for word, and nothing else about one.
import type { Change, Config, Item } from "@justshipped/sdk";
import type { ModelSession } from "../ai/call";
import { callModel, recordModelFailure } from "../ai/call";
import {
  BudgetExhaustedError,
  EstimateOnlyError,
  ModelError,
  ModelOutputError,
} from "../ai/errors";
import { dataBlock, UNTRUSTED_NOTICE } from "../ai/prompt";
import { SUPPORT_MEMO } from "../bundle/internal";
import {
  type CheckRules,
  checkText,
  type FixedName,
  formatViolations,
  type NameRules,
  replacedNamesIn,
} from "./check";
import { fingerprint } from "./fingerprint";
import { holdsPhrase } from "./phrases";
import {
  CHANGE_BODY_CAP,
  FIXED_TITLE_NOTE,
  replacedNamesSection,
  rewritePrompt,
  type Voice,
  voiceSection,
} from "./prompts";
import { MAX_REWRITES, type WrittenBy } from "./write";

export const DEVELOPER_NOTES = "developer.md";
export { SUPPORT_MEMO };

/** The most changes one version's prompt lists. */
export const VERSION_CHANGES_MAX = 200;

export type AudienceVersion = "support" | "developer";

export interface VersionsInput {
  config: Config;
  app: string;
  version: string;
  /** The items the public notes show, with their written titles and summaries. */
  items: readonly Item[];
  changes: readonly Change[];
  genericLine: string | null;
  securityLine: string | null;
  /** The session for the next call, or `undefined` once there is none (rules only). */
  session?: (() => ModelSession | undefined) | undefined;
  /** The write model's id. */
  model: string;
  /** How a version is checked against the items a person renamed (from the write stage). */
  nameRules?: NameRules | undefined;
  /** As the write stage's `keep`: the earlier text to keep instead of a call, by path and fingerprint. */
  keep?: ((path: string, fingerprint: string) => Promise<string | undefined>) | undefined;
}

export interface VersionsResult {
  /** Bundle path -> content, for each version that is turned on. */
  texts: Record<string, string>;
  warnings: string[];
  /** The versions written by rules because a model call failed (not for the token cap). */
  byRules: string[];
  /** As the write stage's: who wrote each version this run wrote, not the kept ones. */
  writtenBy: Record<string, WrittenBy>;
  /** The fingerprint of each version the model wrote this run. */
  fingerprints: Record<string, string>;
  /** The versions `keep` answered for. */
  kept: string[];
}

/** One change as a version's prompt sees it. */
interface ChangeForVersion {
  ref?: string;
  title: string;
  body?: string;
  type?: string;
  scope?: string;
  breaking?: true;
  audience?: string;
}

/** A change whose text must never reach any output: security, embargoed or excluded. */
function isHidden(change: Change): boolean {
  const { security, excluded, embargoed } = change.classification;
  return security || excluded || embargoed;
}

/**
 * A short reference a developer can look up: `#12` for a pull request, `!12` for a merge
 * request, a ticket's key, or a commit's first seven characters. Built from the change id's
 * known shapes only.
 */
export function changeRef(id: string): string | undefined {
  const pr = /^pr:[a-z]+:(\d{1,9})$/.exec(id);
  if (pr) return `#${pr[1]}`;
  const mr = /^mr:[a-z]+:(\d{1,9})$/.exec(id);
  if (mr) return `!${mr[1]}`;
  const commit = /^commit:([0-9a-f]{7,64})$/.exec(id);
  if (commit) return commit[1]?.slice(0, 7);
  const ticket = /^ticket:[a-z]+:([A-Za-z][A-Za-z0-9]*-\d{1,9})$/.exec(id);
  if (ticket) return ticket[1];
  return undefined;
}

function capBody(body: string | undefined): string | undefined {
  const text = body?.trim() ?? "";
  if (text === "") return undefined;
  return text.length > CHANGE_BODY_CAP ? `${text.slice(0, CHANGE_BODY_CAP)}…` : text;
}

function forVersion(change: Change, options: { body: boolean; audience: boolean }) {
  const ref = changeRef(change.id);
  const body = options.body ? capBody(change.body) : undefined;
  const entry: ChangeForVersion = { title: change.title.trim() };
  if (ref !== undefined) entry.ref = ref;
  if (body !== undefined) entry.body = body;
  if (change.type !== undefined) entry.type = change.type;
  if (change.scope !== undefined) entry.scope = change.scope;
  if (change.breaking) entry.breaking = true;
  if (options.audience) entry.audience = change.classification.audience;
  return entry;
}

/**
 * What the support memo may draw on: the items the public notes show, the public changes too
 * small to list, and the changes for other audiences (`internal` and any the app adds). Never
 * a hidden change.
 */
export function supportChanges(changes: readonly Change[]): {
  smaller: Change[];
  behindTheScenes: Change[];
} {
  const shown = changes.filter((change) => !isHidden(change));
  return {
    smaller: shown.filter((change) => change.classification.audience === "public" && change.folded),
    behindTheScenes: shown.filter((change) => change.classification.audience !== "public"),
  };
}

/**
 * What the developer notes may draw on: the public changes, listed or folded, breaking ones
 * first. Changes for other audiences stay out: the notes are as public as the changelog.
 */
export function developerChanges(changes: readonly Change[]): Change[] {
  const shown = changes.filter(
    (change) => !isHidden(change) && change.classification.audience === "public",
  );
  return [...shown.filter((change) => change.breaking), ...shown.filter((c) => !c.breaking)];
}

const SUPPORT_SYSTEM = [
  "You write a short internal memo about an app's new release for the people who answer customers: support and sales.",
  "Use plain words a person without technical knowledge understands. Never mention commits, pull requests, tickets, file names, or code.",
  "Describe only what the given data supports. Never guess at details the data does not give.",
  'The "voice" data block holds the app owner\'s style settings: use those terms and none of the banned words.',
  UNTRUSTED_NOTICE,
].join("\n");

const DEVELOPER_SYSTEM = [
  "You write release notes for developers who build on an app or run it: its API, its settings and its behavior.",
  "You may name pull request numbers, ticket keys, file names, settings and code exactly as the data gives them.",
  "Describe only what the given data supports. Never invent an API, a setting or a migration step the data does not give.",
  'The "voice" data block holds the app owner\'s style settings: use those terms and none of the banned words.',
  UNTRUSTED_NOTICE,
].join("\n");

function fixedLinesSection(lines: readonly (string | null)[]): string[] {
  const fixed = lines.filter((line): line is string => line !== null && line.trim() !== "");
  if (fixed.length === 0) return [];
  return [
    "Fixed lines. When you mention anything beyond the data above, use these lines word for word. Never reword them or add detail to them:",
    dataBlock("fixed_lines", fixed),
  ];
}

export function supportPrompt(input: {
  voice: Voice;
  app: string;
  version: string;
  items: readonly Item[];
  smaller: readonly Change[];
  behindTheScenes: readonly Change[];
  genericLine: string | null;
  securityLine: string | null;
}): string {
  return [
    "Output: support memo",
    'Write the memo in Markdown with these sections: "What changed" (each item in plain words), "What customers may ask" (likely questions, each with a short answer), and "Known limits" (only what the data says; leave the section out when it says nothing). Changes behind the scenes may explain a fix or a question; say what they mean for customers, not how they were made.',
    "Reply with the memo only: no preamble, no notes about what you did.",
    voiceSection(input.voice, undefined),
    "Release:",
    dataBlock("release", { app: input.app, version: input.version }),
    "What the public notes say:",
    dataBlock(
      "items",
      input.items.map((item) => ({
        title: item.title,
        ...(item.overridden?.includes("title") ? { fixed_title: true } : {}),
        summary: item.summary,
        kind: item.kind,
        importance: item.importance,
      })),
    ),
    ...(input.items.some((item) => item.overridden?.includes("title")) ? [FIXED_TITLE_NOTE] : []),
    "Smaller public changes, covered in the notes by one general line:",
    dataBlock(
      "smaller_changes",
      input.smaller
        .slice(0, VERSION_CHANGES_MAX)
        .map((change) => forVersion(change, { body: false, audience: false })),
    ),
    "Changes behind the scenes, not in the public notes:",
    dataBlock(
      "behind_the_scenes",
      input.behindTheScenes
        .slice(0, VERSION_CHANGES_MAX)
        .map((change) => forVersion(change, { body: true, audience: true })),
    ),
    ...fixedLinesSection([input.genericLine, input.securityLine]),
  ].join("\n\n");
}

/** An item a person named, with the references of its changes the developer notes list. */
export interface NamedItem {
  title: string;
  summary?: string;
  /** The ids of its changes, among the ones the notes draw on. */
  changeIds: string[];
}

/**
 * The items whose title or summary is a person's, each with those of its changes the
 * developer notes list. The notes are written from changes, so this is how a person's name for
 * an item reaches them.
 */
export function namedItems(items: readonly Item[], changes: readonly Change[]): NamedItem[] {
  const listed = new Set(changes.map((change) => change.id));
  return items.flatMap((item) => {
    const fields = item.overridden ?? [];
    const changeIds = item.changeIds.filter((id) => listed.has(id));
    if (fields.length === 0 || changeIds.length === 0) return [];
    return [
      {
        title: item.title,
        ...(fields.includes("summary") ? { summary: item.summary } : {}),
        changeIds,
      },
    ];
  });
}

const NAMED_ITEMS_NOTE =
  'The "named_items" data block lists features a person named, each with the refs of its changes and sometimes a summary the person wrote. When you describe one of those changes, call the feature by that name exactly, and never rename, reword or abbreviate the name.';

export function developerPrompt(input: {
  voice: Voice;
  app: string;
  version: string;
  changes: readonly Change[];
  securityLine: string | null;
  named?: readonly NamedItem[] | undefined;
}): string {
  const named = (input.named ?? []).map((item) => ({
    name: item.title,
    ...(item.summary === undefined ? {} : { summary: item.summary }),
    refs: item.changeIds.flatMap((id) => changeRef(id) ?? []),
  }));
  return [
    "Output: developer notes",
    'Write the notes in Markdown with these sections: "Breaking changes" (each with the steps to migrate, when the data gives them), "API and behavior changes", and "Other changes". Leave out a section with nothing in it. Name each change\'s reference (its "ref") where it helps a reader look it up.',
    "Reply with the notes only: no preamble, no notes about what you did.",
    voiceSection(input.voice, undefined),
    "Release:",
    dataBlock("release", { app: input.app, version: input.version }),
    "Changes:",
    dataBlock(
      "changes",
      input.changes
        .slice(0, VERSION_CHANGES_MAX)
        .map((change) => forVersion(change, { body: true, audience: false })),
    ),
    ...(named.length === 0 ? [] : [NAMED_ITEMS_NOTE, dataBlock("named_items", named)]),
    ...fixedLinesSection([input.securityLine]),
  ].join("\n\n");
}

const bullet = (text: string) => `- ${text.replace(/\s+/g, " ").trim()}`;

/** The support memo by rules: a plain list of what the notes say and what changed behind them. */
export function renderSupportFallback(input: {
  app: string;
  version: string;
  items: readonly Item[];
  smaller: readonly Change[];
  behindTheScenes: readonly Change[];
  genericLine: string | null;
  securityLine: string | null;
}): string {
  const lines = [
    `# ${input.app} ${input.version}: notes for the team`,
    "",
    "For support and sales. Not for customers.",
  ];
  const changed = [
    ...input.items.map((item) =>
      bullet(item.summary.trim() === "" ? item.title : `${item.title}: ${item.summary}`),
    ),
    ...input.smaller.map((change) => bullet(change.title)),
    ...(input.genericLine === null ? [] : [bullet(input.genericLine)]),
    ...(input.securityLine === null ? [] : [bullet(input.securityLine)]),
  ];
  lines.push("", "## What changed", "");
  lines.push(...(changed.length > 0 ? changed : ["Nothing customers will notice."]));
  if (input.behindTheScenes.length > 0) {
    lines.push("", "## Behind the scenes", "");
    lines.push(...input.behindTheScenes.map((change) => bullet(change.title)));
  }
  return `${lines.join("\n")}\n`;
}

/** The developer notes by rules: breaking changes first, then the rest, each with its reference. */
export function renderDeveloperFallback(input: {
  app: string;
  version: string;
  changes: readonly Change[];
  securityLine: string | null;
  /** Items a person named: their changes are listed once, under the person's words. */
  named?: readonly NamedItem[] | undefined;
}): string {
  const line = (change: Change) => {
    const ref = changeRef(change.id);
    return bullet(ref === undefined ? change.title : `${change.title} (${ref})`);
  };
  // A named item takes the place of its first change; its other changes are not listed again.
  const nameOf = new Map<string, NamedItem>();
  for (const item of input.named ?? []) for (const id of item.changeIds) nameOf.set(id, item);
  const entries: { text: string; breaking: boolean }[] = [];
  const done = new Set<NamedItem>();
  for (const change of input.changes) {
    const item = nameOf.get(change.id);
    if (item === undefined) {
      entries.push({ text: line(change), breaking: change.breaking });
      continue;
    }
    if (done.has(item)) continue;
    done.add(item);
    const own = input.changes.filter((candidate) => item.changeIds.includes(candidate.id));
    const refs = own.flatMap((candidate) => changeRef(candidate.id) ?? []);
    const words = item.summary === undefined ? item.title : `${item.title}: ${item.summary}`;
    entries.push({
      text: bullet(refs.length === 0 ? words : `${words} (${refs.join(", ")})`),
      breaking: own.some((candidate) => candidate.breaking),
    });
  }
  const breaking = entries.filter((entry) => entry.breaking).map((entry) => entry.text);
  const rest = entries.filter((entry) => !entry.breaking).map((entry) => entry.text);
  const lines = [`# ${input.app} ${input.version}: developer notes`];
  if (breaking.length > 0) lines.push("", "## Breaking changes", "", ...breaking);
  if (rest.length > 0) lines.push("", "## Changes", "", ...rest);
  if (input.securityLine !== null) lines.push("", input.securityLine);
  if (breaking.length + rest.length === 0 && input.securityLine === null) {
    lines.push("", "No changes for developers in this release.");
  }
  return `${lines.join("\n")}\n`;
}

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/**
 * Writes each version `outputs.versions` turns on, first language only: one write call each
 * (stage `write`, rewrites as `rewrite`), checked like the other outputs (the developer notes
 * may name pull requests, files and code), sent back at most `MAX_REWRITES` times, then kept
 * with a warning. Without a model, or when a call fails, that version is a plain list.
 */
export async function writeVersions(input: VersionsInput): Promise<VersionsResult> {
  const { config, app, version } = input;
  const { support, developer } = config.outputs.versions;
  const texts: Record<string, string> = {};
  const warnings: string[] = [];
  const byRules: string[] = [];
  const writtenBy: Record<string, WrittenBy> = {};
  const fingerprints: Record<string, string> = {};
  const kept: string[] = [];
  const result = () => ({ texts, warnings, byRules, writtenBy, fingerprints, kept });
  if (!support.enabled && !developer.enabled) return result();

  const voice: Voice = {
    audience: undefined,
    tone: config.voice.tone,
    rules: config.voice.rules,
    glossary: config.voice.glossary,
    bannedWords: config.voice.banned_words,
    examples: [],
  };
  const { fixedNames = [], exemptPhrases = [] } = input.nameRules ?? {};
  const rulesFor = (
    allowTechnical: boolean,
    names: readonly FixedName[] = fixedNames,
  ): CheckRules => ({
    bannedWords: config.voice.banned_words,
    glossary: config.voice.glossary,
    allowTokens: [app],
    allowTechnical,
    ...(names.length === 0 ? {} : { fixedNames: names }),
    ...(exemptPhrases.length === 0 ? {} : { exemptPhrases }),
  });
  let failed = false;
  let modelFailed = false;

  /** The model's text after the checker loop, or `null` for the version by rules. */
  const written = async (
    path: string,
    system: string,
    prompt: string,
    rules: CheckRules,
  ): Promise<string | null> => {
    const print = fingerprint({ path, system, prompt, rules, model: input.model });
    if (input.session !== undefined && input.keep !== undefined) {
      const before = await input.keep(path, print);
      if (before !== undefined) {
        kept.push(path);
        return before;
      }
    }
    const session = failed ? undefined : input.session?.();
    if (session === undefined) {
      if (modelFailed) byRules.push(path);
      writtenBy[path] = "rules";
      return null;
    }
    const ask = async (stage: "write" | "rewrite", text: string): Promise<string> => {
      const reply = await callModel(session, { stage, model: input.model, system, prompt: text });
      const out = reply.text?.trim() ?? "";
      if (out === "") {
        throw recordModelFailure(
          session,
          stage,
          new ModelError(`Model plugin "${session.plugin.id}" returned no text for ${path}.`),
        );
      }
      return out;
    };
    let text: string;
    try {
      text = await ask("write", prompt);
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      // Counted for an estimate, not failed: the next version is still asked for.
      writtenBy[path] = "rules";
      if (error instanceof EstimateOnlyError) return null;
      failed = true;
      modelFailed = !(error instanceof BudgetExhaustedError);
      if (modelFailed) byRules.push(path);
      warnings.push(`${error.message} ${path} was made by rules only.`);
      return null;
    }
    let violations = checkText(text, rules);
    for (let round = 0; violations.length > 0 && round < MAX_REWRITES; round++) {
      try {
        const feedback = [
          formatViolations(violations),
          ...replacedNamesSection(replacedNamesIn(text, rules.fixedNames ?? [])),
        ].join("\n\n");
        text = await ask("rewrite", rewritePrompt(prompt, text, feedback));
      } catch (error) {
        if (!isModelFailure(error)) throw error;
        failed = true;
        // This file keeps the model's text, but a version after it is the rules' own.
        if (!(error instanceof BudgetExhaustedError)) modelFailed = true;
        warnings.push(`${error.message} ${path} keeps its last text.`);
        break;
      }
      violations = checkText(text, rules);
    }
    if (violations.length > 0) {
      warnings.push(
        `${path} was kept with problems the checker found: ${violations.map((v) => v.message).join(" ")}`,
      );
    }
    writtenBy[path] = "ai";
    fingerprints[path] = print;
    return text;
  };

  if (support.enabled) {
    const { smaller, behindTheScenes } = supportChanges(input.changes);
    const data = {
      app,
      version,
      items: input.items,
      smaller,
      behindTheScenes,
      genericLine: input.genericLine,
      securityLine: input.securityLine,
    };
    texts[SUPPORT_MEMO] =
      (await written(
        SUPPORT_MEMO,
        SUPPORT_SYSTEM,
        supportPrompt({ voice, ...data }),
        rulesFor(false),
      )) ?? renderSupportFallback(data);
  }
  if (developer.enabled) {
    const changes = developerChanges(input.changes);
    const data = {
      app,
      version,
      changes,
      securityLine: input.securityLine,
      named: namedItems(input.items, changes),
    };
    texts[DEVELOPER_NOTES] =
      (await written(
        DEVELOPER_NOTES,
        DEVELOPER_SYSTEM,
        developerPrompt({ voice, ...data }),
        // The developer notes quote changes, whose words may be the very name a person
        // replaced: only a name no listed change uses is checked for.
        rulesFor(
          true,
          fixedNames.filter(
            ({ replaced }) =>
              !changes.some((change) =>
                holdsPhrase(`${change.title}\n${change.body ?? ""}`, replaced),
              ),
          ),
        ),
      )) ?? renderDeveloperFallback(data);
  }
  return result();
}
