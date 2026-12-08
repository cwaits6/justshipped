// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { proseOnlyProblem } from "./prose";

const MD = `---
title: Reminders
---

# Reminders

Pebble reminds you once a day.

\`\`\`sh
pebble remind --daily
\`\`\`

<kbd>Ctrl</kbd>
`;

const MDX = `---
title: Streaks
---
import { Note } from "../components";

# Streaks

Keep a habit going to grow a streak.

<Note>Streaks reset at midnight.</Note>

Your longest streak is {props.longest} days.
`;

describe("proseOnlyProblem", () => {
  it("accepts a change to a paragraph or a heading", () => {
    expect(
      proseOnlyProblem(MD, MD.replace("once a day.", "once a day or on weekdays."), { mdx: false }),
    ).toBeUndefined();
    expect(
      proseOnlyProblem(MD, MD.replace("# Reminders", "# Daily reminders"), { mdx: false }),
    ).toBeUndefined();
    expect(
      proseOnlyProblem(MDX, MDX.replace("grow a streak.", "grow a streak level."), { mdx: true }),
    ).toBeUndefined();
  });

  it("refuses a change to the front matter", () => {
    expect(
      proseOnlyProblem(MD, MD.replace("title: Reminders", "title: Nudges"), { mdx: false }),
    ).toMatch(/front matter/);
    const toml = MD.replace(/^---\ntitle: Reminders\n---/, "+++\ntitle: Reminders\n+++");
    expect(proseOnlyProblem(MD, toml, { mdx: false })).toMatch(/front matter/);
  });

  it("refuses a change to a code block, its language, or a new code block", () => {
    expect(proseOnlyProblem(MD, MD.replace("--daily", "--weekdays"), { mdx: false })).toMatch(
      /code block/,
    );
    expect(proseOnlyProblem(MD, MD.replace("```sh", "```bash"), { mdx: false })).toMatch(
      /code block/,
    );
    expect(
      proseOnlyProblem(MD, `${MD}\n\`\`\`sh\npebble remind --weekdays\n\`\`\`\n`, { mdx: false }),
    ).toMatch(/code block/);
  });

  it("refuses a change to HTML", () => {
    expect(proseOnlyProblem(MD, MD.replace("<kbd>", '<kbd class="key">'), { mdx: false })).toMatch(
      /HTML/,
    );
  });

  it("refuses a change to an MDX import, component or expression", () => {
    expect(proseOnlyProblem(MDX, MDX.replace('"../components"', '"../ui"'), { mdx: true })).toMatch(
      /MDX/,
    );
    expect(proseOnlyProblem(MDX, MDX.replace("midnight", "noon"), { mdx: true })).toMatch(/MDX/);
    expect(
      proseOnlyProblem(MDX, MDX.replace("{props.longest}", "{props.best}"), { mdx: true }),
    ).toMatch(/MDX/);
  });

  it("refuses a change to an MDX expression after a fence closed only by a plain marker", () => {
    const page = "```text\n```not-a-close\n```\n\n{props.before}\n";
    expect(
      proseOnlyProblem(page, page.replace("props.before", "props.after"), { mdx: true }),
    ).toMatch(/MDX/);
  });

  it("does not read braces in MDX front matter as an open expression", () => {
    const page = '---\ntitle: "{"\n---\n\nSome prose.\n';
    expect(
      proseOnlyProblem(page, page.replace("Some prose.", "Some other prose."), { mdx: true }),
    ).toBeUndefined();
  });

  it("does not read a brace in an inline code span as an open expression", () => {
    const page = "Use `{` to start an object.\n\nSome prose.\n";
    expect(
      proseOnlyProblem(page, page.replace("Some prose.", "Some other prose."), { mdx: true }),
    ).toBeUndefined();
  });

  it("refuses a change inside a multi-line MDX export or component", () => {
    const page =
      'export const options = {\n  theme: "light",\n};\n\n<Note\n  tone="calm"\n/>\n\nSome prose.\n';
    expect(proseOnlyProblem(page, page.replace("light", "dark"), { mdx: true })).toMatch(/MDX/);
    expect(proseOnlyProblem(page, page.replace("calm", "loud"), { mdx: true })).toMatch(/MDX/);
    expect(
      proseOnlyProblem(page, page.replace("Some prose.", "Some other prose."), { mdx: true }),
    ).toBeUndefined();
  });

  it("refuses an edit that empties the page", () => {
    expect(proseOnlyProblem(MD, "\n", { mdx: false })).toBe("the edit empties the page");
  });
});
