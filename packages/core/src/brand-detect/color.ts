// SPDX-License-Identifier: Apache-2.0
// Color parsing for brand detection. Values come from files in the repository, which are
// untrusted text: anything that is not a plain color is answered with `undefined`.

export type Rgb = readonly [number, number, number];

/** WCAG AA for normal-size text. */
export const AA = 4.5;

const clamp = (value: number) => Math.min(255, Math.max(0, Math.round(value)));

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((channel) => clamp(channel).toString(16).padStart(2, "0")).join("")}`;
}

export function hexToRgb(hex: string): Rgb | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  const digits = match?.[1];
  if (digits === undefined) return undefined;
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = Math.min(1, Math.max(0, s));
  const light = Math.min(1, Math.max(0, l));
  if (sat === 0) return [light * 255, light * 255, light * 255];
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255];
}

export function rgbToHsl([r, g, b]: Rgb): { h: number; s: number; l: number } {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === red
      ? (green - blue) / d + (green < blue ? 6 : 0)
      : max === green
        ? (blue - red) / d + 2
        : (red - green) / d + 4;
  return { h: h * 60, s, l };
}

function oklchToRgb(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1,
    -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
    -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1,
  ];
  return linear.map((x) => {
    const v = Math.min(1, Math.max(0, x));
    return (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) * 255;
  }) as unknown as Rgb;
}

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;

/** A number, or a percentage of `whole`. */
function amount(part: string, whole: number): number | undefined {
  const match = new RegExp(`^(${NUMBER})(%)?$`).exec(part.trim());
  if (!match?.[1]) return undefined;
  const value = Number.parseFloat(match[1]);
  return match[2] ? (value / 100) * whole : value;
}

function hue(part: string): number | undefined {
  const match = new RegExp(`^(${NUMBER})(deg)?$`).exec(part.trim());
  return match?.[1] ? Number.parseFloat(match[1]) : undefined;
}

/** The parts of a color function's arguments, with any alpha dropped. */
function args(inner: string): string[] {
  const withoutAlpha = inner.split("/")[0] ?? "";
  return withoutAlpha
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000" };

/**
 * A CSS color as `#rrggbb`: hex (3, 4, 6 or 8 digits, alpha dropped), `rgb()`, `hsl()`,
 * `oklch()`, a bare `H S% L%` triplet as some themes store it, white or black. Anything
 * else, including references such as `var(--x)`, is `undefined`.
 */
export function parseColor(raw: string): string | undefined {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  if (value.length > 80) return undefined;
  if (Object.hasOwn(NAMED, value)) return NAMED[value];
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex !== undefined) {
    if (hex.length === 3) return toHex(hexToRgb(`#${hex}`) as Rgb);
    if (hex.length === 4) return toHex(hexToRgb(`#${hex.slice(0, 3)}`) as Rgb);
    if (hex.length === 6) return `#${hex}`;
    if (hex.length === 8) return `#${hex.slice(0, 6)}`;
    return undefined;
  }
  const fn = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(value);
  if (fn?.[1] && fn[2] !== undefined) {
    // A fourth part is the alpha of the comma form, `rgba(1, 2, 3, 0.5)`.
    const parts = args(fn[2]).slice(0, fn[2].includes(",") ? 3 : undefined);
    if (parts.length !== 3) return undefined;
    const [a, b, c] = parts as [string, string, string];
    if (fn[1].startsWith("rgb")) {
      const rgb = [amount(a, 255), amount(b, 255), amount(c, 255)];
      if (rgb.some((x) => x === undefined)) return undefined;
      return toHex(rgb as unknown as Rgb);
    }
    if (fn[1].startsWith("hsl")) return fromHsl(a, b, c);
    const l = amount(a, 1);
    const chroma = amount(b, 0.4);
    const h = hue(c);
    if (l === undefined || chroma === undefined || h === undefined) return undefined;
    return toHex(oklchToRgb(l, chroma, h));
  }
  const bare = value.split(/\s+/);
  if (bare.length === 3 && bare[1]?.endsWith("%") && bare[2]?.endsWith("%")) {
    return fromHsl(bare[0] as string, bare[1], bare[2]);
  }
  return undefined;
}

function fromHsl(h: string, s: string, l: string): string | undefined {
  const hueValue = hue(h);
  const sat = amount(s, 1);
  const light = amount(l, 1);
  if (hueValue === undefined || sat === undefined || light === undefined) return undefined;
  if (!s.trim().endsWith("%") || !l.trim().endsWith("%")) return undefined;
  return toHex(hslToRgb(hueValue, sat, light));
}

function luminance(hex: string): number {
  const rgb = hexToRgb(hex) ?? [0, 0, 0];
  const [r, g, b] = rgb.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two `#rrggbb` colors, 1 to 21. */
export function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Saturated enough, and neither near black nor near white, to stand for a brand. */
export function isColorful(hex: string): boolean {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  const { s, l } = rgbToHsl(rgb);
  return s >= 0.25 && l >= 0.12 && l <= 0.92;
}

/** Dark enough that white text on it meets AA. */
export function isDark(hex: string): boolean {
  return contrast(hex, "#ffffff") >= AA;
}

/** Light enough that near-black text on it meets AA. */
export function isLight(hex: string): boolean {
  return contrast(hex, "#111111") >= AA;
}

/** A very dark or very light color with a little of `base`'s hue. */
export function tint(base: string, tone: "dark" | "light"): string {
  const { h, s } = rgbToHsl(hexToRgb(base) ?? [0, 0, 0]);
  return tone === "dark"
    ? toHex(hslToRgb(h, Math.min(s, 0.35), 0.1))
    : toHex(hslToRgb(h, Math.min(s, 0.45), 0.97));
}
