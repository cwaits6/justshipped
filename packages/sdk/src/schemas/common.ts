// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** The NAME of an environment variable. Secrets are never written as values. */
export const EnvVarName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be the name of an environment variable, not its value");

export const Importance = z.number().int().min(1).max(5);

/**
 * An analytics event name from the config (`streak_level_up`, `$pageview`): it is sent to the
 * analytics tool as a query parameter, so it is kept to a plain, printable shape.
 */
export const AnalyticsEventName = z
  .string()
  .regex(
    /^[A-Za-z0-9_$][A-Za-z0-9 _$.:/-]{0,199}$/,
    "must be an event name of letters, digits, spaces and _ $ . : / - (at most 200 characters)",
  );

export const HexColor = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "must be a hex color");

/**
 * A language tag such as `en`, `fr` or `pt-BR`. It names a folder in the bundle (`fr/`), so it
 * is a lowercase primary subtag of two or three letters and optional subtags, nothing else.
 */
export const LanguageTag = z
  .string()
  .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, "must be a language tag such as en, fr or pt-BR");

/** A store's locale code, such as `fr-FR`. */
export const LocaleCode = z
  .string()
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, "must be a locale such as fr-FR");

/**
 * A short id for a part of the app (`streaks`, `reminders`, `billing`), from `app.areas`. It
 * reaches `whats-new.json`, where a host page matches it, so it is kept to lowercase letters,
 * digits, `-` and `_`.
 */
export const AreaId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,39}$/,
    "must be an area id of lowercase letters, digits, - and _ (at most 40 characters)",
  );

/**
 * A short id for a kind of person who uses the app (`coach`, `member`), from
 * `app.areas.<id>.roles`. It reaches `whats-new.json`, where a host page matches it, so it is
 * kept to lowercase letters, digits, `-` and `_`, as an area id.
 */
export const RoleId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,39}$/,
    "must be a role id of lowercase letters, digits, - and _ (at most 40 characters)",
  );

/** The characters and length of a model id. `reportedModelId` checks more. */
export const MODEL_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,79}$/;
const CREDENTIAL_START =
  /^(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|glpat|xox[abp]|key|token|secret|bearer|basic)[-_:]/i;
/** A model id is short words and numbers between separators: a long unbroken run is not one. */
const UNBROKEN_RUN = /[A-Za-z0-9]{24,}/;

/**
 * `value` when it is shaped like a model id (`claude-sonnet-5-5`, `gpt-6.2-sol`,
 * `vendor/name:tag`), else `undefined`. An email address, a name with spaces, anything that
 * starts like a credential or holds a long unbroken run of letters and digits is refused, so a
 * provider's output can name its model without carrying anything else into a bundle.
 */
export function reportedModelId(value: unknown): string | undefined {
  if (typeof value !== "string" || !MODEL_ID_SHAPE.test(value)) return undefined;
  if (CREDENTIAL_START.test(value) || UNBROKEN_RUN.test(value)) return undefined;
  return value;
}

/** A model id as `release.json` records one a provider reported. */
export const ReportedModelId = z
  .string()
  .regex(MODEL_ID_SHAPE)
  .refine((value) => reportedModelId(value) !== undefined, "must be shaped like a model id");

/**
 * The id of one app in a config's `apps:` list (`pebble-web`). It names the app's bundle folder
 * and is meant to name a branch later, so it is lowercase letters, digits, `-` and `_`, starting
 * with a letter or digit: no separator, no `.`, no `..`, no leading dot.
 */
export const AppId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,63}$/,
    "must be an app id of lowercase letters, digits, - and _ such as pebble-web (at most 64 characters, starting with a letter or digit)",
  );
