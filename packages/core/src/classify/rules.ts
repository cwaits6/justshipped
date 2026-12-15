// SPDX-License-Identifier: Apache-2.0
import type { Change, CollectedChange, Config, Override } from "@justshipped/sdk";
import picomatch from "picomatch";
import { cancelledReverts, type RevertRole, withoutPrReference } from "./reverts";

type Rules = Config["rules"];
type Classification = Change["classification"];

export interface ClassifyContext {
  rules: Rules;
  /** The app's audiences; they must include public and internal, and a human override must name one of them. */
  audiences: readonly string[];
  overrides: readonly Override[];
  /** Decide every change the rules leave open instead of passing it on to the AI. */
  noAi: boolean;
  /** The commits a collected pull request covers, so a revert that names one finds the pull request. */
  covered?: readonly CollectedChange[];
  /**
   * The ids of everything collected, in collected order (each source's commits newest first),
   * so a revert is only paired by subject with a change that came before it.
   */
  order?: readonly string[];
}

export interface RulesClassification {
  decided: Change[];
  undecided: CollectedChange[];
  genericLine: string | null;
  securityLine: string | null;
}

/**
 * What one step settled. Reasons are fixed sentences: collected text is untrusted
 * and a security change's details must never leak, so nothing from the change is
 * ever interpolated into a reason.
 */
interface Decision {
  audience: string;
  importance: number;
  decidedBy: Classification["decidedBy"];
  rule?: string;
  reason: string;
  embargoed?: true;
  excluded?: true;
  /** A human's explicit fold, which beats the importance threshold. */
  folded?: boolean;
}

interface SecuritySignal {
  decidedBy: "label" | "rule";
  rule: string;
  reason: string;
}

type PathMatcher = (path: string) => boolean;

interface Matchers {
  securityPath: PathMatcher | null;
  internalPath: PathMatcher | null;
}

interface HumanOverride {
  exclude: boolean;
  classification?: Extract<Override, { kind: "classification" }>;
}

const PUBLIC = "public";
const INTERNAL = "internal";
const PUBLIC_LABEL_IMPORTANCE = 3;
const SECURITY_IMPORTANCE = 3;
const RULES_ONLY_IMPORTANCE = 2;
/** A subject with no conventional type needs this many words to be listed on its own. */
const MIN_SUBJECT_WORDS = 3;
const TICKET_ID = /^ticket:/;
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const USER_VISIBLE_TYPES = new Set(["fix", "perf"]);

const CVE_REFERENCE = /\bCVE-\d{4}-\d{4,}\b/i;
const GHSA_REFERENCE = /\bGHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}\b/i;

/**
 * The rules half of Classify. Runs before any AI and decides what it can; the first
 * decision wins, in this order: human overrides, embargo label, skip label, a revert pair
 * that cancels out, an author's release note that is only a skip word, security, public label,
 * internal rules. Every change comes back, either decided or undecided.
 */
export function classifyByRules(
  changes: readonly CollectedChange[],
  ctx: ClassifyContext,
): RulesClassification {
  requireRuleAudiences(ctx.audiences);
  const matchers: Matchers = {
    securityPath: compileGlobs(ctx.rules.security.paths),
    internalPath: compileGlobs(ctx.rules.internal_paths),
  };
  const overrides = humanOverrides(ctx.overrides, ctx.audiences);
  const cancelled = cancelledReverts(changes, ctx.covered, ctx.order);
  const decided: Change[] = [];
  const undecided: CollectedChange[] = [];

  for (const change of changes) {
    const security = securitySignal(change, ctx.rules, matchers);
    const decision = decide(
      change,
      overrides.get(change.id),
      cancelled.get(change.id),
      security,
      ctx,
      matchers,
    );
    if (decision === undefined) {
      undecided.push(change);
      continue;
    }
    decided.push(toChange(change, decision, security !== undefined, ctx.rules));
  }

  return {
    decided,
    undecided,
    genericLine: needsGenericLine(decided) ? ctx.rules.generic_line : null,
    securityLine: decided.some(isShownSecurity) ? ctx.rules.security.line : null,
  };
}

/**
 * A commit its pull request covers is never classified, so its own security signal and
 * embargo label are read here by the same rules. It stays excluded and out of every output;
 * the flags keep a ticket linked to it hidden with it, whatever the pull request says.
 */
