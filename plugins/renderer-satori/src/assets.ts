// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { fontsBase64, resvgWasmBase64, templateSources } from "./assets.generated";

/**
 * Everything the renderer loads at run time comes from bytes in the generated module, never
 * from a file next to the program, so it works the same inside a single-file executable.
 */

export interface FontAsset {
  name: string;
  weight: 400 | 700;
  style: "normal";
  data: Uint8Array;
}

function decode(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

let wasm: Uint8Array | undefined;
export function resvgWasm(): Uint8Array {
  wasm ??= decode(resvgWasmBase64);
  return wasm;
}

let decodedFonts: FontAsset[] | undefined;
export function fonts(): FontAsset[] {
  decodedFonts ??= [
    { name: "Inter", weight: 400, style: "normal", data: decode(fontsBase64["Inter-Regular"]) },
    { name: "Inter", weight: 700, style: "normal", data: decode(fontsBase64["Inter-Bold"]) },
    {
      name: "JetBrains Mono",
      weight: 400,
      style: "normal",
      data: decode(fontsBase64["JetBrainsMono-Regular"]),
    },
    {
      name: "JetBrains Mono",
      weight: 700,
      style: "normal",
      data: decode(fontsBase64["JetBrainsMono-Bold"]),
    },
  ];
  return decodedFonts;
}

export const defaultTemplateSources: Readonly<Record<string, string>> = templateSources;
