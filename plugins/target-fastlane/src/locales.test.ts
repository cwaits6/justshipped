// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { defaultLocale } from "./locales";

describe("defaultLocale", () => {
  it.each([
    ["en", "en-US", "en-US"],
    ["en-GB", "en-GB", "en-GB"],
    ["en-IN", "en-US", "en-IN"],
    ["de", "de-DE", "de-DE"],
    ["fr", "fr-FR", "fr-FR"],
    ["fr-CA", "fr-CA", "fr-CA"],
    ["es", "es-ES", "es-ES"],
    ["es-MX", "es-MX", "es-ES"],
    ["ja", "ja", "ja-JP"],
    ["ko", "ko", "ko-KR"],
    ["pt", "pt-BR", "pt-BR"],
    ["pt-PT", "pt-PT", "pt-PT"],
    ["zh-Hans", "zh-Hans", "zh-CN"],
    ["zh-Hant", "zh-Hant", "zh-TW"],
    ["zh-TW", "zh-Hant", "zh-TW"],
    ["he", "he", "iw-IL"],
    ["nb", "no", "no-NO"],
    ["sv", "sv", "sv-SE"],
    ["it", "it", "it-IT"],
    ["nl", "nl-NL", "nl-NL"],
    ["de_DE", "de-DE", "de-DE"],
  ])("maps %s to %s on the App Store and %s on Google Play", (tag, appStore, play) => {
    expect(defaultLocale("app_store", tag)).toBe(appStore);
    expect(defaultLocale("play", tag)).toBe(play);
  });

  it("has no code for a language a store does not list", () => {
    expect(defaultLocale("app_store", "af")).toBeUndefined();
    expect(defaultLocale("play", "tlh")).toBeUndefined();
  });
});
