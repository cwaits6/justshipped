// SPDX-License-Identifier: Apache-2.0
// The model's claim check (stage `claims`): for each sentence, the changes that back it, or
// `unsupported` with a one-sentence reason. Optional; the rules run first and always.
import type { Claim } from "@justshipped/sdk";
import { z } from "zod";
import { looksLikeSecret } from "../bundle/secrets";
import { type ClaimContext, claimKey, isHiddenChange, splitSentences } from "../write/claims";
import { roughly } from "../write/counts";
import { callModel, type ModelSession } from "./call";
import { BudgetExhaustedError, EstimateOnlyError, ModelError, ModelOutputError } from "./errors";
import { dataBlock, UNTRUSTED_NOTICE } from "./prompt";

/** At most this many sentences go to the model in one run; the rest keep the rules' verdict. */
export const MAX_CLAIM_SENTENCES = 150;
/** Each change's body is cut to this many characters. */
const MAX_BODY = 1500;
const MAX_REASON = 200;
const DEFAULT_REASON = "No change in this release backs this sentence.";

const ClaimsReply = z.object({
  sentences: z.array(
    z.object({
      id: z.string(),
      supported: z.boolean(),
      changes: z.array(z.string()),
      reason: z.string(),
      /** What the sentence is: only a `claim` states a fact a change must back. */
      kind: z.enum(["claim", "no_claim", "known_fact"]).optional(),
    }),
  ),
});

export interface ClaimsCheckInput {
  /** Bundle path -> text, for the files to check. */
  files: Readonly<Record<string, string>>;
  context: ClaimContext;
  session: ModelSession;
  /** The classify model. */
  model: string;
  /**
   * The sentences to ask about, by file and offsets (`claimKey`). Left out, every sentence is
   * asked about. A sentence a person, the rules or an earlier run already decided is not sent.
   */
  only?: ReadonlySet<string> | undefined;
  /**
   * What each sentence is checked against, by the same key, given the changes its verdict
   * names (`CheckedSentence.basisWith`): recorded with the verdict.
   */
  basis?: ReadonlyMap<string, (changeIds: readonly string[]) => string> | undefined;
}

export interface ClaimsCheckResult {
  claims: Claim[];
  warnings: string[];
}

function systemPrompt(): string {
  return [
    "You check public release notes against the changes they were written from.",
    "For each sentence, list the ids of the changes whose text backs what it says. A number, a comparison (faster, all, every, never), a user count or a feature name must appear in, or follow plainly from, a change's text.",
    'A change may have an "impact": how many people an error it fixes reached ("users") and how many times it happened ("events"), exact and rounded ("about"), from an error tracker. These numbers back a sentence that states them, exactly or as "about" the rounded value, such as "fixed a crash that hit about 1,200 people". A count of people (people, users, customers) is backed by "users" only, never by "events"; a count of errors, crashes or times by "events" only. "Hundreds", "thousands" and "millions" are backed only by a count in that range (100 to 999, 1,000 to 999,999, a million or more).',
    'The "known_facts" block holds what is known about the app apart from the changes: its name, this version, the release date, who it is for and its site. A sentence that only restates one of these, or only says that this version is out, is supported with no ids and has kind "known_fact".',
    'A sentence that states no fact (a question, a greeting, thanks, a call to update or to read more) is supported with no ids and has kind "no_claim". Every other sentence has kind "claim".',
    'When no change and no known fact backs a sentence of kind "claim", set supported to false, list no ids, and give a reason of exactly one plain sentence saying what is not backed. Never set supported to false for a sentence that needs no backing.',
    "Reply with one entry for every sentence, using its id.",
    UNTRUSTED_NOTICE,
  ].join("\n");
}

/** Said only when an item carries a person's own words: they are decided, not checked. */
const BY_PERSON =
  'An item with "title_by_person": true was named by a person, and one with "summary_by_person": true has a summary a person wrote. Those words are decided: never set supported to false because a sentence uses them, and judge only what the sentence says beyond them.';

/** One line, first sentence only, no control characters, never empty or shaped like a credential. */
function cleanReason(reason: string): string {
  const line = reason
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).slice(0, MAX_REASON).trim();
  if (sentence === "" || looksLikeSecret(sentence)) return DEFAULT_REASON;
  return sentence;
}

