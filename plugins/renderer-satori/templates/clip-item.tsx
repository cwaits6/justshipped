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

function letters(text) {
  return typeof Intl !== "undefined" && Intl.Segmenter
    ? Array.from(new Intl.Segmenter().segment(text), (part) => part.segment)
    : Array.from(text);
}

function lineCount(text, size, em, width) {
  const space = size * em;
  let lines = 0;
  let x = 0;
  for (const word of String(text).split(/\s+/)) {
    if (!word) continue;
    let w = 0;
    for (const letter of letters(word)) w += (letter.codePointAt(0) ?? 0) >= 0x2e80 ? size : space;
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
  const used = (list, scale) =>
    list.reduce((sum, block) => {
      if (!block.text) return sum;
      const size = block.size * (block.fixed ? 1 : scale);
      const lines = lineCount(block.text, size, block.em, block.width ?? width);
      return sum + (block.gap ?? 0) + lines * size * block.lineHeight;
    }, 0);
  for (let step = 50; step >= MIN_SCALE * 50; step--) {
    if (used(blocks, step / 50) <= height) {
      return { scale: step / 50, texts: blocks.map((block) => block.text) };
    }
  }
  const list = blocks.map((block) => ({ ...block, words: String(block.text).split(/\s+/) }));
  const sized = list.filter((block) => !block.fixed && block.text);
  while (used(list, MIN_SCALE) > height) {
    const longest = sized.reduce((a, b) => (b.words.length > a.words.length ? b : a), sized[0]);
    if (!longest || longest.words.length <= 1) break;
    longest.words.pop();
    longest.text = longest.words.join(" ");
  }
  return { scale: MIN_SCALE, texts: list.map((block) => block.text) };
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
