// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  AnalyticsEventName,
  AppId,
  AreaId,
  EnvVarName,
  HexColor,
  Importance,
  LanguageTag,
  LocaleCode,
  RoleId,
} from "./common.js";
import { DemoFlow } from "./demo.js";

/**
 * `justshipped.config.yaml`. Every field is optional: with no config file the tool
 * infers values from the repo, and anything set here overrides the inferred value.
 * Fields are added here with the feature that uses them.
 */

const PluginEntry = z.looseObject({
  plugin: z.string().min(1),
  id: z.string().min(1).optional(),
});

const Font = z.object({ file: z.string(), name: z.string() });

/**
 * One part of the app, such as `streaks`. Trusted config: an item touches the area when one of
 * its changes changes a path the globs match or carries one of the labels; a model may also
 * name it, but only from these ids.
 */
export const AreaConfig = z.object({
  /** How a person names the area (`Streaks`). Shown to the model beside the id. */
  name: z.string().trim().min(1).max(80).optional(),
  /** Globs (or folders) of the paths a change touching the area changes. */
  paths: z.array(z.string().min(1)).default([]),
  /** Labels that mark a change as touching the area. */
  labels: z.array(z.string().min(1)).default([]),
  /**
   * Analytics events that show the area is used (`streak_level_up`). `justshipped engagement`
   * counts them in the weeks before and after a release (adoption, counts only) for the learned
   * file that `outputs.learn_from_engagement` ranks with. None by default.
   */
  events: z.array(AnalyticsEventName).default([]),
  /**
   * The roles of the people who use the area (`coach`). An item touching the area carries
   * them in `whats-new.json`, so a host page can pass a person's role to the What's new widget,
   * which puts that news first on the device. Trusted config only; none by default.
   */
  roles: z.array(RoleId).default([]),
});

export const AppConfig = z.object({
  name: z.string().min(1).optional(),
  site: z.url().optional(),
  audience: z.string().optional(),
  /**
   * What the app is, in a sentence or two. Background for the model and a known fact for the
   * claim check; it is not who reads the notes (`audience`). Inferred from the README's first
   * paragraph when unset.
   */
  description: z.string().max(600).optional(),
  audiences: z.array(z.string().min(1)).min(1).default(["public", "internal"]),
  /**
   * The parts of the app, by short id. Each item of the notes records the areas it touches
   * (`items[].areas` in `release.json` and `whats-new.json`), so the What's new widget can show
   * each person the news about what they use, on their own device.
   */
  areas: z.record(AreaId, AreaConfig).default({}),
});

export const VoiceConfig = z.object({
  tone: z.string().optional(),
  rules: z.array(z.string()).default([]),
  banned_words: z.array(z.string()).default([]),
  /** Preferred term → alternatives that must not be used. */
  glossary: z.record(z.string(), z.array(z.string())).default({}),
  /** Paths to past notes the owner likes, used as few-shot examples. */
  examples: z.array(z.string()).default([]),
  /**
   * The voice profile: a short Markdown file the owner reads and edits, learned from their
   * edits by `justshipped voice learn`. Relative to the repo and inside it. Default:
   * `justshipped.voice.md` beside the config file.
   */
  profile: z.string().min(1).optional(),
  /**
   * The fewest edits `justshipped voice learn` needs before it proposes a profile. Below it
   * nothing is sent to the model and the command says how many edits it has.
   */
  learn_min_edits: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(5)
    .describe(
      "The fewest edits voice learn needs before it proposes a profile (default 5). Below it the command says there are too few edits to learn from yet, and calls no model.",
    ),
  /**
   * Checks for each language after the first, by language tag: its own banned words and
   * glossary, used beside the ones above.
   */
  languages: z
    .record(
      LanguageTag,
      z.object({
        banned_words: z.array(z.string()).default([]),
        glossary: z.record(z.string(), z.array(z.string())).default({}),
      }),
    )
    .optional(),
});

export const BrandConfig = z.object({
  colors: z
    .object({
      primary: HexColor.optional(),
      accent: HexColor.optional(),
      ink: HexColor.optional(),
      paper: HexColor.optional(),
    })
    .optional(),
  fonts: z
    .object({
      heading: Font.optional(),
      body: Font.optional(),
      /**
       * Fonts tried, in order, for characters the heading and body fonts lack, such as another
       * script's (TTF, OTF or WOFF, relative to the repo and inside it).
       */
      fallback: z.array(Font).optional(),
    })
    .optional(),
  logo: z.string().optional(),
});

export const ModelProvider = z.enum([
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "ollama",
  "claude-code",
  "codex",
]);

export const ModelConfig = z.object({
  provider: ModelProvider.optional(),
  classify_model: z.string().optional(),
  write_model: z.string().optional(),
  api_key_env: EnvVarName.optional(),
  base_url: z.url().nullable().optional(),
  /**
   * Send the changed lines of each change to the classify and group stages. Off by default:
   * sending code to a model provider is an explicit opt-in.
   */
  send_diffs: z.boolean().default(false),
  /** Size caps on what `send_diffs` sends, in bytes of diff text. Each cut is made at a hunk boundary. */
  diff_limits: z.prefault(
    z.object({
      /** For one file of one change. */
      per_file: z.number().int().positive().default(4000),
      /** For one change, all its files together. */
      per_change: z.number().int().positive().default(12000),
      /** For the whole run, all changes together. */
      per_run: z.number().int().positive().default(100000),
    }),
    {},
  ),
  /**
   * The `visible` list: words a user sees that a change's diff added (UI strings, routes,
   * setting names), pulled by rules and put in the item-writing prompt as data. Read only when
   * `send_diffs` is on, and its bytes count against `diff_limits`.
   */
  visible_text: z.prefault(
    z.object({
      enabled: z
        .boolean()
        .default(true)
        .describe(
          "With send_diffs on, pull the words a user sees (UI strings, routes, setting names) out of each change's diff and give them to the item-writing prompt as data. Default true; does nothing while send_diffs is off.",
        ),
      per_change: z
        .number()
        .int()
        .min(1)
        .max(50)
        .default(8)
        .describe("The most visible-text entries kept for one change (1 to 50, default 8)."),
    }),
    {},
  ),
  exclude_paths: z.array(z.string()).default([".env*", "**/secrets/**"]),
  /** Per-run token cap. Over the cap, remaining work falls back to rules. */
  max_tokens: z.number().int().positive().optional(),
  /**
   * How long one call to an agent CLI provider (`claude-code`, `codex`) may take, in
   * milliseconds, before it counts as timed out. The plugin's default is 180000.
   */
  timeout_ms: z.number().int().positive().optional(),
  /**
   * When a model call fails, write what the model could not by rules instead of failing the
   * run. Text an earlier run wrote with the model is kept. Off by default; the
   * `--allow-rules-fallback` flag turns it on for one run.
   */
  allow_rules_fallback: z.boolean().default(false),
  /**
   * What `generate --dry-run` does with a model. `estimate` (the default) calls it for the
   * classify and group stages only, then prints an estimate of what the rest of the run would
   * send. `full` makes every call a real run would and throws the text away, at the cost of a
   * real run. `--dry-run=estimate` and `--dry-run=full` choose for one run.
   */
  dry_run: z.enum(["estimate", "full"]).default("estimate"),
  /**
   * Refuse a run whose estimated cost is over this many US dollars, before any write call and
   * before anything is written. Compared with the high end of the estimate. Off when absent.
   * A run whose model has no known price cannot be checked and goes ahead with a warning,
   * unless a priced voice-over alone is over the limit, which still stops it.
   * `--max-estimated-cost` sets it for one run. Only a run with a model is held to it: a
   * priced voice-over counts toward it there, but a run without a model makes it unchecked.
   */
  max_estimated_cost: z.number().positive().optional(),
});