export function flagCovered(covered: readonly Change[], rules: Rules): Change[] {
  const matchers: Matchers = {
    securityPath: compileGlobs(rules.security.paths),
    internalPath: null,
  };
  return covered.map((change) => {
    const security = securitySignal(change, rules, matchers) !== undefined;
    const embargoed = change.labels.includes(rules.labels.embargo);
    if (!security && !embargoed) return change;
    const { classification: c } = change;
    return {
      ...change,
      classification: {
        ...c,
        security: c.security || security,
        embargoed: c.embargoed || embargoed,
      },
    };
  });
}

function decide(
  change: CollectedChange,
  override: HumanOverride | undefined,
  cancelled: RevertRole | undefined,
  security: SecuritySignal | undefined,
  ctx: ClassifyContext,
  matchers: Matchers,
): Decision | undefined {
  if (override !== undefined) return humanDecision(change, override, security, ctx, matchers);
  return (
    labelExclusion(change, ctx.rules) ??
    (cancelled === undefined ? undefined : revertedDecision(cancelled)) ??
    authorSkipDecision(change, ctx.rules) ??
    audienceDecision(change, security, ctx.rules, matchers) ??
    (ctx.noAi ? rulesOnlyDecision(change) : undefined)
  );
}

/**
 * The author's release note was only a skip word (`rules.author_note.skip_words`). The reason
 * quotes the configured word the note matched, never the note: collected text stays out of
 * reasons.
 */
function authorSkipDecision(change: CollectedChange, rules: Rules): Decision | undefined {
  const { note } = change;
  if (note === undefined || !("skip" in note)) return undefined;
  const settings = rules.author_note;
  const word = settings.skip_words.find((candidate) => candidate === note.skip);
  if (!settings.enabled || word === undefined) return undefined;
  const base = {
    ...excludedBase(),
    decidedBy: "rule",
    rule: "author_note.skip",
  } as const;
  return settings.skip_as === "excluded"
    ? {
        ...base,
        reason: `Its author's release note says ${JSON.stringify(word)}, so it stays out of every output.`,
        excluded: true,
      }
    : {
        ...base,
        reason: `Its author's release note says ${JSON.stringify(word)}, so it stays out of the public notes.`,
      };
}

/**
 * Excluded, not just internal: a reverted fix must not bring in the generic line, and neither
 * half of the pair belongs in the developer notes or the support memo.
 */
function revertedDecision(role: RevertRole): Decision {
  return {
    ...excludedBase(),
    decidedBy: "rule",
    rule: "reverted",
    reason:
      role === "reverted"
        ? "It was reverted in this release, so it and its revert cancel out."
        : "It reverts a change made in this release, so the two cancel out.",
    excluded: true,
  };
}

function humanDecision(
  change: CollectedChange,
  override: HumanOverride,
  security: SecuritySignal | undefined,
  ctx: ClassifyContext,
  matchers: Matchers,
): Decision {
  if (override.exclude) {
    return {
      ...excludedBase(),
      decidedBy: "human",
      reason: "A person excluded this change from every output.",
      excluded: true,
    };
  }
  // Not judged by its subject: a person who reclassifies a change has read it.
  const skipped = authorSkipDecision(change, ctx.rules);
  const base =
    skipped ?? audienceDecision(change, security, ctx.rules, matchers) ?? rulesOnlyDecision();
  const { audience, importance, folded } = override.classification ?? {};
  return {
    audience: audience ?? base.audience,
    importance: importance ?? base.importance,
    decidedBy: "human",
    reason: "A person reclassified this change.",
    ...(folded === undefined ? {} : { folded }),
    // Only a new audience lifts the author's skip: an importance alone leaves it where it was.
    ...(audience === undefined && skipped?.excluded === true ? { excluded: true } : {}),
  };
}

