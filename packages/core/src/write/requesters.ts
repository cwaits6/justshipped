// SPDX-License-Identifier: Apache-2.0
// Notes for the people who asked for a change (`outputs.requesters`): for each item the public
// notes show, one short personal note per person a source reported on a ticket of that item,
// and a comment for each forge issue the item closed. The note's words come from the item's own
// title and summary, as the public notes have them: one call on the write model per item, or a
// fixed template. Nothing about the person ever reaches the model: the greeting that names them
// is added by code afterwards. Security, embargoed, excluded and hidden changes give no note.
import type {
  Change,
  Config,
  Item,
  Requester,
  RequesterComment,
  RequesterNote,
  RequesterNotes,
} from "@justshipped/sdk";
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
import { requesterFileName } from "../bundle/requesters";
import { type RequestersByChange, requesterIdentity } from "../collect/requesters";
import { type CheckRules, checkText, type NameRules } from "./check";
import { FIXED_TITLE_NOTE, type Voice, voiceSection } from "./prompts";

/** The longest subject kept. */
export const SUBJECT_MAX = 120;
/** The longest note body the model may write, in characters. */
export const NOTE_BODY_MAX = 700;

export interface RequesterNotesInput {
  config: Config;
  app: string;
  version: string;
  /** The items the public notes show, with their written titles and summaries. */
  items: readonly Item[];
  changes: readonly Change[];
  /** Who asked for each ticket change, from `takeRequesters`. */
  requesters: RequestersByChange;
  /** The note files the bundle already has, by file name: their keys and a person's edits are kept. */
  previous: ReadonlyMap<string, RequesterNotes>;
  /** The session for the next call, or `undefined` once there is none (rules only). */
  session?: (() => ModelSession | undefined) | undefined;
  /** The write model's id. */
  model: string;
  /** The owner's reviewed voice profile: trusted config. */
  voiceProfile?: string | undefined;
  /** How a note is checked against the items a person renamed (from the write stage). */
  nameRules?: NameRules | undefined;
}

export interface RequesterNotesResult {
  /** File name (inside `internal/requesters/`) -> its content. */
  files: Map<string, RequesterNotes>;
  notes: number;
  comments: number;
  /** Counts only: never a name, an address or a handle. */
  warnings: string[];
}

/** Whether a change may be told about: public, and not security, embargoed or excluded. */
export function mayTell(change: Change): boolean {
  const c = change.classification;
  return c.audience === "public" && !c.security && !c.embargoed && !c.excluded;
}

/**
 * The changes of an item a note may come from: its own changes that may be told about, and
 * the tickets that may be told about linked to one of those. A ticket hidden with a hidden
 * change (`ticket-of-change`) is excluded, so it never counts.
 */
export function itemChanges(item: Item, changes: readonly Change[]): Change[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const own = item.changeIds.flatMap((id) => {
    const change = byId.get(id);
    return change !== undefined && mayTell(change) ? [change] : [];
  });
  const ownIds = new Set(own.map((change) => change.id));
  const linkedIds = new Set(own.flatMap((change) => change.linked));
  const tickets = changes.filter(
    (change) =>
      !ownIds.has(change.id) &&
      mayTell(change) &&
      (linkedIds.has(change.id) || change.linked.some((id) => ownIds.has(id))),
  );
  return [...own, ...tickets];
}

const NOTE_SYSTEM = [
  "You write a short, warm note telling one person that a change they asked for is in an app's new release.",
  "Write only from the item data: what the change does for them. Two to four sentences, plain words.",
  "No greeting and no sign-off: those are added separately. Never mention commits, pull requests, tickets, file names or code.",
  "Never promise anything the data does not say, and never guess who the person is.",
  'The "voice" data block holds the app owner\'s style settings: use those terms and none of the banned words.',
  UNTRUSTED_NOTICE,
].join("\n");

const NoteReply = z.object({
  subject: z.string().min(1).max(SUBJECT_MAX),
  body: z.string().min(1).max(NOTE_BODY_MAX),
});