export const ReleaseConfig = z.object({
  /** Tag pattern for this app, e.g. `web@*` or `api/v*`. Both `v1.2.3` and `1.2.3` match by default. */
  tag_pattern: z.string().optional(),
  /** Only changes touching these paths belong to this app (monorepos). */
  paths: z.array(z.string()).default([]),
  /**
   * Paths whose changes usually need the docs updated, each a folder or a glob (`app/settings/**`).
   * `justshipped check` warns when a listed item touches one and no file under `docs/` changed,
   * and docs updates (`outputs.docs`) search the docs for its folder and file names.
   */
  docs_paths: z.array(z.string().min(1)).default([]),
  version_source: z.enum(["tag", "package_json", "build_number", "date"]).optional(),
  /** The release tool driving the release PR. Inferred from the repo when unset. */
  tool: z.enum(["release-please", "changesets", "semantic-release", "none"]).optional(),
  prerelease: z.prefault(
    z.object({
      social: z.boolean().default(false),
      store: z.boolean().default(false),
    }),
    {},
  ),
  untagged: z.prefault(
    z.object({
      mode: z.enum(["marker", "bundle", "explicit"]).default("marker"),
      marker_ref: z.string().default("justshipped/{app}/last"),
      version_format: z.string().default("YYYY.MM.DD"),
    }),
    {},
  ),
  /**
   * How `preview` works out the version of a release pull request that does not carry one (a
   * `release:preview` label, or semantic-release) when no `--version` is given: from the
   * conventional commits since the last stable release tag. A breaking change raises the major
   * (the minor below 1.0.0), a `feat` the minor, a `fix` the patch. It only names the preview's
   * bundle branch, folder and comment: nothing is tagged, bumped or written outside the bundle,
   * and `ship`, `publish` and `generate` never infer. `--no-infer-version` turns it off for one
   * run.
   */
  infer_version: z.prefault(
    z.object({
      /** Off: a preview with no version stops and asks for `--version`, as before. */
      enabled: z.boolean().default(true),
      /** The version of a first release, when no release tag is reachable. A plain semver. */
      first: z
        .string()
        .refine((value) => /^\d+\.\d+\.\d+$/.test(value), {
          message: "release.infer_version.first must be a plain version such as 1.0.0",
        })
        .default("1.0.0"),
      /**
       * A range with commits but no `feat`, `fix` or breaking change: `patch` takes the next
       * patch version; `stop` makes no preview and asks for `--version`.
       */
      without_feat_or_fix: z.enum(["patch", "stop"]).default("patch"),
    }),
    {},
  ),
});

/**
 * One feature of the app, tied to the analytics events that count its use and to the paths
 * or labels of the changes that touch it. Trusted config: an item's features are found only
 * through these paths and labels, never from collected text.
 */
export const FeatureConfig = z
  .object({
    /** A short name for the feature, recorded in `release.json` with the item's usage. */
    name: z.string().trim().min(1).max(80),
    /** Globs (or folders) of the paths a change touching the feature changes. */
    paths: z.array(z.string().min(1)).default([]),
    /** Labels that mark a change as touching the feature. */
    labels: z.array(z.string().min(1)).default([]),
    /** The analytics events counted as the feature's use, by name. */
    events: z.array(AnalyticsEventName).min(1),
  })
  .refine((feature) => feature.paths.length > 0 || feature.labels.length > 0, {
    message: "a feature needs paths or labels, so changes can be tied to it",
    path: ["paths"],
  });

export const RulesConfig = z.object({
  internal_commit_types: z
    .array(z.string())
    .default(["chore", "ci", "test", "docs", "build", "refactor", "style"]),
  internal_paths: z.array(z.string()).default([]),
  internal_authors: z.array(z.string()).default(["renovate[bot]", "dependabot[bot]"]),
  labels: z.prefault(
    z.object({
      public: z.string().default("release:public"),
      skip: z.string().default("release:skip"),
      embargo: z.string().default("release:embargo"),
      security: z.string().default("security"),
    }),
    {},
  ),
  security: z.prefault(
    z.object({
      paths: z.array(z.string()).default([]),
      line: z.string().default("Security improvements."),
    }),
    {},
  ),
  min_public_importance: Importance.default(2),
  /**
   * Features and the analytics events that count their use. With a source that answers usage
   * (`posthog`), an item touching a much-used feature ranks above one few people use: usage
   * breaks importance ties and may raise an item one step, never past a person or a label.
   */
  features: z
    .array(FeatureConfig)
    .refine(
      (features) => new Set(features.map((feature) => feature.name)).size === features.length,
      "must not name a feature twice",
    )
    .default([]),
  generic_line: z.string().default("Bug fixes and performance improvements."),
  /**
   * The generic and security lines for each language after the first, by language tag. With
   * no security line for a language, its text keeps `security.line` word for word; with no
   * generic line, the model translates `generic_line`.
   */
  lines: z
    .record(
      LanguageTag,
      z.object({ generic: z.string().min(1).optional(), security: z.string().min(1).optional() }),
    )
    .optional(),
  /**
   * The author's release note: a named section of a pull or merge request body (GitHub,
   * GitLab, Gitea/Forgejo) that its author wrote for the app's users. It is the starting text of
   * the change's item in every piece, and rules-only text uses it in place of the commit
   * subject. Still collected text: it reaches a model only inside a data block.
   */
  author_note: z.prefault(
    z.object({
      /** `false`: no body is read for a note, and nothing else changes. */
      enabled: z.boolean().default(true),
      /**
       * The names of the section, as a Markdown heading of any level or a line that is only
       * bold. Compared as plain text, case and inner white space aside.
       */
      headings: z
        .array(z.string().trim().min(1).max(80))
        .min(1)
        .default(["Release note", "Release notes"]),
      /**
       * A note that is only one of these words (case, surrounding space and closing punctuation
       * aside) keeps its change out of the public notes. `[]` turns that off.
       */
      skip_words: z
        .array(z.string().trim().min(1).max(40))
        .default(["none", "internal", "n/a", "skip"]),
      /**
       * What a skip word does: `internal` keeps the change for the support memo only;
       * `excluded` keeps it out of every output, like the skip label.
       */
      skip_as: z.enum(["internal", "excluded"]).default("internal"),
      /** The most characters of one note that are kept; a longer one is cut at a word. */
      max_length: z.number().int().min(50).max(4000).default(600),
    }),
    {},
  ),
});

