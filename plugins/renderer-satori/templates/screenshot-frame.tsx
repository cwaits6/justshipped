// SPDX-License-Identifier: Apache-2.0
export const meta = {
  id: "screenshot-frame",
  width: 1280,
  height: 800,
  fields: ["image", "caption"],
};

// Words are never cut off with "…": the text is sized to fit instead. Each sized block starts at
// its full size and they shrink together until the estimated lines fit the room left. The
// estimate is conservative: a letter counts as `em` of the font size (a full em for CJK and
// emoji) and words wrap whole. Text stops shrinking at MIN_SCALE of its full size; only past that,
// for absurd lengths, are whole words left off the end of the longest block, with no ellipsis.
const MIN_SCALE = 0.4;
// No frame holds this much text even at MIN_SCALE, so longer text is cut at a word before it is
// measured: the words past it would be left off anyway, and measuring stays quick.
const MAX_TEXT = 20000;

let segmenter: { segment(text: string): Iterable<{ segment: string }> } | null | undefined;
function letters(text) {
  if (segmenter === undefined) {
    segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter() : null;
  }
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
}

// The text, cut to MAX_TEXT at a word, and its words with their narrow and wide letters counted.
function measure(value) {
  let text = String(value ?? "");
  if (text.length > MAX_TEXT) {
    const cut = text.lastIndexOf(" ", MAX_TEXT);
    text = cut > 0 ? text.slice(0, cut) : Array.from(text).slice(0, MAX_TEXT).join("");
  }
  const words = [];
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    let wide = 0;
    let narrow = 0;
    for (const letter of letters(word)) {
      if ((letter.codePointAt(0) ?? 0) >= 0x2e80) wide++;
      else narrow++;
    }
    words.push({ word, wide, narrow });
  }
  return { text, words };
}

// Lines the first `count` words take at `size`, wrapped whole unless a word is wider than a line.
function lineCount(words, size, em, width, count = words.length) {
  const space = size * em;
  let lines = 0;
  let x = 0;
  for (let i = 0; i < count; i++) {
    const w = words[i].wide * size + words[i].narrow * space;
    if (lines > 0 && x + space + w <= width) {
      x += space + w;
      continue;
    }
    const rows = Math.max(1, Math.ceil(w / width));
    lines += rows;
    x = w - (rows - 1) * width;
  }
  return lines;
}

// blocks: { text, size, lineHeight, em, gap?, width?, fixed? }; `fixed` blocks keep their size.
function fitText(blocks, width, height) {
  const list = blocks.map((block) => ({ ...block, ...measure(block.text) }));
  const kept = list.map((block) => block.words.length);
  const used = (scale) =>
    list.reduce((sum, block, i) => {
      if (kept[i] === 0) return sum;
      const size = block.size * (block.fixed ? 1 : scale);
      const lines = lineCount(block.words, size, block.em, block.width ?? width, kept[i]);
      return sum + (block.gap ?? 0) + lines * size * block.lineHeight;
    }, 0);
  const shown = () =>
    list.map((block, i) =>
      kept[i] === block.words.length
        ? block.text
        : block.words
            .slice(0, kept[i])
            .map((entry) => entry.word)
            .join(" "),
    );
  for (let step = 50; step >= MIN_SCALE * 50; step--) {
    if (used(step / 50) <= height) return { scale: step / 50, texts: shown() };
  }
  // The last resort: the most words of the longest block that fit, found by halving, then the next.
  const order = list
    .map((_, i) => i)
    .filter((i) => !list[i].fixed && kept[i] > 0)
    .sort((a, b) => kept[b] - kept[a]);
  for (const i of order) {
    if (used(MIN_SCALE) <= height) break;
    let low = 1;
    let high = kept[i];
    while (low < high) {
      kept[i] = Math.ceil((low + high) / 2);
      if (used(MIN_SCALE) <= height) low = kept[i];
      else high = kept[i] - 1;
    }
    kept[i] = low;
  }
  return { scale: MIN_SCALE, texts: shown() };
}

// `image` must be a data URL: the renderer refuses anything it would have to fetch.
export default function ScreenshotFrame({ fields, brand, width, height }) {
  // The caption may take up to a quarter of the frame; the screenshot keeps the rest.
  const fit = fitText(
    [{ text: fields.caption, size: 32, lineHeight: 1.3, em: 0.58 }],
    width - 2 * 56,
    (height - 2 * 56) * 0.25 - 28,
  );
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 56,
        overflow: "hidden",
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          flex: 1,
          width: "100%",
          overflow: "hidden",
          borderRadius: 20,
          border: `4px solid ${brand.colors.accent}`,
        }}
      >
        {fields.image ? (
          <img
            src={fields.image}
            alt=""
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : null}
      </div>
      {fields.caption ? (
        <div
          style={{
            display: "block",
            flexShrink: 0,
            marginTop: 28,
            fontSize: 32 * fit.scale,
            lineHeight: 1.3,
            textAlign: "center",
            wordBreak: "break-word",
          }}
        >
          {fit.texts[0]}
        </div>
      ) : null}
    </div>
  );
}
