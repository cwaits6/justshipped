// SPDX-License-Identifier: Apache-2.0
// The readiness findings as a gate: what `ship --check` and `publish --check` stop on, and the
// commit status `preview` posts. The findings themselves are decided in `readiness.ts`.
import type { Finding } from "./readiness";

/** `publish.check` and `--check`: what stops a run that sends. */
export type CheckLevel = "off" | "errors" | "warnings";

export const CHECK_LEVELS: readonly CheckLevel[] = ["off", "errors", "warnings"];

/** A `--check` value, or a plain error naming the ones there are. */
export function checkLevel(value: string): CheckLevel {
  if ((CHECK_LEVELS as readonly string[]).includes(value)) return value as CheckLevel;
  throw new Error(
    `--check must be one of ${CHECK_LEVELS.join(", ")}, not ${JSON.stringify(value)}`,
  );
}

/** The findings that stop a run at `level`: none when off, the errors, or every finding. */
export function blockingFindings(findings: readonly Finding[], level: CheckLevel): Finding[] {
  if (level === "off") return [];
  return level === "warnings"
    ? [...findings]
    : findings.filter((finding) => finding.severity === "error");
}

/** The readiness check stopped a run before it sent anything. The CLI exits 7 for it. */
export class NotReadyError extends Error {
  override readonly name = "NotReadyError";
  readonly findings: readonly Finding[];
  readonly level: Exclude<CheckLevel, "off">;

  constructor(findings: readonly Finding[], level: Exclude<CheckLevel, "off">) {
    const count = findings.length;
    super(
      `Not ready: the readiness check found ${count} ${count === 1 ? "finding" : "findings"} that ${level === "errors" ? "block a ship (errors)" : "block a ship (errors and warnings)"}. Nothing was sent, pushed or deleted. Fix ${count === 1 ? "it" : "them"} and run again, or run with --check off.`,
    );
    this.findings = findings;
    this.level = level;
  }
}

/** Throws `NotReadyError` when `findings` hold anything `level` blocks on. */
export function assertReady(findings: readonly Finding[], level: CheckLevel): void {
  if (level === "off") return;
  const blocking = blockingFindings(findings, level);
  if (blocking.length > 0) throw new NotReadyError(blocking, level);
}

/** GitHub's limit on a commit status's description. */
const STATUS_DESCRIPTION_MAX = 140;

/**
 * The commit status for the findings: `failure` when `failOn` blocks on any of them, with
 * counts only in the description, so no bundle text reaches it.
 */
export function readinessStatus(
  findings: readonly Finding[],
  failOn: Exclude<CheckLevel, "off">,
): { state: "success" | "failure"; description: string } {
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.length - errors;
  const blocked = blockingFindings(findings, failOn).length > 0;
  const counts =
    findings.length === 0
      ? "Nothing is missing from this launch"
      : [
          errors > 0 ? `${errors} ${errors === 1 ? "error" : "errors"}` : "",
          warnings > 0 ? `${warnings} ${warnings === 1 ? "warning" : "warnings"}` : "",
        ]
          .filter(Boolean)
          .join(" and ");
  const description = blocked
    ? `Not ready: ${counts}. See the preview comment.`
    : findings.length === 0
      ? `Ready. ${counts}.`
      : `Ready: ${counts}, none blocking.`;
  return {
    state: blocked ? "failure" : "success",
    description: description.slice(0, STATUS_DESCRIPTION_MAX),
  };
}
