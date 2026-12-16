// SPDX-License-Identifier: Apache-2.0
import type { z } from "zod";
import type { DemoStep } from "./schemas/demo.js";
import type { CollectedChange } from "./schemas/release.js";
import type { TemplateSpec } from "./schemas/template.js";

/** Plugin interfaces. Plugins must use web-standard APIs only: no Bun-specific APIs. */

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface Ctx {
  logger: Logger;
  /** The fetch to use for every request, so tests can inject a recording one. It retries a 429 (any method) or a 503 (GET, HEAD, PUT, DELETE, OPTIONS only) up to three times, honoring `Retry-After` (waits over a minute are not made: the response comes back), and a network error for GET, HEAD, PUT, DELETE and OPTIONS. A streamed body is never sent twice. */
  fetch: typeof fetch;
  /** Reads an env var by name. Values must never be logged or written to a bundle. */
  env(name: string): string | undefined;
  cwd: string;
  signal: AbortSignal;
}

export interface Range {
  from: string | null;
  to: string;
}

export interface Usage {
  input: number;
  output: number;
}

export type PluginKind = "source" | "model" | "renderer" | "target" | "image" | "video" | "voice";

export interface PluginBase<S extends z.ZodType> {
  id: string;
  kind: PluginKind;
  version: string;
  /** The studio draws a settings form from this schema's JSON Schema. */
  settings: S;
  /**
   * Not yet run against its live service: built and tested only against recorded payloads.
   * A label only, shown by `justshipped plugins` and in the docs. The host never treats an
   * experimental plugin differently. A person removes it after a live smoke test passes.
   */
  experimental?: boolean;
}

/**
 * What `SourcePlugin.usage` is asked: the event names the config's `rules.features` map to
 * features, and the window to count over (ISO 8601 date-times, `from` inclusive, `to`
 * exclusive). The names come from the config only, never from collected text.
 */
export interface FeatureUsageQuery {
  events: readonly string[];
  from: string;
  to: string;
}

/**
 * Aggregate counts for one event over the window: how many times it happened and how many
 * distinct people it happened for. Counts only: never a person, a property or a session.
 */
export interface EventCount {
  event: string;
  events: number;
  users: number;
}

export interface SourcePlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "source";
  collect(ctx: Ctx, range: Range, settings: z.infer<S>): Promise<CollectedChange[]>;
  /**
   * Optional: feature usage from an analytics tool, which ranks items (see `rules.features`).
   * Answers aggregate counts for the events it could count; an event it has no answer for is
   * left out. With no credentials it warns and answers none. Read-only.
   */
  usage?(ctx: Ctx, query: FeatureUsageQuery, settings: z.infer<S>): Promise<EventCount[]>;
}

export interface ModelRequest<T> {
  model: string;
  system: string;
  prompt: string;
  schema?: z.ZodType<T>;
}

/**
 * Thrown by a model plugin when the provider cannot answer at all: a call that ran out of
 * time (`timeout`), or a local CLI that could not be started (`not-started`). The core stops
 * calling the model for the rest of the run after one. The message is shown to the user, so it
 * must hold no secret and no collected text.
 */
export class ModelUnavailableError extends Error {
  override readonly name = "ModelUnavailableError";
  readonly reason: "timeout" | "not-started";