/** A site a launch is posted on by hand: the launch copy is written for each one listed. */
export const LaunchChannel = z.enum(["product-hunt", "hacker-news", "reddit"]);
export type LaunchChannel = z.infer<typeof LaunchChannel>;

/**
 * A branch name the tool may create and push: plain segments, nothing git reads as an option,
 * a range or a lock file.
 */
const KeepBranch = z
  .string()
  .regex(
    /^(?![-./])(?!.*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)))[A-Za-z0-9._@+/-]+(?<![./])$/,
    "must be a plain branch name, such as justshipped/bundles",
  );

/** The kinds of piece the launch kit page can show (`outputs.kit.pieces`). */
export const KIT_PIECE_KINDS = [
  "changelog",
  "post",
  "email",
  "social",
  "store",
  "chat",
  "launch",
  "feed",
  "developer",
  "video",
  "support",
] as const;
export const KitPieceKind = z.enum(KIT_PIECE_KINDS);
export type KitPieceKind = z.infer<typeof KitPieceKind>;

export const OutputsConfig = z.object({
  bundle_dir: z.string().default("releases"),
  /**
   * The languages to write, by language tag. The first keeps the plain paths; each other one
   * is translated from it into a `<tag>/` folder of the bundle.
   */
  languages: z
    .array(LanguageTag)
    .min(1)
    .refine((tags) => new Set(tags).size === tags.length, "must not list a language twice")
    .default(["en"]),
  changelog_template: z.string().optional(),
  /** The blog post, written when an item reaches `min_importance`. */
  post: z.prefault(
    z.object({ enabled: z.boolean().default(true), min_importance: Importance.default(4) }),
    {},
  ),
  social: z.prefault(
    z.object({
      channels: z.array(z.string()).default([]),
      image_templates: z.array(z.string()).default([]),
      /**
       * Per channel, whether a release with more than one headline item is also written as a
       * thread (`social/<channel>.thread.md`): an opening post, one post per item, a closing
       * post with the link. `single`, the default for every channel, writes one post only.
       */
      threads: z
        .record(z.string(), z.enum(["single", "thread"]))
        .default({})
        .describe(
          "Per channel: single (default) writes one post; thread also writes social/<channel>.thread.md, an opening post, one post per headline item and a closing post with the link, when the release has more than one headline item. A scheduler that takes no thread sends the single post and says so.",
        ),
      thread_max_items: z
        .number()
        .int()
        .min(2)
        .max(10)
        .default(5)
        .describe(
          "The most headline items a thread gives a post of its own, in rank order (2 to 10, default 5).",
        ),
    }),
    {},
  ),
  store: z.prefault(
    z.object({
      app_store: z.boolean().default(false),
      play: z.boolean().default(false),
      /** Each language's App Store and Google Play locale codes, such as `fr` to `fr-FR`. */
      locales: z
        .record(
          LanguageTag,
          z.object({ app_store: LocaleCode.optional(), play: LocaleCode.optional() }),
        )
        .optional(),
    }),
    {},
  ),
  feed: z.prefault(
    z.object({ json: z.boolean().default(false), rss: z.boolean().default(false) }),
    {},
  ),
  email: z.boolean().default(false),
  /**
   * How many characters over its hard limit a model's text may still be, after its rewrites,
   * to be trimmed by rule to fit: whole trailing sentences are dropped, or else it is cut at a
   * word with "…", and a last line of only a link or hashtags is kept. The run says which file
   * it trimmed. Text further over is kept with the checker's warning. `0` never trims.
   */
  trim_over_limit: z.number().int().min(0).max(1000).default(20),
  /**
   * Announcement copy for a Slack workspace (`chat/slack.md`, Slack mrkdwn) and a Discord server
   * (`chat/discord.md`, Discord Markdown, within 2000 characters). Copy only: no target posts
   * them, since neither service has drafts. Off by default.
   */
  chat: z.prefault(
    z.object({ slack: z.boolean().default(false), discord: z.boolean().default(false) }),
    {},
  ),
  /**
   * Launch copy for Product Hunt (tagline, description, maker's first comment), Hacker News (a
   * "Show HN" title and first comment) and Reddit (title and body), written when an item reaches
   * `min_importance`. Copy only: no target posts it. Off by default.
   */
  launch: z.prefault(
    z.object({
      channels: z
        .array(LaunchChannel)
        .refine(
          (channels) => new Set(channels).size === channels.length,
          "must not list a channel twice",
        )
        .default([]),
      min_importance: Importance.default(4),
    }),
    {},
  ),
  /**
   * The static changelog site `justshipped site` builds from every bundle. Its links are
   * relative, so it works from any folder; these name where it is served for what needs an
   * address of its own.
   */
  site: z.prefault(
    z.object({
      /**
       * The address the site's index is served at, such as
       * `https://pebble.example.com/changelog/`. When set, `feed.xml` and `whats-new.json` link
       * each release's page.
       */
      url: z.url({ protocol: /^https?$/ }).optional(),
      /**
       * The path the site is served under, such as `/changelog/` (default: the path of `url`,
       * else `/`). Only `404.html` needs it, since a host serves that page at any path.
       */
      base_path: z
        .string()
        .regex(
          /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/)*$/,
          "must start and end with / and name plain folders, such as /changelog/",
        )
        .optional(),
      /**
       * Publish the team's support memos (`internal/support.md`, from `outputs.versions.support`)
       * on the site as `support/changelog.md`, listed in `llms.txt`, for a support bot to read.
       * Anyone who can reach the site can read them. Off by default: the site shows public notes
       * only.
       */
      support: z.boolean().default(false),
      /**
       * Build the site from the bundle zips on the forge's Releases as well as the bundles on
       * disk (`justshipped site --from-releases`), for a repository that keeps no bundle. A
       * bundle on disk wins over the zip of the same version. Off by default: nothing is
       * fetched.
       */
      from_releases: z.boolean().default(false),
      /** How many of the newest Releases are looked at for a bundle zip. */
      releases_limit: z.number().int().min(1).max(500).default(100),
      /**
       * A search box and filters on each language's index, run in the reader's browser by the
       * site's own small script (`assets/search.js`) over the releases that page already lists.
       * Nothing is fetched, kept or sent. Without JavaScript the page reads as it would without
       * search.
       */
      search: z.prefault(
        z.object({
          /** Add the search box and filters (`justshipped site --no-search` turns it off once). */
          enabled: z.boolean().default(true),
          /**
           * The filters shown beside the search box, in this order: `area` (the `app.areas` an
           * item touches), `version` (the release line, such as 2.x) and `month`. An empty list
           * shows the search box alone.
           */
          filters: z
            .array(z.enum(["area", "version", "month"]))
            .refine((list) => new Set(list).size === list.length, "must not repeat a filter")
            .default(["area", "version", "month"]),
        }),
        {},
      ),
    }),
    {},
  ),
  /**
   * The launch kit page `justshipped kit` builds from one release bundle: every piece as it
   * will go out, its images, the readiness findings and the launch checklist, as a folder of
   * static files to look over. Read-only, and never part of the changelog site: a release's
   * drafts are not public before it ships.
   */
  kit: z.prefault(
    z.object({
      /**
       * The folder to write, relative to the repository (`justshipped kit --out` for one run).
       * Never the changelog site's folder, and not inside the bundle folder.
       */
      out: z
        .string()
        .min(1)
        .refine((value) => !value.includes("\0"), "must not contain a NUL byte")
        .default("launch-kit")
        .describe(
          "The folder justshipped kit writes the launch kit page to, relative to the repository (default launch-kit). Never the changelog site's folder or one inside the bundle folder.",
        ),
      /**
       * Show the pieces under `internal/` (the support memo) on the page too, marked as for the
       * team only. Off by default (`justshipped kit --internal` for one run).
       */
      internal: z
        .boolean()
        .default(false)
        .describe(
          "Show the pieces under internal/ (the support memo) on the launch kit page, marked as for the team only. Off by default.",
        ),
      /**
       * The kinds of piece the page shows, in the bundle's order (`justshipped kit --pieces` for
       * one run): `changelog`, `post`, `email`, `social`, `store`, `chat`, `launch`, `feed`,
       * `developer`, `video` and `support` (shown only with `internal` on too).
       */
      pieces: z
        .array(KitPieceKind)
        .min(1)
        .refine((list) => new Set(list).size === list.length, "must not repeat a kind")
        .default([...KIT_PIECE_KINDS])
        .describe(
          "The kinds of piece the launch kit page shows: changelog, post, email, social, store, chat, launch, feed, developer, video and support (support only with internal on). Default: every kind.",
        ),
    }),
    {},
  ),
  /**
   * Where a shipped bundle is kept, so the site, roundups, `voice learn` and `engagement` have
   * it to read later. Never a commit on the default branch.
   */
  keep: z.prefault(
    z.object({
      /**
       * `none` keeps nothing (the default: the zip on the Release is the only copy). `branch`
       * commits each shipped bundle to a branch of its own, one folder per version. `pr` opens
       * a draft pull request that adds the bundle folder to the default branch.
       */
      mode: z.enum(["none", "branch", "pr"]).default("none"),
      /** The branch `mode: branch` keeps bundles on. It is made by the tool, never by hand. */
      branch: KeepBranch.default("justshipped/bundles"),
      /** Settings of the pull request `mode: pr` opens. Each one defaults to what the run knows. */
      pr: z.prefault(
        z.object({
          /** The branch the bundle is committed to. `{version}` is the bundle's version. */
          branch: z.string().min(1).default("justshipped-bundles/{version}"),
          /** The branch the pull request targets (default: the repository's default branch). */
          base: z.string().min(1).optional(),
          /** The forge (default: the one the run is on). */
          host: z.enum(["github", "gitlab", "gitea"]).optional(),
          /** `owner/name`, or a GitLab project path (default: this repository). */
          repo: z.string().min(1).optional(),
          /** The API root; a Gitea server outside its own CI must set it. https only. */
          api_url: z.url({ protocol: /^https$/ }).optional(),
          /** Name of the env var holding the token (default: the forge's usual one). */
          token_env: EnvVarName.optional(),
        }),
        {},
      ),
    }),
    {},
  ),
  /**
   * One image per social post, the blog post and the newsletter, each at its platform's size.
   * The template is the first `social.image_templates` entry, else the shipped feature card.
   */
  images: z.prefault(
    z.object({
      enabled: z.boolean().default(true),
      /**
       * How many designs each image is offered in, to pick from in the studio. The model, as art
       * director, proposes them; without one they come from the templates' layouts. 1 turns
       * variations off: each image is drawn once, as before.
       */
      variations: z.number().int().min(1).max(6).default(3),
      /**
       * A picture behind the template's words, painted by an image-model plugin with its own
       * key. Off unless set: each image gets at most one, and a run makes at most
       * `max_per_run` new ones.
       */
      backdrop: z
        .object({
          plugin: z.string().min(1),
          settings: z.record(z.string(), z.unknown()).default({}),
          max_per_run: z.number().int().min(1).max(20).default(4),
        })
        .optional(),
      /**
       * Where the release's social, blog and newsletter images get a public address, for the
       * targets that take an image only by address (Buffer, the email targets, dev.to,
       * Hashnode, the webhook). `none`: nowhere, as before. `release`: the forge Release target
       * uploads them as assets of the Release it writes, and later targets link those. `site`:
       * `justshipped site` copies them into the changelog site, and targets link them under
       * `outputs.site.url`. An explicit `image_base_url` on a target always wins.
       */
      public: z
        .enum(["none", "release", "site"])
        .default("none")
        .describe(
          "Where the release's images get a public address for targets that take an image only by address: none (default), release (assets of the forge Release), or site (copied into the changelog site, under outputs.site.url). An explicit image_base_url on a target wins.",
        ),
      /**
       * Alt text for every image, written by rules when the image is made and kept in its
       * sidecar (`alt`): a card's from its own words, a screenshot's or a clip frame's from the
       * item it shows and the page or step captured. No model reads an image.
       */
      alt_text: z
        .boolean()
        .default(true)
        .describe(
          "Write alt text for every image into its sidecar (alt), by rules from the image's own words or the item and page it shows, and send it to the schedulers that take it. On by default; false writes none and sends none.",
        ),
    }),
    {},
  ),
  credits: z.prefault(
    z.object({
      release_body: z.boolean().default(true),
      changelog: z.boolean().default(false),
      social: z.boolean().default(false),
      maintainers_only: z
        .enum(["skip", "always"])
        .default("skip")
        .describe(
          "The Release body's credits line when everyone it would thank is a known owner or maintainer of the repository: skip (default) leaves it out, always keeps it. An author whose role the source does not say is thanked either way.",
        ),
    }),
    {},
  ),
  screenshots: PluginEntry.optional(),
  /**
   * Short vertical and square clips made on this machine from the release's frames and
   * screenshots, by a video plugin (`ffmpeg` needs ffmpeg installed). Off by default.
   */
  video: z.prefault(
    z.object({
      enabled: z.boolean().default(false),
      /** `vertical` is 1080×1920 (Reels, Shorts, TikTok), `square` 1080×1080 (LinkedIn, feeds). */
      shapes: z
        .array(z.enum(["vertical", "square"]))
        .min(1)
        .default(["vertical", "square"]),
      /** The longest a clip runs. A clip runs at least 15 seconds. */
      max_seconds: z.number().int().min(15).max(60).default(30),
      plugin: z.string().min(1).default("ffmpeg"),
      /** The video plugin's settings, such as `ffmpeg_path` and `timeout_ms`. */
      settings: z.record(z.string(), z.unknown()).default({}),
      /**
       * A voice-over read from each item's summary by a `voice` plugin with its own key (by env
       * var name in its settings, like `images.backdrop`), mixed under the item's part of each
       * clip. Off unless set. Not the writing voice (`voice:`). Voice, model and speed are the
       * plugin's own settings.
       */
      voice_over: z
        .object({
          plugin: z.string().min(1),
          settings: z.record(z.string(), z.unknown()).default({}),
          max_characters: z
            .number()
            .int()
            .min(20)
            .max(2000)
            .default(300)
            .describe(
              "The most characters of one item's summary sent to the voice plugin (20 to 2000, default 300, about 20 seconds of speech). Longer text is cut at a sentence, else a word.",
            ),
          format: z
            .enum(["mp3", "wav"])
            .default("mp3")
            .describe(
              "The one audio container accepted back from the voice plugin: mp3 (default) or wav. A reply in any other is refused and the item goes without voice-over.",
            ),
          fit: z
            .enum(["cut", "lengthen"])
            .default("cut")
            .describe(
              "When the voice-over and the item's part of the clip differ in length: cut (default) keeps the clip's timing, sends only as much text as fits (about 15 characters a second) and cuts the audio at the part's end; lengthen sends up to max_characters and holds the item's frame longer, within max_seconds, so fewer items may fit.",
            ),
        })
        .optional(),
    }),
    {},
  ),
  /**
   * Recorded demos: short recordings of a feature in the running app, cut into the clips after
   * the item's frame. Recorded by the `outputs.screenshots` renderer on the preview with its demo
   * account. Steps come only from a person: `flows` here, or a `demo:` block in a pull request
   * body when `from_pull_requests` is on. A model may only pick a flow id from `flows`.
   */
  demos: z.prefault(
    z.object({
      flows: z
        .array(DemoFlow)
        .refine(
          (flows) => new Set(flows.map((flow) => flow.id)).size === flows.length,
          "must not name a flow id twice",
        )
        .default([]),
      /**
       * Read a `demo:` block from the body of an item's merged pull or merge request. Off by
       * default: whoever can edit that body writes the steps the demo account runs.
       */
      from_pull_requests: z.boolean().default(false),
      /** The most recordings one run makes: each starts a browser. */
      max_per_run: z.number().int().min(1).max(5).default(3),
      /** The longest one recording runs, and is shown, in seconds. */
      max_seconds: z.number().int().min(3).max(20).default(8),
    }),
    {},
  ),
  /**
   * The same release written for other readers, first language only. `support` writes
   * `internal/support.md`, a memo for support and sales that no public target is sent;
   * `developer` writes `developer.md`, notes for developers who build on the app.
   */
  versions: z.prefault(
    z.object({
      support: z.prefault(z.object({ enabled: z.boolean().default(false) }), {}),
      developer: z.prefault(z.object({ enabled: z.boolean().default(false) }), {}),
    }),
    {},
  ),
  /**
   * Short personal notes for the people who asked for a change ("you asked for this, it's
   * here"), one per person a source reports on a ticket the release shipped, in
   * `internal/requesters/<item>.json`. Off by default: with it off, no source is asked who
   * asked. `comments` also writes, in the same file, a comment for each forge issue the item
   * closed, for a person to post: the tool never posts it.
   */
  requesters: z.prefault(
    z.object({
      enabled: z.boolean().default(false),
      comments: z.boolean().default(true),
    }),
    {},
  ),
  /**
   * Give the writing and art-direction model a short summary of how earlier releases' posts
   * did (`engagement.json`, from `justshipped engagement`): averages per channel, image
   * template and post length, numbers only; and nudge each item's importance at most one step
   * from the learned file `justshipped engagement` keeps beside the voice profile (how earlier
   * releases' posts did and whether use of their areas moved). Off by default: without it no
   * engagement number reaches a prompt and ranking is as before.
   */
  learn_from_engagement: z.boolean().default(false),
  /**
   * Docs updates: for each public item, a minimal prose edit to each page of the app's own docs
   * it affects, proposed by the write model and opened as one draft pull request through the
   * `pull-request` target `target` names. Off by default; never made without a model.
   */
  docs: z.prefault(
    z
      .object({
        enabled: z.boolean().default(false),
        /** Repository folders (or single pages) of Markdown and MDX docs pages. */
        paths: z.array(z.string().min(1)).min(1).default(["docs"]),
        /** The id of the `pull-request` target that opens the docs pull request. */
        target: z.string().min(1).optional(),
        /** The most pages edited in one run. */
        max_pages: z.number().int().min(1).max(50).default(10),
      })
      .refine((docs) => !docs.enabled || docs.target !== undefined, {
        message:
          "outputs.docs.target must name the pull-request target that opens the docs pull request",
        path: ["target"],
      }),
    {},
  ),
});

