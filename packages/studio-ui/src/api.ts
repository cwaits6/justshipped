// SPDX-License-Identifier: Apache-2.0
// The only module that talks to the studio server. Every path is relative to the page,
// so the app works wherever the server mounts it and never calls another host.
import type {
  Config,
  Override,
  ReleaseBundle,
  RoundupBundle,
  TargetPlugin,
  TemplateSpec,
} from "@justshipped/sdk";
import { roundupName } from "./roundup.js";

export interface BundleSummary {
  version: string;
  date: string;
  counts: { changes: number; items: number; public: number; folded: number };
  published: boolean;
}

export interface BundleDetail {
  release: ReleaseBundle;
  /** Text files of the bundle, keyed by bundle-relative path. */
  files: Record<string, string>;
  /** Images that have details and no picture yet, as a bundle pulled from a branch has. */
  undrawn?: string[];
}

export interface RoundupSummary {
  name: string;
  /** How the period reads: "November 2026". */
  period: string;
  range: { from: string; to: string };
  date: string;
  /** The releases it was made from. */
  releases: number;
  items: number;
  published: boolean;
}

export interface RoundupDetail {
  roundup: RoundupBundle;
  /** Text files of the roundup, keyed by roundup-relative path. */
  files: Record<string, string>;
}

export interface OverridePatch {
  add?: Override[];
  remove?: Override[];
}

export type RegenerateInstruction = "shorter" | "simpler" | "more-detail" | (string & {});

export interface RegenerateRequest {
  /**
   * `all`, `fallbacks` (only the files written by rules), an output key (`changelog`,
   * `social:<channel>`), or `changelog#<block index>`.
   */
  target: string;
  instruction?: RegenerateInstruction;
}

export type TargetPlan = Awaited<ReturnType<TargetPlugin["plan"]>> & {
  /** Set when the place cannot take this kit (a roundup to a release target): why, in plain words. */
  unavailable?: string;
};
export type PublishResult = Awaited<ReturnType<TargetPlugin["publish"]>> & {
  /** Plain-language notes the place gave while publishing, such as a docs page left out. */
  warnings?: string[];
};

export interface PushResult {
  commit: string;
  /** Plain-language notes on what was left off the branch, such as a picture too large. */
  warnings?: string[];
}

export interface PluginInfo {
  id: string;
  kind: string;
  /** Offered by Settings' add lists: a first-party source or target that runs no command. */
  addable?: boolean;
  settingsSchema?: unknown;
}

export interface AddPluginRequest {
  kind: "source" | "target";
  plugin: string;
  /** A name of its own, needed only when the list already has this plugin. */
  id?: string;
  settings: Record<string, unknown>;
}

/** One problem with one setting: `path` is the setting's dot path in the config. */
export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly issues: FieldIssue[];
  /** Plain-language notes the server gave with the error, such as docs pages left out. */
  readonly warnings: string[];
  constructor(status: number, message: string, issues: FieldIssue[] = [], warnings: string[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
    this.warnings = warnings;
  }
}

function isIssue(value: unknown): value is FieldIssue {
  if (typeof value !== "object" || value === null) return false;
  const { path, message } = value as { path?: unknown; message?: unknown };
  return typeof path === "string" && typeof message === "string";
}

const segment = encodeURIComponent;
/** A release's routes by its version, a roundup's by its name (its key is `roundup:<name>`). */
function bundlePath(version: string, rest = ""): string {
  const roundup = roundupName(version);
  return roundup === undefined
    ? `api/bundles/${segment(version)}${rest}`
    : `api/roundups/${segment(roundup)}${rest}`;
}
const filePath = (path: string) => path.split("/").map(segment).join("/");

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init);
  if (response.ok) return response;
  let message = `${response.status} ${response.statusText}`.trim();
  let issues: FieldIssue[] = [];
  let warnings: string[] = [];
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object") {
      const {
        error,
        message: text,
        issues: list,
        warnings: notes,
      } = body as { error?: unknown; message?: unknown; issues?: unknown; warnings?: unknown };
      if (typeof error === "string") message = error;
      else if (typeof text === "string") message = text;
      if (Array.isArray(list)) issues = list.filter(isIssue);
      if (Array.isArray(notes)) {
        warnings = notes.filter((note): note is string => typeof note === "string");
      }
    }
  } catch {
    // Not JSON: keep the status line.
  }
  throw new ApiError(response.status, message, issues, warnings);
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await (await request(path, init)).json()) as T;
}

