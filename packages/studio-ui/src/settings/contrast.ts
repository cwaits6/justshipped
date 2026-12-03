// SPDX-License-Identifier: Apache-2.0
// WCAG 2 contrast for the brand colors. Defaults are the palette in brand/BRAND.md.

export const DEFAULT_COLORS = {
  ink: "#101214",
  paper: "#f5f6f7",
  accent: "#3ee08f",
  primary: "#3ee08f",
} as const;

export type BrandColors = Partial<Record<keyof typeof DEFAULT_COLORS, string>>;

/** WCAG AA for normal-size text. */
export const AA = 4.5;

function channels(hex: string): [number, number, number] | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  const digits = match?.[1];
  if (digits === undefined) return undefined;
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance(hex: string): number | undefined {
  const rgb = channels(hex);
  if (!rgb) return undefined;
  const [r, g, b] = rgb.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast ratio of two hex colors, 1 to 21. `undefined` when either is not a hex color. */
export function contrastRatio(a: string, b: string): number | undefined {
  const first = luminance(a);
  const second = luminance(b);
  if (first === undefined || second === undefined) return undefined;
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const PAIRS = [
  { key: "paper", name: "Paper (text)" },
  { key: "accent", name: "Accent" },
  { key: "primary", name: "Primary" },
] as const;

/** One line per color that is too hard to read on the ink background. Unset colors use the defaults. */
export function brandWarnings(colors: BrandColors): string[] {
  const ink = colors.ink || DEFAULT_COLORS.ink;
  const warnings: string[] = [];
  for (const { key, name } of PAIRS) {
    const ratio = contrastRatio(colors[key] || DEFAULT_COLORS[key], ink);
    if (ratio !== undefined && ratio < AA) {
      warnings.push(
        `${name} on ink has a contrast of ${ratio.toFixed(1)}:1. WCAG AA needs at least ${AA}:1 for text.`,
      );
    }
  }
  return warnings;
}
