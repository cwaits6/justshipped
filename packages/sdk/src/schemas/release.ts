// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { AreaId, Importance, ReportedModelId } from "./common.js";
import { DemoFlowId } from "./demo.js";

/** `release.json`: the source of truth inside a release bundle. */

export const ChangeKind = z.enum(["new", "improved", "fixed", "other"]);
export const ItemKind = z.enum(["new", "improved", "fixed"]);
export const DecidedBy = z.enum(["human", "label", "rule", "ai"]);

export const Classification = z
  .object({
    audience: z.string(),
    kind: ChangeKind,
    importance: Importance,
    decidedBy: DecidedBy,
    rule: z.string().optional(),
    /** Always present; one sentence. */
    reason: z.string().min(1),
    security: z.boolean().default(false),
    embargoed: z.boolean().default(false),
    /** Kept in the bundle (nothing is dropped) but left out of every output: skip label, embargo, or a human exclude. */
    excluded: z.boolean().default(false),
  })
  .refine((c) => !c.embargoed || c.excluded, {
    message: "An embargoed change must also be excluded",
    path: ["excluded"],
  });

/**
 * How many people and events an error a change fixes affected, from an error tracker. Counts
 * and dates only: never the error's title, message, stack, tags or user data.
 */
export const Impact = z.object({
  /** People the error reached. */
  users: z.number().int().nonnegative(),
  /** Times it happened. */
  events: z.number().int().nonnegative(),
  /** The day it was first seen, `YYYY-MM-DD`. */
  since: z.iso.date().optional(),
  /** The day it was last seen, `YYYY-MM-DD`. */
  lastSeen: z.iso.date().optional(),
  /** Its severity; `fatal` is a crash. */
  level: z.enum(["fatal", "error", "warning", "info", "debug"]).optional(),
});

/**
 * A person a source says asked for a change: a ticket's reporter, a customer request, or
 * someone who reacted to the issue. Personal data: kept in memory and in the bundle's
 * `internal/requesters/` only, never in `release.json` or anything public. `email` only when
 * the source itself gives it; never guessed or derived.
 */
export const Requester = z
  .object({
    name: z.string().min(1).max(200).optional(),
    email: z.email().max(320).optional(),
    handle: z.string().min(1).max(100).optional(),
  })
  .refine((r) => r.name !== undefined || r.email !== undefined || r.handle !== undefined, {
    message: "A requester needs a name, an email or a handle",
  });

/** What a source plugin returns: a change before it is classified. */
export const CollectedChange = z.object({
  /** Stable id: `pr:github:123`, `mr:gitlab:12`, `commit:<sha>`, `ticket:linear:ABC-88`. */
  id: z.string().min(1),
  source: z.string(),
  title: z.string(),
  body: z.string().optional(),
  url: z.url().optional(),
  labels: z.array(z.string()).default([]),
  paths: z.array(z.string()).default([]),
  author: z.string().optional(),
  /**
   * The author's standing in the repository, when the source's own payload says it (GitHub's
   * `author_association` on a pull request): `maintainer` for an owner, member or collaborator,
   * `outside` for anyone else. Unset when unknown. Read only to skip a credits line that would
   * thank nobody but the maintainers.
   */
  authorRole: z.enum(["maintainer", "outside"]).optional(),
  /** Conventional commit type, if known (`feat`, `fix`, ...). */
  type: z.string().optional(),
  scope: z.string().optional(),
  breaking: z.boolean().default(false),
  /** Ids of related changes, filled in by linking (PR ↔ commits ↔ tickets). */
  linked: z.array(z.string()).default([]),
  /**
   * The reach of the error this change is about, set by an error tracker source (`sentry`)
   * only when at least its `min_users` people were affected. The writer may mention it,
   * rounded; claim checks accept its numbers.
   */
  impact: Impact.optional(),
  /**
   * Raw references a source saw but cannot resolve alone, for example `(#12)` in a
   * squash subject or `PEB-88` in a body. Forge and tracker sources turn these into ids.
   */
  hints: z
    .object({
      prNumbers: z.array(z.number().int().positive()).default([]),
      ticketRefs: z.array(z.string()).default([]),
    })
    .prefault({}),
  /**
   * Who asked for this ticket, when the source tells and `outputs.requesters` is on. The core
   * takes it off the change right after collection, so it never reaches a classified change,
   * `release.json`, a prompt or a log.
   */
  requesters: z.array(Requester).optional(),
  /**
   * The author's release note, read by the core from the named section of a pull or merge
   * request body (`rules.author_note`): its text as one plain line, or the skip word it was.
   * Only the core sets it; one a source sends is discarded. Collected text, like the body.
   */
  note: z
    .union([
      z.strictObject({ text: z.string().min(1).max(4000) }),
      z.strictObject({ skip: z.string().min(1).max(40) }),
    ])
    .optional(),
});