function send(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method };
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export function listBundles(): Promise<BundleSummary[]> {
  return json("api/bundles");
}

export function getBundle(version: string): Promise<BundleDetail> {
  return json(bundlePath(version));
}

export function listRoundups(): Promise<RoundupSummary[]> {
  return json("api/roundups");
}

export function getRoundup(name: string): Promise<RoundupDetail> {
  return json(`api/roundups/${segment(name)}`);
}

export async function patchOverrides(version: string, patch: OverridePatch): Promise<void> {
  await request(bundlePath(version, "/overrides"), send("PATCH", patch));
}

export async function putFile(version: string, path: string, text: string): Promise<void> {
  await request(bundlePath(version, `/files/${filePath(path)}`), {
    method: "PUT",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: text,
  });
}

/** A rewrite held until the person keeps or discards it. Both texts are untrusted: show as text only. */
export interface Proposal {
  id: string;
  path: string;
  /** The text the rewrite would replace: the whole piece, or one changelog paragraph. */
  before: string;
  after: string;
  /** Tokens the rewrite used, when the model reported any. */
  tokens?: number;
}

/** What a rewrite of one piece did: a proposal that wrote nothing, or text written at once. */
export type RewriteResult =
  | { proposal: Proposal; written?: undefined }
  | { written: { path: string; tokens?: number; undo: boolean }; proposal?: undefined };

/** `all` answers nothing; one piece or paragraph answers what the rewrite did. */
export async function regenerate(
  version: string,
  body: RegenerateRequest,
): Promise<RewriteResult | undefined> {
  const response = await request(bundlePath(version, "/regenerate"), send("POST", body));
  if (response.status === 204) return undefined;
  return (await response.json()) as RewriteResult;
}

/** Writes a proposed rewrite to the file. Refused when the text changed since it was proposed. */
export async function keepRewrite(version: string, id: string): Promise<void> {
  await request(bundlePath(version, `/rewrites/${segment(id)}/keep`), send("POST"));
}

/** Drops a proposed rewrite. The file is not touched. */
export async function discardRewrite(version: string, id: string): Promise<void> {
  await request(bundlePath(version, `/rewrites/${segment(id)}`), send("DELETE"));
}

/** Whether the last kept rewrite of a file can be undone. */
export async function canUndoRewrite(version: string, path: string): Promise<boolean> {
  const { undo } = await json<{ undo: boolean }>(
    bundlePath(version, `/rewrites/last?path=${encodeURIComponent(path)}`),
  );
  return undo;
}

/** Puts back the text the last kept rewrite of a file replaced. */
export async function undoRewrite(version: string, path: string): Promise<void> {
  await request(bundlePath(version, "/rewrites/undo"), send("POST", { path }));
}

export interface RewriteStatus {
  running: boolean;
  /** The stage's label while a full rewrite runs, such as "Writing 9 items...". */
  stage?: string;
  /** Whether the last full rewrite finished without failing. */
  ok?: boolean;
  finishedAt?: string;
}

/** How the last full rewrite of the kit is going. It answers while the rewrite runs. */
export function rewriteStatus(version: string): Promise<RewriteStatus> {
  return json(bundlePath(version, "/rewrite-status"));
}

/** Drops an item's recorded demo from the clips; it stays dropped when the release is made again. */
export async function dropDemo(version: string, itemId: string): Promise<void> {
  await request(bundlePath(version, `/demos/${segment(itemId)}/drop`), send("POST", {}));
}

/**
 * Records a person's own title and summary for an item, or removes them (`clear`). Every piece
 * uses them once the kit is rewritten.
 */
export async function renameItem(
  version: string,
  itemId: string,
  body: { title?: string; summary?: string; clear?: true },
): Promise<void> {
  await request(bundlePath(version, `/items/${segment(itemId)}/override`), send("POST", body));
}

/** Draws the images again from their details: every one, or only those named. */
export async function render(version: string, images?: string[]): Promise<void> {
  await request(
    bundlePath(version, "/render"),
    send("POST", images === undefined ? undefined : { images }),
  );
}

