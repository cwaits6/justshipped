// SPDX-License-Identifier: Apache-2.0
// The readiness result as a commit status on the release pull request's head commit
// (`review.status`), so a branch rule can require it before the merge.
import type { Config } from "@justshipped/sdk";
import { type GitHubAccess, postCommitStatus } from "../flow";
import { readinessStatus } from "../readiness/gate";
import type { Finding } from "../readiness/readiness";

export interface ReadinessStatusResult {
  state: "success" | "failure";
  context: string;
  description: string;
  /** False when it was not posted: a rehearsal, no head commit, or the forge refused it. */
  posted: boolean;
}

/**
 * Posts the status, or with no `access` only says what it would be. A failure to post is a
 * warning that names the permission the job needs: it never fails the preview.
 */
export async function postReadinessStatus(options: {
  access: GitHubAccess | undefined;
  sha: string | undefined;
  config: Config;
  findings: readonly Finding[];
  targetUrl?: string | undefined;
  warn: (message: string) => void;
}): Promise<ReadinessStatusResult> {
  const { status } = options.config.review;
  const { state, description } = readinessStatus(options.findings, status.fail_on);
  const result = { state, context: status.context, description, posted: false };
  if (options.access === undefined) return result;
  if (options.sha === undefined) {
    options.warn(
      `The ${status.context} status was not posted: the event names no head commit for the pull request.`,
    );
    return result;
  }
  try {
    await postCommitStatus(options.access, options.sha, {
      state,
      context: status.context,
      description,
      targetUrl: options.targetUrl,
    });
    return { ...result, posted: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    options.warn(
      `The ${status.context} status was not posted: ${reason}. The job needs statuses: write to post it (review.status).`,
    );
    return result;
  }
}
