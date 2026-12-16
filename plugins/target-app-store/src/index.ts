// SPDX-License-Identifier: Apache-2.0
import { graphemeLength, readStoreTexts, STORE_LIMITS } from "@justshipped/core";
import { type Ctx, defineTargetPlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";
import { KeyError, signToken } from "./jwt";

export { AUDIENCE, signToken, TOKEN_LIFETIME_SECONDS } from "./jwt";

/** The only place a request goes. It is not a setting, so the token cannot be sent elsewhere. */
export const API_ORIGIN = "https://api.appstoreconnect.apple.com";

/**
 * The version states whose metadata a person can still edit before submitting for review.
 * A version waiting for or in review is left alone: changing it is a person's call.
 */
export const EDITABLE_STATES: ReadonlySet<string> = new Set([
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
]);

const PLATFORMS = ["IOS", "MAC_OS", "TV_OS", "VISION_OS"] as const;
const VersionString = z
  .string()
  .regex(/^[0-9A-Za-z][0-9A-Za-z.+-]*$/, "must be a version string such as 1.2.0");

const AppStoreSettings = z.object({
  /** The app's Apple ID: the number in its App Store Connect URL. */
  app_id: z.string().regex(/^\d+$/, "must be the app's numeric Apple ID"),
  platform: z.enum(PLATFORMS).default("IOS"),
  /** Name of the env var holding the API key's id. */
  key_id_env: EnvVarName.default("ASC_KEY_ID"),
  /** Name of the env var holding the team's issuer id. */
  issuer_id_env: EnvVarName.default("ASC_ISSUER_ID"),
  /** Name of the env var holding the `.p8` private key's contents. */
  private_key_env: EnvVarName.default("ASC_PRIVATE_KEY"),
  /**
   * The App Store localization the bundle's first language is written to. Unset: the locale
   * `outputs.store.locales` maps that language to, else `en-US`. Each other language goes to
   * the locale `outputs.store.locales` maps it to.
   */
  locale: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "must be a locale such as en-US")
    .optional(),
  /** Bundle version to App Store version string, for when the two differ. */
  version_map: z.record(z.string(), VersionString).default({}),
});
type Settings = z.infer<typeof AppStoreSettings>;

const Versions = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({
        versionString: z.string().nullish(),
        platform: z.string().nullish(),
        appVersionState: z.string().nullish(),
        appStoreState: z.string().nullish(),
      }),
    }),
  ),
});
const Localizations = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ locale: z.string().nullish(), whatsNew: z.string().nullish() }),
    }),
  ),
  links: z.object({ next: z.string().nullish() }).nullish(),
});

const PathId = /^[A-Za-z0-9-]+$/;
const MAX_PAGES = 10;

interface Credentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

/** The locale every App Store version has unless the config says otherwise. */
const DEFAULT_LOCALE = "en-US";

/** One language's What's New, and the localization it is written to. */
interface Localized {
  locale: string;
  text: string;
}

interface Found {
  versionId: string;
  versionString: string;
  state: string;
  /** By locale: the localization's id and its current What's New. */
  localizations: Map<string, { id: string; current: string }>;
}

/** Why nothing can be written: told by `plan`, thrown by `publish`. */
class NotEditable extends Error {}

/**
 * Sets the "What's New" text of the App Store version a person is preparing. It never creates
 * a version, submits one for review, releases one, or changes any other field: the version
 * stays unsubmitted, and a person submits it.
 */
