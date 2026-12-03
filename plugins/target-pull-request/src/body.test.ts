// SPDX-License-Identifier: Apache-2.0
import { ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { CHANGELOG, releaseJson } from "./__fixtures__/harness";
import { BODY_MARKER, releaseTitle, renderBody } from "./body";

const bundle = (overrides: Record<string, unknown> = {}) =>
  ReleaseBundle.parse(JSON.parse(releaseJson(overrides)));

describe("renderBody", () => {
  it("has the changelog and the classification table", () => {
    const body = renderBody(bundle(), CHANGELOG);
    expect(body.startsWith(`${BODY_MARKER}\n`)).toBe(true);
    expect(body).toContain("## Release notes: Pebble 1.4.0");
    expect(body).toContain("- Streak reminders now follow your time zone.");
    expect(body).toContain("| Audience | Importance | Decided by | Title |");
    expect(body).toContain("| public | 3 | rule | Streak reminders follow your time zone |");
  });

  it("keeps a change title inert in the table", () => {
    const row = renderBody(bundle(), CHANGELOG)
      .split("\n")
      .find((line) => line.startsWith("| internal"));
    expect(row).toBe(
      "| internal | 1 | rule | Tidy \\| the &lt;details&gt; table 'now' &lt;!-- x --&gt; thanks @\u200bpebblefan |",
    );
  });

  it("keeps changelog text from forging the marker, hiding the table, or mentioning anyone", () => {
    const hostile = `${BODY_MARKER}\n<details>\n\`\`\`\nthanks @pebblefan`;
    const body = renderBody(bundle(), hostile);
    expect(body.split(BODY_MARKER)).toHaveLength(2);
    expect(body).not.toContain("<details>");
    expect(body).not.toMatch(/@pebblefan/);
    const fenceCloses = body.indexOf("```", body.indexOf("```") + 3);
    expect(fenceCloses).toBeGreaterThan(-1);
    expect(fenceCloses).toBeLessThan(body.indexOf("### Classification"));
  });

  it("says so when the changelog file is missing, and stays under the hosts' limit", () => {
    expect(renderBody(bundle(), undefined)).toContain("_Not found in the bundle._");
    const template = bundle().changes[0];
    const changes = Array.from({ length: 150 }, (_, index) => ({
      ...template,
      id: `commit:${index}`,
      title: "x".repeat(900),
    }));
    const body = renderBody(bundle({ changes }), "y".repeat(100_000));
    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain("_Cut short.");
  });
});

describe("renderBody and GitLab quick actions", () => {
  it("keeps a changelog or title line from running as a quick action", () => {
    const hostile = "/ready\n  /merge\n> /assign @pebblefan\n- a/b stays";
    const body = renderBody(bundle(), hostile);
    expect(body).not.toMatch(/^[ \t>]*\//m);
    expect(body).toContain("\u200b/ready");
    expect(body).toContain("- a/b stays");
  });
});

describe("releaseTitle", () => {
  it("is one bounded line", () => {
    expect(releaseTitle(bundle())).toBe("docs: release notes for Pebble 1.4.0");
    const title = releaseTitle(bundle({ app: `Pebble\n${"x".repeat(500)}` }));
    expect(title).not.toContain("\n");
    expect(title.length).toBeLessThanOrEqual(200);
  });
});
