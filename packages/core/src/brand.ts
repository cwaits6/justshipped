// SPDX-License-Identifier: Apache-2.0

/**
 * Just Shipped's own look. `brand/BRAND.md` is the source of truth; `brand.test.ts`
 * fails if these values drift from it. Change the palette there first, then here.
 * An app's own `brand` config always replaces these in that app's output.
 */
export const brand = {
  colors: {
    ink: "#101214",
    paper: "#f5f6f7",
    mint: "#3ee08f",
    deepMint: "#0a7f4a",
  },
  fonts: {
    mono: { family: "JetBrains Mono", fallback: "ui-monospace, SFMono-Regular, Menlo, monospace" },
    body: { family: "Inter", fallback: "system-ui, sans-serif" },
  },
} as const;
