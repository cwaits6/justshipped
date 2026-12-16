// SPDX-License-Identifier: Apache-2.0
import {
  ConfigError,
  docsTargetRun,
  gateNote,
  gateSkip,
  type ReviewGate,
  resolvePluginEntry,
  reviewGate,
  targetSeesInternal,
  withoutSecrets,
  withTargetBundle,
} from "@justshipped/core";
import { partlyPublished, type TargetPlugin } from "@justshipped/sdk";
import { holdsSecret, type LocatedBundle, readPublished, writePublished } from "./bundles";
import { writeChecklist } from "./checklist";
import { attachWarnings, HttpError } from "./errors";
import type { Studio } from "./studio";

type TargetLink = { label: string; url: string };

interface Resolved {
  id: string;
  plugin: TargetPlugin;
  settings: unknown;
  /** Set when the target has nothing to send (the docs target with no docs updates): why. */
  nothing?: string;
  /** What the docs target left out before running (a docs page changed since its edit). */
  warnings: string[];
}

/** The most warnings one publish returns, and the most characters each may have. */
const MAX_WARNINGS = 20;
const MAX_WARNING_LENGTH = 500;

/** The configured target `id` names, with its settings parsed by the plugin's own schema. */
async function resolveTarget(studio: Studio, dir: string, id: string): Promise<Resolved> {
  const entry = studio.config.targets.find((target) => (target.id ?? target.plugin) === id);
  if (entry === undefined) throw new HttpError(404, "No target with that id is configured.");
  // The same resolution `publish` and `ship` use, so `exec` and npm targets work here too.
  const { plugin, settings } = await resolvePluginEntry("target", entry, {
    available: studio.targets,
    load: studio.loadPlugin,
    configFile: studio.configPath ?? "config",
    where: `targets (${id})`,
  }).catch((error: unknown) => {
    if (error instanceof ConfigError && error.message.includes("is available")) {
      throw new HttpError(404, "That target's plugin is not available in the studio.");
    }
    throw error;
  });
  // The target `outputs.docs.target` names sends the docs updates, as `publish` does.
  const docs = await docsTargetRun({
    config: studio.config,
    configFile: studio.configPath ?? "config",
    id,
    plugin,
    firstParty: studio.targets,
    dir,
    cwd: studio.cwd,
  });
  const warnings = docs?.warnings ?? [];
  if (docs?.kind === "nothing") {
    return { id, plugin, settings: undefined, nothing: docs.reason, warnings };
  }
  const merged =
    docs?.kind === "run" ? { ...docs.defaults, ...settings, ...docs.overrides } : settings;
  // Ids from the last publish let a scheduler target update its drafts instead of adding more.
  const published = await readPublished(dir);
  const ids = Object.hasOwn(published, id) ? (published[id]?.ids ?? {}) : {};
  if (Object.keys(ids).length > 0) {
    const withExisting = plugin.settings.safeParse({ ...merged, existing: ids });
    if (withExisting.success) return { id, plugin, settings: withExisting.data, warnings };
  }
  const parsed = plugin.settings.safeParse(merged);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(settings)"}: ${issue.message}`,
    );
    throw new HttpError(400, `That target's settings are not valid: ${problems.join("; ")}`);
  }
  return { id, plugin, settings: parsed.data, warnings };
}

/**
 * The studio plans and publishes one target per request (the share box asks for each place on
 * its own), so each request makes one public copy of the bundle, its files hard-linked, and
 * removes it when the target is done.
 */
function seesInternal(studio: Studio, target: Resolved): boolean {
  return targetSeesInternal(target.plugin, target.settings, studio.targets);
}

/** With `review.require_approval`, what is held back from the targets, as `publish` reads it. */
async function gateOf(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
): Promise<ReviewGate | undefined> {
  if (!studio.config.review.require_approval) return undefined;
  return reviewGate(dir, bundle.outputs, bundle.translations, {
    feed: studio.config.review.feed_approval,
  });
}

export async function planTarget(studio: Studio, located: LocatedBundle, id: string) {
  const { dir } = located;
  const target = await resolveTarget(studio, dir, id);
  if (target.nothing !== undefined)
    return { summary: "", actions: [], unavailable: target.nothing };
  const gate = await gateOf(studio, located);
  // A place whose pieces are not approved is shown as not available yet, and why.
  const skipped =
    gate === undefined ? undefined : gateSkip(target.plugin, studio.targets, gate, target.settings);
  if (skipped !== undefined) return { summary: "", actions: [], unavailable: skipped };
  const note =
    gate === undefined ? undefined : gateNote(target.plugin, studio.targets, gate, target.settings);
  // As `publish` does: a target is handed the bundle without `internal/` unless it may see it.
  const plan = await withTargetBundle(
    dir,
    seesInternal(studio, target),
    (handle) => target.plugin.plan(studio.ctx(), handle, target.settings),
    { leaveOut: gate?.unapproved },
  );
  // As with a publish result: text shaped like a credential is not shown.
  return {
    summary: holdsSecret(plan.summary) ? "" : plan.summary,
    actions: [...plan.actions.filter((action) => !holdsSecret(action)), ...(note ? [note] : [])],
  };
}