/** Where one field's words were drawn on an image, in its pixels. */
export interface ImageRegion {
  field: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImagePreview {
  /** The drawn image as a data URL. */
  src: string;
  width: number;
  height: number;
  regions: ImageRegion[];
}

export interface ImagePreviewRequest {
  image: string;
  /** One of the designs the image offers; without it, the one it is drawn in now. */
  variation?: number;
  /** Words to draw instead of the saved ones. Nothing is saved. */
  fields?: Record<string, string>;
  /** Draw the image's picture behind the words (`true`) or none (`false`); without it, as saved. */
  backdrop?: boolean;
}

/** Draws an image without saving it: a design to pick from, or unsaved words. */
export function previewImage(version: string, body: ImagePreviewRequest): Promise<ImagePreview> {
  return json(bundlePath(version, "/images/preview"), send("POST", body));
}

export interface BackdropStatus {
  /** The image has a picture that can go behind its words. */
  picture: boolean;
  /** The saved image draws it. */
  on: boolean;
  /** An image model is set up, so a new picture can be made. */
  model: boolean;
  /** Where the image's picture is kept, as its details name it. */
  path: string;
}

export function getBackdrop(version: string, image: string): Promise<BackdropStatus> {
  return json(bundlePath(version, `/images/backdrop?image=${encodeURIComponent(image)}`));
}

/** Asks the image model for a new picture behind the image's words. It may cost money. */
export function makeBackdrop(version: string, image: string): Promise<BackdropStatus> {
  return json(bundlePath(version, "/images/backdrop"), send("POST", { image }));
}

export function getPlan(version: string, targetId: string): Promise<TargetPlan> {
  return json(bundlePath(version, `/targets/${segment(targetId)}/plan`));
}

export function publish(version: string, targetId: string): Promise<PublishResult> {
  return json(bundlePath(version, `/targets/${segment(targetId)}/publish`), send("POST"));
}

/** One post's numbers, as the scheduler counted them. */
export interface PostNumbers {
  channel: string;
  postId: string;
  url?: string;
  at?: string;
  impressions?: number;
  likes?: number;
  reposts?: number;
  replies?: number;
  clicks?: number;
}

export interface Engagement {
  /** The last numbers read, or `null` when none were. */
  engagement: {
    readAt: string;
    targets: Record<string, { readAt: string; posts: PostNumbers[] }>;
  } | null;
  /** The places that made posts for this release and can say how they did. */
  readers: string[];
  /** After a refresh: why a place could not be read. */
  notes?: string[];
}

export function getEngagement(version: string): Promise<Engagement> {
  return json(bundlePath(version, "/engagement"));
}

/** Reads the numbers again from the schedulers. Read-only: nothing is posted or changed. */
export function refreshEngagement(version: string): Promise<Engagement> {
  return json(bundlePath(version, "/engagement"), send("POST"));
}

/** One area's or kind's verdict in the learned file: numbers only. */
export interface LearnedVerdict {
  /** Use after releases touching it ÷ before, median, and over how many releases. */
  use?: { ratio: number; releases: number };
  /** Posts when it led a release ÷ every release's average, and over how many releases. */
  posts?: { ratio: number; releases: number };
  verdict: "up" | "down" | "none";
}

/** What worked: the learned file's verdicts, for the kit's panel. */
export interface Learned {
  path: string;
  /** Whether `outputs.learn_from_engagement` nudges ranking with it. */
  on: boolean;
  learned: {
    updatedAt: string;
    releases: number;
    areas: Record<string, LearnedVerdict>;
    kinds: Partial<Record<"new" | "improved" | "fixed", LearnedVerdict>>;
  } | null;
  /** Configured area names, by id. */
  names: Record<string, string>;
  notes: string[];
}

export function getLearned(): Promise<Learned> {
  return json("api/learned");
}

/** A sentence accepted as true of the app: the claim check does not flag it in any release. */
export interface AcceptedClaim {
  text: string;
  note?: string;
  added?: string;
}

/** The accepted-claims file, as the studio shows it. */
export interface AcceptedClaims {
  path: string;
  level: "off" | "standard" | "strict";
  accepted: AcceptedClaim[];
  notes: string[];
}

/**
 * Remembers a sentence for later releases (the accepted-claims file) and settles the flags of
 * the release named again, so the sentence stops being flagged at once.
 */
export function acceptClaim(
  version: string,
  text: string,
  note?: string,
): Promise<AcceptedClaims & { added: boolean }> {
  return json(
    `api/claims/accepted?version=${encodeURIComponent(version)}`,
    send("POST", { text, ...(note ? { note } : {}) }),
  );
}

export function push(version: string): Promise<PushResult> {
  return json(bundlePath(version, "/push"), send("POST"));
}

export type ReviewState = "pending" | "approved" | "changes_requested";

export interface ReviewComment {
  author: string;
  at: string;
  /** A teammate's words: shown as text only. */
  text: string;
}

/** One piece's review, as it reads now. */
export interface PieceReview {
  id: string;
  label: string;
  /** `pending` when the piece was edited after its state was set. */
  state: ReviewState;
  /** Edited after it was approved or sent back. */
  changed: boolean;
  recorded?: { state: ReviewState; by?: string; at?: string };
  comments: ReviewComment[];
  /** The id of the piece whose approval this one follows; it has no state of its own to set. */
  follows?: string;
}

/** What "Approve all that have no open findings" did. */
export interface ApproveAllResult {
  approved: string[];
  /** The pieces left for a person, each with why in a few words. */
  left: { id: string; label: string; reason: string }[];
  already: string[];
}

export interface Reviews {
  /** The name git offers to sign with, or null. */
  reviewer: string | null;
  /** Only approved pieces are shared. */
  requireApproval: boolean;
  /** **Push to release** puts the reviews on the release branch; else they stay on this computer. */
  shared: boolean;
  pieces: PieceReview[];
}

export function getReviews(version: string): Promise<Reviews> {
  return json(bundlePath(version, "/reviews"));
}

export type ChecklistSection = "drafts" | "copy" | "store" | "held_back" | "warnings";

/** One line of the launch checklist. Its strings come from services: render them as text only. */
export interface ChecklistItem {
  id: string;
  section: ChecklistSection;
  label: string;
  /** Where to do it. Link to it only when it is a plain http(s) address. */
  url?: string;
  /** The bundle file to paste or upload. */
  file?: string;
  note?: string;
}

/** What still needs a person after sharing, as `launch-checklist.json` in the bundle holds it. */
export interface LaunchChecklist {
  schemaVersion: 1;
  items: ChecklistItem[];
  /** Ticked items by id, with when. */
  done: Record<string, string>;
  more?: number;
}

export interface ChecklistView {
  /** False when `publish.checklist.enabled` is off. */
  enabled: boolean;
  /** Null until the release is shared once. */
  checklist: LaunchChecklist | null;
}

export function getChecklist(version: string): Promise<ChecklistView> {
  return json(bundlePath(version, "/checklist"));
}

/** Ticks or unticks one item; the tick is kept in the bundle. */
export function tickChecklist(
  version: string,
  item: string,
  done: boolean,
): Promise<ChecklistView> {
  return json(bundlePath(version, `/checklist/${segment(item)}`), send("POST", { done }));
}

/** One thing missing from the launch, as `justshipped check` and the preview comment list it. */
export interface Finding {
  /** Fixed: `top-item-no-screenshot`, `destination-credentials`, ... */
  id: string;
  severity: "error" | "warning";
  /** One sentence. It may quote an item's title: render it as text only. */
  message: string;
  /** Where to fix it. */
  where: string;
}

/** "Is it ready?": what is missing from this release's launch. Reads only. */
export function getReadiness(version: string): Promise<{ findings: Finding[] }> {
  return json(bundlePath(version, "/check"));
}

/** How one file a person edited differs from the release's items as they are now. */
export interface EditedFile {
  /** The kept file, relative to the bundle folder. */
  file: string;
  /** Items the release lists that the file does not mention. Titles are untrusted text. */
  missing: { id: string; title: string }[];
  /** Items the file was written from that the release no longer lists on their own. */
  gone: { id: string; title: string }[];
  /** More of those that are counted, never named. */
  withheld: number;
  /** Items a person renamed that the file still calls by the old name. Untrusted text. */
  renamed?: { id: string; from: string; to: string }[];
}

/** The files a person edited that are behind the release's items. Reads only. */
export function getEditedFiles(version: string): Promise<{ files: EditedFile[] }> {
  return json(bundlePath(version, "/edited-files"));
}

/** Approves a piece, asks for changes, or sets it back to not reviewed. */
export function setReview(
  version: string,
  piece: string,
  state: ReviewState,
  author?: string,
): Promise<Reviews> {
  return json(
    bundlePath(version, `/reviews/${segment(piece)}/state`),
    send("POST", { state, ...(author ? { author } : {}) }),
  );
}

/** Approves every piece with no flagged sentence, edited-file warning or changes requested. */
export function approveAll(
  version: string,
  author?: string,
): Promise<Reviews & { result: ApproveAllResult }> {
  return json(bundlePath(version, "/reviews/approve-all"), send("POST", author ? { author } : {}));
}

export function addComment(
  version: string,
  piece: string,
  text: string,
  author?: string,
): Promise<Reviews> {
  return json(
    bundlePath(version, `/reviews/${segment(piece)}/comments`),
    send("POST", { text, ...(author ? { author } : {}) }),
  );
}

export function zipUrl(version: string): string {
  return bundlePath(version, "/zip");
}

/** Where the browser reads a bundle file (an image) from. */
export function fileUrl(version: string, path: string): string {
  return bundlePath(version, `/files/${filePath(path)}`);
}

export function getConfig(): Promise<Config> {
  return json("api/config");
}

/** Tells whether the config file changed since a page loaded: a hash of its bytes, never its text. */
export interface ConfigStamp {
  stamp: string;
  /** The config file's name. */
  file: string;
  /** Whether the notice is wanted (`studio.config_notice`). */
  notice: boolean;
  /** The file is as the studio's own settings save left it. */
  byStudio: boolean;
}

export function getConfigStamp(): Promise<ConfigStamp> {
  return json("api/config/stamp");
}

export function getPlugins(): Promise<PluginInfo[]> {
  return json("api/plugins");
}

/** Merges `patch` into the config file; `null` removes a key. Answers with the config as it then is. */
export function patchConfig(patch: Record<string, unknown>): Promise<Config> {
  return json("api/config", send("PATCH", patch));
}

/** What the studio detects for the next release. */
export interface NewReleaseDraft {
  detected?: { version: string; from: string | null; to: string; prerelease: boolean };
  /** Why nothing was detected, in plain words. */
  problem?: string;
  /** Whether a model is set up: then the run calls it and may cost money. */
  model: boolean;
  /** `studio.new_release.estimate`. */
  estimate: "always" | "never";
}

export interface NewReleaseRequest {
  version?: string;
  from?: string;
  to?: string;
}

export interface NewReleaseEstimate {
  version: string;
  /** In USD; `null` when a model that would be called has no known price. */
  cost: { low: number; high: number } | null;
  calls: number;
}

export interface NewReleaseStatus {
  running: boolean;
  stage?: string;
  version?: string;
  ok?: boolean;
  error?: string;
  finishedAt?: string;
}

export function newReleaseDraft(): Promise<NewReleaseDraft> {
  return json("api/releases/new");
}

/** Asks the model to sort and group the changes and counts the rest. Writes nothing. */
export function estimateNewRelease(request: NewReleaseRequest): Promise<NewReleaseEstimate> {
  return json("api/releases/new/estimate", send("POST", request));
}

/** Makes the release. Answers once the run is done; its progress is `newReleaseStatus`. */
export function startNewRelease(request: NewReleaseRequest): Promise<{ version: string }> {
  return json("api/releases/new", send("POST", request));
}

export function newReleaseStatus(): Promise<NewReleaseStatus> {
  return json("api/releases/new/status");
}

/** Adds a first-party source or target to the config. Answers with the config as it then is. */
export function addPlugin(request: AddPluginRequest): Promise<Config> {
  return json("api/config/plugins", send("POST", request));
}

/** Whether each environment variable the config names is set. Never a value. */
export function getEnvStatus(): Promise<Record<string, boolean>> {
  return json("api/env-status");
}

/** Where a found brand value came from. `file` is relative to the project; a value made to fit has none. */
export interface BrandEvidence {
  file?: string;
  note: string;
}

export interface BrandFont {
  file: string;
  name: string;
}

/** The app's own logo, colors and fonts, as found in its project. */
export interface FoundBrand {
  logo?: string;
  colors: { primary?: string; accent?: string; ink?: string; paper?: string };
  fonts: { heading?: BrandFont; body?: BrandFont };
  /** Keyed by the setting's path under `brand`: `logo`, `colors.primary`, `fonts.body`. */
  evidence: Partial<Record<string, BrandEvidence>>;
  /** Things found that cannot be used as they are, in plain words. */
  notes: string[];
  /** The found logo as a `data:` URL. */
  logoPreview?: string;
}

/** Looks through the project for the app's brand. Saves nothing. */
export function findBrand(): Promise<FoundBrand> {
  return json("api/brand/detect");
}

/** The voice profile: notes on how the owner writes, which every writing prompt follows. */
export interface VoiceProfile {
  /** Where it is kept, relative to the project. */
  path: string;
  /** Its text; null when there is none yet or it cannot be used. */
  text: string | null;
  /** Why the file on disk is not used, in plain words. */
  warnings: string[];
}

/** A profile learned from the person's edits, beside the one kept now. Nothing is saved. */
export interface VoiceProposal {
  path: string;
  current: string | null;
  /** Null when there were no edits to learn from, or nothing came of them. */
  proposal: string | null;
  /** Edits sent to the model. */
  edits: number;
  leftOut: number;
  withheld: number;
  warnings: string[];
}

export function getVoice(): Promise<VoiceProfile> {
  return json("api/voice");
}

/** Sends the person's edits to the configured model for a proposal. Saves nothing. */
export function learnVoice(): Promise<VoiceProposal> {
  return json("api/voice/learn", send("POST", {}));
}

/** Saves the voice profile. Only ever called when the person asks to save. */
export function saveVoice(text: string): Promise<VoiceProfile> {
  return json("api/voice", send("PUT", { text }));
}

/** An image template the project has: a declarative one in `templates/`, or a code file. */
export interface TemplateEntry {
  /** The name it opens by in the editor; absent when it cannot be opened there. */
  name?: string;
  path: string;
  kind: "spec" | "code";
  title?: string;
  /** Listed in the settings, so images can use it. */
  listed: boolean;
  /** New images are drawn with it. */
  main: boolean;
  problem?: string;
}

export interface TemplateSize {
  key: string;
  label: string;
  width: number;
  height: number;
}

export interface TemplatesStatus {
  folder: string;
  supported: boolean;
  builtIn: string[];
  starters: TemplateSpec[];
  templates: TemplateEntry[];
  sizes: TemplateSize[];
  brand: {
    colors: { ink: string; paper: string; accent: string; primary: string };
    fonts: { heading: string; body: string };
    logo: boolean;
  };
}

export interface TemplateFile {
  name: string;
  path: string;
  spec: TemplateSpec;
  /** The file's text as it is now, to show exactly what a save changes. */
  text: string;
}

export interface SaveTemplateRequest {
  spec: TemplateSpec;
  /** The file's text the change was reviewed against; null for a new file. */
  base: string | null;
  addToConfig?: boolean;
  main?: boolean;
}

export interface SavedTemplate {
  path: string;
  created: boolean;
  /** The settings file, when the save listed the template in it. */
  config?: string;
}

export function listTemplates(): Promise<TemplatesStatus> {
  return json("api/templates");
}

export function getTemplate(name: string): Promise<TemplateFile> {
  return json(`api/templates/${segment(name)}`);
}

/** Draws an unsaved template at one size with sample words. Nothing is saved. */
export function previewTemplate(body: {
  spec: TemplateSpec;
  width: number;
  height: number;
}): Promise<ImagePreview> {
  return json("api/templates/preview", send("POST", body));
}

/** Writes `templates/<name>.template.json`. Only ever called when the person asks to save. */
export function saveTemplate(name: string, body: SaveTemplateRequest): Promise<SavedTemplate> {
  return json(`api/templates/${segment(name)}`, send("PUT", body));
}