  constructor(reason: "timeout" | "not-started", message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * What the provider itself said about one call. Only these two facts: a plugin never passes on
 * an account name, an email address, a session id or a token.
 */
export interface ReportedUsage {
  /** The cost of the call in US dollars, as the provider reported it. */
  costUsd?: number | undefined;
  /** The id of the model that answered, when it passes `reportedModelId`. */
  model?: string | undefined;
}

export interface ModelPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "model";
  /**
   * One model call. A failure is thrown: any error, or `ModelUnavailableError` when asking
   * again in the same run would only wait and fail again. `reported` is optional: the cost and
   * the model id the provider reported for this call, when it reports them.
   */
  complete<T>(
    ctx: Ctx,
    req: ModelRequest<T>,
    settings: z.infer<S>,
  ): Promise<{ text?: string; object?: T; usage: Usage; reported?: ReportedUsage | undefined }>;
}

export interface RenderJob {
  template: string;
  fields: Record<string, string>;
  width: number;
  height: number;
  /**
   * A picture drawn full-bleed behind the template's content, as a `data:image/png;base64,`
   * URL. The core reads it from the bundle's `images/backdrops/` folder and nowhere else; it is
   * never part of the sidecar's fields. A template that does not draw one ignores it.
   */
  backdrop?: string | undefined;
  /**
   * A screenshot of the feature the image shows, as a `data:image/png;base64,` URL. The core
   * reads it from the bundle's `images/screenshot-<n>.png` that the job's `screenshot` field
   * names, and nowhere else. A template that does not show one ignores it.
   */
  screenshot?: string | undefined;
  /**
   * A declarative template to draw in place of the one `template` names: an unsaved spec the
   * studio previews. It is only sent to a renderer that sets `templateSpecs`.
   */
  spec?: TemplateSpec | undefined;
}

/**
 * Where one field's text was drawn, in pixels of the image. A template marks the element that
 * shows a field, so a preview can point at it; a renderer that cannot tell leaves them out.
 */
export interface RenderRegion {
  field: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RendererPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "renderer";
  render(
    ctx: Ctx,
    job: RenderJob,
    settings: z.infer<S>,
  ): Promise<{ files: { path: string; bytes: Uint8Array }[]; regions?: RenderRegion[] }>;
  /**
   * Set when the renderer draws declarative templates (`*.template.json` files and
   * `RenderJob.spec`): the shipped templates by id, and specs to start a new one from.
   */
  templateSpecs?: { builtIn: readonly string[]; starters: readonly TemplateSpec[] } | undefined;
  /**
   * Optional, for a screenshot renderer: records a flow on the preview as a WebM video (a
   * recorded demo). It throws an error named `ScreenshotsUnavailable` when no recording can work
   * in this run (no browser, no preview URL), and any other error for this flow alone.
   */
  record?(ctx: Ctx, job: DemoJob, settings: z.infer<S>): Promise<DemoResult>;
}

/**
 * A flow to record. The steps are a person's (the config, or a pull request body the config
 * opted into), already checked; the renderer checks them again and runs them on the preview's
 * own origin only.
 */
export interface DemoJob {
  steps: readonly DemoStep[];
  /** The size of the clip the recording is cut into. */
  width: number;
  height: number;
  /** The longest the recording may run, in milliseconds. */
  maxMs: number;
  /** The app's production site, which no page of the recording may be on. */
  site?: string | undefined;
}

export interface DemoResult {
  /** The recording as WebM bytes. */
  webm: Uint8Array;
  /** How long it runs. */
  durationMs: number;
  /** The centre of the element the last click or fill touched, as 0 to 1 of the picture. */
  focus?: { x: number; y: number } | undefined;
}

export interface BundleHandle {
  dir: string;
  /**
   * Set when `dir` is a copy made for this target (the bundle without its files for the team,
   * or a roundup shaped as a release): the bundle's own folder. A target that writes files must
   * write inside neither.
   */
  source?: string | undefined;
  /**
   * The public addresses of the release's images, when `outputs.images.public` gives them one.
   * Set by the host; a target that takes an image only by address reads it through
   * `resolvePublicImage` of `@justshipped/core/public-images`.
   */
  images?: PublicImages | undefined;
}

/** Where the release's images can be loaded from by a service that takes an address only. */
export interface PublicImages {
  /** `release`: assets of the forge Release. `site`: files of the changelog site. */
  from: "release" | "site";
  /** Bundle path of an image to its https address. Never holds a credential. */
  urls: Readonly<Record<string, string>>;
  /** The addresses may not answer yet: the site is built and deployed after the drafts are made. */
  pending?: boolean | undefined;
  /** Why there are no addresses, as one fixed sentence a person can act on. */
  missing?: string | undefined;
  /** A plan only: a Release target earlier in the run uploads the images, so a real run has them. */
  planned?: boolean | undefined;
}

/** Why a Release's image assets cannot be linked from elsewhere. */
export type ImagesUnavailable = "draft" | "private" | "unknown";

/** What a forge Release target says about the image assets it uploaded. */
export interface UploadedImages {
  /** Bundle path of an image to the address of its asset. */
  urls: Record<string, string>;
  /**
   * Set when the assets cannot be loaded without a login: the Release is a `draft`, the
   * repository is `private`, or which could not be read (`unknown`). `urls` is then empty.
   */
  unavailable?: ImagesUnavailable | undefined;
}

export interface TargetCapabilities {
  /** Can create an unpublished draft a person reviews in the destination tool. */
  drafts: boolean;
  /** Can place a post in a "needs approval" state. */
  approval: boolean;
  media: "upload" | "url" | "none";
  channels: string[];
}

export interface TargetPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "target";
  capabilities: TargetCapabilities;
  plan(
    ctx: Ctx,
    bundle: BundleHandle,
    settings: z.infer<S>,
  ): Promise<{ summary: string; actions: string[] }>;
  publish(ctx: Ctx, bundle: BundleHandle, settings: z.infer<S>): Promise<TargetResult>;
  /**
   * Optional, for a scheduler target: how the posts it made did, read back from the service.
   * The host asks only about the posts this target recorded in `published.json`, never about
   * anything else on the account, and answers about any other post are dropped. Read-only:
   * GET requests only, never a write. Numbers only: no reply or comment text, names, followers
   * or audience details are read or returned. A post the service has no numbers for (still a
   * draft, or deleted) is left out. With no credentials it warns once and answers none; an
   * error names the status and the env var, never a key, header or response body.
   */
  metrics?(ctx: Ctx, request: MetricsRequest, settings: z.infer<S>): Promise<PostMetrics[]>;
  /**
   * The most posts one `metrics` call may be asked about, for a service with a tight rate
   * limit. The host asks about the posts asked longest ago first, so the rest wait their turn.
   */
  metricsLimit?: number;
  /**
   * The networks `metrics` reads numbers for, when the service covers fewer than every channel
   * the target makes (an email service: `email`). Without it, every channel asked about is
   * covered. The host says in its output which networks were covered.
   */
  metricsCovers?: readonly string[];
  /**
   * Optional, for a scheduler target: the channels or accounts its key can see, for set-up.
   * `settings` is the config entry as written, possibly incomplete (the ids are what is being
   * looked up), so the plugin reads what it needs from it and checks it itself. Read-only: GET
   * requests only (a GraphQL API's read query is the one exception), never a write. With no key
   * it throws naming the env var; an error names the status and the env var, never a key, header
   * or response body. In-process only: the exec protocol does not carry it.
   */
  listChannels?(ctx: Ctx, settings: Readonly<Record<string, unknown>>): Promise<ChannelListing>;
  /**
   * Optional, for an email target: save one draft email per note to the person who asked for a
   * change (`outputs.requesters`), addressed to the email their source gave. Drafts only: never
   * send, schedule or test-send. The host calls it only on first-party targets whose
   * `requesters` setting is on, only with notes that have an email, and never on a third-party
   * or exec target. `existing` holds the draft ids an earlier run recorded, by note key; the
   * answer's `ids` are keyed the same way. Errors and logs never name an address.
   */
  requesterDrafts?(
    ctx: Ctx,
    request: RequesterDraftsRequest,
    settings: z.infer<S>,
  ): Promise<TargetResult>;
}

