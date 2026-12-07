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
