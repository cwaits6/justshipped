// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { LoadPlugin, LoadVoicePlugin, VisualsRenderer } from "@justshipped/core";
import { openaiImage } from "@justshipped/plugin-image-openai";
import { agentCliModel, codexModel } from "@justshipped/plugin-model-agent-cli";
import { aiSdkModel } from "@justshipped/plugin-model-ai-sdk";
import { playwrightRenderer } from "@justshipped/plugin-renderer-playwright";
import { renderSidecar, satoriRenderer, templateMeta } from "@justshipped/plugin-renderer-satori";
import { gitSource } from "@justshipped/plugin-source-git";
import { giteaSource } from "@justshipped/plugin-source-gitea";
import { githubSource } from "@justshipped/plugin-source-github";
import { gitlabSource } from "@justshipped/plugin-source-gitlab";
import { jiraSource } from "@justshipped/plugin-source-jira";
import { linearSource } from "@justshipped/plugin-source-linear";
import { posthogSource } from "@justshipped/plugin-source-posthog";
import { sentrySource } from "@justshipped/plugin-source-sentry";
import { shortcutSource } from "@justshipped/plugin-source-shortcut";
import { appStoreTarget } from "@justshipped/plugin-target-app-store";
import { bufferTarget } from "@justshipped/plugin-target-buffer";
import { changelogFileTarget } from "@justshipped/plugin-target-changelog-file";
import { devtoTarget } from "@justshipped/plugin-target-devto";
import { fastlaneTarget } from "@justshipped/plugin-target-fastlane";
import { folderTarget } from "@justshipped/plugin-target-folder";
import { ghostTarget } from "@justshipped/plugin-target-ghost";
import { giteaReleaseTarget } from "@justshipped/plugin-target-gitea-release";
import { githubReleaseTarget } from "@justshipped/plugin-target-github-release";
import { gitlabReleaseTarget } from "@justshipped/plugin-target-gitlab-release";
import { hashnodeTarget } from "@justshipped/plugin-target-hashnode";
import { loopsTarget } from "@justshipped/plugin-target-loops";
import { mailchimpTarget } from "@justshipped/plugin-target-mailchimp";
import { mixpostTarget } from "@justshipped/plugin-target-mixpost";
import { playTarget } from "@justshipped/plugin-target-play";
import { postizTarget } from "@justshipped/plugin-target-postiz";
import { publerTarget } from "@justshipped/plugin-target-publer";
import { pullRequestTarget } from "@justshipped/plugin-target-pull-request";
import { resendTarget } from "@justshipped/plugin-target-resend";
import { typefullyTarget } from "@justshipped/plugin-target-typefully";
import { webhookTarget } from "@justshipped/plugin-target-webhook";
import { wordpressTarget } from "@justshipped/plugin-target-wordpress";
import { zipTarget } from "@justshipped/plugin-target-zip";
import { ffmpegVideo } from "@justshipped/plugin-video-ffmpeg";
import { kokoroVoice } from "@justshipped/plugin-voice-kokoro";
import type {
  ImagePlugin,
  ModelPlugin,
  Plugin,
  RendererPlugin,
  SourcePlugin,
  TargetPlugin,
  VideoPlugin,
  VoicePlugin,
} from "@justshipped/sdk";