/** One channel or account a scheduler key can see. Every string comes from the service: untrusted. */
export interface ListedChannel {
  /** The value the target's `channels` setting takes for it. */
  id: string;
  name: string;
  /** The network as the service names it. */
  network: string;
  /** The bundle channel it would map (`x`, `linkedin`, ...), when the plugin knows one. */
  channel?: string | undefined;
  /** Why it cannot be used as it is (disabled, needs reconnecting), in the plugin's own fixed words. */
  note?: string | undefined;
}

/** The channels under one workspace, organization or social set, or all of them when the service has no such level. */
export interface ChannelGroup {
  /** The workspace, organization or social set's name, when the service has such a level. Untrusted. */
  label?: string | undefined;
  /** Settings the target needs to use this group, such as `{ workspace_id: "..." }`. */
  settings: Record<string, string>;
  channels: ListedChannel[];
}

/** What `TargetPlugin.listChannels` answers. */
export interface ChannelListing {
  groups: ChannelGroup[];
}

/** One draft email to a person who asked for a change. */
export interface RequesterDraft {
  /** The note's key: random, says nothing about the person. */
  key: string;
  /** The address the source gave. */
  to: string;
  name?: string | undefined;
  subject: string;
  text: string;
  html: string;
}

export interface RequesterDraftsRequest {
  drafts: readonly RequesterDraft[];
  /** Draft ids an earlier run made, by note key. */
  existing: Readonly<Record<string, string>>;
}

