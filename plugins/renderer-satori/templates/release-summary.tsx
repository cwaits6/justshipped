// SPDX-License-Identifier: Apache-2.0
// A release at a glance: the version and up to three items, in one of three layouts
// (`fields.variant`):
//   list      - the version beside (or above) a numbered list; the default.
//   spotlight - one item as the headline, the others listed small under "Also new".
//   cards     - each item on a card of its own, in a row when wide and stacked when not.
// With no items it shows the title and summary instead, so it works with the fields any job
// carries. `fields.emphasis` is `bold` (accent-heavy) or `quiet` (the default). Text a person
// can edit carries `data-field`, so a preview can tell where it was drawn. With a `backdrop`
// picture, it fills the image behind everything under a veil of the ink background, strong
// enough that every word keeps WCAG AA contrast; without one nothing changes.
export const meta = {
  id: "release-summary",
  width: 1200,
  height: 675,
  fields: ["version", "item1", "item2", "item3", "title", "summary", "app", "variant", "emphasis"],
  // Reads `width` and `height` and lays itself out for them: drawn at each platform's size.
  responsive: true,
  variants: ["list", "spotlight", "cards"],
};

/** A hex color with an alpha, for tints of the brand's colors. */
function tint(hex, alpha) {
  let digits = String(hex).replace("#", "");
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(digits)) return hex;
  const value = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return `#${digits}${value.toString(16).padStart(2, "0")}`;
}

/** A hex color's sRGB channels, 0 to 255. */
function rgb(hex) {
  let digits = String(hex).replace("#", "");
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join("");
  if (!/^[0-9a-fA-F]{6}/.test(digits)) return [0, 0, 0];
  return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16));
}

/** `top` at `alpha` laid over `under`, as a renderer blends them. */
function over(top, alpha, under) {
  return top.map((channel, index) => channel * alpha + under[index] * (1 - alpha));
}

/** WCAG relative luminance. */
function luminance(color) {
  const [r, g, b] = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * The least opacity of `base` laid over a picture that keeps every text color (`[hex, alpha]`,
 * blended as it is drawn) at WCAG AA, 4.5:1, or at the contrast it already has on plain `base`
 * when that is lower. Pure black and pure white are the worst pictures, so any picture passes.
 */
function veilFor(base, texts) {
  const plain = rgb(base);
  for (let alpha = 0.5; alpha < 0.97; alpha += 0.01) {
    const passes = [
      [0, 0, 0],
      [255, 255, 255],
    ].every((picture) => {
      const under = over(plain, alpha, picture);
      return texts.every(([color, opacity]) => {
        const text = rgb(color);
        const wanted = Math.min(4.5, contrast(over(text, opacity, plain), plain));
        return contrast(over(text, opacity, under), under) >= wanted - 0.01;
      });
    });
    if (passes) return alpha;
  }
  return 0.97;
}

/**
 * A layout's background layers. Without a picture, only `glow` (a gradient of its own, or
 * none), exactly as before. With one, the picture is cropped to fill the image, under a veil of
 * the layout's background color that is deepest toward the words (`angle` points at them),
 * with `glow` on top.
 */
function backdropFill(backdrop, { base, texts, angle, glow }) {
  if (!backdrop) return glow === undefined ? {} : { backgroundImage: glow };
  const light = veilFor(base, texts);
  const deep = Math.min(0.97, light + 0.14);
  const layers = [
    ...(glow === undefined ? [] : [glow]),
    `linear-gradient(${angle}deg, ${tint(base, light)}, ${tint(base, deep)})`,
    `url(${backdrop})`,
  ];
  return {
    backgroundImage: layers.join(", "),
    backgroundSize: layers
      .map((_, index) => (index === layers.length - 1 ? "cover" : "100% 100%"))
      .join(", "),
    backgroundPosition: layers
      .map((_, index) => (index === layers.length - 1 ? "center" : "0px 0px"))
      .join(", "),
    backgroundRepeat: "no-repeat",
  };
}

/** A headline's size: big when short, stepping down so a long one still fits. */
function fitted(text, base) {
  const length = [...text].length;
  if (length <= 18) return base;
  if (length <= 32) return base * 0.84;
  if (length <= 56) return base * 0.68;
  if (length <= 90) return base * 0.56;
  return base * 0.48;
}

/** A logo much wider than it is tall is a wordmark: it already spells the app's name. */
function isWide(brand) {
  return (brand.logoAspect ?? 1) >= 1.6;
}

function Mark({ brand, app, size, fill, color }) {
  if (brand.logo) {
    // Drawn at its own proportions, so a wordmark is not squeezed into a square.
    const width = isWide(brand) ? Math.round(Math.min(size * brand.logoAspect, size * 6)) : size;
    return (
      <img src={brand.logo} alt="" width={width} height={size} style={{ objectFit: "contain" }} />
    );
  }
  const initial = [...(app || ">")][0].toUpperCase();
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: size * 0.28,
        backgroundColor: fill ?? brand.colors.accent,
        color: color ?? brand.colors.ink,
        fontFamily: brand.fonts.heading,
        fontWeight: 700,
        fontSize: size * 0.56,
      }}
    >
      {initial}
    </div>
  );
}

