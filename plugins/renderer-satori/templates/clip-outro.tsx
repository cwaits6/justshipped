// SPDX-License-Identifier: Apache-2.0
// The last frame of a short clip: where to get the new version.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-outro",
  width: 1080,
  height: 1920,
  fields: ["app", "version", "cta", "site"],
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

export default function ClipOutro({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  const padding = 96 * unit;
  const fit = fitText(
    [
      {
        text: fields.cta || `Get ${fields.app} ${fields.version}`,
        size: 96 * unit,
        lineHeight: 1.1,
        em: 0.62,
      },
      {
        text: fields.site,
        size: 48 * unit,
        lineHeight: 1.35,
        em: 0.58,
        gap: 56 * unit,
        fixed: true,
      },
    ],
    width - 2 * padding,
    // The logo above the words and the accent rule along the bottom.
    (height - 2 * padding - 24 * unit) * 0.94 - (brand.logo ? 216 * unit : 0),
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
        padding,
        // Paper on ink is the pair the brand keeps readable; the accent only draws a rule.
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        borderBottom: `${24 * unit}px solid ${brand.colors.accent}`,
        fontFamily: brand.fonts.body,
        textAlign: "center",
      }}
    >
      {brand.logo ? (
        <img
          src={brand.logo}
          alt=""
          style={{ height: 160 * unit, marginBottom: 56 * unit, objectFit: "contain" }}
        />
      ) : null}
      <div
        data-field="cta"
        style={{
          display: "block",
          fontSize: 96 * unit * fit.scale,
          lineHeight: 1.1,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
          wordBreak: "break-word",
        }}
      >
        {fit.texts[0]}
      </div>
      {fields.site ? (
        <div
          data-field="site"
          style={{
            display: "flex",
            marginTop: 56 * unit,
            fontSize: 48 * unit,
            wordBreak: "break-word",
          }}
        >
          {fields.site}
        </div>
      ) : null}
    </div>
  );
}