/**
 * Comments and approvals per piece, kept in the bundle's `reviews.json`, on this computer only
 * unless `share_on_branch` is on. With `require_approval`, `publish` and `ship` send only
 * approved pieces and say which they skip.
 */
/** The "Left out" list: each change that did not reach the public notes, with its reason. */
export const LeftOutListConfig = z.object({
  /** Show the list in the preview comment. Off: the comment has no "Left out" section. */
  comment: z.boolean().default(true),
  /** The most rows the comment shows before "And N more". The bundle records every one. */
  max_rows: z.number().int().min(1).max(50).default(10),
});

/** The "Unsure" list: each change whose classification or wording is a close call. */
export const UnsureListConfig = z.object({
  /** Show the list in the preview comment. Off: the comment has no "Unsure" section. */
  comment: z.boolean().default(true),
  /** The most rows the comment shows before "And N more". The bundle records every one. */
  max_rows: z.number().int().min(1).max(50).default(10),
  /**
   * `justshipped check` reports the count of unsure changes as the warning `unsure-entries`.
   * Off: no such finding. It never blocks anything either way.
   */
  check: z.boolean().default(true),
  /**
   * Ask the classifying model to mark a verdict it is unsure of, with one of a fixed set of
   * reasons. Off: the model is asked exactly what it was asked before, and only rule signals
   * fill the list.
   */
  model: z.boolean().default(true),
  /**
   * Count an importance right at `rules.min_public_importance` as a close call: a change the
   * model listed at exactly the minimum, or one bundled with the small fixes one step below it.
   * Off for a team that finds it marks too much.
   */
  at_threshold: z.boolean().default(true),
});

