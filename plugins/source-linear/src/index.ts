// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import { z } from "zod";
import { fetchIssues, type TicketKey } from "./api";

const TeamKey = z
  .string()
  .transform((key) => key.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z][A-Z0-9]+$/, "Expected a team key such as PEB"));

const LinearSourceSettings = z.object({
  /** Team key, such as `PEB`, or a list of them. Only these teams' tickets are looked up. */
  team: z.union([TeamKey, z.array(TeamKey).min(1)]),
  /** Name of the env var holding a Linear API key or OAuth access token. */
  token_env: z.string().min(1).default("LINEAR_API_KEY"),
});
type LinearSourceSettings = z.infer<typeof LinearSourceSettings>;

/** A ticket identifier (`PEB-88`, any case) and the id of the change that referenced it. */
export interface TicketReference {
  ref: string;
  changeId: string;
}

const REF = /^([A-Z][A-Z0-9]+)-(\d+)$/;

/** Linear rejects a lookup holding a number past the signed 32-bit range. */
const MAX_TICKET_NUMBER = 2_147_483_647;

/**
 * Turns ticket references found in other sources' changes into ticket changes, each linked back
 * to the changes that referenced it. References outside the configured teams, and tickets Linear
 * does not have, are ignored. Ticket text is untrusted data and is passed through unchanged.
 */
export async function resolveTickets(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  refs: readonly TicketReference[],
  settings: LinearSourceSettings,
  options: { requesters: boolean } = { requesters: false },
): Promise<CollectedChange[]> {
  const teams = new Set(typeof settings.team === "string" ? [settings.team] : settings.team);
  const wanted = new Map<string, { key: TicketKey; changeIds: Set<string> }>();
  for (const { ref, changeId } of refs) {
    const match = REF.exec(ref.trim().toUpperCase());
    if (match?.[1] === undefined || match[2] === undefined || !teams.has(match[1])) continue;
    const number = Number(match[2]);
    if (number > MAX_TICKET_NUMBER) continue;
    const identifier = `${match[1]}-${number}`;
    const entry = wanted.get(identifier) ?? {
      key: { team: match[1], number },
      changeIds: new Set<string>(),
    };
    entry.changeIds.add(changeId);
    wanted.set(identifier, entry);
  }
  if (wanted.size === 0) return [];

  const token = ctx.env(settings.token_env);
  if (token === undefined || token === "") {
    throw new Error(
      `Linear needs a token: set the ${settings.token_env} environment variable to an API key.`,
    );
  }
  const issues = await fetchIssues(
    ctx,
    { token, tokenEnv: settings.token_env },
    [...wanted.values()].map((entry) => entry.key),
    { needs: options.requesters },
  );

  const found = new Map(issues.map((issue) => [issue.identifier.toUpperCase(), issue]));
  const changes: CollectedChange[] = [];
  for (const [identifier, { changeIds }] of wanted) {
    const issue = found.get(identifier);
    if (issue === undefined) continue;
    const change: CollectedChange = {
      id: `ticket:linear:${identifier}`,
      source: "linear",
      title: issue.title,
      url: issue.url,
      labels: (issue.labels?.nodes ?? []).map((label) => label.name),
      paths: [],
      breaking: false,
      linked: [...changeIds],
      hints: { prNumbers: [], ticketRefs: [] },
    };
    if (issue.description != null && issue.description !== "") change.body = issue.description;
    if (options.requesters) {
      // A customer is an organization with a name; Linear gives no email for it.
      const names = new Set(
        (issue.needs?.nodes ?? []).flatMap((need) => {
          const name = need.customer?.name.trim();
          return name ? [name] : [];
        }),
      );
      if (names.size > 0) change.requesters = [...names].map((name) => ({ name }));
    }
    changes.push(change);
  }
  ctx.logger.debug(`Linear: ${changes.length} of ${wanted.size} referenced tickets found.`);
  return changes;
}

/**
 * Tickets are found from references in other sources' changes, so `collect` has nothing to
 * return on its own: the pipeline calls `resolveTickets` with the references it found.
 */
export const linearSource = defineSourcePlugin({
  id: "linear",
  kind: "source",
  version: "0.0.0",
  settings: LinearSourceSettings,
  collect: async () => [],
  resolveTickets,
});