export function createAppStoreTarget(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  return defineTargetPlugin({
    id: "app-store",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: AppStoreSettings,
    async plan(ctx, handle, settings) {
      const { version, texts, skipped } = await readStoreText(handle.dir, settings);
      const what = `${settings.platform} version ${version}`;
      const locales = texts.map((entry) => entry.locale).join(", ");
      const summary = `Set What's New (${locales}) on the App Store ${what}`;
      const credentials = readCredentials(ctx, settings);
      if (typeof credentials === "string") {
        return {
          summary,
          actions: [...skipped, `not checked against App Store Connect: ${credentials}`],
        };
      }
      try {
        const found = await find(ctx, await token(credentials, now), settings, version, texts);
        const one = texts.length === 1;
        return {
          summary,
          actions: [
            ...skipped,
            ...texts.map(({ locale, text }) =>
              found.localizations.get(locale)?.current === text
                ? `leave What's New${one ? "" : ` (${locale})`} as it is (${found.state}): it already matches`
                : `set What's New (${one ? "" : `${locale}, `}${graphemeLength(text)} characters) on the version in ${found.state}`,
            ),
          ],
        };
      } catch (error) {
        if (!(error instanceof NotEditable)) throw error;
        return { summary: `Nothing to set: ${error.message}`, actions: [] };
      }
    },
    async publish(ctx, handle, settings) {
      const { version, texts, skipped } = await readStoreText(handle.dir, settings);
      for (const note of skipped) ctx.logger.warn(`app-store: ${note}`);
      const credentials = readCredentials(ctx, settings);
      if (typeof credentials === "string") throw new Error(`App Store Connect: ${credentials}`);
      const jwt = await token(credentials, now);
      // Every localization is found before any is written, so a missing one writes nothing.
      const found = await find(ctx, jwt, settings, version, texts);
      const ids: Record<string, string> = { version: found.versionId };
      for (const { locale, text } of texts) {
        const localization = found.localizations.get(locale) as { id: string; current: string };
        ids[locale] = localization.id;
        const where = `${settings.platform} ${found.versionString} (${locale})`;
        if (localization.current === text) {
          ctx.logger.info(`app-store: What's New on ${where} already matches, left as it is`);
          continue;
        }
        const path = `/v1/appStoreVersionLocalizations/${localization.id}`;
        // `whatsNew` is the only attribute ever sent.
        await call(ctx, jwt, "PATCH", path, {
          data: {
            type: "appStoreVersionLocalizations",
            id: localization.id,
            attributes: { whatsNew: text },
          },
        });
        ctx.logger.info(`app-store: set What's New on ${where}`);
      }
      return {
        links: [
          {
            label: "App Store Connect",
            url: `https://appstoreconnect.apple.com/apps/${settings.app_id}`,
          },
        ],
        ids,
      };
    },
  });
}

export const appStoreTarget = createAppStoreTarget();

/**
 * The bundle's App Store text in each language, the localization each goes to, and the store
 * version they belong to, each checked against the limit. The first language goes to `locale`,
 * else the locale the bundle records for it, else `en-US`; another language goes to the locale
 * the bundle records for it, and one with none is skipped with a note.
 */
async function readStoreText(
  dir: string,
  settings: Settings,
): Promise<{ version: string; texts: Localized[]; skipped: string[] }> {
  const { bundle, texts: read } = await readStoreTexts(dir, "appStore");
  const version = Object.hasOwn(settings.version_map, bundle.version)
    ? (settings.version_map[bundle.version] as string)
    : bundle.version;
  if (!VersionString.safeParse(version).success) {
    throw new Error(`The version ${JSON.stringify(version)} is not an App Store version string`);
  }
  if (!read.some((entry) => entry.first)) {
    throw new Error(
      "The bundle has no App Store text (outputs.store.appStore). Turn on the store output and generate again.",
    );
  }
  const texts: Localized[] = [];
  const skipped: string[] = [];
  for (const entry of read) {
    const locale = entry.first ? (settings.locale ?? entry.locale ?? DEFAULT_LOCALE) : entry.locale;
    if (locale === undefined) {
      skipped.push(
        `skip the ${entry.language} text: no App Store locale is set for it (outputs.store.locales.${entry.language}.app_store)`,
      );
      continue;
    }
    if (entry.text === "") throw new Error(`The bundle's App Store text (${entry.path}) is empty`);
    const length = graphemeLength(entry.text);
    if (length > STORE_LIMITS.app_store) {
      throw new Error(
        `The bundle's App Store text${entry.first ? "" : ` (${entry.path})`} is ${length} characters; What's New takes at most ${STORE_LIMITS.app_store}`,
      );
    }
    if (texts.some((other) => other.locale === locale)) {
      throw new Error(`Two of the bundle's languages are set to the App Store locale ${locale}`);
    }
    texts.push({ locale, text: entry.text });
  }
  return { version, texts, skipped };
}

/** The three values, or a message naming the variable that is missing. Never a value. */
function readCredentials(ctx: Ctx, settings: Settings): Credentials | string {
  const keyId = ctx.env(settings.key_id_env);
  const issuerId = ctx.env(settings.issuer_id_env);
  const privateKey = ctx.env(settings.private_key_env);
  const missing = [
    keyId ? undefined : settings.key_id_env,
    issuerId ? undefined : settings.issuer_id_env,
    privateKey ? undefined : settings.private_key_env,
  ].filter((name) => name !== undefined);
  if (missing.length > 0) return `set the ${missing.join(", ")} environment variable(s)`;
  return { keyId, issuerId, privateKey } as Credentials;
}

async function token(credentials: Credentials, now: () => number): Promise<string> {
  try {
    return await signToken({
      keyId: credentials.keyId,
      issuerId: credentials.issuerId,
      privateKeyPem: credentials.privateKey,
      now: now(),
    });
  } catch (error) {
    if (error instanceof KeyError) {
      throw new Error(`App Store Connect: the private key could not be read: ${error.message}`);
    }
    throw new Error("App Store Connect: the API token could not be signed");
  }
}