/** Every first-party source, matched to a `sources` entry by id. */
export const SOURCES: readonly SourcePlugin[] = [
  gitSource,
  githubSource,
  gitlabSource,
  giteaSource,
  linearSource,
  jiraSource,
  shortcutSource,
  posthogSource,
  sentrySource,
];
export const MODELS: readonly ModelPlugin[] = [aiSdkModel, agentCliModel, codexModel];
/** Every first-party target, matched to a `targets` entry by id. */
export const TARGETS: readonly TargetPlugin[] = [
  githubReleaseTarget,
  gitlabReleaseTarget,
  giteaReleaseTarget,
  pullRequestTarget,
  webhookTarget,
  folderTarget,
  zipTarget,
  changelogFileTarget,
  fastlaneTarget,
  bufferTarget,
  mixpostTarget,
  postizTarget,
  publerTarget,
  typefullyTarget,
  appStoreTarget,
  playTarget,
  ghostTarget,
  wordpressTarget,
  devtoTarget,
  hashnodeTarget,
  resendTarget,
  mailchimpTarget,
  loopsTarget,
];
/** Every first-party renderer. The first one draws the images. */
export const RENDERERS: readonly RendererPlugin[] = [satoriRenderer, playwrightRenderer];
/** The renderers `outputs.screenshots` may name. */
export const SCREENSHOTS: readonly RendererPlugin[] = [playwrightRenderer];
/** The image models `outputs.images.backdrop` may name, matched by id. */
export const IMAGES: readonly ImagePlugin[] = [openaiImage];
/** The video plugins `outputs.video.plugin` may name, matched by id. */
export const VIDEOS: readonly VideoPlugin[] = [ffmpegVideo];
/**
 * The first-party voice plugins `outputs.video.voice_over` may name, matched by id; any other
 * name is an npm package made with `defineVoicePlugin`.
 */
export const VOICES: readonly VoicePlugin[] = [kokoroVoice];
/** Every first-party plugin of any kind, as the studio takes them. */
export const ALL_PLUGINS: readonly Plugin[] = [
  ...SOURCES,
  ...MODELS,
  ...RENDERERS,
  ...TARGETS,
  ...IMAGES,
  ...VIDEOS,
  ...VOICES,
];

/** The renderer the commands hand to the pipeline, with its sidecar and each template's size. */
export const VISUALS: VisualsRenderer = {
  plugin: satoriRenderer,
  sidecar: renderSidecar,
  size: (template, cwd) => templateMeta(cwd, template),
};

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

export interface ThirdPartyOptions {
  /** The project whose `node_modules` holds the plugin. */
  cwd: string;
  /** True inside the single-file executable. Default: read from where this module runs. */
  compiled?: boolean;
  /** Replaces `import()`. Tests pass a fake here. */
  importModule?: (url: string) => Promise<unknown>;
}

/** A single-file executable serves its own modules from Bun's embedded filesystem. */
export function isCompiled(moduleUrl: string = import.meta.url): boolean {
  return moduleUrl.includes("$bunfs") || moduleUrl.includes("~BUN");
}

/**
 * Loads a third-party plugin by its npm package name from the project's `node_modules`. The
 * name comes from the config file, which is as trusted as the code it sits beside. What it
 * throws is reported by the core as a problem with that config entry.
 */
