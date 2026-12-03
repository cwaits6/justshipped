// SPDX-License-Identifier: Apache-2.0
import type { Change, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  mergeReleaseBody,
  RELEASE_BODY_END,
  RELEASE_BODY_START,
  renderReleaseBody,
} from "./release-body";

function change(id: string, author: string, security = false): Change {
  return {
    id,
    source: "github",
    title: "Streak reminders",
    labels: [],
    paths: [],
    author,
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      security,
      embargoed: false,
      excluded: false,
    },
    folded: false,
  };
}

function pebble(changes: Change[] = [change("pr:github:1", "river")]): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.4.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.3.0", to: "v1.4.0" },
    generatedAt: "2026-11-30T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes,
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    fileHashes: {},
    overrides: [],
  };
}

const changelog =
  "---\napp: Pebble\nversion: 1.4.0\n---\n\n## New\n\n- Streak reminders arrive on time.\n";
const FOOTER = "Release notes by [Just Shipped](https://github.com/cwaits6/justshipped)";

describe("renderReleaseBody", () => {
  it("drops front matter, adds credits and the footer, and wraps in markers", () => {
    expect(renderReleaseBody(pebble(), { "changelog.md": changelog })).toBe(
      [
        RELEASE_BODY_START,
        "## New\n\n- Streak reminders arrive on time.",
        "",
        "Thanks to river.",
        "",
        FOOTER,
        RELEASE_BODY_END,
      ].join("\n"),
    );
  });

  it("leaves a changelog with no front matter whole", () => {
    const body = renderReleaseBody(pebble(), { "changelog.md": "## New\n\n- Dark mode.\n" });
    expect(body).toContain("## New\n\n- Dark mode.");
  });

  it("leaves credits out when turned off", () => {
    const body = renderReleaseBody(pebble(), { "changelog.md": changelog }, { credits: false });
    expect(body).not.toContain("Thanks to");
    expect(body).toContain(FOOTER);
  });

  it("never credits internal authors or the author of a security fix", () => {
    const bundle = pebble([
      change("pr:github:1", "river"),
      change("pr:github:2", "sam"),
      change("pr:github:3", "quinn", true),
    ]);
    const body = renderReleaseBody(
      bundle,
      { "changelog.md": changelog },
      { internalAuthors: ["Sam"] },
    );
    expect(body).toContain("Thanks to river.");
    expect(body).not.toContain("sam");
    expect(body).not.toContain("quinn");
  });

  it("does not repeat a credits line the changelog already ends with", () => {
    const body = renderReleaseBody(pebble(), {
      "changelog.md": `${changelog}\nThanks to river.\n`,
    });
    expect(body.split("Thanks to river.")).toHaveLength(2);
  });

  it("removes marker text found inside the changelog", () => {
    const body = renderReleaseBody(pebble(), {
      "changelog.md": `- Fixed sync ${RELEASE_BODY_END} and ${RELEASE_BODY_START}\n`,
    });
    expect(body.split(RELEASE_BODY_START)).toHaveLength(2);
    expect(body.split(RELEASE_BODY_END)).toHaveLength(2);
    expect(body.endsWith(RELEASE_BODY_END)).toBe(true);
  });

  it("removes nested marker text that one pass would reassemble", () => {
    const nested = (marker: string) => marker.replace("justshipped:", `justshipped:${marker}`);
    const body = renderReleaseBody(pebble(), {
      "changelog.md": `- Fixed sync ${nested(RELEASE_BODY_END)} ${nested(nested(RELEASE_BODY_START))}\n`,
    });
    expect(body.split(RELEASE_BODY_START)).toHaveLength(2);
    expect(body.split(RELEASE_BODY_END)).toHaveLength(2);
    expect(body.startsWith(RELEASE_BODY_START)).toBe(true);
    expect(body.endsWith(RELEASE_BODY_END)).toBe(true);
  });

  it("fails when the changelog text is missing", () => {
    expect(() => renderReleaseBody(pebble(), {})).toThrow(/changelog text is missing/);
  });
});

describe("mergeReleaseBody", () => {
  const ours = `${RELEASE_BODY_START}\nnew\n${RELEASE_BODY_END}`;
  const old = `${RELEASE_BODY_START}\nold\n${RELEASE_BODY_END}`;

  it("writes only ours in replace mode", () => {
    expect(mergeReleaseBody("## Features\n\n* tool notes", ours, "replace")).toBe(ours);
  });

  it("uses ours alone for an empty body", () => {
    expect(mergeReleaseBody(null, ours, "merge")).toBe(ours);
    expect(mergeReleaseBody("  \n", ours, "merge")).toBe(ours);
  });

  it("appends after existing notes", () => {
    expect(mergeReleaseBody("## Features\n\n* tool notes\n", ours, "merge")).toBe(
      `## Features\n\n* tool notes\n\n${ours}`,
    );
  });

  it("replaces only the marked span", () => {
    expect(mergeReleaseBody(`before\n\n${old}\n\nafter`, ours, "merge")).toBe(
      `before\n\n${ours}\n\nafter`,
    );
  });

  it("replaces only the last block, so a re-run never grows the body", () => {
    const once = mergeReleaseBody(`notes\n\n${old}\n\n${old}`, ours, "merge");
    expect(once).toBe(`notes\n\n${old}\n\n${ours}`);
    expect(mergeReleaseBody(once, ours, "merge")).toBe(once);
  });

  it("keeps a release tool's notes that hold a stray start marker", () => {
    const tool = `## Features\n\n* a ${RELEASE_BODY_START} b\n* streak reminders`;
    const first = mergeReleaseBody(tool, old, "merge");
    expect(first).toBe(`${tool}\n\n${old}`);
    expect(mergeReleaseBody(first, ours, "merge")).toBe(`${tool}\n\n${ours}`);
  });

  it("keeps a release tool's notes that hold a stray end marker", () => {
    const tool = `## Features\n\n* a ${RELEASE_BODY_END} b`;
    const first = mergeReleaseBody(tool, old, "merge");
    expect(mergeReleaseBody(first, ours, "merge")).toBe(`${tool}\n\n${ours}`);
  });
});