/**
 * The command the preview comment names for opening the bundle in the studio. It is printed
 * for a person to copy; the tool never runs it.
 */
export const StudioCommandConfig = z.object({
  /** Name the command in the preview comment. Off: the comment only links the bundle branch. */
  comment: z.boolean().default(true),
  /**
   * How the team starts the CLI: `npx justshipped`, `bunx justshipped`, `pnpm exec justshipped`
   * or plain `justshipped`. Up to four plain words, so it cannot carry Markdown or shell syntax.
   */
  run: z
    .string()
    .regex(
      /^[A-Za-z0-9@._/-]+(?: [A-Za-z0-9@._/-]+){0,3}$/,
      "Expected up to four plain words, such as npx justshipped",
    )
    .max(80)
    .default("npx justshipped"),
});

/**
 * A commit status `preview` posts on the release pull request's head commit with the
 * readiness result, so a branch rule can require it before the merge. Off by default.
 */
export const ReviewStatusConfig = z.object({
  /**
   * Post the status. The job needs `statuses: write`. A status that cannot be posted is a
   * warning: the preview still succeeds.
   */
  enabled: z.boolean().default(false),
  /**
   * What fails the status: `errors` (the default), any error finding, as `check --strict`
   * fails; `warnings`, any finding at all.
   */
  fail_on: z.enum(["errors", "warnings"]).default("errors"),
  /** The status's name, which a branch rule requires. Plain words, slashes and dashes. */
  context: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,99}$/, "Expected plain words, such as justshipped/ready")
    .default("justshipped/ready"),
});