/** The bundle version's App Store version, if it is editable, and a localization per text. */
async function find(
  ctx: Ctx,
  jwt: string,
  settings: Settings,
  version: string,
  texts: readonly Localized[],
): Promise<Found> {
  const query = new URLSearchParams({
    "filter[platform]": settings.platform,
    "filter[versionString]": version,
    "fields[appStoreVersions]": "versionString,platform,appVersionState,appStoreState",
    limit: "10",
  });
  const app = encodeURIComponent(settings.app_id);
  const versions = parse(
    Versions,
    await call(ctx, jwt, "GET", `/v1/apps/${app}/appStoreVersions?${query}`),
    "the version list",
  ).data.filter(
    (entry) =>
      entry.attributes.versionString === version && entry.attributes.platform === settings.platform,
  );
  const named = `${settings.platform} version ${version}`;
  if (versions.length === 0) {
    throw new NotEditable(
      `App Store Connect has no ${named} for app ${settings.app_id}. Create the version in App Store Connect first: this target never creates one.`,
    );
  }
  const stateOf = (entry: (typeof versions)[number]) =>
    entry.attributes.appVersionState ?? entry.attributes.appStoreState ?? "UNKNOWN";
  const editable = versions.find((entry) => EDITABLE_STATES.has(stateOf(entry)));
  if (editable === undefined) {
    const states = [...new Set(versions.map(stateOf))].join(", ");
    throw new NotEditable(
      `the ${named} is ${states}, which cannot be edited. What's New is only set on a version that has not been submitted for review.`,
    );
  }
  if (!PathId.test(editable.id))
    throw new Error("App Store Connect sent a version id that is not plain");

  let path: string | undefined =
    `/v1/appStoreVersions/${editable.id}/appStoreVersionLocalizations?${new URLSearchParams({
      "fields[appStoreVersionLocalizations]": "locale,whatsNew",
      limit: "200",
    })}`;
  const wanted = new Set(texts.map((entry) => entry.locale));
  const localizations = new Map<string, { id: string; current: string }>();
  for (
    let page = 0;
    path !== undefined && page < MAX_PAGES && localizations.size < wanted.size;
    page++
  ) {
    const body = parse(Localizations, await call(ctx, jwt, "GET", path), "the localizations");
    for (const entry of body.data) {
      const locale = entry.attributes.locale;
      if (locale == null || !wanted.has(locale) || localizations.has(locale)) continue;
      if (!PathId.test(entry.id)) {
        throw new Error("App Store Connect sent a localization id that is not plain");
      }
      localizations.set(locale, {
        id: entry.id,
        current: (entry.attributes.whatsNew ?? "").trim(),
      });
    }
    path = nextPage(body.links?.next);
  }
  const missing = [...wanted].filter((locale) => !localizations.has(locale));
  if (missing.length > 0) {
    throw new NotEditable(
      `the ${named} has no ${missing.join(", ")} localization. Add it in App Store Connect, or set locale to one the version has.`,
    );
  }
  return {
    versionId: editable.id,
    versionString: version,
    state: stateOf(editable),
    localizations,
  };
}

/** A next-page link is followed only on the API's own origin. */
function nextPage(next: string | null | undefined): string | undefined {
  if (!next) return undefined;
  try {
    const url = new URL(next);
    return url.origin === API_ORIGIN ? url.pathname + url.search : undefined;
  } catch {
    return undefined;
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`App Store Connect sent ${what} in a shape not expected`);
  return result.data;
}

const HINTS: Record<number, string> = {
  401: ": check the key id, issuer id and private key",
  403: ": the API key's role may not edit this app's metadata (App Manager or Admin can)",
  404: ": check app_id",
  409: ": App Store Connect refused the change (the first version of an app has no What's New)",
};

/**
 * One request to the API. The token goes only to `API_ORIGIN`, a redirect fails, and an error
 * names the method, path and status, never the token or the response body.
 */
async function call(
  ctx: Ctx,
  jwt: string,
  method: "GET" | "PATCH",
  path: string,
  body?: object,
): Promise<unknown> {
  const url = new URL(path, API_ORIGIN);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${jwt}`,
    Accept: "application/json",
  };
  const init: RequestInit = { method, headers, redirect: "error", signal: ctx.signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await ctx.fetch(url, init);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    throw new Error(`App Store Connect ${method} ${url.pathname} could not be sent`);
  }
  if (!response.ok) {
    throw new Error(
      `App Store Connect ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`App Store Connect ${method} ${url.pathname} sent a body that is not JSON`);
  }
}
