// SPDX-License-Identifier: Apache-2.0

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
    expect(body).toBe("\n## Fixed\n\n- Fix the widget\n\nSecurity improvements.\n");
  });
});
