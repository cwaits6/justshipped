// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { brand as defaultBrand } from "@justshipped/core";
import type { BrandConfig } from "@justshipped/sdk";
import type { z } from "zod";
import { aspectOf } from "./image-size";
import { confinedPath } from "./paths";
import type { TemplateBrand } from "./template";

export type BrandSettings = z.infer<typeof BrandConfig>;

export interface BrandFont {
  name: string;
  weight: 400;
  style: "normal";
  data: Uint8Array;
}

export interface ResolvedBrand {
  /** What templates receive. */
  props: TemplateBrand;
  /** The app's own font files, ahead of the vendored ones in Satori's font list. */
  fonts: BrandFont[];
  /** `brand.fonts.fallback`, after the vendored fonts: tried for characters the others lack. */
  fallback: BrandFont[];
  hash: string;
}

const LOGO_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Just Shipped's own look, with whatever the app's `brand` config sets laid over it. */
export async function resolveBrand(
  cwd: string,
  config: BrandSettings = {},
): Promise<ResolvedBrand> {
  const accent = config.colors?.accent ?? config.colors?.primary ?? defaultBrand.colors.mint;
  const props: TemplateBrand = {
    colors: {
      ink: config.colors?.ink ?? defaultBrand.colors.ink,
      paper: config.colors?.paper ?? defaultBrand.colors.paper,
      accent,
      primary: config.colors?.primary ?? accent,
    },
    fonts: { heading: defaultBrand.fonts.mono.family, body: defaultBrand.fonts.body.family },
  };
  const fonts: BrandFont[] = [];
  const fontHashes: Record<string, string> = {};
  for (const role of ["heading", "body"] as const) {
    const font = config.fonts?.[role];
    if (!font) continue;
    // Satori reads TTF, OTF and WOFF, not WOFF2.
    if (!/\.(ttf|otf|woff)$/i.test(font.file)) {
      throw new Error(`Brand ${role} font must be a .ttf, .otf or .woff file: ${font.file}`);
    }
    const data = new Uint8Array(
      await readFile(await confinedPath(cwd, font.file, `Brand ${role} font`)),
    );
    fonts.push({ name: font.name, weight: 400, style: "normal", data });
    fontHashes[role] = await sha256(data);
    props.fonts[role] = font.name;
  }
  // Fonts for characters the others lack, such as another script's, tried after them in order.
  const fallback: BrandFont[] = [];
  const fallbackHashes: [string, string][] = [];
  for (const [index, font] of (config.fonts?.fallback ?? []).entries()) {
    const what = `Brand fallback font ${index + 1}`;
    if (!/\.(ttf|otf|woff)$/i.test(font.file)) {
      throw new Error(`${what} must be a .ttf, .otf or .woff file: ${font.file}`);
    }
    const data = new Uint8Array(await readFile(await confinedPath(cwd, font.file, what)));
    fallback.push({ name: font.name, weight: 400, style: "normal", data });
    fallbackHashes.push([font.name, await sha256(data)]);
  }
  let logoHash: string | null = null;
  if (config.logo !== undefined) {
    const type = LOGO_TYPES[extname(config.logo).toLowerCase()];
    if (!type) throw new Error(`Brand logo must be a PNG, JPEG, GIF, WebP or SVG: ${config.logo}`);
    const bytes = await readFile(await confinedPath(cwd, config.logo, "Brand logo"));
    props.logo = `data:${type};base64,${bytes.toString("base64")}`;
    const aspect = aspectOf(new Uint8Array(bytes), type);
    if (aspect !== undefined) props.logoAspect = aspect;
    logoHash = await sha256(new Uint8Array(bytes));
  }
  const canonical = JSON.stringify({
    colors: [props.colors.ink, props.colors.paper, props.colors.accent, props.colors.primary],
    fonts: [
      [props.fonts.heading, fontHashes.heading ?? null],
      [props.fonts.body, fontHashes.body ?? null],
    ],
    logo: logoHash,
    // Only when set, so a brand without fallback fonts keeps the hash it had.
    ...(fallbackHashes.length === 0 ? {} : { fallback: fallbackHashes }),
  });
  return { props, fonts, fallback, hash: await sha256(new TextEncoder().encode(canonical)) };
}