/**
 * Whether the change's diff went to the model (`model.send_diffs`) and how big it was. Never
 * the diff itself.
 */
export const DiffRecord = z.object({
  sent: z.boolean(),
  /** Bytes of diff text sent, UTF-8; 0 when none was. */
  bytes: z.number().int().nonnegative(),
  /** Some of the diff was left out to stay within `model.diff_limits`. */
  cut: z.boolean(),
});

/** A classified change. It never holds requesters: those stay out of `release.json`. */
export const Change = CollectedChange.omit({ requesters: true }).extend({
  classification: Classification,
  itemId: z.string().optional(),
  folded: z.boolean(),
  /** Recorded only when `model.send_diffs` is on and a model ran. */
  diff: DiffRecord.optional(),
});

export const Item = z.object({
  id: z.string().min(1),
  title: z.string(),
  summary: z.string(),
  kind: ItemKind,
  importance: Importance,
  audience: z.string(),
  changeIds: z.array(z.string()).min(1),
  /**
   * The parts of the app the item touches, ids from `app.areas`, in config order: by the paths
   * and labels of its changes, and, with a model, any the model named from that list. Left out
   * when there are none.
   */
  areas: z.array(AreaId).min(1).optional(),
  screenshot: z.object({ route: z.string(), note: z.string().optional() }).optional(),
  /**
   * The flow recorded for the item: a flow id from `outputs.demos.flows`, or the change whose
   * pull request body holds a `demo:` block. A reference only: the steps are read again from
   * the config or that body, never stored here.
   */
  demo: z
    .union([z.strictObject({ flow: DemoFlowId }), z.strictObject({ changeId: z.string().min(1) })])
    .optional(),
  /**
   * How much the features the item touches were used (`rules.features`), from a source that
   * answers usage. Aggregate counts only: summed over the item's features and their events, so
   * a person who used two of them counts twice. Left out when no count was available.
   */
  usage: z
    .object({
      /** Distinct people, summed over the events. */
      users: z.number().int().nonnegative(),
      /** Times the events happened. */
      events: z.number().int().nonnegative(),
      /** The configured features the item touches, by name. */
      features: z.array(z.string()).min(1),
      /** The window counted over: `since` inclusive, `until` exclusive. */
      since: z.iso.datetime(),
      until: z.iso.datetime(),
      /** Whether usage raised the item's importance by one step. */
      raised: z.boolean(),
      /** One sentence: why it was or was not raised. */
      reason: z.string().min(1),
    })
    .optional(),
  /**
   * Which of the item's words are a person's (an `item` override), not the tool's: the writers
   * keep them as they are and the claim check does not flag them. Left out when neither is.
   */
  overridden: z
    .array(z.enum(["title", "summary"]))
    .min(1)
    .optional(),
});

/** The longest title and summary a person may give an item. */
export const ITEM_TITLE_MAX = 120;
export const ITEM_SUMMARY_MAX = 600;

export const Override = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("classification"),
    changeId: z.string(),
    audience: z.string().optional(),
    folded: z.boolean().optional(),
    importance: Importance.optional(),
  }),
  z.object({
    kind: z.literal("text"),
    target: z.string(),
    value: z.string(),
    /**
     * The text the tool wrote that this edit replaced, when known, so the owner's edits can be
     * learned from (`justshipped voice learn`). Kept from the first time it is known.
     */
    generated: z.string().optional(),
    /**
     * Who wrote `value`: a person (the default), or the model rewriting at a person's request
     * in the studio. A model's rewrite is never learned from.
     */
    by: z.enum(["person", "model"]).optional(),
    /**
     * The items the release listed on their own when this edit was first kept, so a later run
     * can say which items the kept file does not mention and which it still mentions although
     * the release no longer lists them. Set for text pieces only; absent on an edit kept by a
     * version that did not record it. A `title` is dropped once one of the item's changes may
     * no longer be shown (security, embargoed, excluded, or not public).
     */
    covers: z
      .array(
        z.object({
          id: z.string(),
          title: z.string().optional(),
          changeIds: z.array(z.string()),
        }),
      )
      .optional(),
  }),
  z.object({ kind: z.literal("exclude"), changeId: z.string() }),
  /** A person dropped the item's recorded demo: it is not recorded again. */
  z.object({ kind: z.literal("drop-demo"), itemId: z.string() }),
  /**
   * A person's own title, summary or both for an item (`justshipped item edit`, or a rename in
   * the studio). Every piece is written with these words. It is tied to the item's changes,
   * not its id: a model may group the same changes under another item id on a later run.
   */
  z
    .object({
      kind: z.literal("item"),
      /** The item the override was last placed on. Refreshed by every run. */
      itemId: z.string(),
      /** The item's changes when the person edited it. Never rewritten by a run. */
      changeIds: z.array(z.string()).min(1),
      /** One line. */
      title: z.string().min(1).max(ITEM_TITLE_MAX).optional(),
      summary: z.string().min(1).max(ITEM_SUMMARY_MAX).optional(),
      /**
       * The tool's own words the person's replaced, as of the last run, so a kept file that
       * still uses the old title can be named. Dropped once one of the item's changes may no
       * longer be shown (security, embargoed, excluded, or not public).
       */
      generated: z
        .object({ title: z.string().optional(), summary: z.string().optional() })
        .optional(),
    })
    .refine((o) => o.title !== undefined || o.summary !== undefined, {
      message: "An item override needs a title or a summary",
    }),
]);

