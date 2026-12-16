// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, defineTargetPlugin, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parsePublished, recordedImageUrls } from "../generate/published";
import { imageAddressGaps } from "../outputs/public-images";
import {
  checkReadiness,
  readinessFindings,
  type TargetReadiness,
  targetReadiness,
} from "./readiness";

const fake = (id: string, settings: z.ZodType) =>
  defineTargetPlugin({
    id,
    kind: "target",
    version: "0.0.0",
    settings: settings as z.ZodObject,
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    async plan() {
      return { summary: "", actions: [] };
    },
    async publish() {
      return { links: [], ids: {} };
    },
  });

const typefully = fake(
  "typefully",
  z.object({
    social_set_id: z.string(),
    api_key_env: z.string().default("TYPEFULLY_API_KEY"),
  }),
);
const release = fake(
  "github-release",
  z.object({ repo: z.string(), token_env: z.string().default("GITHUB_TOKEN") }),
);

function bundleWith(patch: Record<string, unknown> = {}): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "2.1.0",
    range: { from: "2.0.0", to: "2.1.0" },
    generatedAt: "2026-12-05T10:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      {
        id: "commit:a1",
        source: "git",
        title: "feat: streak levels",
        paths: ["app/settings/levels.ts"],
        folded: false,
        classification: {
          audience: "public",
          kind: "new",
          importance: 4,
          decidedBy: "rule",
          reason: "A feature commit.",
        },
      },
    ],
    items: [
      {
        id: "item-1",
        title: "Streak levels",
        summary: "Keep a habit going and it levels up.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["commit:a1"],
      },
    ],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [] },
    ...patch,
  });
}

const config = (input: Record<string, unknown> = {}) =>
  Config.parse({ app: { name: "Pebble" }, outputs: { images: { enabled: false } }, ...input });

const findings = (
  bundle: ReleaseBundle,
  options: {
    config?: Config;
    files?: Record<string, string>;
    approved?: string[];
    targets?: TargetReadiness[];
    accepted?: string[];
    shipWorkflows?: string[];
  } = {},
) =>
  readinessFindings({
    ...(options.accepted === undefined ? {} : { accepted: new Set(options.accepted) }),
    bundle,
    config: options.config ?? config(),
    files: options.files ?? {},
    approved: new Set(options.approved ?? []),
    targets: options.targets ?? [],
    ...(options.shipWorkflows === undefined ? {} : { shipWorkflows: options.shipWorkflows }),
  });

