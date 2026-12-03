// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineRendererPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { capture } from "./capture";
import { type BrowserLike, launchBrowser, ScreenshotsUnavailableError } from "./load";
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
}

/**
 * A renderer whose job is `{ template: "screenshot", fields: { route, site? } }`: `route` is a
 * path on the preview and `site` the app's production site. The viewport setting, not the
 * job's size, decides the image's size.
 */
export function createPlaywrightRenderer(options: PlaywrightRendererOptions = {}) {
  const launch = options.launch ?? ((ctx: Ctx) => launchBrowser(ctx.cwd));
  return defineRendererPlugin({
    id: "playwright",
    kind: "renderer",
    version: "0.0.0",
    settings: PlaywrightSettings,
    async render(ctx, job, settings) {
      const unavailable = (message: string) => new ScreenshotsUnavailableError(message);
      const value = ctx.env(settings.base_url_env);
      if (value === undefined || value === "") {
        throw unavailable(
          `The preview URL variable ${settings.base_url_env} is not set, so no screenshots were taken.`,
        );
      }
      const site = job.fields.site;
      let base: URL;
      try {
        base = previewBase(value);
        checkNotProduction(base.href, site, settings.allow_production);
      } catch (error) {
        throw unavailable(error instanceof Error ? error.message : String(error));
      }
      let login: { url: string; email: string; password: string } | undefined;
      if (settings.login !== undefined) {
        const email = ctx.env(settings.login.email_env);
        const password = ctx.env(settings.login.password_env);
        if (!email || !password) {
          const missing = email ? settings.login.password_env : settings.login.email_env;
          throw unavailable(
            `The login variable ${missing} is not set, so no screenshots were taken.`,
          );
        }
        let loginUrl: string;
        try {
          loginUrl = routeUrl(base, settings.login.url_path);
        } catch {
          throw unavailable(
            "login.url_path must be a path that starts with one /, so no screenshots were taken.",
          );
        }
        login = { url: loginUrl, email, password };
      }
      const url = routeUrl(base, job.fields.route ?? "");
      const secrets = [login?.email, login?.password].filter((s) => s !== undefined);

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
        // Rebuilt without the original error, whose call log can quote what was typed.
        const message = redact(error instanceof Error ? error.message : String(error), secrets);
        // The preview is named by its origin only: its path can identify a private deployment.
        const prefix = base.pathname.replace(/\/+$/, "");
        throw new Error(
          prefix === "" ? message : message.replaceAll(base.origin + prefix, base.origin),
        );
      } finally {
        await browser.close().catch(() => {});
      }
    },
  });
}

/** Captures a route of a preview deployment as a PNG. */
export const playwrightRenderer = createPlaywrightRenderer();