// A reply that says "unsupported" while its own reason says nothing needs backing contradicts
// itself: the reason wins. Fixed patterns, matched against the model's words only.
const NEEDS_NONE =
  /\b(?:no (?:change|backing|support|evidence|source)s? (?:is |are )?(?:needed|required|necessary)|(?:needs?|requires?) no (?:backing|support|change|evidence)|(?:does not|doesn't|do not|don't) (?:need|require) (?:a change|any change|backing|support|to be backed)|need not be backed)\b/i;
// "Not a claim" says so only when nothing qualifies it: "not a claim any change supports" and
// "makes no claim the changes back" are flags of a real invention, and must stay flags.
const NO_CLAIM =
  /\b(?:not a (?:factual )?(?:claim|statement)|makes? no (?:factual )?claims?|states? no facts?)(?=\s*(?:$|[.,;:!)]|so\b))/i;
// "No change is needed to pause a habit, but no change says its history is kept" exempts only
// its first half: what follows a contrast is the flag, so the reason clears nothing.
const CONTRAST = /\b(?:but|however|although|though|yet|except|whereas|while)\b/i;
function noBackingNeeded(reason: string): boolean {
  return [NEEDS_NONE, NO_CLAIM].some((pattern) => {
    const match = pattern.exec(reason);
    return match !== null && !CONTRAST.test(reason.slice(match.index + match[0].length));
  });
}

/**
 * Asks the classify model which changes back each sentence of the given files. Only changes
 * that may be shown are sent (never a security, embargoed or excluded one), each under an
 * opaque id, with the sentences, all in data blocks. A reply that fails, or entries that name
 * an unknown sentence, are ignored; an unknown change id is dropped, and a claim backed only by
 * unknown ids gets no verdict. Every other verdict is recorded, a supported one that names no
 * change too, so the next run can keep it instead of asking again.
 */
