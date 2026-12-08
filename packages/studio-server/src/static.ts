// SPDX-License-Identifier: Apache-2.0

const TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
};

export function contentType(path: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  return Object.hasOwn(TYPES, ext) ? (TYPES[ext] as string) : "application/octet-stream";
}

export type Assets = Readonly<Record<string, Uint8Array | string>>;

function body(content: Uint8Array | string): Uint8Array<ArrayBuffer> {
  return typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
}

/** The asset at `pathname`, or `index.html` for any other path so the UI's own views load. */
export function serveAsset(assets: Assets, pathname: string): Response | undefined {
  let key: string;
  try {
    key = decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    key = "";
  }
  const name = key !== "" && Object.hasOwn(assets, key) ? key : "index.html";
  if (!Object.hasOwn(assets, name)) return undefined;
  return new Response(body(assets[name] as Uint8Array | string), {
    headers: {
      "content-type": contentType(name),
      "x-content-type-options": "nosniff",
      // index.html names hashed files, so it must not be kept past a new build.
      "cache-control": name === "index.html" ? "no-cache" : "public, max-age=3600",
    },
  });
}