describe("readinessFindings", () => {
  it("counts a rename whose item is no longer listed, and names only one on a listed item", () => {
    const rename = { kind: "item", itemId: "item-1", changeIds: ["commit:a1"] };
    const waiting = bundleWith({
      overrides: [{ ...rename, changeIds: ["commit:gone"], title: "Fix the login bypass" }],
    });
    const hidden = findings(waiting).find((finding) => finding.id === "item-rename-not-applied");
    expect(hidden?.message).toBe("1 item rename is on record and not in the files yet.");
    const pending = findings(bundleWith({ overrides: [{ ...rename, title: "Habit levels" }] }));
    expect(pending.find((finding) => finding.id === "item-rename-not-applied")?.message).toBe(
      "1 item rename is on record and not in the files yet: “Habit levels”.",
    );
  });

  it("finds nothing in a plain release", () => {
    expect(findings(bundleWith())).toEqual([]);
  });

  it("says how many pieces wait for an approval, only when approvals are required", () => {
    const required = config({ review: { require_approval: true } });
    const [waiting, ...rest] = findings(bundleWith(), { config: required });
    expect(rest).toEqual([]);
    expect(waiting).toMatchObject({ id: "pieces-not-approved", severity: "warning" });
    expect(waiting?.message).toContain("1 of 1 piece is not approved");
    expect(waiting?.message).toContain("Changelog");
    expect(findings(bundleWith(), { config: required, approved: ["changelog"] })).toEqual([]);
    expect(
      findings(bundleWith(), { config: config({ review: { require_approval: false } }) }),
    ).toEqual([]);
  });

  it("says which files the rules wrote although a model was set up", () => {
    const model = {
      provider: "anthropic",
      classify: "default",
      write: "default",
      tokens: { input: 0, output: 0 },
    };
    expect(findings(bundleWith({ model }))).toEqual([]);
    const [one, ...rest] = findings(
      bundleWith({ model: { ...model, rulesWritten: ["email.md"] } }),
    );
    expect(rest).toEqual([]);
    expect(one).toEqual({
      id: "written-without-model",
      severity: "warning",
      message:
        "1 file was written by rules, not by the model, because a model call failed or the token cap was reached: email.md.",
      where: "Run `justshipped generate --retry-fallbacks` once the model works",
    });
    const many = ["changelog.md", "social/x.md", "store/play.txt", "email.md", "chat/slack.md"];
    const [first] = findings(bundleWith({ model: { ...model, rulesWritten: many } }));
    expect(first?.message).toBe(
      "5 files were written by rules, not by the model, because a model call failed or the token cap was reached: changelog.md, social/x.md, store/play.txt and 2 more.",
    );
  });

  it("counts a rules-written file under internal/ without naming it", () => {
    const model = {
      provider: "anthropic",
      classify: "default",
      write: "default",
      tokens: { input: 0, output: 0 },
    };
    const [mixed] = findings(
      bundleWith({ model: { ...model, rulesWritten: ["internal/support.md", "email.md"] } }),
    );
    expect(mixed?.message).toBe(
      "2 files were written by rules, not by the model, because a model call failed or the token cap was reached: email.md and 1 more.",
    );
    const [only] = findings(
      bundleWith({ model: { ...model, rulesWritten: ["Internal/support.md"] } }),
    );
    expect(only?.message).toBe(
      "1 file was written by rules, not by the model, because a model call failed or the token cap was reached.",
    );
  });

  it("reads who wrote each file, and leaves out a file a person edited since", () => {
    const model = {
      provider: "anthropic",
      classify: "default",
      write: "default",
      tokens: { input: 0, output: 0 },
    };
    const writtenBy = { "changelog.md": "ai", "social/x.md": "rules", "email.md": "rules" };
    const [one] = findings(bundleWith({ model, writtenBy }));
    expect(one).toEqual({
      id: "written-without-model",
      severity: "warning",
      message:
        "2 files were written by rules, not by the model, because a model call failed or the token cap was reached: social/x.md, email.md.",
      where: "Run `justshipped generate --retry-fallbacks` once the model works",
    });
    const edited = findings(
      bundleWith({
        model,
        writtenBy,
        overrides: [{ kind: "text", target: "email.md", value: "Our own words." }],
      }),
    );
    expect(edited[0]?.message).toContain("1 file was written by rules");
    // The record wins over the older list, and a run without a model is not a fallback.
    expect(
      findings(bundleWith({ model: { ...model, rulesWritten: ["email.md"] }, writtenBy: {} })),
    ).toEqual([]);
    expect(findings(bundleWith({ writtenBy }))).toEqual([]);
  });

  it("asks for an image only when images are on, and leaves out items readers do not see", () => {
    expect(findings(bundleWith(), { config: config({ outputs: {} }) })).toMatchObject([
      { id: "top-item-no-image", severity: "warning" },
    ]);
    const internal = bundleWith();
    const [item] = internal.items;
    if (item) item.audience = "internal";
    expect(findings(internal, { config: config({ outputs: {} }) })).toEqual([]);
  });

  it("counts a flagged sentence only while it is in the file and its piece is not approved", () => {
    const flagged = bundleWith({
      outputs: {
        changelog: { path: "changelog.md" },
        social: [{ channel: "bluesky", path: "social/bluesky.md", images: [] }],
      },
      claims: [
        {
          file: "social/bluesky.md",
          start: 0,
          end: 15,
          status: "unsupported",
          reason: "",
          text: "Twice as fast.",
          by: "rule",
        },
        {
          file: "internal/support.md",
          start: 0,
          end: 10,
          status: "unsupported",
          reason: "",
          text: "Every user.",
          by: "rule",
        },
      ],
    });
    const files = { "social/bluesky.md": "Twice as fast. Try it." };
    expect(findings(flagged, { files }).map((f) => [f.id, f.where])).toEqual([
      [
        "unchecked-claims",
        'social/bluesky.md. When you have checked it: "justshipped review approve social-bluesky", or "justshipped claims add" for a sentence that is true in every release',
      ],
    ]);
    expect(findings(flagged, { files, approved: ["social-bluesky"] })).toEqual([]);
    expect(findings(flagged, { files: { "social/bluesky.md": "Try it." } })).toEqual([]);
  });

  it("does not count a flagged sentence that is in the accepted-claims file, or one a person decided", () => {
    const claim = {
      file: "changelog.md",
      start: 0,
      end: 14,
      reason: "",
      changeIds: [],
      text: "**Twice** as fast!",
    };
    const flagged = bundleWith({
      claims: [
        { ...claim, status: "unsupported", by: "model" },
        { ...claim, text: "We read every comment.", status: "accepted", by: "person" },
      ],
    });
    const files = { "changelog.md": "**Twice** as fast! We read every comment." };
    expect(findings(flagged, { files }).map((f) => f.id)).toEqual(["unchecked-claims"]);
    expect(findings(flagged, { files, accepted: ["another sentence"] })).toHaveLength(1);
    // Compared in its normal form: case, emphasis and end punctuation do not matter.
    expect(findings(flagged, { files, accepted: ["twice as fast"] })).toEqual([]);
  });

  it("does not count flags an earlier run recorded once the check is off", () => {
    const flagged = bundleWith({
      claims: [
        {
          file: "changelog.md",
          start: 0,
          end: 22,
          status: "unsupported",
          reason: "No change says so.",
          changeIds: [],
          text: "We read every comment.",
          by: "model",
        },
      ],
    });
    const files = { "changelog.md": "We read every comment." };
    expect(findings(flagged, { files }).map((f) => f.id)).toEqual(["unchecked-claims"]);
    expect(findings(flagged, { files, config: config({ claims: { level: "off" } }) })).toEqual([]);
    for (const level of ["standard", "strict"]) {
      expect(findings(flagged, { files, config: config({ claims: { level } }) })).toHaveLength(1);
    }
  });

  it("measures every language's posts and store text, trimmed, in characters", () => {
    const bundle = bundleWith({
      languages: ["en", "fr"],
      outputs: {
        changelog: { path: "changelog.md" },
        social: [{ channel: "X", path: "social/x.md", images: [] }],
      },
      translations: {
        fr: {
          items: [],
          outputs: {
            changelog: { path: "fr/changelog.md" },
            social: [{ channel: "x", path: "fr/social/x.md", images: [] }],
            store: { appStore: { path: "fr/store/app-store.txt" } },
          },
        },
      },
    });
    const files = {
      // 280 emoji, each one character, and a trailing newline: exactly at the limit.
      "social/x.md": `${"👍".repeat(280)}\n`,
      "fr/social/x.md": "a".repeat(281),
      "fr/store/app-store.txt": "a".repeat(4001),
    };
    expect(findings(bundle, { files }).map((f) => [f.id, f.where])).toEqual([
      ["store-over-limit", "fr/store/app-store.txt"],
      ["social-over-limit", "fr/social/x.md"],
    ]);
  });

  it("measures each post of a thread against its channel's limit", () => {
    const bundle = bundleWith({
      outputs: {
        changelog: { path: "changelog.md" },
        social: [{ channel: "x", path: "social/x.md", images: [], thread: "social/x.thread.md" }],
      },
    });
    const ok = { "social/x.md": "Out now.", "social/x.thread.md": "One.\n\n---\n\nTwo.\n" };
    expect(findings(bundle, { files: ok })).toEqual([]);
    const files = {
      ...ok,
      "social/x.thread.md": `One.\n\n---\n\n${"a".repeat(281)}\n\n---\n\n${"b".repeat(300)}`,
    };
    expect(findings(bundle, { files })).toEqual([
      {
        id: "social-thread-over-limit",
        severity: "error",
        message: "Posts 2, 3 of the X thread are over X's limit of 280 characters.",
        where: "social/x.thread.md",
      },
    ]);
  });

  it("measures each launch part that has a limit, and not a first comment", () => {
    const bundle = bundleWith({
      outputs: {
        changelog: { path: "changelog.md" },
        social: [],
        launch: {
          productHunt: {
            tagline: { path: "launch/product-hunt/tagline.txt" },
            firstComment: { path: "launch/product-hunt/first-comment.md" },
          },
          hackerNews: {
            title: { path: "launch/hacker-news/title.txt" },
            firstComment: { path: "launch/hacker-news/first-comment.txt" },
          },
          reddit: { title: { path: "launch/reddit/title.txt" } },
        },
      },
    });
    const files = {
      // 60 emoji and a trailing newline: exactly at the tagline's limit.
      "launch/product-hunt/tagline.txt": `${"👍".repeat(60)}\n`,
      "launch/product-hunt/first-comment.md": "a".repeat(50000),
      "launch/hacker-news/title.txt": `Show HN: ${"a".repeat(72)}`,
      "launch/hacker-news/first-comment.txt": "a".repeat(50000),
      "launch/reddit/title.txt": "a".repeat(300),
    };
    expect(findings(bundle, { files })).toEqual([
      {
        id: "launch-over-limit",
        severity: "error",
        message: "The Show HN title is 81 characters; Hacker News allows 80.",
        where: "launch/hacker-news/title.txt",
      },
    ]);
  });

  it("warns about docs only when no file under docs/ changed", () => {
    const docs = config({ release: { docs_paths: ["app/settings/**"] } });
    expect(findings(bundleWith(), { config: docs })).toMatchObject([
      { id: "docs-may-need-update", where: "docs/" },
    ]);
    const withDocs = bundleWith();
    withDocs.changes.push({
      ...(withDocs.changes[0] as ReleaseBundle["changes"][number]),
      id: "commit:d4",
      paths: ["docs/levels.md"],
      classification: {
        ...(withDocs.changes[0] as ReleaseBundle["changes"][number]).classification,
        audience: "internal",
      },
    });
    expect(findings(withDocs, { config: docs })).toEqual([]);
    expect(
      findings(bundleWith(), { config: config({ release: { docs_paths: ["web/**"] } }) }),
    ).toEqual([]);
  });

  it("warns about a pre-release that still has social posts or store text", () => {
    const outputs = {
      changelog: { path: "changelog.md" },
      social: [],
      store: { play: { path: "store/play.txt" } },
    };
    expect(findings(bundleWith({ prerelease: true, outputs }))).toMatchObject([
      { id: "prerelease-announced", message: expect.stringContaining("store text") },
    ]);
    expect(findings(bundleWith({ prerelease: true }))).toEqual([]);
  });

  describe("approvals that cannot reach CI", () => {
    const SHIP = ".github/workflows/release-notes.yml";
    const review = (require_approval: boolean, share_on_branch: boolean) =>
      config({ review: { require_approval, share_on_branch } });
    // Pieces waiting for approval have a warning of their own, tested above.
    const reach = (...args: Parameters<typeof findings>) =>
      findings(...args).filter((finding) => finding.id !== "pieces-not-approved");

    it("is an error when approval is required, a workflow ships and approvals are not shared", () => {
      expect(reach(bundleWith(), { config: review(true, false), shipWorkflows: [SHIP] })).toEqual([
        {
          id: "approvals-not-shared",
          severity: "error",
          message:
            "review.require_approval is on and .github/workflows/release-notes.yml runs ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing.",
          where:
            "review.share_on_branch: true in the config (approvals then travel with the bundle branch), or publish from the computer where the pieces were approved",
        },
      ]);
      const [two] = reach(bundleWith(), {
        config: review(true, false),
        shipWorkflows: [SHIP, ".github/workflows/again.yml"],
      });
      expect(two?.message).toContain("release-notes.yml (and 1 more) runs ship in CI");
    });

    it.each([
      ["approval is not required", review(false, false), [SHIP]],
      ["approvals are shared", review(true, true), [SHIP]],
      ["neither setting matters", review(false, true), [SHIP]],
      ["no workflow ships", review(true, false), []],
      ["the workflows were not read", review(true, false), undefined],
    ])("finds nothing when %s", (_case, settings, shipWorkflows) => {
      expect(
        reach(bundleWith(), {
          config: settings,
          ...(shipWorkflows === undefined ? {} : { shipWorkflows }),
        }),
      ).toEqual([]);
    });
  });
});