const OutputFile = z.object({ path: z.string(), title: z.string().optional() });
/** A text output that may carry images of its own: the blog post's and the newsletter's header. */
const OutputWithImages = OutputFile.extend({ images: z.array(z.string()).optional() });
/** Store text, with the store's locale code for its language when the config maps one. */
const StoreFile = OutputFile.extend({ locale: z.string().optional() });

/** Every output file of one language. */
export const ReleaseOutputs = z.object({
  changelog: OutputFile,
  post: OutputWithImages.optional(),
  social: z
    .array(
      z.object({
        channel: z.string(),
        path: z.string(),
        images: z.array(z.string()),
        /**
         * The same post as a thread (`social/<channel>.thread.md`, `outputs.social.threads`),
         * when the channel is set to `thread` and the release has more than one headline item.
         * `path` stays the single post, which a target that takes no thread sends.
         */
        thread: z.string().optional(),
      }),
    )
    .default([]),
  images: z
    .array(
      z.object({
        path: z.string(),
        kind: z.enum(["template", "screenshot"]),
        itemId: z.string().optional(),
        /** A screenshot's sidecar (`images/screenshot-<n>.json`): its item, page and alt text. */
        sidecar: z.string().optional(),
      }),
    )
    .default([]),
  store: z.object({ appStore: StoreFile.optional(), play: StoreFile.optional() }).optional(),
  feed: z.object({ json: OutputFile.optional(), rss: OutputFile.optional() }).optional(),
  email: OutputWithImages.optional(),
  /** Announcement copy to paste into Slack and Discord (`outputs.chat`). No target sends it. */
  chat: z.object({ slack: OutputFile.optional(), discord: OutputFile.optional() }).optional(),
  /**
   * Launch copy to paste into Product Hunt, Hacker News and Reddit (`outputs.launch`), one file
   * per part. No target sends it, and it is kept out of `social` so no scheduler drafts it.
   */
  launch: z
    .object({
      productHunt: z
        .object({
          tagline: OutputFile.optional(),
          description: OutputFile.optional(),
          firstComment: OutputFile.optional(),
        })
        .optional(),
      hackerNews: z
        .object({ title: OutputFile.optional(), firstComment: OutputFile.optional() })
        .optional(),
      reddit: z.object({ title: OutputFile.optional(), body: OutputFile.optional() }).optional(),
    })
    .optional(),
  /**
   * The clips (`outputs.video`), first language only: the MP4 and the sidecar that makes it
   * again. The MP4 is absent when no video plugin could make it, and on the bundle branch.
   */
  video: z
    .array(
      z.object({
        path: z.string(),
        sidecar: z.string(),
        shape: z.enum(["vertical", "square"]),
      }),
    )
    .optional(),
  /**
   * The recorded demos (`outputs.demos`), first language only: `video/demos/<slug>.webm` for an
   * item, how long it runs, and where the last step's element is (0 to 1 of the picture), which
   * the clip zooms toward. The WebM is not on the bundle branch.
   */
  demos: z
    .array(
      z.object({
        path: z.string(),
        itemId: z.string(),
        durationMs: z.number().int().positive(),
        focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
      }),
    )
    .optional(),
  /**
   * The release written for other readers (first language only): the support memo, under
   * `internal/`, which no public target is sent, and the developer notes.
   */
  versions: z
    .object({ support: OutputFile.optional(), developer: OutputFile.optional() })
    .optional(),
  /**
   * Docs updates (`outputs.docs`), first language only: each edited page of the app's own
   * docs, written whole under `docs-updates/`, with the items it came from.
   */
  docs: z
    .object({
      pages: z
        .array(
          z.object({
            /** The page's path in the repository, from the docs folder listing. */
            path: z.string().min(1),
            /** The edited page in the bundle: `docs-updates/<path>`. */
            file: z.string().min(1),
            /** The items the edit came from. */
            itemIds: z.array(z.string()).min(1),
            /** sha256 of the page the edit was made from. */
            base: z.string().regex(/^[0-9a-f]{64}$/),
          }),
        )
        .min(1),
    })
    .optional(),
});