/** The prompt for one item's note: the item's title and summary in a data block, and nothing else collected. */
export function notePrompt(input: {
  voice: Voice;
  app: string;
  version: string;
  item: Pick<Item, "title" | "summary" | "overridden">;
}): string {
  const fixed = input.item.overridden?.includes("title") === true;
  return [
    "Output: a note to a person who asked for this change",
    `Reply with a subject line (at most ${SUBJECT_MAX} characters) and the note's body.`,
    voiceSection(input.voice, NOTE_BODY_MAX),
    "Release:",
    dataBlock("release", { app: input.app, version: input.version }),
    "The change, as the public notes describe it:",
    dataBlock("item", {
      title: input.item.title,
      ...(fixed ? { fixed_title: true } : {}),
      summary: input.item.summary,
    }),
    ...(fixed ? [FIXED_TITLE_NOTE] : []),
  ].join("\n\n");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function itemLine(item: Pick<Item, "title" | "summary">): string {
  const title = oneLine(item.title);
  const summary = oneLine(item.summary);
  return summary === "" ? title : `${title}: ${summary}`;
}

function capped(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** The note's subject and body by rules, from the item alone. */
export function templateNote(
  app: string,
  version: string,
  item: Pick<Item, "title" | "summary">,
): { subject: string; body: string } {
  return {
    subject: capped(`${oneLine(item.title)}: now in ${app} ${version}`, SUBJECT_MAX),
    body: `You asked for this, and it is now in ${app} ${version}.\n\n${itemLine(item)}\n\nThank you for asking for it.`,
  };
}

/** The issue comment, by rules, from the item alone. It names no one. */
export function commentText(
  app: string,
  version: string,
  item: Pick<Item, "title" | "summary">,
): string {
  return `This shipped in ${app} ${version}.\n\n${itemLine(item)}\n\nThank you to everyone who asked for it.\n`;
}

/** "Hi Name," from the requester's name, else their handle; written by code, never by the model. */
export function greeting(requester: Requester): string {
  const who =
    requester.name ?? (requester.handle === undefined ? undefined : `@${requester.handle}`);
  return who === undefined ? "Hi," : `Hi ${who},`;
}

/** A random key for a note or comment: says nothing about the person. */
export function newKey(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

async function hashOf(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(text));
}

const GITLAB_ISSUE = /^issue:gitlab:(\d{1,9})$/;
const GITEA_ISSUE = /^issue:gitea:(\d{1,9})$/;
const GITHUB_TICKET = /^ticket:github:/;

/** An issue's address beside a merge or pull request's, from the forge API's own URL. */
function issueUrl(forge: "gitlab" | "gitea", requestUrl: string | undefined, number: string) {
  if (requestUrl === undefined || !URL.canParse(requestUrl)) return undefined;
  const url = new URL(requestUrl);
  if (url.protocol !== "https:" || url.search !== "" || url.hash !== "") return undefined;
  const pattern =
    forge === "gitlab" ? /^(.*)\/-\/merge_requests\/\d+\/?$/ : /^(.*)\/pulls\/\d+\/?$/;
  const base = pattern.exec(url.pathname)?.[1];
  if (base === undefined) return undefined;
  return `${url.origin}${base}${forge === "gitlab" ? "/-/issues/" : "/issues/"}${number}`;
}

/** The forge issues an item closed, with their addresses where the forge gave one. */
function itemIssues(
  changes: readonly Change[],
): { forge: RequesterComment["forge"]; issue: string; url?: string }[] {
  const found = new Map<
    string,
    { forge: RequesterComment["forge"]; issue: string; url?: string }
  >();
  for (const change of changes) {
    if (GITHUB_TICKET.test(change.id) && change.source === "github") {
      found.set(change.id, {
        forge: "github",
        issue: change.id,
        ...(change.url === undefined ? {} : { url: change.url }),
      });
    }
    for (const id of change.linked) {
      const gitlab = GITLAB_ISSUE.exec(id)?.[1];
      const gitea = GITEA_ISSUE.exec(id)?.[1];
      const forge = gitlab !== undefined ? "gitlab" : gitea !== undefined ? "gitea" : undefined;
      const number = gitlab ?? gitea;
      if (forge === undefined || number === undefined || found.has(id)) continue;
      const url = issueUrl(forge, change.url, number);
      found.set(id, { forge, issue: id, ...(url === undefined ? {} : { url }) });
    }
  }
  return [...found.values()];
}

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/**
 * Writes the note files for this run. First language only. Each item with people who asked
 * gets one model call (stage `write`) for the words of its notes, checked like the other
 * outputs; a reply that fails the check, no model, or a failed call (after which the rest are
 * rules only) uses the template. A note or comment a person edited is kept as they left it.
 */
export async function composeRequesterNotes(
  input: RequesterNotesInput,
): Promise<RequesterNotesResult> {
  const { config, app, version } = input;
  const files = new Map<string, RequesterNotes>();
  const result: RequesterNotesResult = { files, notes: 0, comments: 0, warnings: [] };
  if (!config.outputs.requesters.enabled) return result;

  const voice: Voice = {
    audience: undefined,
    tone: config.voice.tone,
    rules: config.voice.rules,
    glossary: config.voice.glossary,
    bannedWords: config.voice.banned_words,
    examples: [],
    ...(input.voiceProfile === undefined ? {} : { profile: input.voiceProfile }),
  };
  const rules: CheckRules = {
    bannedWords: config.voice.banned_words,
    glossary: config.voice.glossary,
    allowTokens: [app],
    ...input.nameRules,
  };
  const earlierByItem = new Map(
    [...input.previous.values()].map((notes) => [notes.item.id, notes] as const),
  );
  let failed = false;
  let unchecked = 0;

  const words = async (item: Item): Promise<{ subject: string; body: string }> => {
    const fallback = templateNote(app, version, item);
    const session = failed ? undefined : input.session?.();
    if (session === undefined) return fallback;
    const prompt = notePrompt({ voice, app, version, item });
    try {
      const reply = await callModel(session, {
        stage: "write",
        model: input.model,
        system: NOTE_SYSTEM,
        prompt,
        schema: NoteReply,
      });
      const subject = oneLine(reply.object?.subject ?? "");
      const body = reply.object?.body.trim() ?? "";
      if (subject === "" || body === "") return fallback;
      if (checkText(`${subject}\n\n${body}`, rules).length > 0) {
        unchecked++;
        return fallback;
      }
      return { subject, body };
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      // Counted for an estimate, not failed: the next item's note is still asked for.
      if (error instanceof EstimateOnlyError) return fallback;
      failed = true;
      result.warnings.push(
        `${error.message} The notes for the people who asked were written by rules only from here on.`,
      );
      return fallback;
    }
  };

  for (const item of input.items) {
    if (item.audience !== "public") continue;
    const changes = itemChanges(item, input.changes);
    if (changes.length === 0) continue;

    const people = new Map<string, { requester: Requester; source: string; ticket: Change }>();
    for (const change of changes) {
      const asked = input.requesters.get(change.id);
      for (const requester of asked?.requesters ?? []) {
        const identity = requesterIdentity(requester);
        if (!people.has(identity)) {
          people.set(identity, { requester, source: asked?.source ?? "", ticket: change });
        }
      }
    }
    const issues = config.outputs.requesters.comments ? itemIssues(changes) : [];
    if (people.size === 0 && issues.length === 0) continue;

    const earlier = earlierByItem.get(item.id);
    const earlierNotes = new Map(
      (earlier?.notes ?? []).map((note) => [requesterIdentity(note.requester), note] as const),
    );
    const earlierComments = new Map(
      (earlier?.comments ?? []).map((comment) => [comment.issue, comment] as const),
    );

    const notes: RequesterNote[] = [];
    if (people.size > 0) {
      const written = await words(item);
      for (const [identity, { requester, source, ticket }] of people) {
        const text = `${greeting(requester)}\n\n${written.body}\n`;
        const kept = earlierNotes.get(identity);
        const edited = kept !== undefined && (await hashOf(kept.text)) !== kept.generatedHash;
        notes.push({
          key: kept?.key ?? newKey(),
          requester,
          source: source || ticket.source,
          ticket: ticket.id,
          ...(ticket.url === undefined ? {} : { url: ticket.url }),
          subject: edited ? kept.subject : written.subject,
          text: edited ? kept.text : text,
          generatedHash: edited ? kept.generatedHash : await hashOf(text),
        });
      }
    }
    const comments: RequesterComment[] = [];
    for (const issue of issues) {
      const text = commentText(app, version, item);
      const kept = earlierComments.get(issue.issue);
      const edited = kept !== undefined && (await hashOf(kept.text)) !== kept.generatedHash;
      comments.push({
        key: kept?.key ?? newKey(),
        forge: issue.forge,
        issue: issue.issue,
        ...(issue.url === undefined ? {} : { url: issue.url }),
        text: edited ? kept.text : text,
        generatedHash: edited ? kept.generatedHash : await hashOf(text),
      });
    }
    const name = requesterFileName(item.id, new Set(files.keys()));
    files.set(name, {
      schemaVersion: 1,
      version,
      item: { id: item.id, title: item.title },
      notes,
      comments,
    });
    result.notes += notes.length;
    result.comments += comments.length;
  }
  if (unchecked > 0) {
    result.warnings.push(
      `${unchecked} item${unchecked === 1 ? "'s" : "s'"} notes for the people who asked failed the text checks and were written by rules instead.`,
    );
  }
  return result;
}
