// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { ReleaseBundle } from "@justshipped/sdk";
import { readBundle } from "./bundle";
import { safeJoin } from "./paths";

/** One language's store text, as a store target sends it. */
export interface StoreText {
  /** The bundle's language tag. */
  language: string;
  /** Whether it is the bundle's first language, whose files have the plain paths. */
  first: boolean;
  /** The store's locale code `outputs.store.locales` mapped the language to, when it did. */
  locale?: string | undefined;
  /** Bundle-relative path of the text file. */
  path: string;
  /** The file's text, trimmed. */
  text: string;
}

/**
 * Every language's App Store or Google Play text in a bundle: the first language's, then each
 * other one's in the order of `languages`. Each file is read only inside the bundle and through
 * no symlink. A language with no text for the store is left out.
 */
export async function readStoreTexts(
  dir: string,
  store: "appStore" | "play",
): Promise<{ bundle: ReleaseBundle; texts: StoreText[] }> {
  const bundle = await readBundle(dir);
  const [first] = bundle.languages;
  const entries: {
    language: string;
    first: boolean;
    file: { path: string; locale?: string | undefined };
  }[] = [];
  const own = bundle.outputs.store?.[store];
  if (own !== undefined) entries.push({ language: first ?? "", first: true, file: own });
  for (const language of bundle.languages.slice(1)) {
    const translation = Object.hasOwn(bundle.translations ?? {}, language)
      ? bundle.translations?.[language]
      : undefined;
    const file = translation?.outputs.store?.[store];
    if (file !== undefined) entries.push({ language, first: false, file });
  }
  const texts: StoreText[] = [];
  for (const entry of entries) {
    const path = safeJoin(dir, entry.file.path);
    const real = await realpath(path);
    if (relative(resolve(dir), path) !== relative(await realpath(dir), real)) {
      throw new Error(
        `Refusing the bundle's store text ${entry.file.path}: it passes through a symlink`,
      );
    }
    texts.push({
      language: entry.language,
      first: entry.first,
      ...(entry.file.locale === undefined ? {} : { locale: entry.file.locale }),
      path: entry.file.path,
      text: (await readFile(real, "utf8")).trim(),
    });
  }
  return { bundle, texts };
}