/**
 * Thrown by a target's `metrics` that read some posts and then had to stop, such as on a rate
 * limit. The host keeps `read` as it would an answer, keeps the earlier numbers of the posts
 * not read, and asks about those first on the next refresh. `asked` names exactly the posts it
 * dealt with (sent a request for, or skipped as never readable); those wait their turn, every
 * other post is asked about first next time. Without it, only the posts in `read` count as
 * asked. The message says why, with no key.
 */
export class PartlyReadError extends Error {
  override readonly name = "PartlyReadError";
  readonly read: PostMetrics[];
  /** The posts it dealt with, answered or not, by channel and id. */
  readonly asked: PostRef[] | undefined;

  constructor(
    message: string,
    read: PostMetrics[],
    options?: { cause?: unknown; asked?: readonly PostRef[] | undefined },
  ) {
    super(message, options);
    this.read = read;
    this.asked = options?.asked?.map(({ channel, postId }) => ({ channel, postId }));
  }
}

/**
 * What a failed `metrics` read, when it threw a `PartlyReadError`. Read by shape, so an error
 * from a plugin built against another copy of this package counts too.
 */
export function partlyRead(
  error: unknown,
): { read: unknown[]; asked: PostRef[] | undefined } | undefined {
  if (!(error instanceof Error) || error.name !== "PartlyReadError") return undefined;
  const { read, asked } = error as { read?: unknown; asked?: unknown };
  if (!Array.isArray(read)) return undefined;
  return {
    read,
    asked: Array.isArray(asked)
      ? asked.filter(
          (post): post is PostRef =>
            typeof post === "object" &&
            post !== null &&
            typeof (post as PostRef).channel === "string" &&
            typeof (post as PostRef).postId === "string",
        )
      : undefined,
  };
}

/** One post a target made, as `published.json` records it: the bundle channel and its id. */
export interface PostRef {
  channel: string;
  postId: string;
}

/** What `TargetPlugin.metrics` is asked: the target's own posts, from `published.json`. */
export interface MetricsRequest {
  posts: readonly PostRef[];
}

/**
 * How one post did, as the service counts it: whole numbers only, each left out when the
 * service does not count it for that network. `url` is the published post's public address,
 * `at` when it was published (ISO 8601).
 */
export interface PostMetrics extends PostRef {
  url?: string | undefined;
  at?: string | undefined;
  impressions?: number | undefined;
  likes?: number | undefined;
  reposts?: number | undefined;
  replies?: number | undefined;
  clicks?: number | undefined;
}

/** What a target made: links to it, and the ids a re-run hands back as `existing`. */
export interface TargetResult {
  links: { label: string; url: string }[];
  ids: Record<string, string>;
  /**
   * Set by a forge Release target that uploaded the release's images as assets
   * (`outputs.images.public: release`). The host hands the addresses to the targets after it
   * and takes them from a first-party Release target only.
   */
  images?: UploadedImages | undefined;
  /**
   * Plain sentences a person should read about what was made, such as a thread sent as the
   * single post because the service takes no thread. The host keeps each to one printable line.
   */
  notes?: string[] | undefined;
  /**
   * Set when the target ran without error but made and sent nothing: why, as one fixed
   * sentence in the plugin's own words (never collected text, never a secret). The host
   * reports the target as not sent, does not count its pieces as sent, and records only ids
   * that are new or changed, such as a branch head the target moved before it stopped.
   */
  skipped?: string | undefined;
}