/**
 * Approving pieces from the release pull request. Both paths are off by default, and either
 * needs `review.share_on_branch`, since the approval travels on the bundle branch. Only a
 * person the forge says has write access to the repository can approve this way.
 */
export const PullRequestApprovalConfig = z.object({
  /**
   * What an approving pull request review does. `off` (the default): nothing. `all`: it
   * approves every piece, or only the pieces its body names on a `/justshipped approve` line.
   * `named`: only the pieces its body names; a review that names none approves nothing.
   */
  review: z.enum(["off", "all", "named"]).default("off"),
  /** A pull request comment with a `/justshipped approve <piece>...` line approves those pieces. */
  comment: z.boolean().default(false),
  /**
   * An approval is accepted only when its command names the bundle revision it is for
   * (`/justshipped approve <piece>... rev=<sha>`). Off (the default), an approval without one is
   * also accepted when the tool's own preview comment showed the current revision before it.
   */
  require_revision: z.boolean().default(false),
});

export const ReviewConfig = z.object({
  require_approval: z.boolean().default(false),
  /**
   * Put `reviews.json` on the bundle branch with every push, so the team reviews through the
   * release PR (and `ship` in CI sees the approvals). The branch may be public.
   */
  share_on_branch: z.boolean().default(false),
  /**
   * What a run does with a file a person edited when the release has items that are new since
   * the edit. `keep` leaves the file exactly as the person left it and says which items it does
   * not mention. `append` also adds those items to an edited changelog, at the end of their
   * section, without changing or moving a line the person wrote; a file with no place for them
   * is kept, with the same warning. `--edited-files` on `generate`, `preview` and `ship`
   * overrides it for one run.
   */
  edited_files: z.enum(["keep", "append"]).default("keep"),
  /**
   * What the next run does with an item a person renamed (`justshipped item edit`, or a rename
   * in the studio). `rewrite` writes every generated piece with the person's title and summary.
   * `mark` keeps the rename on record but writes with the tool's own words, and says the rename
   * is not applied yet, so each piece is behind by name until a run with `--item-renames
   * rewrite`. Either way a file a person edited is kept whole and named when it still uses the
   * old title. `--item-renames` on `generate`, `preview` and `ship` overrides it for one run.
   */
  item_renames: z.enum(["rewrite", "mark"]).default("rewrite"),
  /**
   * What a run does with a piece nobody edited whose inputs did not change since the model
   * wrote it: the items it covers (ids, titles, summaries, order), the settings and voice that
   * shape it, and the prompt version. `keep` keeps its text and makes no model call for it.
   * `rewrite` asks the model again on every run. A file a person edited is kept either way.
   * `--unchanged-pieces` on `generate` overrides it for one run; `--fresh` rewrites everything.
   */
  unchanged_pieces: z.enum(["keep", "rewrite"]).default("keep"),
  /**
   * How the Site feed (`feed.xml`, `whats-new.json`) is approved. `changelog`: it follows the
   * changelog's approval, since it is made from the same notes and has nothing of its own to
   * refine; approving the changelog approves the feed as it is then, and a later change to
   * either sets the feed back to not reviewed. `own`: it is a piece approved on its own, in
   * the studio or with `justshipped review approve feed`. `none`: it is not a piece to
   * review, so `review.require_approval` never holds it back.
   */
  feed_approval: z.enum(["changelog", "own", "none"]).default("changelog"),
  /**
   * What an agent may do with approvals through `justshipped mcp`. `full`: read each piece's
   * review, approve and request changes, as the CLI does. `read_only`: read only. It
   * limits the MCP tools, not an agent's shell, which can still run the CLI.
   */
  mcp: z.enum(["full", "read_only"]).default("full"),
  left_out: z.prefault(LeftOutListConfig, {}),
  unsure: z.prefault(UnsureListConfig, {}),
  studio_command: z.prefault(StudioCommandConfig, {}),
  status: z.prefault(ReviewStatusConfig, {}),
  pull_request: z.prefault(PullRequestApprovalConfig, {}),
  /**
   * The preview comment's Classification table. `nested`: the commits and tickets a pull or
   * merge request covers are listed under it, and the headline says how many requests carry
   * them. `flat`: every change is a row of its own, as before. Layout only: the bundle keeps
   * every change either way.
   */
  change_table: z.enum(["nested", "flat"]).default("nested"),
});