function Brandline({ brand, app, s, color, markFill, markColor }) {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <Mark brand={brand} app={app} size={Math.round(52 * s)} fill={markFill} color={markColor} />
      {isWide(brand) ? null : (
        <div
          style={{
            display: "flex",
            marginLeft: 18 * s,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: 32 * s,
            color,
          }}
        >
          {app}
        </div>
      )}
    </div>
  );
}

const rule = (brand, s, bold) => (
  <div
    style={{
      position: "absolute",
      left: 0,
      bottom: 0,
      width: "100%",
      height: Math.max(4, Math.round((bold ? 14 : 8) * s)),
      backgroundColor: brand.colors.accent,
    }}
  />
);

/** The list layout: the version beside a numbered list when wide, above it otherwise. */
function List({ app, version, title, list, numbered, brand, width, height, bold, backdrop }) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 64 : 80) * s);
  const versionSize =
    (wide ? 120 : ratio <= 0.9 ? 176 : 132) * s * Math.min(1, 6 / Math.max([...version].length, 1));
  // A headline over a numbered list sits under the version; with no items the list is the words.
  const headline = numbered && title ? title : "";

  const heading = (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <Brandline brand={brand} app={app} s={s} />
      <div
        style={{
          display: "flex",
          marginTop: (wide ? 48 : 64) * s,
          fontFamily: brand.fonts.heading,
          fontSize: 24 * s,
          letterSpacing: 4 * s,
          color: brand.colors.accent,
        }}
      >
        WHAT'S NEW IN
      </div>
      <div
        style={{
          display: "block",
          lineClamp: 1,
          marginTop: 12 * s,
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: versionSize,
          lineHeight: 1,
          letterSpacing: -versionSize * 0.04,
          color: bold ? brand.colors.accent : undefined,
        }}
      >
        {version}
      </div>
      {headline ? (
        <div
          data-field="title"
          style={{
            display: "block",
            lineClamp: 2,
            marginTop: 24 * s,
            fontSize: (wide ? 26 : 30) * s,
            lineHeight: 1.35,
            color: tint(brand.colors.paper, 0.78),
          }}
        >
          {headline}
        </div>
      ) : null}
    </div>
  );

  const rows = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: wide ? 1 : undefined,
        justifyContent: "center",
        width: wide ? undefined : "100%",
      }}
    >
      {list.map((entry, index) => (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            paddingTop: 26 * s,
            paddingBottom: 26 * s,
            borderTop:
              index === 0
                ? "none"
                : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.paper, 0.14)}`,
          }}
        >
          {numbered ? (
            <div
              style={{
                display: "flex",
                width: 64 * s,
                marginTop: (ratio <= 0.9 ? 10 : 6) * s,
                flexShrink: 0,
                fontFamily: brand.fonts.heading,
                fontWeight: 700,
                fontSize: 30 * s,
                color: brand.colors.accent,
              }}
            >
              {`0${index + 1}`}
            </div>
          ) : null}
          <div
            data-field={entry.field}
            style={{
              display: "block",
              flex: 1,
              lineClamp: numbered ? 2 : index === 0 ? 3 : 5,
              wordBreak: "break-word",
              fontFamily: numbered || index === 0 ? brand.fonts.heading : brand.fonts.body,
              fontWeight: numbered || index === 0 ? 700 : 400,
              fontSize:
                (numbered || index === 0 ? (ratio <= 0.9 ? 46 : 38) : ratio <= 0.9 ? 34 : 30) * s,
              lineHeight: numbered || index === 0 ? 1.2 : 1.45,
              color: numbered || index === 0 ? brand.colors.paper : tint(brand.colors.paper, 0.72),
            }}
          >
            {entry.text}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: wide ? "row" : "column",
        justifyContent: wide ? "flex-start" : "space-between",
        alignItems: wide ? "stretch" : "flex-start",
        padding: pad,
        overflow: "hidden",
        backgroundColor: brand.colors.ink,
        ...backdropFill(backdrop, {
          base: brand.colors.ink,
          texts: [
            [brand.colors.paper, 1],
            [brand.colors.paper, 0.6],
            [brand.colors.accent, 1],
          ],
          angle: 180,
          glow: `radial-gradient(circle at 0% 100%, ${tint(brand.colors.accent, bold ? 0.3 : 0.16)}, ${tint(brand.colors.ink, 0)} 55%)`,
        }),
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: wide ? "42%" : "100%",
          flexShrink: 0,
          paddingRight: wide ? pad : 0,
        }}
      >
        {heading}
      </div>
      {wide ? (
        <div
          style={{
            display: "flex",
            width: Math.max(1, Math.round(1.5 * s)),
            marginRight: pad,
            backgroundColor: tint(brand.colors.paper, 0.14),
          }}
        />
      ) : null}
      {rows}
      {rule(brand, s, bold)}
    </div>
  );
}

/**
 * The spotlight layout: the featured item (the headline, else the first item) set large with
 * its supporting line, and the other items listed small under "Also new". Bold sets the
 * headline on an accent block.
 */
function Spotlight({
  app,
  version,
  title,
  summary,
  items,
  entries,
  brand,
  width,
  height,
  bold,
  backdrop,
}) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 64 : 80) * s);
  const lead = title || items[0] || "";
  // The first item is the one the headline features; the others are listed under it.
  const others = entries.slice(1, 3);
  const size = fitted(lead, (wide ? 84 : tall ? 104 : 96) * s);
  const ink = brand.colors.ink;
  const paper = brand.colors.paper;
  const leadBlock = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        width: "100%",
        padding: bold ? `${44 * s}px ${48 * s}px` : 0,
        borderRadius: bold ? 28 * s : 0,
        backgroundColor: bold ? brand.colors.accent : undefined,
        color: bold ? ink : paper,
      }}
    >
      <div
        style={{
          display: "flex",
          marginBottom: 22 * s,
          fontFamily: brand.fonts.heading,
          fontSize: 22 * s,
          letterSpacing: 4 * s,
          color: bold ? tint(ink, 0.78) : brand.colors.accent,
        }}
      >
        {version ? `NEW IN ${version}` : "NEW"}
      </div>
      <div
        data-field={title ? "title" : entries[0]?.field}
        style={{
          display: "block",
          lineClamp: wide ? 2 : 3,
          wordBreak: "break-word",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: size,
          lineHeight: 1.06,
          letterSpacing: -size * 0.035,
        }}
      >
        {lead}
      </div>
      {summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            lineClamp: wide ? 2 : 3,
            wordBreak: "break-word",
            marginTop: 24 * s,
            fontSize: (wide ? 26 : 30) * s,
            lineHeight: 1.45,
            color: bold ? tint(ink, 0.8) : tint(paper, 0.72),
          }}
        >
          {summary}
        </div>
      ) : null}
    </div>
  );
  const also =
    others.length === 0 ? null : (
      <div
        style={{
          display: "flex",
          flexDirection: wide ? "row" : "column",
          width: "100%",
          marginTop: (wide ? 28 : 40) * s,
        }}
      >
        <div
          style={{
            display: "flex",
            flexShrink: 0,
            width: wide ? 200 * s : undefined,
            marginBottom: wide ? 0 : 14 * s,
            paddingTop: wide ? 4 * s : 0,
            fontFamily: brand.fonts.heading,
            fontSize: 22 * s,
            letterSpacing: 4 * s,
            color: tint(paper, 0.6),
          }}
        >
          ALSO NEW
        </div>
        <div style={{ display: "flex", flexDirection: wide ? "row" : "column", flex: 1 }}>
          {others.map((item, index) => (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flex: wide ? 1 : undefined,
                paddingRight: wide ? 24 * s : 0,
                paddingTop: wide ? 0 : 14 * s,
                paddingBottom: wide ? 0 : 14 * s,
                borderTop:
                  wide || index === 0
                    ? "none"
                    : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(paper, 0.14)}`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexShrink: 0,
                  width: 12 * s,
                  height: 12 * s,
                  marginRight: 16 * s,
                  borderRadius: 12 * s,
                  backgroundColor: brand.colors.accent,
                }}
              />
              <div
                data-field={item.field}
                style={{
                  display: "block",
                  lineClamp: 2,
                  wordBreak: "break-word",
                  fontSize: (wide ? 26 : 32) * s,
                  lineHeight: 1.3,
                  color: paper,
                }}
              >
                {item.text}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: pad,
        overflow: "hidden",
        backgroundColor: ink,
        ...backdropFill(backdrop, {
          base: brand.colors.ink,
          texts: [
            [brand.colors.paper, 1],
            [brand.colors.paper, 0.6],
            [brand.colors.accent, 1],
          ],
          angle: 180,
          glow: bold
            ? undefined
            : `radial-gradient(circle at 100% 100%, ${tint(brand.colors.accent, 0.18)}, ${tint(ink, 0)} 60%)`,
        }),
        color: paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Brandline brand={brand} app={app} s={s} />
        <div
          style={{
            display: "flex",
            fontFamily: brand.fonts.heading,
            fontSize: 24 * s,
            color: tint(paper, 0.7),
          }}
        >
          {version}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
        {leadBlock}
        {also}
      </div>
    </div>
  );
}