/**
 * Thrown by a target's `publish` that made something and then failed, such as a draft
 * campaign whose content could not be written. The host records `made` in `published.json`
 * as it would a result, then reports the failure, so a re-run updates what was made instead
 * of making it again.
 */
export class PartlyPublishedError extends Error {
  override readonly name = "PartlyPublishedError";
  readonly made: TargetResult;

  constructor(message: string, made: TargetResult, options?: { cause?: unknown }) {
    super(message, options);
    this.made = made;
  }
}

/**
 * What a failed `publish` made, when it threw a `PartlyPublishedError`. Read by shape, so an
 * error from a plugin built against another copy of this package counts too.
 */
export function partlyPublished(error: unknown): TargetResult | undefined {
  if (!(error instanceof Error) || error.name !== "PartlyPublishedError") return undefined;
  const made = (error as { made?: unknown }).made;
  if (typeof made !== "object" || made === null) return undefined;
  const { links, ids, notes } = made as { links?: unknown; ids?: unknown; notes?: unknown };
  if (!Array.isArray(links) || typeof ids !== "object" || ids === null || Array.isArray(ids)) {
    return undefined;
  }
  const said = Array.isArray(notes)
    ? notes.filter((note): note is string => typeof note === "string")
    : [];
  return {
    ...(said.length > 0 ? { notes: said } : {}),
    links: links.filter(
      (link): link is TargetResult["links"][number] =>
        typeof link === "object" &&
        link !== null &&
        typeof (link as { label?: unknown }).label === "string" &&
        typeof (link as { url?: unknown }).url === "string",
    ),
    ids: Object.fromEntries(
      Object.entries(ids).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  };
}

/** What an image model is asked to paint: a picture with no words in it, at about this size. */
export interface ImageRequest {
  /** The whole prompt sent to the provider. Never holds collected text. */
  prompt: string;
  /** The size the picture is wanted at. A plugin asks its provider for the nearest size it supports. */
  width: number;
  height: number;
}

export interface ImageUsage {
  /** Pictures made by the call. */
  images: number;
  /** Tokens, for a provider that bills images by token. */
  input?: number | undefined;
  output?: number | undefined;
}

export interface ImageResult {
  /** The picture as PNG bytes, at the size the provider made it; the renderer crops and scales it. */
  png: Uint8Array;
  width: number;
  height: number;
  /** The model that made it, for the record. */
  model: string;
  usage: ImageUsage;
}

/**
 * Paints a picture from a prompt with an image model: the backdrop behind a template's words.
 * Optional: a run uses one only when `outputs.images.backdrop` names it. A provider error must
 * be rebuilt as plain text that names no key, header or request body.
 */
export interface ImagePlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "image";
  generate(ctx: Ctx, req: ImageRequest, settings: z.infer<S>): Promise<ImageResult>;
}

/** How a still frame moves while it is on screen. */
export type VideoMotion = "none" | "zoom";

/** One still frame of a clip, shown for `durationMs`. */
export interface VideoStill {
  kind?: "still" | undefined;
  /** PNG bytes, ideally at the clip's size; a plugin fits any other size inside it. */
  png: Uint8Array;
  durationMs: number;
  motion: VideoMotion;
  /** Read aloud from this frame's start, cut at `maxMs` with a short fade. */
  voice?: VideoVoice | undefined;
}

/**
 * A voice-over laid under a still frame: audio bytes a voice plugin made, checked by the core
 * for their container and size, and the most of it to play.
 */
export interface VideoVoice {
  audio: Uint8Array;
  format: "mp3" | "wav";
  maxMs: number;
}

/**
 * A recorded demo cut into the clip: the WebM fitted inside the clip, held on its last picture
 * to `durationMs`, zooming slowly toward `focus` (the centre when absent), with `caption` (a
 * PNG at the clip's size, transparent where it draws nothing) laid over it.
 */
export interface VideoRecording {
  kind: "recording";
  webm: Uint8Array;
  durationMs: number;
  focus?: { x: number; y: number } | undefined;
  caption?: Uint8Array | undefined;
}

