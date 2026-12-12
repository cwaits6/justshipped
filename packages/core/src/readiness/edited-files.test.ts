// SPDX-License-Identifier: Apache-2.0
import { Config, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { readinessFindings } from "./readiness";

const change = (id: string, title: string) => ({
  id,
  source: "git",
  folded: false,
  title,
  classification: {
    audience: "public",
    kind: "new",
    importance: 3,
    decidedBy: "rule",
    reason: "A feature commit.",
  },
});
const item = (n: number, title: string) => ({
  id: `item:commit:${n}`,
  title,
  summary: "",
  kind: "new",
  importance: 3,
  audience: "public",
  changeIds: [`commit:${n}`],
});
const DARK = item(1, "Add dark mode");
const EXPORT = item(2, "Export habits to [CSV](https://pebble.example.com) <b>now</b>");

function bundleWith(overrides: unknown[]): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-05-04T12:00:00Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [change("commit:1", "feat: add dark mode"), change("commit:2", "feat: export habits")],
    items: [DARK, EXPORT],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
    overrides,
  });
}

const kept = (target: string, covers = [DARK]) => ({
  kind: "text",
  target,
  value: "A person's own words.\n",
  covers: covers.map(({ id, title, changeIds }) => ({ id, title, changeIds })),
});

function findings(overrides: unknown[], strict?: boolean) {
  return readinessFindings({
    bundle: bundleWith(overrides),
    config: Config.parse({ app: { name: "Pebble" }, outputs: { images: { enabled: false } } }),
    files: {},
    approved: new Set(),
    targets: [],
    strict,
  });
}

describe("edited-file-missing-items", () => {
  it("is a warning per kept file that is behind, quoting the items as text", () => {
    expect(findings([kept("changelog.md"), kept("fr/social/bluesky.md")])).toEqual([
      {
        id: "edited-file-missing-items",
        severity: "warning",
        message:
          "changelog.md was edited by a person and does not mention 1 item that is new since the edit: “Export habits to [CSV](https://pebble.example.com) <b>now</b>”.",
        where:
          "changelog.md: bring it up to date by hand, or write it again (`justshipped generate --edited-files append` adds the new items to it when it can tell where they go)",
      },
      {
        id: "edited-file-missing-items",
        severity: "warning",
        message: expect.stringContaining("fr/social/bluesky.md was edited by a person"),
        where: "fr/social/bluesky.md: bring it up to date by hand, or write it again",
      },
    ]);
  });

  it("is an error only when the check is strict", () => {
    expect(findings([kept("changelog.md")], true).map((finding) => finding.severity)).toEqual([
      "error",
    ]);
    expect(findings([kept("changelog.md")], false).map((finding) => finding.severity)).toEqual([
      "warning",
    ]);
  });

  it("finds nothing for a kept file that covers the release, or has no record", () => {
    expect(
      findings([
        kept("changelog.md", [DARK, EXPORT]),
        { kind: "text", target: "post.md", value: "Kept before items were recorded.\n" },
      ]),
    ).toEqual([]);
  });

  it("does not name a file under internal/, which the public comment would show", () => {
    const [finding] = findings([kept("internal/support.md")]);
    expect(finding?.message).toContain("A file under internal/ was edited by a person");
    expect(JSON.stringify(finding)).not.toContain("support.md");
  });
});
