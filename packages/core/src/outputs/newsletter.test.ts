// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle/bundle";
import {
  EmailAddress,
  HeaderText,
  headerImageHtml,
  headerImageUrl,
  ImageBaseUrl,
  markdownToText,
  readNewsletter,
} from "./newsletter";

const EMAIL =
  "## Pebble 1.2.0\n\n- **Streak reminders**: a nudge before a streak ends.\n\nBug fixes.\n\n[Read more](<https://pebble.example.com/releases/1.2.0>)\n";

let dir: string;
let outside: string;

async function bundle(
  email: { path: string; title?: string; images?: string[] } | undefined,
  files: Record<string, string>,
  more: Partial<ReleaseBundle["outputs"]> = {},
) {
  const release: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-12-01T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      ...(email === undefined ? {} : { email }),
      social: [],
      images: [],
      ...more,
    },
    fileHashes: {},
    overrides: [],
  };
  await writeBundle(dir, release, { "changelog.md": "## New\n", ...files });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-newsletter-"));
  outside = await mkdtemp(join(tmpdir(), "justshipped-newsletter-outside-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("readNewsletter", () => {
  it("reads email.md as a subject, HTML, a text part and the header image's path", async () => {
    await bundle(
      { path: "email.md", images: ["images/feature-card-newsletter.png"] },
      { "email.md": EMAIL },
    );
    const email = await readNewsletter(dir);
    expect(email.subject).toBe("Pebble 1.2.0");
    expect(email.html).toContain("<h2>Pebble 1.2.0</h2>");
    expect(email.text).toBe(
      "Pebble 1.2.0\n\n- Streak reminders: a nudge before a streak ends.\n\nBug fixes.\n\nRead more (https://pebble.example.com/releases/1.2.0)\n",
    );
    expect(email.image).toBe("images/feature-card-newsletter.png");
  });

  it("reads email.md only, never the Slack or Discord copy beside it", async () => {
    await bundle(
      { path: "email.md" },
      {
        "email.md": EMAIL,
        "chat/slack.md": "*Slack copy* for pasting\n",
        "chat/discord.md": "## Discord copy for pasting\n",
      },
      { chat: { slack: { path: "chat/slack.md" }, discord: { path: "chat/discord.md" } } },
    );
    const email = await readNewsletter(dir);
    expect(email.markdown).toBe(EMAIL);
    expect(JSON.stringify(email)).not.toMatch(/Slack copy|Discord copy/);
  });

  it("takes a leading # heading as the subject, else the output's title", async () => {
    await bundle({ path: "email.md", title: "What's new" }, { "email.md": "# Big news\n\nHi\n" });
    expect((await readNewsletter(dir)).subject).toBe("Big news");
    await bundle({ path: "email.md", title: "What's new" }, { "email.md": "Hi\n" });
    expect((await readNewsletter(dir)).subject).toBe("What's new");
  });

  it("names no header image outside the bundle or under internal/", async () => {
    for (const image of ["../x.png", "internal/x.png", "/etc/x.png", "images/x.svg"]) {
      await bundle({ path: "email.md", images: [image] }, { "email.md": EMAIL });
      expect((await readNewsletter(dir)).image).toBeUndefined();
    }
  });

  it("fails without an email output, or with an empty one", async () => {
    await bundle(undefined, {});
    await expect(readNewsletter(dir)).rejects.toThrow(/outputs\.email/);
    await bundle({ path: "email.md" }, { "email.md": "<!-- nothing -->\n" });
    await expect(readNewsletter(dir)).rejects.toThrow(/is empty/);
  });

  it("refuses a snippet that is a symlink", async () => {
    await bundle({ path: "email.md" }, { "email.md": EMAIL });
    await writeFile(join(outside, "secret.md"), "secret\n");
    await rm(join(dir, "email.md"));
    await symlink(join(outside, "secret.md"), join(dir, "email.md"));
    await expect(readNewsletter(dir)).rejects.toThrow(/symlink/);
  });
});

describe("markdownToText", () => {
  it("drops raw HTML and unsafe links, and keeps alt text", () => {
    expect(
      markdownToText(
        "Hi <b>there</b> [x](javascript:alert(1)) [mail](mailto:help@pebble.example.com) ![logo](https://pebble.example.com/l.png)\n\n<script>alert(1)</script>\n\n> quoted\n\n1. one\n2. two\n",
      ),
    ).toBe("Hi there x mail (help@pebble.example.com) logo\n\n> quoted\n\n1. one\n2. two\n");
  });

  it("is empty for nothing", () => {
    expect(markdownToText("<!-- x -->\n")).toBe("");
  });
});

describe("header image and settings", () => {
  it("appends the encoded path to the base address", () => {
    expect(headerImageUrl("https://pebble.example.com/releases/", "images/a b.png")).toBe(
      "https://pebble.example.com/releases/images/a%20b.png",
    );
    expect(headerImageHtml('https://x.example/"a.png', 'A "b"')).toContain(
      'src="https://x.example/&quot;a.png" alt="A &quot;b&quot;"',
    );
  });

  it("checks addresses and header text", () => {
    expect(ImageBaseUrl.safeParse("https://pebble.example.com").success).toBe(true);
    expect(ImageBaseUrl.safeParse("http://pebble.example.com").success).toBe(false);
    expect(ImageBaseUrl.safeParse("https://pebble.example.com/?a=1").success).toBe(false);
    expect(EmailAddress.safeParse("news@pebble.example.com").success).toBe(true);
    expect(EmailAddress.safeParse("Pebble <news@pebble.example.com>").success).toBe(false);
    expect(HeaderText.safeParse("Pebble 1.2.0").success).toBe(true);
    expect(HeaderText.safeParse("Pebble\r\nBcc: x").success).toBe(false);
  });
});
