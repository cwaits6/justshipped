// SPDX-License-Identifier: Apache-2.0
// The first frame of a short clip: the app, the version and a headline, large and centered.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-title",
  width: 1080,
  height: 1920,
  fields: ["app", "version", "title"],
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

export default function ClipTitle({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  const tall = height > width * 1.2;
  const padding = 96 * unit;
  const inner = width - 2 * padding;
  // The name sits beside the logo, so it is given half the row when there is one.
  const nameWidth = brand.logo ? inner / 2 : inner;
  const nameRow = Math.max(
    brand.logo ? 96 * unit : 0,
    fields.app ? lineCount(fields.app, 56 * unit, 0.62, nameWidth) * 56 * unit * 1.35 : 0,
  );
  const fit = fitText(
    [
      {
        text: fields.title || "What's new",
        size: (tall ? 132 : 112) * unit,
        lineHeight: 1.05,
        em: 0.62,
      },
      {
        text: fields.version,
        size: 48 * unit,
        lineHeight: 1.35,
        em: 0.62,
        // The pill's margin, padding and border.
        gap: 96 * unit,
        width: inner - 72 * unit,
        fixed: true,
      },
    ],
    inner,
    (height - 2 * padding) * 0.94 - nameRow - 48 * unit,
  );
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
      <div style={{ display: "flex", alignItems: "center", marginBottom: 48 * unit }}>
        {brand.logo ? (
          <img
            src={brand.logo}
            alt=""
            style={{ height: 96 * unit, marginRight: 32 * unit, objectFit: "contain" }}
          />
        ) : null}
        <div
          data-field="app"
          style={{
            display: "block",
            fontSize: 56 * unit,
            fontWeight: 700,
            color: brand.colors.accent,
            fontFamily: brand.fonts.heading,
            wordBreak: "break-word",
          }}
        >
          {fields.app}
        </div>
      </div>
      <div
        data-field="title"
        style={{
          display: "block",
          fontSize: (tall ? 132 : 112) * unit * fit.scale,
          lineHeight: 1.05,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
          wordBreak: "break-word",
        }}
      >
        {fit.texts[0]}
      </div>
      <div
        data-field="version"
        style={{
          display: "flex",
          marginTop: 56 * unit,
          alignSelf: "flex-start",
          padding: `${16 * unit}px ${32 * unit}px`,
          borderRadius: 999,
          border: `${4 * unit}px solid ${brand.colors.accent}`,
          fontSize: 48 * unit,
          fontFamily: brand.fonts.heading,
        }}
      >
        {fields.version}
      </div>
    </div>
  );
}