export async function publishTarget(studio: Studio, located: LocatedBundle, id: string) {
  const { dir } = located;
  const target = await resolveTarget(studio, dir, id);
  if (target.nothing !== undefined) {
    // Every docs page left out: say which and why, not only that there is nothing to send.
    throw new HttpError(409, target.nothing, undefined, shownWarnings(target.warnings));
  }
  const gate = await gateOf(studio, located);
  const skipped =
    gate === undefined ? undefined : gateSkip(target.plugin, studio.targets, gate, target.settings);
  if (skipped !== undefined) throw new HttpError(409, skipped);
  // The target's warnings (a docs page left out, say) are kept to show, as the CLI prints them.
  const said = [...target.warnings];
  const base = studio.ctx();
  const ctx = {
    ...base,
    logger: { ...base.logger, warn: (message: string) => said.push(message) },
  };
  const checklist = () => writeChecklist(studio, located, gate);
  // What a target made before it failed, or before it stopped and sent nothing: added to its
  // earlier ids and links, so the next try updates those and creates only what is missing.
  const recordBeside = async (made: { links: TargetLink[]; ids: Record<string, string> }) => {
    const kept = withoutSecrets(made);
    const published = new Map(Object.entries(await readPublished(dir)));
    const before = published.get(id);
    // As the ids: the links of drafts this try did not reach stay on record.
    // The record may have been edited by hand, so they are looked at as a result is.
    const earlier = withoutSecrets({ links: before?.links ?? [], ids: {} }).links.filter(
      (old) => !kept.links.some((link) => link.label === old.label),
    );
    published.set(id, {
      publishedAt: studio.now().toISOString(),
      links: [...earlier, ...kept.links],
      ids: { ...before?.ids, ...kept.ids },
    });
    await writePublished(dir, Object.fromEntries(published));
  };
  const result = await withTargetBundle(
    dir,
    seesInternal(studio, target),
    (handle) => target.plugin.publish(ctx, handle, target.settings),
    { leaveOut: gate?.unapproved },
  ).catch(async (error: unknown) => {
    // A target that made something before it failed: recorded beside its earlier ids, so the
    // next try updates those drafts and creates only what is missing.
    const made = partlyPublished(error);
    if (made !== undefined) {
      let recorded = false;
      await (async () => {
        await recordBeside(made);
        recorded = true;
        await checklist();
      })().catch((failure: unknown) => {
        const why = failure instanceof Error ? failure.message : String(failure);
        // Once the ids are on record a re-run reuses them: only the list is missing then.
        said.push(
          recorded
            ? `The launch checklist could not be written: ${why}`
            : `What was made before the failure could not be saved, so a re-run may make it again: ${why}`,
        );
      });
    }
    // A target that failed after a warning (a docs page left out) still has it shown.
    attachWarnings(error, shownWarnings(said));
    throw error;
  });
  if (typeof result.skipped === "string" && result.skipped.trim() !== "") {
    // The target ran and sent nothing (a pull request its checks refused): not shown as shared.
    // Only ids it really made, such as a branch head it moved, are added to what was recorded.
    const { links: madeLinks, ids: madeIds } = withoutSecrets(result);
    const before = (await readPublished(dir))[id]?.ids ?? {};
    if (
      madeLinks.length > 0 ||
      Object.entries(madeIds).some(([key, value]) => before[key] !== value)
    ) {
      await recordBeside(result);
    }
    const reason = result.skipped.replace(/\s+/g, " ").trim().slice(0, 500);
    throw new HttpError(
      409,
      holdsSecret(reason) ? "The target sent nothing." : reason,
      undefined,
      shownWarnings(said),
    );
  }
  // A link or id shaped like a credential is dropped: it is neither stored nor shown.
  const { links, ids } = withoutSecrets(result);
  const published = new Map(Object.entries(await readPublished(dir)));
  published.set(id, { publishedAt: studio.now().toISOString(), links, ids });
  await writePublished(dir, Object.fromEntries(published));
  // The checklist is a record of the share, never a reason for it to fail.
  await checklist().catch((error: unknown) => {
    said.push(
      `The launch checklist could not be written: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return { links, ids, warnings: shownWarnings(said) };
}

/**
 * The warnings a publish returns: plain text, at most `MAX_WARNINGS`, each cut short. One
 * shaped like a credential is dropped, as a link or a plan line is.
 */
function shownWarnings(warnings: readonly string[]): string[] {
  const shown: string[] = [];
  for (const warning of warnings) {
    if (typeof warning !== "string" || holdsSecret(warning)) continue;
    const text =
      warning.length > MAX_WARNING_LENGTH
        ? `${warning.slice(0, MAX_WARNING_LENGTH - 1)}…`
        : warning;
    if (!shown.includes(text)) shown.push(text);
    if (shown.length === MAX_WARNINGS) break;
  }
  return shown;
}
