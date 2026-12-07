// SPDX-License-Identifier: Apache-2.0
// One item of a short clip: its place in the list, its title and a supporting line.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-item",
  width: 1080,
  height: 1920,
  fields: ["title", "summary", "position", "app"],
  responsive: true,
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

export default function ClipItem({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  const tall = height > width * 1.2;
  const padding = 96 * unit;
  const fit = fitText(
    [
      { text: fields.title, size: (tall ? 104 : 88) * unit, lineHeight: 1.08, em: 0.62 },
      {
        text: fields.summary,
        size: (tall ? 52 : 44) * unit,
        lineHeight: 1.3,
        em: 0.58,
        gap: 48 * unit,
      },
      {
        text: fields.position,
        size: 44 * unit,
        lineHeight: 1.35,
        em: 0.62,
        gap: 32 * unit,
        fixed: true,
      },
      {
        text: fields.app,
        size: 36 * unit,
        lineHeight: 1.35,
        em: 0.62,
        gap: 72 * unit,
        fixed: true,
      },
    ],
    width - 2 * padding,
    // The accent rule above the text, and a margin for the estimate.
    (height - 2 * padding) * 0.94 - 68 * unit,
  );
  const [title, summary] = fit.texts;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding,
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          flexShrink: 0,
          width: 160 * unit,
          height: 12 * unit,
          marginBottom: 56 * unit,
          borderRadius: 999,
          backgroundColor: brand.colors.accent,
        }}
      />
      {fields.position ? (
        <div
          data-field="position"
          style={{
            display: "flex",
            marginBottom: 32 * unit,
            fontSize: 44 * unit,
            color: brand.colors.accent,
            fontFamily: brand.fonts.heading,
          }}
        >
          {fields.position}
        </div>
      ) : null}
      <div
        data-field="title"
        style={{
          display: "block",
          fontSize: (tall ? 104 : 88) * unit * fit.scale,
          lineHeight: 1.08,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
          wordBreak: "break-word",
        }}
      >
        {title}
      </div>
      {summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            marginTop: 48 * unit,
            fontSize: (tall ? 52 : 44) * unit * fit.scale,
            lineHeight: 1.3,
            opacity: 0.85,
            wordBreak: "break-word",
          }}
        >
          {summary}
        </div>
      ) : null}
      {fields.app ? (
        <div
          data-field="app"
          style={{
            display: "flex",
            marginTop: 72 * unit,
            fontSize: 36 * unit,
            opacity: 0.7,
            fontFamily: brand.fonts.heading,
          }}
        >
          {fields.app}
        </div>
      ) : null}
    </div>
  );
}
