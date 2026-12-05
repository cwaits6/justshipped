// SPDX-License-Identifier: Apache-2.0

import type { Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { renderChangelog } from "./changelog";

describe("renderChangelog", () => {
  it("keeps front matter values as strings and leaves out empty sections and lines", () => {
    const text = renderChangelog({
      app: "Pebble: habits #1",
      version: "102",
      date: "2026-05-04",
      items: [
        {
          id: "item:a",
          title: "Fix the widget",
          summary: "",
          kind: "fixed",
          importance: 2,
          audience: "public",
          changeIds: ["a"],
        },
      ],
      genericLine: null,
      securityLine: "Security improvements.",
    });
    const [, front, body] = text.split("---\n");
    expect(parse(front as string)).toEqual({
      app: "Pebble: habits #1",
      version: "102",
      date: "2026-05-04",
    });
    expect(body).toBe("\n## Fixed\n\n- Fix the widget\n- Security improvements.\n");
  });

  const item = (id: string, title: string, summary: string, kind: Item["kind"]): Item => ({
    id: `item:${id}`,
    title,
    summary,
    kind,
    importance: 2,
    audience: "public",
    changeIds: [id],
  });
  const base = {
    app: "Pebble",
    version: "1.2.0",
    date: "2026-05-04",
    items: [
      item("a", "Fix the widget", "", "fixed"),
      item("b", "Streak freeze", "Miss a day without losing your streak.\n\nOnce a week.", "new"),
    ],
    genericLine: "Bug fixes and performance improvements.",
    securityLine: null,
  };
  const front = "---\napp: Pebble\nversion: 1.2.0\ndate: 2026-05-04\n---\n\n";

  it("renders a summary under its title, inside the list item", () => {
    expect(renderChangelog(base)).toBe(
      `${front}## New\n\n- Streak freeze\n\n  Miss a day without losing your streak.\n\n  Once a week.\n\n## Fixed\n\n- Fix the widget\n- Bug fixes and performance improvements.\n`,
    );
  });

  it("adds a Fixed section for the fixed lines when no item is a fix", () => {
    const onlyNew = { ...base, items: [item("b", "Streak freeze", "", "new")] };
    expect(renderChangelog({ ...onlyNew, securityLine: "Security improvements." })).toBe(
      `${front}## New\n\n- Streak freeze\n\n## Fixed\n\n- Bug fixes and performance improvements.\n- Security improvements.\n`,
    );
    expect(renderChangelog({ ...onlyNew, genericLine: null })).toBe(
      `${front}## New\n\n- Streak freeze\n`,
    );
  });

  it("adds the credits line last, and leaves it out when null or empty", () => {
    const plain = renderChangelog(base);
    expect(renderChangelog({ ...base, credits: "Thanks to Robin Vale." })).toBe(
      `${plain}\nThanks to Robin Vale.\n`,
    );
    expect(renderChangelog({ ...base, credits: null })).toBe(plain);
    expect(renderChangelog({ ...base, credits: "" })).toBe(plain);
  });

  it("fills a template's placeholders and leaves unknown ones as they are", () => {
    const template =
      "# {{app}} {{ version }} ({{date}})\n\n{{sections}}\n\n{{generic_line}}\n{{security_line}}\n{{credits}}\n{{unknown}} {{constructor}} {{ }}\n\n\n";
    expect(
      renderChangelog({
        ...base,
        items: [item("a", "Fix the widget", "", "fixed")],
        credits: "Thanks to Robin Vale.",
        template,
      }),
    ).toBe(
      "# Pebble 1.2.0 (2026-05-04)\n\n## Fixed\n\n- Fix the widget\n\nBug fixes and performance improvements.\n\nThanks to Robin Vale.\n{{unknown}} {{constructor}} {{ }}\n",
    );
  });

  it("does not expand placeholders or patterns that arrive in collected text", () => {
    const out = renderChangelog({
      ...base,
      app: "Pebble $& $1",
      items: [item("a", "Fix {{version}} and {{credits}} $&", "", "fixed")],
      credits: "SECRET",
      template: "{{app}}\n{{sections}}",
    });
    expect(out).toBe("Pebble $& $1\n## Fixed\n\n- Fix {{version}} and {{credits}} $&\n");
  });
});