/** The sections of the launch checklist, in the order they are shown by default. */
export const ChecklistSection = z.enum(["drafts", "copy", "store", "held_back", "warnings"]);
export type ChecklistSection = z.infer<typeof ChecklistSection>;

/**
 * The launch checklist `publish` and `ship` print and keep in the bundle: what still needs a
 * person after the drafts are created. It lists and links; it never posts anything.
 */
export const ChecklistConfig = z.object({
  /** Off: no checklist is printed, written to the bundle or posted as a comment. */
  enabled: z.boolean().default(true),
  /**
   * The sections shown, in this order: `drafts` (each draft a target made, with its link),
   * `copy` (the pieces to paste or upload by hand), `store` (the store submission),
   * `held_back` (pieces not approved) and `warnings` (open `check` findings).
   */
  sections: z.array(ChecklistSection).default(["drafts", "copy", "store", "held_back", "warnings"]),
  /** `ship` posts the checklist as a comment on the release's merged pull request. */
  comment: z.boolean().default(true),
  /**
   * The copy command printed beside a piece to paste by hand: `auto` picks the one for the
   * computer the command runs on, `none` prints the file's path only. It is printed, never run.
   */
  copy_command: z.enum(["auto", "pbcopy", "xclip", "wl-copy", "clip", "none"]).default("auto"),
});

/** How `publish` and `ship` report what they did. */
export const PublishConfig = z.object({
  /**
   * Exit 7 when a piece is held back by `review.require_approval` or a target is skipped, as
   * `--strict` does for one run. Off: such a run exits 0 and says what was not sent.
   */
  strict: z.boolean().default(false),
  /**
   * What `publish` and `ship` do when a target's entry is not valid. Off (the default): the
   * run stops before anything is sent. On, as `publish --skip-invalid` does for one run: the
   * valid targets still run, each invalid one is named as not sent, and the exit code is
   * still 2. `publish --plan` shows the valid targets' plans either way.
   */
  skip_invalid: z.boolean().default(false),
  /**
   * Run the readiness check (`justshipped check`, as with `--strict`) on the bundle before
   * anything is sent, and stop when it finds what this blocks. `off` (the default): no check.
   * `errors`: an error finding blocks. `warnings`: any finding blocks. A blocked run sends,
   * pushes and deletes nothing, names the findings and exits 7. `--check` on `ship` and
   * `publish` overrides it for one run.
   */
  check: z.enum(["off", "errors", "warnings"]).default("off"),
  checklist: z.prefault(ChecklistConfig, {}),
});

/** How strict the check for sentences no change backs is. */
export const ClaimsLevel = z.enum(["off", "standard", "strict"]);
export type ClaimsLevel = z.infer<typeof ClaimsLevel>;

/**
 * The check for sentences "not backed by any change". Flagged sentences are for a person to
 * look at; no level blocks anything.
 */
export const ClaimsConfig = z.object({
  /**
   * `off`: no sentence is checked and no model is asked. `standard` (the default): a number, a
   * comparison or absolute ("faster", "every", "never"), a quoted name or a statement of fact
   * that no change backs is flagged; questions, greetings, release announcements, calls to
   * action and facts from this config (the app's name, version, `app.audience`,
   * `app.description`, `app.site`) are not. `strict`: every sentence that no change and no such fact backs is flagged,
   * questions, greetings and calls to action included.
   */
  level: ClaimsLevel.default("standard"),
  /**
   * The accepted-claims file: sentences a person accepted as true of the app, not flagged in
   * any release. Relative to the config file's folder, inside the repo; commit it. Add to it
   * with `justshipped claims add` or from the studio.
   */
  accepted_file: z.string().min(1).default("justshipped.claims.json"),
});

/** A log file the config may name: relative, inside the repository, never through `..`. */
const LogFilePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.includes("\0") &&
      !/^(?:[\\/]|[A-Za-z]:)/.test(path) &&
      !path.split(/[\\/]/).includes(".."),
    { message: 'must be a relative path inside the repository, with no ".." segment' },
  );

/**
 * What the command line says while it works, and what it records for someone debugging a run.
 * None of it changes standard output. Every line shown or logged is redacted first: the values
 * of the configured secret variables and strings shaped like a credential are removed. Other
 * sensitive text in a prompt is not, so a log made with `log.prompts` is sensitive.
 */
export const RoundupConfig = z.object({
  /**
   * What places a release in a roundup's period. `release`: its tag's date, else the publish
   * date its forge Release recorded, else when its bundle was made (`generatedAt`), and the
   * roundup says which releases were placed by that fallback. `bundle`: `generatedAt` only.
   */
  place_by: z
    .enum(["release", "bundle"])
    .default("release")
    .describe(
      "What places a release in a roundup's period: release (default: its tag's date, else its Release's publish date, else when its bundle was made, which the roundup names) or bundle (when its bundle was made, always).",
    ),
});

