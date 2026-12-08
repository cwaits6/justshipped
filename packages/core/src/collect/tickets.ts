// SPDX-License-Identifier: Apache-2.0
import type { Change, CollectedChange, Ctx } from "@justshipped/sdk";
import { COVERED_BY_PR_RULE } from "./link";

const TEAM_KEY = /^[A-Z][A-Z0-9]+$/;

// Anything shaped like a ticket identifier: a whole letters-and-digits run, a dash, a number.
// The pattern is fixed; which teams count is decided afterwards by set lookup, so no configured
// value is ever compiled into a regular expression.
const TICKET_SHAPED = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]+)-(\d{1,9})(?![A-Za-z0-9])/g;

/**
 * The ticket identifiers (`PEB-88`) a text names, limited to the given team keys so that
 * look-alikes such as `UTF-8` or `ISO-8601` never match. Matching ignores case, which covers
 * branch names (`peb-88-some-branch`); results are upper-case, de-duplicated, in first-seen order.
 */
export function ticketRefsIn(text: string, teams: readonly string[]): string[] {
  const keys = new Set(
    teams.map((team) => team.trim().toUpperCase()).filter((key) => TEAM_KEY.test(key)),
  );
  if (keys.size === 0) return [];
  const refs = new Set<string>();
  for (const match of text.matchAll(TICKET_SHAPED)) {
    const key = (match[1] ?? "").toUpperCase();
    if (keys.has(key)) refs.add(`${key}-${Number(match[2])}`);
  }
  return [...refs];
}

/**
 * The ticket identifiers a change references in its title, body, or source hints. Source hints
 * are collected with no team in mind, so they are filtered by the same rule.
 */
export function ticketRefs(
  change: Pick<CollectedChange, "title"> & Partial<Pick<CollectedChange, "body" | "hints">>,
  teams: readonly string[],
): string[] {
  const parts = [change.title, change.body ?? "", ...(change.hints?.ticketRefs ?? [])];
  return ticketRefsIn(parts.join("\n"), teams);
}

export const TICKET_RULE = "ticket-of-change";
const TICKET_ID = /^ticket:/;

export function isTicket(change: Pick<CollectedChange, "id">): boolean {
  return TICKET_ID.test(change.id);
}

/** What the ticket step asks of a resolver beyond the tickets themselves. */
export interface TicketOptions {
  /**
   * Report who asked for each ticket (`requesters`), because `outputs.requesters` is on. When
   * false, a resolver asks its service for no one and keeps no one.
   */
  requesters: boolean;
}

/**
 * What a source plugin adds to take part in the ticket step: it is handed every ticket
 * reference found in the other sources' changes and answers with ticket changes, each linked
 * to the changes that named it.
 */
export interface TicketResolver {
  resolveTickets(
    ctx: Ctx,
    refs: readonly { ref: string; changeId: string }[],
    settings: never,
    options?: TicketOptions,
  ): Promise<CollectedChange[]>;
  /**
   * The references this resolver reads from one change, for trackers whose references are not
   * `KEY-123` for a configured key (Shortcut's `sc-123`, GitHub's `#123`). Without it, the
   * references are the `KEY-123` ones for the keys in the `team` or `project` setting.
   */
  ticketRefs?(change: CollectedChange, settings: never): string[];
  /**
   * The `KEY` prefixes this resolver claims, checked against every other resolver's. Without
   * it, the keys in the `team` or `project` setting.
   */
  ticketKeys?(settings: never): string[];
}

export function isTicketResolver(plugin: object): plugin is TicketResolver {
  return "resolveTickets" in plugin && typeof plugin.resolveTickets === "function";
}

/** The `team` or `project` setting of a keyed tracker, as upper-case keys. */
function settingKeys(settings: unknown): string[] {
  if (typeof settings !== "object" || settings === null) return [];
  const value =
    "team" in settings ? settings.team : "project" in settings ? settings.project : undefined;
  return (Array.isArray(value) ? value : [value])
    .filter((key): key is string => typeof key === "string")
    .map((key) => key.trim().toUpperCase())
    .filter((key) => TEAM_KEY.test(key));
}