function labelExclusion(change: CollectedChange, rules: Rules): Decision | undefined {
  if (change.labels.includes(rules.labels.embargo)) {
    return {
      ...excludedBase(),
      decidedBy: "label",
      rule: "labels.embargo",
      reason:
        "It carries the embargo label, so it stays out of every output until the label is removed.",
      embargoed: true,
      excluded: true,
    };
  }
  if (change.labels.includes(rules.labels.skip)) {
    return {
      ...excludedBase(),
      decidedBy: "label",
      rule: "labels.skip",
      reason: "It carries the skip label, so it stays out of every output.",
      excluded: true,
    };
  }
  return undefined;
}

/** Security, the public label, then the internal rules. */
function audienceDecision(
  change: CollectedChange,
  security: SecuritySignal | undefined,
  rules: Rules,
  matchers: Matchers,
): Decision | undefined {
  if (security !== undefined) {
    return { audience: PUBLIC, importance: SECURITY_IMPORTANCE, ...security };
  }
  if (change.labels.includes(rules.labels.public)) {
    return {
      audience: PUBLIC,
      importance: PUBLIC_LABEL_IMPORTANCE,
      decidedBy: "label",
      rule: "labels.public",
      reason: "It carries the public label.",
    };
  }
  const internal = internalRule(change, rules, matchers);
  return internal === undefined
    ? undefined
    : { audience: INTERNAL, importance: 1, decidedBy: "rule", ...internal };
}

function internalRule(
  change: CollectedChange,
  rules: Rules,
  matchers: Matchers,
): { rule: string; reason: string } | undefined {
  if (change.type !== undefined && rules.internal_commit_types.includes(change.type)) {
    return { rule: "internal_commit_types", reason: "Its commit type is configured as internal." };
  }
  if (change.author !== undefined && rules.internal_authors.includes(change.author)) {
    return { rule: "internal_authors", reason: "Its author is configured as internal." };
  }
  const { internalPath } = matchers;
  if (internalPath !== null && change.paths.length > 0 && change.paths.every(internalPath)) {
    return { rule: "internal_paths", reason: "Every path it changes matches the internal paths." };
  }
  return undefined;
}

/**
 * Both outcomes keep the rule id `no_ai`: AI classification reads that id to tell the changes
 * the rules left open, so the model is still asked about a subject that says little.
 */
function rulesOnlyDecision(change?: CollectedChange): Decision {
  const base = { audience: PUBLIC, decidedBy: "rule", rule: "no_ai" } as const;
  if (change !== undefined && saysLittle(change)) {
    return {
      ...base,
      importance: 1,
      reason:
        "Rules only: its subject has no conventional type and fewer than three words, so it is folded.",
      folded: true,
    };
  }
  return {
    ...base,
    importance: RULES_ONLY_IMPORTANCE,
    reason: "Rules only: no AI classification.",
  };
}

/**
 * A commit or pull request subject such as "wip", "fix" or "update stuff": no conventional
 * type and fewer than three words, not counting a trailing `(#N)`. A ticket's title is a
 * person's description of the work, so it is never judged this way; nor is a subject in a
 * script that puts no spaces between words, where a whole sentence counts as one word. A change
 * whose author wrote a release note is listed by that note, whatever its subject says.
 */
function saysLittle(change: CollectedChange): boolean {
  if (change.type !== undefined || TICKET_ID.test(change.id)) return false;
  if (change.note !== undefined && "text" in change.note) return false;
  if (UNSPACED_SCRIPT.test(change.title)) return false;
  const words = withoutPrReference(change.title)
    .split(/\s+/)
    .filter((word) => word !== "");
  return words.length < MIN_SUBJECT_WORDS;
}

function excludedBase(): Pick<Decision, "audience" | "importance"> {
  return { audience: INTERNAL, importance: 1 };
}

/**
 * Checked for every change, whatever decides it: a security change stays flagged and
 * folded even when a person reclassifies it, so its details can never reach an item.
 */