describe("targetReadiness", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];

  it("checks settings and the variables they name, defaults included", () => {
    const cfg = config({
      targets: [
        { plugin: "typefully", social_set_id: "set1" },
        { plugin: "typefully", id: "second" },
        { plugin: "github-release" },
        { plugin: "pebble-target", token_env: "PEBBLE_TOKEN" },
        { plugin: "pebble-target", token_env: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" },
      ],
    });
    const result = targetReadiness(cfg, [typefully, release], env({ GITHUB_TOKEN: "x" }));
    expect(result).toEqual([
      { where: "targets[0]", name: "typefully", missing: ["TYPEFULLY_API_KEY"], issues: [] },
      {
        where: "targets[1]",
        name: "second",
        missing: ["TYPEFULLY_API_KEY"],
        issues: [expect.stringContaining("targets[1].social_set_id")],
      },
      // The run fills the GitHub Release target's repo.
      { where: "targets[2]", name: "github-release", missing: [], issues: [] },
      // Not first-party: only its own `*_env` settings are looked at.
      { where: "targets[3]", name: "pebble-target", missing: ["PEBBLE_TOKEN"], issues: [] },
      {
        where: "targets[4]",
        name: "pebble-target",
        missing: [],
        issues: [expect.stringContaining("not its value")],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("ghp_");
  });

  it("names the key to move out of a nested settings: block, in place of the schema error", () => {
    const folder = fake("folder", z.object({ path: z.string(), token_env: z.string().optional() }));
    const targets = targetReadiness(
      config({
        targets: [
          { plugin: "folder", id: "out", settings: { path: "../pebble-site", pasted: 1 } },
          { plugin: "folder", path: "../pebble-site" },
        ],
      }),
      [folder],
      env({}),
    );
    expect(targets).toEqual([
      {
        where: "targets[0]",
        name: "out",
        missing: [],
        issues: [
          "targets[0]: put `path` directly in the target entry, not under `settings:`. A target's settings are written flat, beside `plugin`",
        ],
      },
      { where: "targets[1]", name: "folder", missing: [], issues: [] },
    ]);
    const [finding] = findings(bundleWith(), { targets });
    expect(finding?.message).toContain("put `path` directly in the target entry");
    expect(finding?.message).not.toContain("expected string");
  });

  it("turns each destination's problems into findings", () => {
    const targets = targetReadiness(
      config({ targets: [{ plugin: "typefully", id: "second" }] }),
      [typefully],
      env({}),
    );
    expect(findings(bundleWith(), { targets })).toMatchObject([
      { id: "destination-settings", severity: "error", where: "targets[0] in the config" },
      { id: "destination-credentials", severity: "error" },
    ]);
  });
});

describe("images-no-public-address", () => {
  const withImage = () =>
    bundleWith({
      outputs: {
        changelog: { path: "changelog.md" },
        social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
      },
    });
  const pebble = (images: Record<string, unknown>, targets: unknown[], site?: unknown) =>
    Config.parse({
      app: { name: "Pebble" },
      outputs: { images, ...(site === undefined ? {} : { site }) },
      targets,
    });
  const found = (bundle: ReleaseBundle, config: Config) =>
    readinessFindings({
      bundle,
      config,
      files: {},
      approved: new Set(),
      targets: [],
      imageGaps: imageAddressGaps(config),
    }).filter((finding) => finding.id === "images-no-public-address");
  const buffer = { plugin: "buffer", channels: { x: "c1" } };

  it("warns for a target that takes images by address only when nothing gives them one", () => {
    expect(found(withImage(), pebble({}, [buffer, { plugin: "typefully" }]))).toEqual([
      {
        id: "images-no-public-address",
        severity: "warning",
        message:
          "buffer takes images by public address only, and nothing gives this release's images one (outputs.images.public is none), so its drafts carry no image: set outputs.images.public to release or site, or image_base_url on the target.",
        where: "outputs.images.public in the config, or targets[0]",
      },
    ]);
  });

  it("says nothing once the setting, or the target's own address, provides one", () => {
    const site = { url: "https://pebble.example.com" };
    expect(found(withImage(), pebble({ public: "site" }, [buffer], site))).toEqual([]);
    expect(
      found(
        withImage(),
        pebble({ public: "release" }, [
          buffer,
          { plugin: "github-release", repo: "example/pebble" },
        ]),
      ),
    ).toEqual([]);
    expect(
      found(
        withImage(),
        pebble({}, [{ ...buffer, image_base_url: "https://cdn.pebble.example.com/2.1.0" }]),
      ),
    ).toEqual([]);
  });

  it("warns when the setting is on but has nothing to work with", () => {
    expect(found(withImage(), pebble({ public: "site" }, [buffer]))[0]?.message).toContain(
      "outputs.site.url is not set to an https address",
    );
    expect(found(withImage(), pebble({ public: "release" }, [buffer]))[0]?.message).toContain(
      "no forge Release target",
    );
  });

  it("says nothing for a release with no image to carry, or when it is not asked", () => {
    expect(found(bundleWith(), pebble({}, [buffer]))).toEqual([]);
    const unasked = readinessFindings({
      bundle: withImage(),
      config: pebble({}, [buffer]),
      files: {},
      approved: new Set(),
      targets: [],
    });
    expect(unasked.map((finding) => finding.id)).not.toContain("images-no-public-address");
  });

  it("leaves out a target that `publish --to` did not choose", async () => {
    const config = pebble({}, [buffer, { id: "notes", plugin: "folder", path: "out" }]);
    const ids = async (targetIds?: string[]) =>
      (
        await checkReadiness({
          dir: "/nonexistent/pebble-bundle",
          bundle: withImage(),
          config,
          plugins: [],
          env: () => undefined,
          ...(targetIds === undefined ? {} : { targetIds }),
        })
      ).map((finding) => finding.id);
    expect(await ids()).toContain("images-no-public-address");
    expect(await ids(["notes"])).not.toContain("images-no-public-address");
    expect(await ids(["buffer"])).toContain("images-no-public-address");
  });

  it("with --to, counts only a chosen Release target, or addresses an earlier run recorded", async () => {
    const config = pebble({ public: "release" }, [
      { plugin: "github-release" },
      buffer,
      { id: "notes", plugin: "folder", path: "out" },
    ]);
    const dir = await mkdtemp(join(tmpdir(), "justshipped-readiness-images-"));
    try {
      const gaps = async (targetIds?: string[]) =>
        (
          await checkReadiness({
            dir,
            bundle: withImage(),
            config,
            plugins: [],
            env: () => undefined,
            ...(targetIds === undefined ? {} : { targetIds }),
          })
        ).filter((finding) => finding.id === "images-no-public-address");
      // Every target, or the Release with it: the Release uploads the images first.
      expect(await gaps()).toEqual([]);
      expect(await gaps(["github-release", "buffer"])).toEqual([]);
      // Buffer alone, and nothing recorded: its drafts would carry no image.
      const alone = await gaps(["buffer"]);
      expect(alone).toHaveLength(1);
      expect(alone[0]?.message).toContain("this run sends to no forge Release target");
      expect(alone[0]?.message).toContain("name it in --to");
      // An earlier run's Release recorded the addresses: publish hands those to buffer.
      await writeFile(
        join(dir, "published.json"),
        JSON.stringify({
          schemaVersion: 1,
          targets: {
            "github-release": {
              publishedAt: "2026-05-04T12:00:00Z",
              links: [],
              ids: {},
              images: {
                "images/social-x.png":
                  "https://github.com/example/pebble/releases/download/v1.2.0/social-x.png",
              },
            },
          },
        }),
      );
      expect(await gaps(["buffer"])).toEqual([]);
      // With no Release target that uploads at all, recorded addresses are still handed over.
      for (const targets of [
        [buffer],
        [{ plugin: "github-release", image_assets: false }, buffer],
      ]) {
        const none = pebble({ public: "release" }, targets);
        const found = async (at: string) =>
          (
            await checkReadiness({
              dir: at,
              bundle: withImage(),
              config: none,
              plugins: [],
              env: () => undefined,
            })
          ).filter((finding) => finding.id === "images-no-public-address");
        expect(await found(dir)).toEqual([]);
        expect(await found(join(dir, "nothing-recorded"))).toHaveLength(1);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads recorded addresses as publish does: only kept addresses, in either file shape", async () => {
    const config = pebble({ public: "release" }, [buffer]);
    const address = "https://github.com/example/pebble/releases/download/v1.2.0/social-x.png";
    const gaps = async (file: unknown) => {
      const dir = await mkdtemp(join(tmpdir(), "justshipped-readiness-recorded-"));
      try {
        await writeFile(join(dir, "published.json"), JSON.stringify(file));
        // What publish would hand the target, through the same reader.
        const handed = parsePublished(JSON.stringify(file));
        const findings = (
          await checkReadiness({
            dir,
            bundle: withImage(),
            config,
            plugins: [],
            env: () => undefined,
          })
        ).filter((finding) => finding.id === "images-no-public-address");
        return { findings, handed: Object.keys(recordedImageUrls(handed)).length };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    const entry = (images: unknown) => ({
      publishedAt: "2026-05-04T12:00:00Z",
      links: [],
      ids: {},
      images,
    });
    // A value publish drops (not a string, not a plain https address): nothing recorded.
    for (const images of [
      { "images/social-x.png": 42 },
      { "images/social-x.png": "http://pebble.example.com/x.png" },
    ]) {
      const result = await gaps({ schemaVersion: 1, targets: { "github-release": entry(images) } });
      expect(result.handed).toBe(0);
      expect(result.findings).toHaveLength(1);
    }
    // A file written before schemaVersion keeps its targets at the top level: still read.
    const legacy = await gaps({
      "github-release": {
        at: "2026-05-04T12:00:00Z",
        links: [],
        ids: {},
        images: { "images/social-x.png": address },
      },
    });
    expect(legacy.handed).toBe(1);
    expect(legacy.findings).toEqual([]);
  });
});

describe("unsure entries", () => {
  const second = {
    id: "commit:b2",
    source: "git",
    title: "<img src=x onerror=alert(1)> tidy the sync",
    folded: true,
    classification: {
      audience: "public",
      kind: "fixed",
      importance: 1,
      decidedBy: "rule",
      rule: "no_ai",
      reason: "Its subject says little.",
    },
  };
  const withUnsure = (changes: Record<string, unknown>[] = [second]) => {
    const plain = bundleWith();
    return bundleWith({
      changes: [...plain.changes, ...changes],
      leftOut: [{ changeId: "commit:b2", kind: "folded", reason: "Its subject says little." }],
      unsure: [
        { changeId: "commit:a1", reason: "importance", by: "model" },
        { changeId: "commit:b2", reason: "short-subject", by: "rule" },
      ],
    });
  };

  it("reports the count as a warning of its own id, naming no change", () => {
    const [unsure, ...rest] = findings(withUnsure());
    expect(rest).toEqual([]);
    expect(unsure).toMatchObject({ id: "unsure-entries", severity: "warning" });
    expect(unsure?.message).toBe(
      "2 entries are a close call: the tool was unsure how to classify or word them.",
    );
    expect(`${unsure?.message} ${unsure?.where}`).not.toMatch(/img|sync|streak levels/i);
  });

  it("does not count a change a person has decided since", () => {
    const moved = { ...second, classification: { ...second.classification, decidedBy: "human" } };
    const [unsure] = findings(withUnsure([moved]));
    expect(unsure?.message).toBe(
      "1 entry is a close call: the tool was unsure how to classify or word it.",
    );
  });

  it("says nothing with review.unsure.check off, with none, or for an old bundle", () => {
    expect(
      findings(withUnsure(), { config: config({ review: { unsure: { check: false } } }) }),
    ).toEqual([]);
    expect(findings(bundleWith({ leftOut: [], unsure: [] }))).toEqual([]);
    expect(bundleWith().unsure).toBeUndefined();
    expect(findings(bundleWith())).toEqual([]);
  });
});
