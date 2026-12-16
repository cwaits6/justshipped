// SPDX-License-Identifier: Apache-2.0

export type Store = "app_store" | "play";

/** fastlane deliver's "Available language codes" (https://docs.fastlane.tools/actions/deliver/). */
export const APP_STORE_LOCALES = [
  "ar-SA",
  "bn-BD",
  "ca",
  "cs",
  "da",
  "de-DE",
  "el",
  "en-AU",
  "en-CA",
  "en-GB",
  "en-US",
  "es-ES",
  "es-MX",
  "fi",
  "fr-CA",
  "fr-FR",
  "gu-IN",
  "he",
  "hi",
  "hr",
  "hu",
  "id",
  "it",
  "ja",
  "kn-IN",
  "ko",
  "ml-IN",
  "mr-IN",
  "ms",
  "nl-NL",
  "no",
  "or-IN",
  "pa-IN",
  "pl",
  "pt-BR",
  "pt-PT",
  "ro",
  "ru",
  "sk",
  "sl-SI",
  "sv",
  "ta-IN",
  "te-IN",
  "th",
  "tr",
  "uk",
  "ur-PK",
  "vi",
  "zh-Hans",
  "zh-Hant",
] as const;

/** Google Play's language codes (https://support.google.com/googleplay/android-developer/answer/9844778). */
export const PLAY_LOCALES = [
  "af",
  "sq",
  "am",
  "ar",
  "hy-AM",
  "az-AZ",
  "bn-BD",
  "eu-ES",
  "be",
  "bg",
  "my-MM",
  "ca",
  "zh-HK",
  "zh-CN",
  "zh-TW",
  "hr",
  "cs-CZ",
  "da-DK",
  "nl-NL",
  "en-AU",
  "en-CA",
  "en-US",
  "en-GB",
  "en-IN",
  "en-SG",
  "en-ZA",
  "et",
  "fil",
  "fi-FI",
  "fr-CA",
  "fr-FR",
  "gl-ES",
  "ka-GE",
  "de-DE",
  "el-GR",
  "gu",
  "iw-IL",
  "hi-IN",
  "hu-HU",
  "is-IS",
  "id",
  "it-IT",
  "ja-JP",
  "kn-IN",
  "kk",
  "km-KH",
  "ko-KR",
  "ky-KG",
  "lo-LA",
  "lv",
  "lt",
  "mk-MK",
  "ms-MY",
  "ms",
  "ml-IN",
  "mr-IN",
  "mn-MN",
  "ne-NP",
  "no-NO",
  "fa",
  "fa-AE",
  "fa-AF",
  "fa-IR",
  "pl-PL",
  "pt-BR",
  "pt-PT",
  "pa",
  "ro",
  "rm",
  "ru-RU",
  "sr",
  "si-LK",
  "sk",
  "sl",
  "es-419",
  "es-ES",
  "es-US",
  "sw",
  "sv-SE",
  "ta-IN",
  "te-IN",
  "th",
  "tr-TR",
  "uk",
  "ur",
  "vi",
] as const;

/**
 * Where a language has more than one code, or a code under another name, the one it gets when
 * the config names none. Keys are lower case; anything else falls back to the store's only code
 * for the base language.
 */
const PREFERRED: Record<Store, Record<string, string>> = {
  app_store: {
    en: "en-US",
    es: "es-ES",
    fr: "fr-FR",
    pt: "pt-BR",
    zh: "zh-Hans",
    "zh-cn": "zh-Hans",
    "zh-sg": "zh-Hans",
    "zh-tw": "zh-Hant",
    "zh-hk": "zh-Hant",
    iw: "he",
    nb: "no",
    nn: "no",
  },
  play: {
    en: "en-US",
    es: "es-ES",
    fr: "fr-FR",
    pt: "pt-BR",
    zh: "zh-CN",
    "zh-hans": "zh-CN",
    "zh-hant": "zh-TW",
    he: "iw-IL",
    iw: "iw-IL",
    nb: "no-NO",
    nn: "no-NO",
    no: "no-NO",
    fa: "fa",
    ms: "ms",
  },
};

const LISTS: Record<Store, readonly string[]> = {
  app_store: APP_STORE_LOCALES,
  play: PLAY_LOCALES,
};

/** The store's own spelling of `code` when its list has it, compared without case; else undefined. */
export function listedLocale(store: Store, code: string): string | undefined {
  const lower = code.toLowerCase();
  return LISTS[store].find((listed) => listed.toLowerCase() === lower);
}

/**
 * The store's code for a bundle language tag, or undefined when there is no sensible one:
 * the tag itself when the store lists it, then its language and script, then its language.
 */
export function defaultLocale(store: Store, tag: string): string | undefined {
  const list = LISTS[store];
  const parts = tag.split(/[-_]/).filter((part) => part !== "");
  const candidates = [parts.join("-"), parts.slice(0, 2).join("-"), parts[0] ?? ""];
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (lower === "") continue;
    const listed = list.find((code) => code.toLowerCase() === lower);
    if (listed !== undefined) return listed;
    const preferred = PREFERRED[store][lower];
    if (preferred !== undefined) return preferred;
  }
  const base = (parts[0] ?? "").toLowerCase();
  const same = list.filter((code) => code.split("-")[0]?.toLowerCase() === base);
  return same.length === 1 ? same[0] : undefined;
}
