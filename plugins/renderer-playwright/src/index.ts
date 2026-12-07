// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineRendererPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { capture } from "./capture";
import { type BrowserLike, launchBrowser, ScreenshotsUnavailableError } from "./load";
import type { Login } from "./login";
import { record } from "./record";
import { checkNotProduction, previewBase, redact, routeUrl } from "./safety";

export {
  type BrowserLike,
  type ContextLike,
  type PageLike,
  ScreenshotsUnavailableError,
} from "./load";

const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Expected an environment variable name");

const PlaywrightSettings = z.object({
  /** The variable holding the preview deployment's URL. */
  base_url_env: EnvName,
  /** A demo account to log in with before capturing. */
  login: z
    .object({
      url_path: z.string().startsWith("/"),
      email_env: EnvName,
      password_env: EnvName,
    })
    .optional(),
  viewport: z.prefault(
    z.object({
      width: z.number().int().min(1).max(4096).default(1280),
      height: z.number().int().min(1).max(4096).default(800),
      scale: z.number().min(1).max(4).default(2),
    }),
    {},
  ),
  /** Screenshots of the production site (`app.site`) are refused unless this is true. */
  allow_production: z.boolean().default(false),
  /** Draw each capture inside the `screenshot-frame` template. */
  frame: z.boolean().default(false),
});
export type PlaywrightSettings = z.infer<typeof PlaywrightSettings>;

export interface PlaywrightRendererOptions {
  /** Starts the browser. Tests pass a fake here. */
  launch?: (ctx: Ctx) => Promise<BrowserLike>;
  /** Makes the folder a recording is written to. Tests pass their own. */
  tempDir?: () => Promise<string>;
}

/**
 * The preview and the demo account from the environment, checked, or a `ScreenshotsUnavailable`
 * error saying why none can be used in this run. `what` says what was not made.
 */
function previewOf(
  ctx: Ctx,
  settings: PlaywrightSettings,
  site: string | undefined,
  what: string,
): { base: URL; login: Login | undefined } {
  const unavailable = (message: string) => new ScreenshotsUnavailableError(message);
  const value = ctx.env(settings.base_url_env);
  if (value === undefined || value === "") {
    throw unavailable(`The preview URL variable ${settings.base_url_env} is not set, so ${what}.`);
  }
  let base: URL;
  try {
    base = previewBase(value);
    checkNotProduction(base.href, site, settings.allow_production);
  } catch (error) {
    throw unavailable(error instanceof Error ? error.message : String(error));
  }
  if (settings.login === undefined) return { base, login: undefined };
  const email = ctx.env(settings.login.email_env);
  const password = ctx.env(settings.login.password_env);
  if (!email || !password) {
    const missing = email ? settings.login.password_env : settings.login.email_env;
    throw unavailable(`The login variable ${missing} is not set, so ${what}.`);
  }
  let loginUrl: string;
  try {
    loginUrl = routeUrl(base, settings.login.url_path);
  } catch {
    throw unavailable(`login.url_path must be a path that starts with one /, so ${what}.`);
  }
  return { base, login: { url: loginUrl, email, password } };
}

/**
 * An error rebuilt without the original, whose call log can quote what was typed: every secret
 * and typed value replaced, and the preview named by its origin only (its path can identify a
 * private deployment).
 */
function rebuilt(error: unknown, base: URL, secrets: readonly (string | undefined)[]): Error {
  const message = redact(error instanceof Error ? error.message : String(error), secrets);
  const prefix = base.pathname.replace(/\/+$/, "");
  return new Error(prefix === "" ? message : message.replaceAll(base.origin + prefix, base.origin));
}

/**
 * A renderer whose job is `{ template: "screenshot", fields: { route, site? } }`: `route` is a
 * path on the preview and `site` the app's production site. The viewport setting, not the
 * job's size, decides the image's size. It also records demos (`record`).
 */
export function createPlaywrightRenderer(options: PlaywrightRendererOptions = {}) {
  const launch = options.launch ?? ((ctx: Ctx) => launchBrowser(ctx.cwd));
  return defineRendererPlugin({
    id: "playwright",
    kind: "renderer",
    version: "0.0.0",
    settings: PlaywrightSettings,
    async render(ctx, job, settings) {
      const site = job.fields.site;
      const { base, login } = previewOf(ctx, settings, site, "no screenshots were taken");
      const url = routeUrl(base, job.fields.route ?? "");
      const secrets = [login?.email, login?.password];

      const browser = await launch(ctx);
      try {
        ctx.logger.debug(`Capturing a screenshot on ${base.origin}`);
        const bytes = await capture(browser, {
          url,
          viewport: settings.viewport,
          login,
          site,
          allowProduction: settings.allow_production,
        });
        return { files: [{ path: "screenshot.png", bytes }] };
      } catch (error) {
        throw rebuilt(error, base, secrets);
      } finally {
        await browser.close().catch(() => {});
      }
    },
    /**
     * Records a flow on the preview as a WebM at the job's size: the steps run in order with the
     * demo account logged in, only on the preview's origin, within the job's time limit.
     */
    async record(ctx, job, settings) {
      const { base, login } = previewOf(ctx, settings, job.site, "no demos were recorded");
      // Typed values are recorded on purpose, but kept out of error text like the account.
      const typed = job.steps.flatMap((step) => ("fill" in step ? [step.fill.value] : []));
      const secrets = [login?.email, login?.password, ...typed];
      const browser = await launch(ctx);
      try {
        ctx.logger.debug(`Recording a demo on ${base.origin}`);
        return await record(browser, {
          base,
          steps: job.steps,
          size: { width: job.width, height: job.height },
          maxMs: job.maxMs,
          login,
          site: job.site,
          allowProduction: settings.allow_production,
          ...(options.tempDir === undefined ? {} : { tempDir: options.tempDir }),
        });
      } catch (error) {
        throw rebuilt(error, base, secrets);
      } finally {
        await browser.close().catch(() => {});
      }
    },
  });
}

/** Captures a route of a preview deployment as a PNG. */
export const playwrightRenderer = createPlaywrightRenderer();
