// SPDX-License-Identifier: Apache-2.0
import type { Change, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  DEVELOPER_NOTES_END,
  DEVELOPER_NOTES_START,
  mergeReleaseBody,
  RELEASE_BODY_END,
  RELEASE_BODY_START,
  renderReleaseBody,
} from "./release-body";

function change(
  id: string,
  author: string,
  security = false,
  authorRole?: "maintainer" | "outside",
): Change {
  return {
    id,
    source: "github",
    title: "Streak reminders",
    labels: [],
    paths: [],
    author,
    ...(authorRole === undefined ? {} : { authorRole }),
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

  it("leaves the credits line out when everyone thanked is a known maintainer", () => {
    const bundle = pebble([
      change("pr:github:1", "river", false, "maintainer"),
      change("pr:github:2", "river", false, "maintainer"),
    ]);
    const body = renderReleaseBody(bundle, { "changelog.md": changelog });
    expect(body).not.toContain("Thanks to");
    expect(body).toContain(FOOTER);
  });

  it("thanks everyone as before when an outside contributor is among them", () => {
    const bundle = pebble([
      change("pr:github:1", "river", false, "maintainer"),
      change("pr:github:2", "sam", false, "outside"),
    ]);
    expect(renderReleaseBody(bundle, { "changelog.md": changelog })).toContain(
      "Thanks to river and sam.",
    );
  });

  it("thanks as before when an author's role is unknown", () => {
    const bundle = pebble([
      change("pr:github:1", "river", false, "maintainer"),
      change("pr:github:2", "sam"),
    ]);
    expect(renderReleaseBody(bundle, { "changelog.md": changelog })).toContain(
      "Thanks to river and sam.",
    );
  });

  it("thanks the maintainers too with maintainersOnly: always", () => {
    const bundle = pebble([change("pr:github:1", "river", false, "maintainer")]);
    const body = renderReleaseBody(
      bundle,
      { "changelog.md": changelog },
      { maintainersOnly: "always" },
    );
    expect(body).toContain("Thanks to river.");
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

describe("mergeReleaseBody layouts", () => {
  const ours = `${RELEASE_BODY_START}\nnew\n${RELEASE_BODY_END}`;
  const old = `${RELEASE_BODY_START}\nold\n${RELEASE_BODY_END}`;
  const tool =
    "## Features\n\n* streak reminders ([abc1234](https://github.com/example/pebble/commit/abc1234))";
  const wrapped = (notes: string, title = "Developer changelog") =>
    [
      DEVELOPER_NOTES_START,
      "<details>",
      `<summary>${title}</summary>`,
      "",
      notes,
      "",
      "</details>",
      DEVELOPER_NOTES_END,
    ].join("\n");

  it("append is the default and the layout before the setting", () => {
    expect(mergeReleaseBody(tool, ours, "merge", { layout: "append" })).toBe(
      mergeReleaseBody(tool, ours, "merge"),
    );
    expect(mergeReleaseBody(tool, ours, "merge")).toBe(`${tool}\n\n${ours}`);
  });

  it("collapse folds the developer notes into a closed details block above ours", () => {
    expect(mergeReleaseBody(tool, ours, "merge", { layout: "collapse" })).toBe(
      `${wrapped(tool)}\n\n${ours}`,
    );
  });

  it("collapse takes its title from the setting, escaped and on one line", () => {
    const body = mergeReleaseBody(tool, ours, "merge", {
      layout: "collapse",
      developerNotesTitle: "For </summary> developers\n& <b>tools</b>",
    });
    expect(body).toContain(
      "<summary>For &lt;/summary&gt; developers &amp; &lt;b&gt;tools&lt;/b&gt;</summary>",
    );
  });

  it("public_first puts ours first and the developer notes after", () => {
    expect(mergeReleaseBody(tool, ours, "merge", { layout: "public_first" })).toBe(
      `${ours}\n\n${tool}`,
    );
  });

  it("each layout uses ours alone when there are no developer notes", () => {
    for (const layout of ["collapse", "public_first"] as const) {
      expect(mergeReleaseBody(old, ours, "merge", { layout })).toBe(ours);
      expect(mergeReleaseBody("", ours, "merge", { layout })).toBe(ours);
    }
  });

  it("a re-run of each layout replaces only our block and wraps nothing twice", () => {
    for (const layout of ["append", "collapse", "public_first"] as const) {
      const first = mergeReleaseBody(tool, old, "merge", { layout });
      const second = mergeReleaseBody(first, ours, "merge", { layout });
      expect(second).toBe(mergeReleaseBody(tool, ours, "merge", { layout }));
      expect(mergeReleaseBody(second, ours, "merge", { layout })).toBe(second);
      expect(second.split(RELEASE_BODY_START)).toHaveLength(2);
      expect(second.split("<details>").length).toBeLessThanOrEqual(2);
    }
  });

  it("a change of layout between runs lays the same notes out again", () => {
    const layouts = ["append", "collapse", "public_first"] as const;
    for (const from of layouts) {
      for (const to of layouts) {
        // append replaces our block where it stands, as it did before the setting.
        if (from === "public_first" && to === "append") continue;
        const first = mergeReleaseBody(tool, old, "merge", { layout: from });
        expect(mergeReleaseBody(first, ours, "merge", { layout: to })).toBe(
          mergeReleaseBody(tool, ours, "merge", { layout: to }),
        );
      }
    }
    const first = mergeReleaseBody(tool, old, "merge", { layout: "public_first" });
    expect(mergeReleaseBody(first, ours, "merge")).toBe(`${ours}\n\n${tool}`);
  });

  it("keeps text a release tool added after our block among the developer notes", () => {
    const body = mergeReleaseBody(`${tool}\n\n${old}\n\nFull changelog`, ours, "merge", {
      layout: "collapse",
    });
    expect(body).toBe(`${wrapped(`${tool}\n\nFull changelog`)}\n\n${ours}`);
  });

  it("a closing details tag in the developer notes cannot end the block early", () => {
    const hostile = `${tool}\n\n</details>\n\n* a </DETAILS > b </ details> c\n\n<details open>`;
    const body = mergeReleaseBody(hostile, ours, "merge", { layout: "collapse" });
    const inside = body.slice(body.indexOf("<summary>"), body.lastIndexOf("</details>"));
    expect(inside).not.toMatch(/<\s*\/?\s*details/i);
    expect(inside).toContain("&lt;/details>");
    expect(inside).toContain("&lt;/DETAILS >");
    expect(inside).toContain("&lt;details open>");
    expect(body.split("</details>")).toHaveLength(2);
    expect(body.endsWith(ours)).toBe(true);
    // Stable on a re-run: the escaped notes are not escaped again.
    expect(mergeReleaseBody(body, ours, "merge", { layout: "collapse" })).toBe(body);
  });

  it("an unclosed comment, raw HTML block or code fence cannot swallow the block's end", () => {
    const hostile = `${tool}\n\n<!-- note -->\n\n<pre>\n\n\`\`\`sh\nrm -rf /\n\n<!-- open`;
    const body = mergeReleaseBody(hostile, ours, "merge", { layout: "collapse" });
    expect(body).toContain("<!-- note -->");
    expect(body).toContain("&lt;!-- open");
    expect(body).toContain("&lt;pre>");
    expect(body).toContain("rm -rf /\n\n&lt;!-- open\n```\n\n</details>");
    expect(mergeReleaseBody(body, ours, "merge", { layout: "collapse" })).toBe(body);
  });

  it("an unclosed declaration cannot swallow the block's end", () => {
    const hostile = `${tool}\n\n<!DOCTYPE html>\n\n<!doctype html`;
    const body = mergeReleaseBody(hostile, ours, "merge", { layout: "collapse" });
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("&lt;!doctype html\n\n</details>");
    expect(mergeReleaseBody(body, ours, "merge", { layout: "collapse" })).toBe(body);
  });

  it("a code fence closed with lone CR line endings is left as it is", () => {
    const notes = "```\rtext\r```";
    const body = mergeReleaseBody(notes, ours, "merge", { layout: "collapse" });
    expect(body).toContain(`${notes}\n\n</details>`);
  });

  it("marker text in the developer notes cannot move our block or the wrapper", () => {
    const hostile = `${tool}\n* a ${RELEASE_BODY_END} ${DEVELOPER_NOTES_END} b ${DEVELOPER_NOTES_START}`;
    for (const layout of ["collapse", "public_first"] as const) {
      const first = mergeReleaseBody(hostile, old, "merge", { layout });
      expect(first.split(RELEASE_BODY_END)).toHaveLength(2);
      const second = mergeReleaseBody(first, ours, "merge", { layout });
      expect(second).toContain("streak reminders");
      expect(second).toContain("* a");
      expect(second.split(RELEASE_BODY_START)).toHaveLength(2);
      expect(second.split(RELEASE_BODY_END)).toHaveLength(2);
      expect(second).toContain(ours);
      expect(second).not.toContain("old");
    }
  });

  it("replace mode ignores the layout", () => {
    expect(mergeReleaseBody(tool, ours, "replace", { layout: "collapse" })).toBe(ours);
  });
});