function securitySignal(
  change: CollectedChange,
  rules: Rules,
  matchers: Matchers,
): SecuritySignal | undefined {
  const fold = "so it is folded into the security line";
  if (change.labels.includes(rules.labels.security)) {
    return {
      decidedBy: "label",
      rule: "labels.security",
      reason: `It carries the security label, ${fold}.`,
    };
  }
  if (isSecurityWord(change.type) || scopeParts(change.scope).some(isSecurityWord)) {
    return {
      decidedBy: "rule",
      rule: "security.type",
      reason: `Its type or scope is security, ${fold}.`,
    };
  }
  const text = `${change.title}\n${change.body ?? ""}`;
  if (CVE_REFERENCE.test(text) || GHSA_REFERENCE.test(text)) {
    return {
      decidedBy: "rule",
      rule: "security.reference",
      reason: `It references a CVE or GHSA advisory, ${fold}.`,
    };
  }
  const { securityPath } = matchers;
  if (securityPath !== null && change.paths.some(securityPath)) {
    return {
      decidedBy: "rule",
      rule: "security.paths",
      reason: `It changes a path listed in the security paths, ${fold}.`,
    };
  }
  return undefined;
}

function isSecurityWord(word: string | undefined): boolean {
  return word?.trim().toLowerCase() === "security";
}

function scopeParts(scope: string | undefined): string[] {
  return scope === undefined ? [] : scope.split(/[,/]/);
}

function toChange(
  change: CollectedChange,
  decision: Decision,
  security: boolean,
  rules: Rules,
): Change {
  const excluded = decision.excluded === true;
  const classification: Classification = {
    audience: decision.audience,
    kind: kindOf(change.type),
    importance: decision.importance,
    decidedBy: decision.decidedBy,
    ...(decision.rule === undefined ? {} : { rule: decision.rule }),
    reason: decision.reason,
    security,
    embargoed: decision.embargoed === true,
    excluded,
  };
  return { ...change, classification, folded: isFolded(classification, decision, rules) };
}

function isFolded(classification: Classification, decision: Decision, rules: Rules): boolean {
  if (classification.excluded) return false;
  if (classification.security) return true;
  if (decision.folded !== undefined) return decision.folded;
  return foldedByImportance(classification.audience, classification.importance, rules);
}

/** A public change below `min_public_importance` is too minor to list on its own. */
export function foldedByImportance(audience: string, importance: number, rules: Rules): boolean {
  return audience === PUBLIC && importance < rules.min_public_importance;
}

export function kindOf(type: string | undefined): Classification["kind"] {
  switch (type) {
    case "feat":
      return "new";
    case "fix":
      return "fixed";
    case "perf":
      return "improved";
    default:
      return "other";
  }
}

/** True when a folded change, or an internal fix or perf change, needs the generic line. */
export function needsGenericLine(decided: readonly Change[]): boolean {
  return decided.some(
    ({ classification: c, folded, type }) =>
      !c.excluded &&
      !c.security &&
      (folded || (c.audience === INTERNAL && type !== undefined && USER_VISIBLE_TYPES.has(type))),
  );
}

function isShownSecurity({ classification: c }: Change): boolean {
  return c.security && !c.excluded;
}

/** The audiences rules decide between that `audiences` lacks. */
export function missingRuleAudiences(audiences: readonly string[]): string[] {
  return [PUBLIC, INTERNAL].filter((audience) => !audiences.includes(audience));
}

function requireRuleAudiences(audiences: readonly string[]): void {
  const missing = missingRuleAudiences(audiences);
  if (missing.length > 0) {
    throw new Error(
      `Rules classify changes as "${PUBLIC}" or "${INTERNAL}", but the app's audiences (${audiences.join(", ")}) lack ${missing.map((a) => `"${a}"`).join(" and ")}.`,
    );
  }
}

function humanOverrides(
  overrides: readonly Override[],
  audiences: readonly string[],
): Map<string, HumanOverride> {
  const byChange = new Map<string, HumanOverride>();
  for (const override of overrides) {
    if (override.kind === "text" || override.kind === "drop-demo" || override.kind === "item") {
      continue;
    }
    const entry = byChange.get(override.changeId) ?? { exclude: false };
    if (override.kind === "exclude") {
      entry.exclude = true;
    } else {
      if (override.audience !== undefined && !audiences.includes(override.audience)) {
        throw new Error(
          `An override for ${override.changeId} names the audience "${override.audience}", which is not one of: ${audiences.join(", ")}.`,
        );
      }
      entry.classification = { ...entry.classification, ...override };
    }
    byChange.set(override.changeId, entry);
  }
  return byChange;
}

function compileGlobs(patterns: readonly string[]): PathMatcher | null {
  return patterns.length === 0 ? null : picomatch([...patterns], { dot: true });
}
