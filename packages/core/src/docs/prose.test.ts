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

  it("refuses an edit that empties the page", () => {
    expect(proseOnlyProblem(MD, "\n", { mdx: false })).toBe("the edit empties the page");
  });
});