/**
 * The verdict on one checked sentence of a first-language text file: whether a change backs
 * it (`supported`), nothing does (`unsupported`, the only status that is flagged), or a person
 * decided it (`accepted`: their own edit, or a sentence in the accepted-claims file).
 * `start` and `end` are UTF-16 offsets into the file's text (end exclusive), and `text` is
 * the sentence itself, so a reader can tell when the file moved on since the check.
 */
export const Claim = z.object({
  /** Bundle-relative path of the text file. */
  file: z.string().min(1),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  status: z.enum(["supported", "unsupported", "accepted"]),
  /**
   * Why it was flagged or accepted, one sentence; empty for a supported sentence. Untrusted
   * when `by` is `model`.
   */
  reason: z.string(),
  /** The changes that back the sentence, or for a flagged one, the changes it was checked against. */
  changeIds: z.array(z.string()).default([]),
  /** The sentence as it was checked. */
  text: z.string(),
  /** The deterministic rules, the model's check (stage `claims`), or a person. */
  by: z.enum(["rule", "model", "person"]),
  /**
   * For a verdict the model gave or agreed with: a short hash of what the sentence was checked against (the changes
   * of its items and the config's known facts). The verdict is kept on the next run while the
   * sentence and this are unchanged, so the flagged count is stable from run to run.
   */
  basis: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
});

/** One language after the first: its items' words and its files, under `<tag>/`. */
export const Translation = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
  outputs: ReleaseOutputs,
});

/** Why a change did not reach the public notes. The first that applies, in this order. */
export const LeftOutKind = z.enum([
  /** Under an embargo label. */
  "embargoed",
  /** A security change: only the security line stands for it. */
  "security",
  /** Excluded by a label, a rule (a revert pair) or a person. */
  "excluded",
  /** Its audience is not `public`. */
  "internal",
  /** Public but too minor to list: the generic line stands for it. */
  "folded",
  /** Public and shown, but no item was made from it (a ticket no listed change links to). */
  "no-item",
]);
export type LeftOutKind = z.infer<typeof LeftOutKind>;

/**
 * Why a change's classification or wording is a close call. A fixed set: what a reader is shown
 * is the sentence for the code (`UNSURE_SENTENCES`), never a model's own words.
 */
export const UnsureReason = z.enum([
  "model-gave-no-answer",
  "short-subject",
  "no-rule-matched",
  "audience",
  "importance",
  "unclear",
  "importance-at-threshold",
]);
export type UnsureReason = z.infer<typeof UnsureReason>;

/** The reasons a model may give for its own verdict. The rest are rule signals. */
export const MODEL_UNSURE_REASONS = [
  "audience",
  "importance",
  "unclear",
] as const satisfies readonly UnsureReason[];

/** The one sentence shown for each unsure reason, wherever the list is shown. */
export const UNSURE_SENTENCES: Readonly<Record<UnsureReason, string>> = {
  "model-gave-no-answer":
    "The model gave no usable answer for it, so it was kept out of the notes by default.",
  "short-subject": "It is bundled with the small fixes only because its subject says little.",
  "no-rule-matched": "No rule matched it, so it is listed by default.",
  audience: "The model was unsure whether the app's users can notice it.",
  importance: "The model was unsure how much it matters.",
  unclear: "The model found its description unclear, so the wording may be off.",
  "importance-at-threshold":
    "Its importance sits right at the line between listed on its own and bundled with the small fixes.",
};

/** One change that did not reach the public notes. Ids and a reason, never a title. */
export const LeftOutEntry = z.object({
  changeId: z.string().min(1),
  kind: LeftOutKind,
  /**
   * One sentence: the reason recorded with the change's classification, or a fixed sentence
   * for `no-item`. Untrusted when a model decided the change.
   */
  reason: z.string(),
});
export type LeftOutEntry = z.infer<typeof LeftOutEntry>;

/** One change whose classification or wording is a close call. */
export const UnsureEntry = z.object({
  changeId: z.string().min(1),
  reason: UnsureReason,
  /** A rule signal over what the run recorded, or the model's mark on its own verdict. */
  by: z.enum(["rule", "model"]),
});
export type UnsureEntry = z.infer<typeof UnsureEntry>;