export const CliConfig = z.object({
  /**
   * One line on standard error as each stage of `generate`, `preview`, `ship` and `roundup`
   * starts ("Sorting 12 changes..."). `--no-progress` or `--quiet` turns it off for one run;
   * `--json` runs print none.
   */
  progress: z.boolean().default(true),
  /**
   * A spinner beside the stage line. Only ever drawn when standard error is a terminal, and
   * never in CI or with `TERM=dumb`.
   */
  spinner: z.boolean().default(true),
  /**
   * Verbose lines on standard error, as `--verbose` gives for one run: each model call (stage,
   * model, prompt size, time, tokens), each request (method, host and path, status) and the
   * quiet lines plugins log, all redacted.
   */
  verbose: z.boolean().default(false),
  log: z.prefault(
    z.object({
      /**
       * A log file every run appends to, as JSON Lines, redacted. Relative to the repository and
       * inside it; add it to `.gitignore`. `--log <file>` and `JUSTSHIPPED_LOG=<file>` name one
       * for a run and may point anywhere. Never inside the bundle folder, never through a
       * symbolic link, created for its owner only.
       */
      file: LogFilePath.optional(),
      /**
       * Record the full text of each prompt in the log file, redacted. Off, the log has each
       * prompt's size and stage only. Prompts hold your commit messages, pull request text and
       * tickets. `--log-prompts` turns it on for one run.
       */
      prompts: z.boolean().default(false),
    }),
    {},
  ),
});

/** How the local studio behaves while it runs. Read again from the file on every request. */
export const StudioConfig = z.object({
  /**
   * Show a notice on an open studio page when the config file changed on disk since the page
   * loaded. Off hides the notice only: a plan or a publish always reads the file as it is now.
   */
  config_notice: z.boolean().default(true),
  /**
   * What a per-piece **Rewrite** does. `propose` shows the old and the new text side by side and
   * writes nothing until **Keep**; `write` writes the new text to the file at once.
   */
  rewrite: z.enum(["propose", "write"]).default("propose"),
  /** The studio's **New release**: the first `generate` of a release, started from the page. */
  new_release: z.prefault(
    z.object({
      /**
       * Whether **New release** offers a cost estimate before it runs, with a model set up.
       * `always` (the default) shows the estimate first; making it asks the model to sort and
       * group the changes, as `generate --dry-run` does. `never` skips that step. Either way the
       * page asks before it runs.
       */
      estimate: z.enum(["always", "never"]).default("always"),
    }),
    {},
  ),
});
export type StudioConfig = z.infer<typeof StudioConfig>;

/**
 * One app of a monorepo in the `apps:` list. Each entry has an `id` and may override only the
 * parts of the config that differ from app to app: the app itself (`app`: name, links,
 * audience, areas), how its releases are found (`release`: tag pattern, paths, ...), where its
 * bundle is written (`outputs.bundle_dir`, default `<bundle_dir>/<id>`) and its own cost limit
 * (`model.max_estimated_cost`). Everything else comes from the top level. An override merges
 * into the top level key by key (a nested object merges, a list or a value replaces). Any other
 * key is an error.
 */
export const AppEntry = z.strictObject({
  id: AppId.describe(
    "The app's id, such as pebble-web: lowercase letters, digits, - and _. It names the app's bundle folder and is picked with --app <id>.",
  ),
  app: AppConfig.partial()
    .strict()
    .optional()
    .describe("Overrides of the top-level app settings (name, site, audience, areas, ...)."),
  release: ReleaseConfig.partial()
    .strict()
    .optional()
    .describe(
      "Overrides of the top-level release settings: at least tag_pattern and paths, so the app reads only its own tags and changes.",
    ),
  outputs: z
    .strictObject({
      bundle_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Where this app's bundles are written. Default: the top-level outputs.bundle_dir with the app id under it (releases/pebble-web).",
        ),
    })
    .optional(),
  model: z
    .strictObject({
      max_estimated_cost: z
        .number()
        .positive()
        .optional()
        .describe(
          "This app's own cost limit in US dollars. Each app's run is held to its limit on its own.",
        ),
    })
    .optional(),
});
export type AppEntry = z.infer<typeof AppEntry>;

export const Config = z
  .object({
    app: z.prefault(AppConfig, {}),
    voice: z.prefault(VoiceConfig, {}),
    brand: z.prefault(BrandConfig, {}),
    model: z.prefault(ModelConfig, {}),
    release: z.prefault(ReleaseConfig, {}),
    sources: z.array(PluginEntry).default([{ plugin: "git" }]),
    rules: z.prefault(RulesConfig, {}),
    outputs: z.prefault(OutputsConfig, {}),
    targets: z.array(PluginEntry).default([]),
    review: z.prefault(ReviewConfig, {}),
    publish: z.prefault(PublishConfig, {}),
    claims: z.prefault(ClaimsConfig, {}),
    cli: z.prefault(CliConfig, {}),
    studio: z.prefault(StudioConfig, {}),
    roundup: z.prefault(RoundupConfig, {}),
    /**
     * The apps of a monorepo, handled by one config and one run. `generate` and `check` run
     * each app in turn (or the ones picked with `--app <id>`), each with its own bundle
     * folder. Absent: the config is for one app, as before.
     */
    apps: z
      .array(AppEntry)
      .min(1)
      .optional()
      .describe(
        "The apps of a monorepo, each with an id and its own app, release, outputs.bundle_dir and model.max_estimated_cost settings over the top level. generate and check run every app, or the ones picked with --app.",
      ),
  })
  .superRefine(({ apps }, ctx) => {
    const seen = new Set<string>();
    apps?.forEach((entry, index) => {
      if (seen.has(entry.id)) {
        ctx.addIssue({ code: "custom", message: "duplicate app id", path: ["apps", index, "id"] });
      }
      seen.add(entry.id);
    });
  })
  .refine(
    ({ outputs: { docs }, targets }) =>
      !docs.enabled ||
      docs.target === undefined ||
      targets.some((target) => (target.id ?? target.plugin) === docs.target),
    {
      message: "outputs.docs.target must be the id of a configured target",
      path: ["outputs", "docs", "target"],
    },
  )
  .refine(
    ({ review }) =>
      review.share_on_branch ||
      (review.pull_request.review === "off" && !review.pull_request.comment),
    {
      message:
        "review.pull_request needs review.share_on_branch: true, since an approval made on the pull request travels on the bundle branch",
      path: ["review", "pull_request"],
    },
  );

export type Config = z.infer<typeof Config>;
export type ConfigInput = z.input<typeof Config>;