export type VideoFrame = VideoStill | VideoRecording;

/** A clip made from frames, in order. Nothing in it is collected or model text. */
export interface VideoRequest {
  frames: VideoFrame[];
  width: number;
  height: number;
  fps: number;
  /** How one frame gives way to the next. Default `crossfade`. */
  transition?: "crossfade" | "cut" | undefined;
  /** `#rrggbb` behind a frame that does not fill the clip. Default black. */
  background?: string | undefined;
}

export interface VideoResult {
  /** The clip as MP4 bytes: H.264, with AAC audio only when a frame carries a voice-over. */
  mp4: Uint8Array;
  /** Its length. */
  durationMs: number;
}

/**
 * Makes a short clip from still frames on this machine: the vertical and square videos.
 * Optional: a run uses one only when `outputs.video.enabled` is on. A plugin that needs a tool
 * the machine lacks throws an error that says how to install it; the run warns and goes on.
 */
export interface VideoPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "video";
  compose(ctx: Ctx, req: VideoRequest, settings: z.infer<S>): Promise<VideoResult>;
}

/**
 * What a voice plugin is asked to read aloud: an item's summary, in its language. `text` is
 * collected or model-written text: a plugin sends it only as the provider's speech input.
 */
export interface VoiceRequest {
  text: string;
  /** The language tag of `text`, such as `en`. */
  language: string;
  /** The container the host accepts back (`outputs.video.voice_over.format`). */
  format: "mp3" | "wav";
}

export interface VoiceResult {
  audio: Uint8Array;
  mime: "audio/mpeg" | "audio/wav";
  durationMs: number;
  /** The model that made it, for the record. */
  model: string;
}

/**
 * Reads text aloud with a text-to-speech provider: a clip's voice-over. Optional and off by
 * default: a run uses one only when `outputs.video.voice_over` names it, with its key by env
 * var name in its settings. A provider error must be rebuilt as plain text that names no key,
 * header or request body. The audio it answers is checked by the host (container, size,
 * length) and saved under a name the host makes.
 */
export interface VoicePlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "voice";
  speak(ctx: Ctx, req: VoiceRequest, settings: z.infer<S>): Promise<VoiceResult>;
  /**
   * The price in USD of reading `characters` characters aloud with these settings, for the
   * estimate shown before a run; `null` or absent when the plugin does not know it.
   */
  estimateUsd?(characters: number, settings: z.infer<S>): number | null;
}

export type Plugin =
  | SourcePlugin
  | ModelPlugin
  | RendererPlugin
  | TargetPlugin
  | ImagePlugin
  | VideoPlugin
  | VoicePlugin;

/*
 * Identity helpers that infer the settings schema once and type every callback's
 * `settings` parameter from it, e.g. `settings: z.object({ repo: z.string() })` makes
 * `settings.repo` a string inside `collect`.
 */
export function defineSourcePlugin<S extends z.ZodType, const E extends object>(
  plugin: SourcePlugin<S> & E,
): SourcePlugin<S> & E {
  return plugin;
}
export function defineModelPlugin<S extends z.ZodType, const E extends object>(
  plugin: ModelPlugin<S> & E,
): ModelPlugin<S> & E {
  return plugin;
}
export function defineRendererPlugin<S extends z.ZodType, const E extends object>(
  plugin: RendererPlugin<S> & E,
): RendererPlugin<S> & E {
  return plugin;
}
export function defineTargetPlugin<S extends z.ZodType, const E extends object>(
  plugin: TargetPlugin<S> & E,
): TargetPlugin<S> & E {
  return plugin;
}
export function defineImagePlugin<S extends z.ZodType, const E extends object>(
  plugin: ImagePlugin<S> & E,
): ImagePlugin<S> & E {
  return plugin;
}
export function defineVideoPlugin<S extends z.ZodType, const E extends object>(
  plugin: VideoPlugin<S> & E,
): VideoPlugin<S> & E {
  return plugin;
}
export function defineVoicePlugin<S extends z.ZodType, const E extends object>(
  plugin: VoicePlugin<S> & E,
): VoicePlugin<S> & E {
  return plugin;
}