/** The keys a resolver claims: its own `ticketKeys`, else its `team` or `project` setting. */
export function claimedTicketKeys(resolver: TicketResolver, settings: unknown): string[] {
  const keys =
    resolver.ticketKeys !== undefined
      ? resolver.ticketKeys(settings as never)
      : settingKeys(settings);
  return [...new Set(keys.map((key) => key.toUpperCase()))];
}

/**
 * Keys claimed by more than one resolver (Linear team `PEB` and Jira project `PEB`), each with
 * the ids of the plugins claiming it. A reference with such a key could be either tracker's, so
 * it is looked up in neither.
 */
export function ticketKeyCollisions(
  resolvers: readonly { id: string; keys: readonly string[] }[],
): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const { id, keys } of resolvers) {
    for (const key of new Set(keys)) owners.set(key, [...(owners.get(key) ?? []), id]);
  }
  return new Map([...owners].filter(([, ids]) => ids.length > 1));
}

const REF_KEY = /^([A-Za-z][A-Za-z0-9]+)-\d/;

/**
 * Runs one resolver over the references the collected changes hold: its own `ticketRefs`, or
 * the `KEY-123` references for its `team` or `project` keys. A reference whose key is in
 * `skipKeys` (claimed by two trackers) is left out. With no references there is nothing to
 * look up and the resolver is not called.
 */
export async function resolveTickets(
  resolver: TicketResolver,
  ctx: Ctx,
  collected: readonly CollectedChange[],
  settings: unknown,
  skipKeys: ReadonlySet<string> = new Set(),
  options: TicketOptions = { requesters: false },
): Promise<CollectedChange[]> {
  const keys = settingKeys(settings).filter((key) => !skipKeys.has(key));
  const refsOf = (change: CollectedChange): string[] =>
    resolver.ticketRefs !== undefined
      ? resolver.ticketRefs(change, settings as never)
      : ticketRefs(change, keys);
  const refs = collected
    .filter((change) => !isTicket(change))
    .flatMap((change) =>
      refsOf(change)
        .filter((ref) => !skipKeys.has((REF_KEY.exec(ref)?.[1] ?? "").toUpperCase()))
        .map((ref) => ({ ref, changeId: change.id })),
    );
  if (refs.length === 0) return [];
  return resolver.resolveTickets(ctx, refs, settings as never, options);
}

/**
 * A ticket takes the whole classification of a security, embargoed or excluded change it
 * links to, so the ticket's text of a hidden change is hidden with it. A commit covered by
 * its pull request counts only when it is itself security or embargoed (see `flagCovered`):
 * otherwise the ticket is linked to that pull request as well, and follows it.
 * `known` holds the changes decided so far; a ticket linked to none that is hidden comes back
 * `undefined`. The reason is a fixed sentence: collected text is never interpolated.
 */
export function hiddenTicket(
  ticket: CollectedChange,
  known: ReadonlyMap<string, Change>,
): Change | undefined {
  for (const id of ticket.linked) {
    const other = known.get(id);
    if (other === undefined || isTicket(other)) continue;
    const { classification: c } = other;
    if (c.rule === COVERED_BY_PR_RULE && !c.security && !c.embargoed) continue;
    if (c.security || c.embargoed || c.excluded) {
      return {
        ...ticket,
        classification: {
          ...c,
          decidedBy: "rule",
          rule: TICKET_RULE,
          reason: "It is the ticket of a change that is kept out of the notes.",
        },
        folded: other.folded,
      };
    }
  }
  return undefined;
}

/** Applies `hiddenTicket` to every ticket among `changes`; `others` are consulted but not returned. */
export function hideTickets(changes: readonly Change[], others: readonly Change[] = []): Change[] {
  const known = new Map([...changes, ...others].map((change) => [change.id, change]));
  return changes.map((change) => {
    if (!isTicket(change) || change.classification.decidedBy === "human") return change;
    const { classification: _c, folded: _f, itemId: _i, ...collected } = change;
    return hiddenTicket(collected, known) ?? change;
  });
}