/**
 * The cards layout: a short heading, then one card per item, side by side when wide and
 * stacked otherwise. Bold fills the first card with the accent; quiet outlines every card.
 */
function Cards({ app, version, title, list, numbered, brand, width, height, bold, backdrop }) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 56 : 72) * s);
  const ink = brand.colors.ink;
  const paper = brand.colors.paper;
  const heading = title && numbered ? title : `What's new in ${app}`;
  const headSize = fitted(heading, (wide ? 80 : tall ? 108 : 100) * s);
  const cards = list.slice(0, 3);
  const cardSize = (wide ? (cards.length > 2 ? 32 : 38) : tall ? 48 : 42) * s;
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: pad,
        overflow: "hidden",
        backgroundColor: ink,
        ...backdropFill(backdrop, {
          base: brand.colors.ink,
          texts: [
            [brand.colors.paper, 1],
            [brand.colors.paper, 0.6],
            [brand.colors.accent, 1],
          ],
          angle: 0,
        }),
        color: paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Brandline brand={brand} app={app} s={s * 0.9} />
          <div
            style={{
              display: "flex",
              padding: `${8 * s}px ${18 * s}px`,
              borderRadius: 999,
              backgroundColor: brand.colors.accent,
              color: ink,
              fontFamily: brand.fonts.heading,
              fontWeight: 700,
              fontSize: 22 * s,
            }}
          >
            {version}
          </div>
        </div>
        <div
          data-field={title && numbered ? "title" : undefined}
          style={{
            display: "block",
            lineClamp: wide ? 3 : 4,
            wordBreak: "break-word",
            marginTop: (wide ? 28 : 56) * s,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: headSize,
            lineHeight: 1.08,
            letterSpacing: -headSize * 0.03,
          }}
        >
          {heading}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: wide ? "row" : "column",
          width: "100%",
          marginTop: 28 * s,
        }}
      >
        {cards.map((entry, index) => {
          const filled = bold && index === 0;
          return (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                boxSizing: "border-box",
                flex: wide ? 1 : undefined,
                minHeight: (wide ? 200 : tall ? 220 : 160) * s,
                marginLeft: wide && index > 0 ? 20 * s : 0,
                marginTop: !wide && index > 0 ? 18 * s : 0,
                padding: `${26 * s}px ${30 * s}px`,
                borderRadius: 24 * s,
                backgroundColor: filled ? brand.colors.accent : tint(paper, 0.05),
                border: filled
                  ? "none"
                  : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(paper, bold ? 0.12 : 0.18)}`,
                color: filled ? ink : paper,
              }}
            >
              <div
                style={{
                  display: "flex",
                  marginBottom: 14 * s,
                  fontFamily: brand.fonts.heading,
                  fontWeight: 700,
                  fontSize: 22 * s,
                  color: filled ? tint(ink, 0.7) : brand.colors.accent,
                }}
              >
                {numbered ? `0${index + 1}` : index === 0 ? "NEW" : ""}
              </div>
              <div
                data-field={entry.field}
                style={{
                  display: "block",
                  lineClamp: numbered || index === 0 ? 3 : 4,
                  wordBreak: "break-word",
                  fontFamily: numbered || index === 0 ? brand.fonts.heading : brand.fonts.body,
                  fontWeight: numbered || index === 0 ? 700 : 400,
                  fontSize: numbered || index === 0 ? cardSize : cardSize * 0.78,
                  lineHeight: 1.25,
                }}
              >
                {entry.text}
              </div>
            </div>
          );
        })}
      </div>
      {rule(brand, s, false)}
    </div>
  );
}

export default function ReleaseSummary({ fields, brand, width = 1200, height = 675, backdrop }) {
  // Each shown text keeps the name of the field it came from, so `data-field` stays right
  // when an earlier field is empty.
  const named = (names) =>
    names.map((field) => ({ field, text: fields[field] ?? "" })).filter((entry) => entry.text);
  const entries = named(["item1", "item2", "item3"]);
  const items = entries.map((entry) => entry.text);
  const props = {
    app: fields.app ?? "",
    version: fields.version ?? "",
    title: fields.title ?? "",
    summary: fields.summary ?? "",
    items,
    entries,
    list: entries.length > 0 ? entries : named(["title", "summary"]),
    numbered: items.length > 0,
    brand,
    width,
    height,
    bold: fields.emphasis === "bold",
    backdrop,
  };
  if (fields.variant === "spotlight") return <Spotlight {...props} />;
  if (fields.variant === "cards") return <Cards {...props} />;
  return <List {...props} />;
}
