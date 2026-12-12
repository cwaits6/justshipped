// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildAssetsModule, generatedPath } from "../scripts/gen-init-assets";
import { approvalsReach, shipWorkflows } from "./ci-start";
import { workflowSources } from "./init-assets.generated";

type Json = Record<string, unknown>;
// The changelog-site workflow builds the site and never ships, so it is not checked as one.
const names = (Object.keys(workflowSources) as (keyof typeof workflowSources)[]).filter(
  (name) => name !== "changelog-site",
);

describe("embedded init assets", () => {
  it("matches the example workflows and the default template it is generated from", () => {
    expect(
      readFileSync(generatedPath, "utf8") === buildAssetsModule(),
      "src/init-assets.generated.ts is stale: run `bun run gen:assets` in packages/cli",
    ).toBe(true);
  });

  describe.each(names)("the %s workflow", (name) => {
    const path = ".github/workflows/justshipped.yml";
    const doc = parse(workflowSources[name]) as Json;

    it("can be started by hand with the version to ship again", () => {
      const on = doc.on as Json;
      expect(on.workflow_dispatch).toEqual({
        inputs: {
          version: {
            description: "The released version to ship again, such as 1.2.0",
            required: true,
            type: "string",
          },
        },
      });
      expect(shipWorkflows([{ path, text: workflowSources[name] }])).toEqual([
        { path, dispatch: true },
      ]);
      // With approvals shared, nothing is left to flag in what init writes.
      expect(
        approvalsReach(
          { require_approval: true, share_on_branch: true },
          shipWorkflows([{ path, text: workflowSources[name] }]),
        ),
      ).toMatchObject([{ status: "ok" }]);
    });

    it("runs ship, and nothing that needs another event, for a run started by hand", () => {
      const jobs = doc.jobs as Record<string, Json>;
      const ship = jobs.ship as Json;
      const condition = ship.if as string | undefined;
      // The version comes from the event's inputs, never the command line.
      expect(JSON.stringify(ship.steps)).not.toContain("inputs.version");
      if (name === "tag-push") {
        expect(condition).toBeUndefined();
        const steps = ship.steps as Json[];
        const create = steps.find((step) => String(step.run ?? "").includes("gh release create"));
        expect(create?.if).toBe("github.event_name == 'push'");
        // A run by hand for 1.2.0 and the push of v1.2.0 share a group: the tag names it.
        expect(String((doc.concurrency as Json).group)).toMatch(
          /^release-notes-\$\{\{ inputs\.version && format\('v\{0\}', inputs\.version\) \|\| github\.ref_name \}\}$/,
        );
        expect((doc.concurrency as Json)["cancel-in-progress"]).toBe(false);
        return;
      }
      expect(condition).toBe(
        "github.event_name == 'release' || github.event_name == 'workflow_dispatch'",
      );
      expect(String((jobs.preview as Json).if)).toContain("github.event_name == 'pull_request'");
      const concurrency = doc.concurrency as Json;
      // A run by hand has no pull request and no release: its version names the group.
      expect(String(concurrency.group)).toMatch(
        /^release-notes-\$\{\{ github\.event\.pull_request\.number \|\| github\.event\.release\.tag_name \|\| inputs\.version \}\}$/,
      );
      // Only a pull request's run is ever cancelled.
      expect(String(concurrency["cancel-in-progress"])).toMatch(
        /^\$\{\{ github\.event_name == 'pull_request' \}\}$/,
      );
    });
  });
});