export async function loadThirdParty(
  name: string,
  kind: "source" | "target",
  options: ThirdPartyOptions,
): Promise<SourcePlugin | TargetPlugin>;
export async function loadThirdParty(
  name: string,
  kind: "voice",
  options: ThirdPartyOptions,
): Promise<VoicePlugin>;
export async function loadThirdParty(
  name: string,
  kind: "source" | "target" | "voice",
  options: ThirdPartyOptions,
): Promise<SourcePlugin | TargetPlugin | VoicePlugin> {
  const fail = (message: string) => new Error(`${kind} plugin ${JSON.stringify(name)}: ${message}`);
  if (!PACKAGE_NAME.test(name) || name.includes("..")) {
    throw fail(
      "not a first-party plugin, and not an npm package name. Use a first-party id, an npm package name, or `plugin: exec` with a command.",
    );
  }
  if (options.compiled ?? isCompiled()) {
    throw fail(
      "npm plugins cannot be loaded by the single-file executable, which has no node_modules. Run the plugin through the exec protocol instead (`plugin: exec` with a `command`; see docs/targets.md), or run justshipped with npx.",
    );
  }
  let file: string;
  try {
    file = await entryFile(name, options.cwd);
  } catch {
    const first: readonly { id: string }[] =
      kind === "source" ? SOURCES : kind === "target" ? TARGETS : VOICES;
    const ids = first.map((plugin) => plugin.id).join(", ");
    const known =
      ids === ""
        ? `No first-party ${kind} plugin ships`
        : `The first-party ${kind} plugins are ${ids}`;
    throw fail(
      `not found. ${known}; an npm plugin must be installed in this project (npm install ${name}).`,
    );
  }
  let loaded: unknown;
  try {
    loaded = await (options.importModule ?? ((url) => import(url)))(pathToFileURL(file).href);
  } catch (error) {
    throw fail(`could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
  }
  const exported = isObject(loaded) ? loaded : {};
  // A CommonJS package's `default` is its whole `module.exports`, so the first object is not
  // always the plugin: take the first export that has a plugin's shape.
  const plugin = [exported.default, exported.plugin]
    .filter(isObject)
    .find((candidate) => typeof candidate.id === "string" && isObject(candidate.settings));
  if (plugin === undefined || !isObject(plugin.settings)) {
    throw fail(
      "its default export is not a plugin (see defineSourcePlugin, defineTargetPlugin and defineVoicePlugin in @justshipped/sdk).",
    );
  }
  const has = (method: string) => typeof plugin[method] === "function";
  const fits =
    kind === "source"
      ? has("collect")
      : kind === "voice"
        ? has("speak")
        : has("plan") && has("publish");
  if (plugin.kind !== kind || !fits || typeof plugin.settings.safeParse !== "function") {
    throw fail(`it is a ${String(plugin.kind)} plugin, not a ${kind} plugin.`);
  }
  return plugin as unknown as SourcePlugin | TargetPlugin | VoicePlugin;
}

/** The loader the commands hand to the core for names that are not first-party. */
export function thirdPartyLoader(cwd: string): LoadPlugin {
  return (name, kind) => loadThirdParty(name, kind, { cwd });
}

/** The loader the commands hand to the core for a voice plugin that is not first-party. */
export function voiceLoader(cwd: string): LoadVoicePlugin {
  return (name) => loadThirdParty(name, "voice", { cwd });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The nearest `node_modules/<name>` at or above `cwd`, as Node looks a package up. */
async function installedPackage(
  name: string,
  cwd: string,
): Promise<{ root: string; manifest: unknown }> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const root = join(dir, "node_modules", name);
    const text = await readFile(join(root, "package.json"), "utf8").catch(() => undefined);
    if (text !== undefined) return { root: await realpath(root), manifest: JSON.parse(text) };
    if (dirname(dir) === dir) throw new Error("The package is not installed");
  }
}

const IMPORT_CONDITIONS = new Set(["import", "node", "default"]);

/** The file an `exports` value names for `import`: the first condition that applies, nested or not. */
function importTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isObject(value)) return undefined;
  const candidates = Array.isArray(value)
    ? value
    : Object.entries(value).flatMap(([condition, target]) =>
        IMPORT_CONDITIONS.has(condition) ? [target] : [],
      );
  for (const candidate of candidates) {
    const found = importTarget(candidate);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The file `import` of the package loads. Its `import` export condition is read from the
 * manifest, because `require.resolve` answers with the `require` entry of a package that
 * has both, and that build's default export is not the plugin.
 */
async function entryFile(name: string, cwd: string): Promise<string> {
  const installed = await installedPackage(name, cwd).catch(() => undefined);
  const pkg = isObject(installed?.manifest) ? installed.manifest : {};
  const main = isObject(pkg.exports) && "." in pkg.exports ? pkg.exports["."] : pkg.exports;
  const exported = importTarget(main);
  if (installed !== undefined && exported !== undefined) return inside(installed.root, exported);
  try {
    return createRequire(join(cwd, "package.json")).resolve(name);
  } catch {
    // Left to the manifest's `module` and `main` below.
  }
  if (installed === undefined) throw new Error("The package is not installed");
  const entry =
    [pkg.module, pkg.main].find((value): value is string => typeof value === "string") ??
    "index.js";
  return inside(installed.root, entry);
}

/** The entry's real path, which must lie inside the package. */
async function inside(root: string, entry: string): Promise<string> {
  const file = await realpath(resolve(root, entry));
  const rel = relative(root, file);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("The entry is outside the package");
  }
  return file;
}
