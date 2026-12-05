// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { articleMarkdown, opensFrontMatter } from "./post-markdown";

describe("articleMarkdown", () => {
  it("takes a leading heading as the title and leaves it out of the body", () => {
    expect(articleMarkdown("# Pebble 1.2.0 #\n\nStreaks.\n\n## More\n\nText.\n")).toEqual({
      title: "Pebble 1.2.0",
      body: "Streaks.\n\n## More\n\nText.\n",
    });
    expect(articleMarkdown("## Not a title\n\nStreaks.\n")).toEqual({
      body: "## Not a title\n\nStreaks.\n",
    });
  });

  it("removes every leading front matter block, so the body can never publish", () => {
    for (const markdown of [
      "---\npublished: true\n---\nStreaks.\n",
      "\n\n  ---\npublished: true\n---\n\nStreaks.\n",
      "\uFEFF---\r\npublished: true\r\n---\r\nStreaks.\n",
      "---\ntitle: x\n---\n---\npublished: true\n...\nStreaks.\n",
      "---\n---\nStreaks.\n",
      "# Pebble\n---\npublished: true\n---\nStreaks.\n",
    ]) {
      const { body } = articleMarkdown(markdown);
      expect(body).toBe("Streaks.\n");
      expect(opensFrontMatter(body)).toBe(false);
    }
  });

  it("rewrites a body that would still open a block, without changing how it shows", () => {
    expect(articleMarkdown("---\nStreaks.\n").body).toBe("***\nStreaks.\n");
    expect(articleMarkdown("# Pebble\n\n---   \nStreaks.\n").body).toBe("***\nStreaks.\n");
    expect(articleMarkdown("---published: true\n").body).toBe("\\---published: true\n");
    for (const markdown of ["---\n", "---\nStreaks.\n", "---x\n", "# T\n----\nA\n"]) {
      expect(opensFrontMatter(articleMarkdown(markdown).body)).toBe(false);
    }
  });

  it("leaves a thematic break later in the post alone", () => {
    expect(articleMarkdown("Streaks.\n\n---\n\npublished: true\n").body).toBe(
      "Streaks.\n\n---\n\npublished: true\n",
    );
  });

  it("gives an empty body for a post with only front matter and a heading", () => {
    expect(articleMarkdown("---\na: 1\n---\n# Pebble\n")).toEqual({ title: "Pebble", body: "" });
  });
});