export async function checkClaimsWithAi(input: ClaimsCheckInput): Promise<ClaimsCheckResult> {
  const { context, session, model } = input;
  const warnings: string[] = [];

  const shown = new Map<string, string>();
  const changes: {
    id: string;
    title: string;
    body?: string;
    note?: string;
    impact?: { users: number; users_about: number; events: number; events_about: number };
  }[] = [];
  const realChange = new Map<string, string>();
  const allowed = new Set(
    context.changes.filter((change) => !isHiddenChange(change)).map((change) => change.id),
  );
  const items: {
    id: string;
    title: string;
    title_by_person?: true;
    summary?: string;
    summary_by_person?: true;
    changes: string[];
  }[] = [];
  const byId = new Map(context.changes.map((change) => [change.id, change]));
  for (const item of context.items) {
    const own: string[] = [];
    for (const changeId of item.changeIds) {
      const change = byId.get(changeId);
      if (change === undefined || !allowed.has(changeId)) continue;
      let key = shown.get(changeId);
      if (key === undefined) {
        key = `c${shown.size + 1}`;
        shown.set(changeId, key);
        realChange.set(key, changeId);
        changes.push({
          id: key,
          title: change.title,
          ...(change.body === undefined ? {} : { body: change.body.slice(0, MAX_BODY) }),
          // Its own key: the cut body may end before the section the note was read from.
          ...(change.note !== undefined && "text" in change.note ? { note: change.note.text } : {}),
          // Counts only, from an error tracker: never any of its text.
          ...(change.impact === undefined
            ? {}
            : {
                impact: {
                  users: change.impact.users,
                  users_about: roughly(change.impact.users),
                  events: change.impact.events,
                  events_about: roughly(change.impact.events),
                },
              }),
        });
      }
      own.push(key);
    }
    // An item with no change that may be shown is left out: its title may repeat a hidden one.
    if (own.length > 0) {
      items.push({
        id: `i${items.length + 1}`,
        title: item.title,
        ...(item.overridden?.includes("title") ? { title_by_person: true as const } : {}),
        ...(item.overridden?.includes("summary")
          ? { summary: item.summary, summary_by_person: true as const }
          : {}),
        changes: own,
      });
    }
  }

  const sentences: { id: string; file: string; start: number; end: number; text: string }[] = [];
  let skipped = 0;
  for (const [file, text] of Object.entries(input.files)) {
    for (const sentence of splitSentences(text, context)) {
      if (sentence.exempt) continue;
      if (input.only !== undefined && !input.only.has(claimKey({ file, ...sentence }))) continue;
      if (sentences.length >= MAX_CLAIM_SENTENCES) {
        skipped += 1;
        continue;
      }
      sentences.push({
        id: `s${sentences.length + 1}`,
        file,
        start: sentence.start,
        end: sentence.end,
        text: sentence.text,
      });
    }
  }
  if (sentences.length === 0) return { claims: [], warnings };
  if (skipped > 0) {
    warnings.push(
      `${skipped} sentences were left out of the model's claim check (at most ${MAX_CLAIM_SENTENCES} per run); the rules still checked them.`,
    );
  }

  const prompt = [
    "Check each sentence against the changes. Each item lists the ids of its changes.",
    ...(items.some((item) => item.title_by_person || item.summary_by_person) ? [BY_PERSON] : []),
    dataBlock(
      "sentences",
      sentences.map(({ id, text }) => ({ id, text })),
    ),
    dataBlock("known_facts", {
      app: context.app,
      version: context.version,
      ...(context.date === undefined ? {} : { date: context.date }),
      ...(context.audience === undefined ? {} : { audience: context.audience }),
      ...(context.description === undefined ? {} : { description: context.description }),
      ...(context.site === undefined ? {} : { site: context.site }),
    }),
    dataBlock("items", items),
    dataBlock("changes", changes),
  ].join("\n\n");

  let reply: z.infer<typeof ClaimsReply> | undefined;
  try {
    const result = await callModel(session, {
      stage: "claims",
      model,
      system: systemPrompt(),
      prompt,
      schema: ClaimsReply,
    });
    reply = result.object;
  } catch (error) {
    // Counted for an estimate, not failed.
    if (error instanceof EstimateOnlyError) return { claims: [], warnings };
    if (
      error instanceof BudgetExhaustedError ||
      error instanceof ModelError ||
      error instanceof ModelOutputError
    ) {
      warnings.push(`${error.message} The model's claim check was skipped; the rules still ran.`);
      return { claims: [], warnings };
    }
    throw error;
  }
  if (reply === undefined) {
    warnings.push(
      "The model's claim check gave no answer, so it was ignored; the rules still ran.",
    );
    return { claims: [], warnings };
  }

  const sentenceById = new Map(sentences.map((sentence) => [sentence.id, sentence]));
  const done = new Set<string>();
  let ignored = 0;
  let unbacked = 0;
  const claims: Claim[] = [];
  for (const entry of reply.sentences) {
    const sentence = sentenceById.get(entry.id);
    if (sentence === undefined || done.has(entry.id)) {
      ignored += 1;
      continue;
    }
    done.add(entry.id);
    const changeIds = [...new Set(entry.changes.flatMap((key) => realChange.get(key) ?? []))];
    const noClaim = entry.kind === "no_claim" || entry.kind === "known_fact";
    // Backed only by changes that are not in this release: no evidence, so no verdict to keep.
    if (entry.supported && !noClaim && entry.changes.length > 0 && changeIds.length === 0) {
      unbacked += 1;
      continue;
    }
    const supported = entry.supported || noClaim || noBackingNeeded(entry.reason);
    // A sentence that states no fact is backed by no change, whatever ids came with it.
    const named = entry.supported && !noClaim ? changeIds : [];
    const basis = input.basis?.get(claimKey(sentence))?.(named);
    const where = {
      file: sentence.file,
      start: sentence.start,
      end: sentence.end,
      ...(basis === undefined ? {} : { basis }),
    };
    if (supported) {
      claims.push({
        ...where,
        status: "supported",
        reason: "",
        changeIds: named,
        text: sentence.text,
        by: "model",
      });
    } else {
      claims.push({
        ...where,
        status: "unsupported",
        reason: cleanReason(entry.reason),
        changeIds: [],
        text: sentence.text,
        by: "model",
      });
    }
  }
  if (ignored > 0) {
    warnings.push(
      `The model's claim check named ${ignored} sentences that were not asked about; those entries were ignored.`,
    );
  }
  if (unbacked > 0) {
    warnings.push(
      `The model's claim check backed ${unbacked} sentences only with changes that are not in this release; those verdicts were ignored.`,
    );
  }
  return { claims, warnings };
}
