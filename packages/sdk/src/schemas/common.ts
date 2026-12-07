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
