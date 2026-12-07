// SPDX-License-Identifier: Apache-2.0
// Reads an image's width and height from its own header, so a template can draw a logo at its
// real proportions. Only the header is read; nothing is decoded. Every byte is untrusted, so each
// read is bounds-checked and anything unexpected gives undefined.

export interface ImageSize {
  width: number;
  height: number;
}

/** The size of a PNG, JPEG, GIF, WebP or SVG, or undefined when it cannot be read. */
export function imageSize(bytes: Uint8Array, type: string): ImageSize | undefined {
  const size =
    type === "image/svg+xml"
      ? svgSize(new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096)))
      : rasterSize(bytes);
  if (size === undefined) return undefined;
  const { width, height } = size;
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? size
    : undefined;
}

/** Width over height, or undefined when the size cannot be read. */
export function aspectOf(bytes: Uint8Array, type: string): number | undefined {
  const size = imageSize(bytes, type);
  return size === undefined ? undefined : size.width / size.height;
}

function svgSize(text: string): ImageSize | undefined {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (tag === undefined) return undefined;
  const attr = (pattern: RegExp) => pattern.exec(tag)?.[1];
  // An explicit width and height is the size the image is drawn at, so it wins over the viewBox.
  // Only plain numbers or pixels: a percentage says nothing about the shape.
  const length = (value: string | undefined) =>
    value !== undefined && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? Number.parseFloat(value) : NaN;
  const width = length(attr(/\swidth\s*=\s*["']([^"']{1,200})["']/i));
  const height = length(attr(/\sheight\s*=\s*["']([^"']{1,200})["']/i));
  if (!Number.isNaN(width) && !Number.isNaN(height)) return { width, height };
  const box = attr(/\sviewBox\s*=\s*["']([^"']{1,200})["']/i)
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  return box?.length === 4 ? { width: box[2] ?? 0, height: box[3] ?? 0 } : undefined;
}

function rasterSize(bytes: Uint8Array): ImageSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (offset: number, length: number) => offset >= 0 && offset + length <= bytes.length;
  const ascii = (offset: number, length: number) =>
    has(offset, length) ? String.fromCharCode(...bytes.subarray(offset, offset + length)) : "";

  // PNG: the IHDR chunk comes first.
  if (ascii(1, 3) === "PNG" && has(16, 8)) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // GIF: logical screen size, little-endian.
  if (ascii(0, 3) === "GIF" && has(6, 4)) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  // WebP: lossy, lossless or extended.
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8 " && has(26, 4)) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && has(21, 4)) {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X" && has(24, 6)) {
      const read24 = (offset: number) =>
        (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
      return { width: read24(24) + 1, height: read24(27) + 1 };
    }
    return undefined;
  }
  // JPEG: walk the segments to the first start-of-frame.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (has(offset, 4)) {
      if (bytes[offset] !== 0xff) return undefined;
      const marker = bytes[offset + 1] ?? 0;
      const length = view.getUint16(offset + 2);
      const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isFrame && has(offset + 5, 4)) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      if (length < 2) return undefined;
      offset += 2 + length;
    }
  }
  return undefined;
}