export const ReleaseBundle = z.object({
  schemaVersion: z.literal(1),
  app: z.string(),
  version: z.string(),
  prerelease: z.boolean().default(false),
  languages: z.array(z.string()).min(1).default(["en"]),
  range: z.object({ from: z.string().nullable(), to: z.string() }),
  generatedAt: z.iso.datetime(),
  generator: z.object({ name: z.literal("justshipped"), version: z.string() }),
  /** Null when generated with `--no-ai`. */
  model: z
    .object({
      provider: z.string(),
      classify: z.string(),
      write: z.string(),
      tokens: z.object({
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
      }),
      /**
       * Bundle-relative files written by rules because a model call failed and the fallback
       * was allowed. Absent when the model wrote everything it was asked for.
       */
      rulesWritten: z.array(z.string()).optional(),
      /**
       * What the provider itself reported for this run's calls (the `claude-code` CLI does):
       * their cost in US dollars, added up, and the ids of the models that answered, for the
       * classify side (classify, group, claims) and the write side (everything else). Absent
       * when nothing was reported. `classify` and `write` above stay what was configured.
       */
      reported: z
        .object({
          costUsd: z.number().nonnegative().optional(),
          models: z
            .object({
              classify: z.array(ReportedModelId).max(8),
              write: z.array(ReportedModelId).max(8),
            })
            .optional(),
        })
        .optional(),
    })
    .nullable(),
  changes: z.array(Change),
  items: z.array(Item),
  genericLine: z.string().nullable(),
  securityLine: z.string().nullable().default(null),
  outputs: ReleaseOutputs,
  /**
   * Each language after the first, by language tag, when more than one is written. The first
   * language's files and items are the ones above.
   */
  translations: z.record(z.string(), Translation).optional(),
  /** sha256 of each generated file as written. A mismatch means a person edited it. */
  fileHashes: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).default({}),
  overrides: z.array(Override).default([]),
  /**
   * Who wrote the tool's text of each generated text file, by bundle-relative path: `ai` (the
   * model, its text possibly trimmed by rule to fit a limit) or `rules` (a rules-only renderer:
   * a run without a model, a failed call with the fallback allowed, or the token cap). A file a
   * person edited keeps the record of the text their edit replaced. Absent for a file, or as a
   * whole in a bundle written before this was recorded: not known, so the next run writes it.
   */
  writtenBy: z.record(z.string(), z.enum(["ai", "rules"])).optional(),
  /**
   * What each piece the model wrote was made from, as a sha256 over its prompt without the
   * release tool's notes, its check rules and the prompt version (`files`, by path), and the
   * same for each item's title and summary (`items`, by item id). A later run whose fingerprint
   * is the same keeps the text instead of asking the model again (`review.unchanged_pieces`).
   */
  fingerprints: z
    .object({
      files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).default({}),
      items: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).default({}),
    })
    .optional(),
  /**
   * Checked sentences of the first language's text files, in file then text order. Left out
   * when no sentence was checked. Flagged sentences are for a person to look at; nothing blocks.
   */
  claims: z.array(Claim).optional(),
  /**
   * The level (`claims.level`) the sentences were checked at. A model's verdict from an earlier
   * run is reused only at the same level.
   */
  claimsLevel: z.enum(["standard", "strict"]).optional(),
  /**
   * The changes that did not reach the public notes, in collected order, each with why. A commit
   * its pull request covers is not listed: the pull request stands for it. Empty when every
   * change reached the notes; absent in a bundle written before this was recorded.
   */
  leftOut: z.array(LeftOutEntry).optional(),
  /**
   * The changes whose classification or wording is a close call, in collected order, one reason
   * each. Never a security, embargoed or excluded change, or one a person or a label decided.
   * Absent in a bundle written before this was recorded.
   */
  unsure: z.array(UnsureEntry).optional(),
});

export type Claim = z.infer<typeof Claim>;
export type ReleaseBundle = z.infer<typeof ReleaseBundle>;
export type Change = z.infer<typeof Change>;
export type DiffRecord = z.infer<typeof DiffRecord>;
export type CollectedChange = z.infer<typeof CollectedChange>;
export type Requester = z.infer<typeof Requester>;
export type Impact = z.infer<typeof Impact>;
export type Item = z.infer<typeof Item>;
export type Override = z.infer<typeof Override>;
export type ReleaseOutputs = z.infer<typeof ReleaseOutputs>;
export type Translation = z.infer<typeof Translation>;
