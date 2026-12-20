// SPDX-License-Identifier: Apache-2.0
// The release's top item on a branded card, in one of three layouts (`fields.variant`):
//   panel   - the words beside (or above) a large version panel; the default.
//   poster  - the headline set huge, like a poster, with the version as a watermark.
//   minimal - a quiet, light card: small type, wide margins, one accent shape.
// Each lays itself out for the size it is drawn at: wide (1.91:1, 16:9), square and tall (4:5).
// With a `screenshot` (the feature's, read by the core from the path in `fields.screenshot`),
// every layout becomes a showcase: the screenshot in a phone or a browser window beside or below
// the words, in that layout's colors. `fields.emphasis` is `bold` (accent-heavy) or `quiet` (the
// default). Everything comes from
// the fields and the brand, so the same job always draws the same image. Text a person can
// edit carries `data-field`, so a preview can tell where it was drawn. With a `backdrop`
// picture, it fills the image behind everything under a veil of the background color, strong
// enough that every word keeps WCAG AA contrast; without one nothing changes.
export const meta = {
  id: "feature-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app", "variant", "emphasis", "screenshot"],
  // Reads `width` and `height` and lays itself out for them: drawn at each platform's size.
  responsive: true,
  variants: ["panel", "poster", "minimal"],
};

// Text is cut at a whole word, with "…", when an estimate says it runs past its lines; Satori's
// own `lineClamp` would cut the last line by character. The estimate is conservative (a letter
// is `em` of the font size, CJK and emoji a full em, words wrap whole), and a height clip is the
// backstop. Keep in step with src/word-clamp.ts.
const BODY_EM = 0.56;
const HEADING_EM = 0.62;
function clampWords(text, size, width, lines, em) {
  const source = String(text ?? "");
  const room = Math.max(1, width / size);
  const measure = (word) => {
    let units = 0;
    for (const letter of word) units += (letter.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : em;
    return units;
  };
  const rows = (words) => {
    let used = 0;
    let x = 0;
    for (const word of words) {
      const w = measure(word);
      if (used > 0 && x + em + w <= room) {
        x += em + w;
        continue;
      }
      const wraps = Math.max(1, Math.ceil(w / room));
      used += wraps;
      x = w - (wraps - 1) * room;
    }
    return used;
  };
  const words = source.split(/\s+/).filter(Boolean);
  if (rows(words) <= lines) return source;
  let low = 0;
  let high = words.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (rows([...words.slice(0, mid), "…"]) <= lines) low = mid;
    else high = mid - 1;
  }
  if (low === 0) {
    const first = Array.from(words[0] ?? "");
    let keep = first.length;
    while (keep > 1 && rows([`${first.slice(0, keep).join("")}…`]) > lines) keep--;
    return `${first.slice(0, keep).join("")}…`;
  }
  return `${words
    .slice(0, low)
    .join(" ")
    .replace(/[\s,;:.\-–—!?]+$/, "")}…`;
}
function clipLines(lines, size, lineHeight) {
  return { maxHeight: Math.round(lines * size * lineHeight), overflow: "hidden" };
}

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

/** The title's size: big for a short title, stepping down so a long one still fits. */
function titleSize(title, base) {
  const length = [...title].length;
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

/** The mark and the app's name, in a row; a wordmark stands alone. */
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
            letterSpacing: -0.5 * s,
            color,
          }}
        >
          {app}
        </div>
      )}
    </div>
  );
}

/**
 * The large version panel: the release number, set big in the accent color, or on it. With a
 * logo, the logo stands at its top, as large as an app icon on a store page.
 */
function VersionPanel({ brand, app, version, width, height, s, bold }) {
  const line = bold ? brand.colors.ink : brand.colors.accent;
  const ring = (size, opacity) => (
    <div
      style={{
        position: "absolute",
        right: -size * 0.3,
        bottom: -size * 0.3,
        width: size,
        height: size,
        borderRadius: size,
        border: `${Math.max(2, Math.round(2 * s))}px solid ${tint(line, opacity)}`,
      }}
    />
  );
  const digits = [...version].length;
  const logo = Boolean(brand.logo);
  const fit = Math.min(
    height * (logo ? 0.24 : 0.36),
    (width * (logo ? 1 : 1.3)) / Math.max(digits, 3),
  );
  // A wordmark is as wide as its proportions make it: its height is capped so that width fits
  // inside the panel's padding.
  const inner = width - 2 * 36 * s;
  const icon = Math.round(
    Math.min(
      Math.min(width, height) * 0.36,
      isWide(brand) ? inner / Math.min(brand.logoAspect, 6) : Number.POSITIVE_INFINITY,
    ),
  );
  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        boxSizing: "border-box",
        flexShrink: 0,
        width,
        height,
        padding: 36 * s,
        borderRadius: 32 * s,
        overflow: "hidden",
        backgroundColor: bold ? brand.colors.accent : undefined,
        backgroundImage: bold
          ? undefined
          : `linear-gradient(145deg, ${tint(brand.colors.paper, 0.1)}, ${tint(brand.colors.paper, 0.03)})`,
        border: bold
          ? "none"
          : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.paper, 0.16)}`,
      }}
    >
      {ring(Math.max(width, height) * 1.1, bold ? 0.12 : 0.16)}
      {ring(Math.max(width, height) * 0.75, bold ? 0.16 : 0.22)}
      {ring(Math.max(width, height) * 0.42, bold ? 0.22 : 0.3)}
      {logo ? (
        <Mark brand={brand} app={app} size={icon} />
      ) : (
        <div
          style={{
            display: "flex",
            fontFamily: brand.fonts.heading,
            fontSize: 22 * s,
            letterSpacing: 4 * s,
            color: line,
          }}
        >
          RELEASE
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column" }}>
        {logo ? (
          <div
            style={{
              display: "flex",
              marginBottom: 10 * s,
              fontFamily: brand.fonts.body,
              fontWeight: 700,
              fontSize: 20 * s,
              letterSpacing: 3 * s,
              color: line,
            }}
          >
            RELEASE
          </div>
        ) : null}
        <div
          style={{
            display: "flex",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: fit,
            lineHeight: 1,
            letterSpacing: -fit * 0.04,
            color: line,
          }}
        >
          {version}
        </div>
      </div>
    </div>
  );
}

/** The panel layout: words beside the version panel when wide, above it when tall. */
function Panel({ title, summary, app, version, brand, width, height, bold, backdrop }) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  // One scale for the whole card, from its area: a 1080 square is 1.
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 64 : 80) * s);
  const titleBase = (wide ? 92 : tall ? 104 : 100) * s;
  const lines = wide ? 3 : 4;
  // The words' column: when wide it sits beside the version panel (a third of the card).
  const textWidth = wide ? (width - pad * 2) * 0.66 - pad : width - pad * 2;

  const header = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
      <Brandline brand={brand} app={app} s={s} />
      {wide || tall || !version ? null : (
        <div
          style={{
            display: "flex",
            padding: `${10 * s}px ${20 * s}px`,
            borderRadius: 999,
            border: bold
              ? "none"
              : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.paper, 0.28)}`,
            backgroundColor: bold ? brand.colors.accent : undefined,
            fontFamily: brand.fonts.heading,
            fontWeight: bold ? 700 : 400,
            fontSize: 24 * s,
            color: bold ? brand.colors.ink : tint(brand.colors.paper, 0.85),
          }}
        >
          {version}
        </div>
      )}
    </div>
  );

  const size = titleSize(title, titleBase);
  const words = (
    <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          marginBottom: 28 * s,
          fontFamily: brand.fonts.heading,
          fontSize: 22 * s,
          letterSpacing: 4 * s,
          color: brand.colors.accent,
        }}
      >
        <div
          style={{
            display: "flex",
            width: 36 * s,
            height: Math.max(2, Math.round(3 * s)),
            marginRight: 16 * s,
            backgroundColor: brand.colors.accent,
          }}
        />
        NEW IN {app.toUpperCase()}
      </div>
      <div
        data-field="title"
        style={{
          display: "block",
          width: "100%",
          ...clipLines(lines, size, 1.08),
          wordBreak: "break-word",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: size,
          lineHeight: 1.08,
          letterSpacing: -size * 0.025,
          color: bold && !wide && !tall ? brand.colors.accent : undefined,
        }}
      >
        {clampWords(title, size, textWidth, lines, HEADING_EM)}
      </div>
      {summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            width: "100%",
            ...clipLines(wide ? 3 : 4, (wide ? 28 : 32) * s, 1.45),
            wordBreak: "break-word",
            marginTop: 28 * s,
            fontSize: (wide ? 28 : 32) * s,
            lineHeight: 1.45,
            color: tint(brand.colors.paper, 0.72),
          }}
        >
          {clampWords(summary, (wide ? 28 : 32) * s, textWidth, wide ? 3 : 4, BODY_EM)}
        </div>
      ) : null}
    </div>
  );

  const frame = {
    position: "relative",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    display: "flex",
    padding: pad,
    overflow: "hidden",
    backgroundColor: brand.colors.ink,
    ...backdropFill(backdrop, {
      base: brand.colors.ink,
      texts: [
        [brand.colors.paper, 1],
        [brand.colors.paper, 0.72],
        [brand.colors.accent, 1],
      ],
      // When wide, the words sit on the left.
      angle: wide ? 270 : 180,
      glow: `radial-gradient(circle at 100% 0%, ${tint(brand.colors.accent, bold ? 0.26 : 0.16)}, ${tint(brand.colors.ink, 0)} 55%)`,
    }),
    color: brand.colors.paper,
    fontFamily: brand.fonts.body,
  };
  // A thin accent rule along the bottom edge, the card's signature.
  const rule = (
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

  if (wide) {
    const panelWidth = Math.round((width - pad * 2) * 0.34);
    const panelHeight = height - pad * 2;
    return (
      <div style={{ ...frame, flexDirection: "row" }}>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            flex: 1,
            height: "100%",
            paddingRight: pad,
          }}
        >
          {header}
          {words}
        </div>
        {version ? (
          <VersionPanel
            brand={brand}
            app={app}
            version={version}
            width={panelWidth}
            height={panelHeight}
            s={s}
            bold={bold}
          />
        ) : null}
        {rule}
      </div>
    );
  }

  if (tall) {
    const panelHeight = Math.round((height - pad * 2) * (brand.logo ? 0.4 : 0.3));
    return (
      <div style={{ ...frame, flexDirection: "column", justifyContent: "space-between" }}>
        {header}
        {version ? (
          <VersionPanel
            brand={brand}
            app={app}
            version={version}
            width={width - pad * 2}
            height={panelHeight}
            s={s}
            bold={bold}
          />
        ) : null}
        {words}
        {rule}
      </div>
    );
  }

  // On a square, rings rise from the top corner behind the header, in the accent.
  const ring = (size, opacity) => (
    <div
      style={{
        position: "absolute",
        right: -size * 0.42,
        top: -size * 0.42,
        width: size,
        height: size,
        borderRadius: size,
        border: `${Math.max(2, Math.round((bold ? 3 : 2) * s))}px solid ${tint(brand.colors.accent, opacity)}`,
      }}
    />
  );
  return (
    <div style={{ ...frame, flexDirection: "column", justifyContent: "space-between" }}>
      {ring(width * 1.15, bold ? 0.2 : 0.12)}
      {ring(width * 0.85, bold ? 0.28 : 0.18)}
      {ring(width * 0.55, bold ? 0.4 : 0.26)}
      {header}
      <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
        {brand.logo ? (
          <div style={{ display: "flex", marginBottom: 48 * s }}>
            <Mark brand={brand} app={app} size={Math.round(isWide(brand) ? 120 * s : 184 * s)} />
          </div>
        ) : null}
        {words}
      </div>
      {rule}
    </div>
  );
}

/**
 * The poster layout: the headline as large as it fits, anchored to the bottom, with the
 * version set huge and faint behind it. Bold fills the card with the accent; quiet keeps it ink.
 */
function Poster({ title, summary, app, version, brand, width, height, bold, backdrop }) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 72 : 88) * s);
  const background = bold ? brand.colors.accent : brand.colors.ink;
  const text = bold ? brand.colors.ink : brand.colors.paper;
  const headline = bold ? brand.colors.ink : brand.colors.accent;
  // Big: the headline is the image. Mono glyphs are wide, so the base allows for it.
  const base = (wide ? 116 : tall ? 140 : 132) * s;
  const size = titleSize(title, base);
  // The words' column: the left 60% when wide, else the whole width inside the padding.
  const textWidth = (width - pad * 2) * (wide ? 0.6 : 1);
  // The watermark fits the space it sits in: mono digits are about 0.6 of the size wide.
  const digits = Math.max([...version].length, 3);
  // Wide: the right third, beside a headline that keeps to the left. Otherwise: above the words.
  const room = wide ? width * 0.3 : width - pad * 2;
  const mark = Math.min(wide ? height * 0.5 : height * 0.3, room / (digits * 0.62));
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
        backgroundColor: background,
        // Bold sets ink words on the accent; quiet, paper and accent words on ink.
        ...backdropFill(backdrop, {
          base: background,
          texts: [
            [text, 1],
            [headline, 1],
            [text, bold ? 0.82 : 0.72],
          ],
          angle: 180,
        }),
        color: text,
        fontFamily: brand.fonts.body,
      }}
    >
      {version ? (
        <div
          style={{
            position: "absolute",
            right: pad,
            top: wide ? (height - mark) / 2 : pad * 2.1,
            display: "flex",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: mark,
            lineHeight: 1,
            letterSpacing: -mark * 0.06,
            color: tint(bold ? brand.colors.ink : brand.colors.accent, bold ? 0.09 : 0.1),
          }}
        >
          {version}
        </div>
      ) : null}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Brandline
          brand={brand}
          app={app}
          s={s}
          color={text}
          markFill={bold ? brand.colors.ink : brand.colors.accent}
          markColor={bold ? brand.colors.accent : brand.colors.ink}
        />
        {version ? (
          <div
            style={{
              display: "flex",
              fontFamily: brand.fonts.heading,
              fontWeight: 700,
              fontSize: 26 * s,
              letterSpacing: 2 * s,
              color: text,
            }}
          >
            {`v${version}`}
          </div>
        ) : null}
      </div>
      <div style={{ display: "flex", flexDirection: "column", width: wide ? "60%" : "100%" }}>
        <div
          style={{
            display: "flex",
            width: 96 * s,
            height: Math.max(4, Math.round(10 * s)),
            marginBottom: 36 * s,
            backgroundColor: bold ? brand.colors.ink : brand.colors.accent,
          }}
        />
        <div
          data-field="title"
          style={{
            display: "block",
            width: "100%",
            ...clipLines(wide ? 3 : 5, size, 1.02),
            wordBreak: "break-word",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: size,
            lineHeight: 1.02,
            letterSpacing: -size * 0.045,
            color: headline,
          }}
        >
          {clampWords(title, size, textWidth, wide ? 3 : 5, HEADING_EM)}
        </div>
        {summary ? (
          <div
            data-field="summary"
            style={{
              display: "block",
              width: wide ? "88%" : "92%",
              ...clipLines(wide ? 2 : 3, (wide ? 28 : 32) * s, 1.4),
              wordBreak: "break-word",
              marginTop: 32 * s,
              fontSize: (wide ? 28 : 32) * s,
              lineHeight: 1.4,
              color: tint(text, bold ? 0.82 : 0.72),
            }}
          >
            {clampWords(
              summary,
              (wide ? 28 : 32) * s,
              textWidth * (wide ? 0.88 : 0.92),
              wide ? 2 : 3,
              BODY_EM,
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The minimal layout: a light card in the brand's paper color with ink type, generous space
 * and one accent shape. Bold makes the shape a large disc; quiet keeps it a short rule.
 */
function Minimal({ title, summary, app, version, brand, width, height, bold, backdrop }) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 80 : 104) * s);
  const ink = brand.colors.ink;
  const base = (wide ? 80 : tall ? 104 : 96) * s;
  const size = titleSize(title, base);
  const textWidth = (width - pad * 2) * (wide ? 0.62 : bold ? 0.86 : 0.92);
  const disc = wide ? height * 1.15 : width * (tall ? 0.95 : 0.8);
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
        backgroundColor: brand.colors.paper,
        ...backdropFill(backdrop, {
          base: brand.colors.paper,
          texts: [
            [ink, 1],
            [ink, 0.7],
          ],
          angle: 180,
        }),
        color: ink,
        fontFamily: brand.fonts.body,
      }}
    >
      {bold ? (
        <div
          style={{
            position: "absolute",
            right: -disc * (wide ? 0.42 : 0.38),
            top: -disc * (wide ? 0.3 : 0.38),
            width: disc,
            height: disc,
            borderRadius: disc,
            backgroundColor: brand.colors.accent,
          }}
        />
      ) : (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            width: Math.max(6, Math.round(14 * s)),
            height: "100%",
            backgroundColor: brand.colors.accent,
          }}
        />
      )}
      <div style={{ display: "flex", alignItems: "center" }}>
        <Brandline
          brand={brand}
          app={app}
          s={s * 0.9}
          color={ink}
          markFill={ink}
          markColor={brand.colors.paper}
        />
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: wide ? "62%" : bold ? "86%" : "92%",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            marginBottom: 30 * s,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: (wide ? 24 : 30) * s,
            letterSpacing: 1 * s,
            color: tint(ink, 0.82),
          }}
        >
          {version ? `${app} ${version}` : app}
          <div
            style={{
              display: "flex",
              flex: 1,
              height: Math.max(1, Math.round(1.5 * s)),
              marginLeft: 20 * s,
              backgroundColor: tint(ink, 0.2),
            }}
          />
        </div>
        <div
          data-field="title"
          style={{
            display: "block",
            width: "100%",
            ...clipLines(tall ? 5 : 4, size, 1.1),
            wordBreak: "break-word",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: size,
            lineHeight: 1.1,
            letterSpacing: -size * 0.03,
          }}
        >
          {clampWords(title, size, textWidth, tall ? 5 : 4, HEADING_EM)}
        </div>
        {summary ? (
          <div
            data-field="summary"
            style={{
              display: "block",
              width: "100%",
              ...clipLines(wide ? 3 : 4, (wide ? 26 : 30) * s, 1.5),
              wordBreak: "break-word",
              marginTop: 28 * s,
              fontSize: (wide ? 26 : 30) * s,
              lineHeight: 1.5,
              color: tint(ink, 0.74),
            }}
          >
            {clampWords(summary, (wide ? 26 : 30) * s, textWidth, wide ? 3 : 4, BODY_EM)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A phone around a portrait screenshot: a dark bezel, the screen with rounded corners and the
 * camera's pill. `width` is the phone's; its height follows the screenshot.
 */
function Phone({ screenshot, aspect, width, shadow }) {
  const bezel = Math.round(width * 0.032);
  const inner = width - bezel * 2;
  const screen = Math.round(inner / aspect);
  const radius = Math.round(width * 0.15);
  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        flexShrink: 0,
        boxSizing: "border-box",
        width,
        height: screen + bezel * 2,
        padding: bezel,
        borderRadius: radius,
        backgroundColor: "#0b0d0c",
        boxShadow: shadow,
      }}
    >
      <img
        src={screenshot}
        alt=""
        width={inner}
        height={screen}
        style={{ borderRadius: radius - bezel, objectFit: "cover" }}
      />
      <div
        style={{
          position: "absolute",
          top: bezel + Math.round(width * 0.03),
          left: Math.round((width - width * 0.27) / 2),
          width: Math.round(width * 0.27),
          height: Math.round(width * 0.078),
          borderRadius: 999,
          backgroundColor: "#0b0d0c",
        }}
      />
    </div>
  );
}

/** A browser window around a landscape screenshot: a title bar with three dots, then the page. */
function Window({ screenshot, aspect, width, shadow, bar, dot }) {
  const top = Math.round(width * 0.045);
  const screen = Math.round(width / aspect);
  const radius = Math.round(width * 0.022);
  const size = Math.round(top * 0.3);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        width,
        borderRadius: radius,
        overflow: "hidden",
        backgroundColor: bar,
        boxShadow: shadow,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", height: top, paddingLeft: top * 0.45 }}>
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            style={{
              width: size,
              height: size,
              marginRight: size * 0.7,
              borderRadius: size,
              backgroundColor: dot,
            }}
          />
        ))}
      </div>
      <img src={screenshot} alt="" width={width} height={screen} style={{ objectFit: "cover" }} />
    </div>
  );
}

/**
 * The showcase: the feature's screenshot in a device, beside (wide, square) or below (tall) the
 * app's mark, the headline, the supporting line and the version, like a launch post. Each
 * layout keeps its colors: the panel on ink, the poster on the accent when bold, the minimal
 * card on paper. A portrait screenshot is drawn in a phone, a landscape one in a browser window.
 */
function Showcase({
  title,
  summary,
  app,
  version,
  brand,
  width,
  height,
  bold,
  backdrop,
  variant,
  shot,
}) {
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const tall = ratio <= 0.9;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 64 : 80) * s);
  const portrait = shot.aspect < 1;
  // Tall cards, and a window on a square one, put the words above the device.
  const stacked = tall || (!wide && !portrait);

  const minimal = variant === "minimal";
  const filled = variant === "poster" && bold;
  const background = minimal ? brand.colors.paper : filled ? brand.colors.accent : brand.colors.ink;
  const text = minimal ? brand.colors.ink : filled ? brand.colors.ink : brand.colors.paper;
  const headline = variant === "poster" && !bold ? brand.colors.accent : text;
  const soft = tint(text, minimal ? 0.74 : 0.76);
  // The stage the device stands on: a disc of the accent when bold (of ink on an accent card),
  // else a faint one of the text color.
  const stage = filled ? brand.colors.ink : bold ? brand.colors.accent : text;
  const stageAlpha = filled ? 0.12 : bold ? 1 : minimal ? 0.06 : 0.07;
  const shadow = `0px ${Math.round(28 * s)}px ${Math.round(64 * s)}px ${tint("#000000", minimal ? 0.22 : 0.42)}`;

  // The device's size. A phone's height for its width is the screen plus the bezel; wide and
  // tall cards let it run off the bottom edge, a square one shows all of it. A window runs off
  // the right edge.
  const per = 1 / shot.aspect + 0.064;
  const deviceWidth = Math.round(
    !portrait
      ? stacked
        ? width - pad
        : width * 0.5
      : tall
        ? width * 0.58
        : wide
          ? Math.min(width * 0.3, ((height - pad) * 1.3) / per)
          : Math.min((height - pad * 2) / per, width * 0.38),
  );
  const deviceHeight = Math.round(
    portrait ? deviceWidth * per : deviceWidth / shot.aspect + deviceWidth * 0.045,
  );
  const device = portrait ? (
    <Phone screenshot={shot.src} aspect={shot.aspect} width={deviceWidth} shadow={shadow} />
  ) : (
    <Window
      screenshot={shot.src}
      aspect={shot.aspect}
      width={deviceWidth}
      shadow={shadow}
      bar={minimal ? brand.colors.ink : brand.colors.paper}
      dot={tint(minimal ? brand.colors.paper : brand.colors.ink, 0.3)}
    />
  );

  const pill = version ? (
    <div
      style={{
        display: "flex",
        alignSelf: "flex-start",
        alignItems: "center",
        padding: `${Math.round(9 * s)}px ${Math.round(18 * s)}px`,
        borderRadius: 999,
        backgroundColor: filled ? brand.colors.ink : brand.colors.accent,
        color: filled ? brand.colors.accent : brand.colors.ink,
        fontFamily: brand.fonts.body,
        fontWeight: 700,
        fontSize: Math.round((wide ? 20 : 22) * s),
        letterSpacing: 1.5 * s,
      }}
    >
      {`NEW IN ${version}`}
    </div>
  ) : null;

  const titleBase = (wide ? 92 : tall ? 96 : 88) * s;
  const size = titleSize(title, titleBase);
  // Wide and square: the words in a column, the device beside them on a disc that stops
  // short of the words.
  const deviceLeft = width - pad - deviceWidth + (portrait ? 0 : deviceWidth * 0.18);
  const room = portrait ? width - pad * 3 - deviceWidth : width - pad * 3 - deviceWidth * 0.82;
  // Wide: a large disc, and the words keep clear of it. Square: a halo no wider than the room
  // between the words and the device's middle, so the words keep their whole column.
  const middle = deviceLeft + deviceWidth / 2;
  const disc = wide
    ? Math.min(Math.max(deviceHeight, deviceWidth) * (portrait ? 1.05 : 0.95), height * 1.3)
    : Math.min(deviceHeight * 0.9, (middle - pad - room - pad * 0.4) * 2.4);
  const discLeft = wide ? middle - disc / 2 + disc * 0.12 : middle - disc * 0.42;
  const column = wide ? Math.min(room, discLeft - pad * 1.4) : room;
  const textWidth = stacked ? width - pad * 2 : column;
  const words = (
    <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
      {pill}
      <div
        data-field="title"
        style={{
          display: "block",
          width: "100%",
          marginTop: Math.round(26 * s),
          ...clipLines(stacked ? 2 : 3, size, 1.04),
          wordBreak: "break-word",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: size,
          lineHeight: 1.04,
          letterSpacing: -size * 0.025,
          color: headline,
        }}
      >
        {clampWords(title, size, textWidth, stacked ? 2 : 3, HEADING_EM)}
      </div>
      {summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            width: "100%",
            ...clipLines(stacked ? 3 : wide ? 3 : 6, Math.round((wide ? 26 : 28) * s), 1.42),
            wordBreak: "break-word",
            marginTop: Math.round(22 * s),
            fontSize: Math.round((wide ? 26 : 28) * s),
            lineHeight: 1.42,
            color: soft,
          }}
        >
          {clampWords(
            summary,
            Math.round((wide ? 26 : 28) * s),
            textWidth,
            stacked ? 3 : wide ? 3 : 6,
            BODY_EM,
          )}
        </div>
      ) : null}
    </div>
  );
  const brandline = (
    <Brandline
      brand={brand}
      app={app}
      s={s}
      color={text}
      markFill={filled ? brand.colors.ink : brand.colors.accent}
      markColor={filled ? brand.colors.accent : brand.colors.ink}
    />
  );

  const frame = {
    position: "relative",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    display: "flex",
    overflow: "hidden",
    backgroundColor: background,
    // The picture behind everything, the device and its disc on top. The veil is deepest
    // toward the words: on the left when they sit beside the device, else at the top.
    ...backdropFill(backdrop, {
      base: background,
      texts: [
        [text, 1],
        [headline, 1],
        [text, minimal ? 0.74 : 0.76],
      ],
      angle: stacked ? 0 : 270,
    }),
    color: text,
    fontFamily: brand.fonts.body,
  };

  if (stacked) {
    // The words on top, the device below them, running off the bottom edge, on a wide disc.
    const disc = width * 1.3;
    return (
      <div style={{ ...frame, flexDirection: "column", padding: pad, paddingBottom: 0 }}>
        <div
          style={{
            position: "absolute",
            left: (width - disc) / 2,
            top: height * 0.62,
            width: disc,
            height: disc,
            borderRadius: disc,
            backgroundColor: tint(stage, stageAlpha),
          }}
        />
        {brandline}
        <div style={{ display: "flex", marginTop: Math.round(40 * s) }}>{words}</div>
        <div
          style={{
            position: "relative",
            display: "flex",
            justifyContent: portrait ? "center" : "flex-start",
            flexShrink: 0,
            width: portrait ? "100%" : deviceWidth,
            marginTop: Math.round(48 * s),
          }}
        >
          {device}
        </div>
      </div>
    );
  }

  const discTop = wide ? height / 2 - disc / 2 + disc * 0.08 : height - disc * 0.86;
  const deviceTop = portrait && !wide ? Math.round((height - deviceHeight) / 2) : pad;
  return (
    <div style={{ ...frame, flexDirection: "row", padding: pad }}>
      <div
        style={{
          position: "absolute",
          left: discLeft,
          top: discTop,
          width: disc,
          height: disc,
          borderRadius: disc,
          backgroundColor: tint(stage, stageAlpha),
        }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: Math.round(column),
          height: "100%",
        }}
      >
        {brandline}
        {words}
      </div>
      <div
        style={{
          position: "absolute",
          left: Math.round(deviceLeft),
          top: deviceTop,
          display: "flex",
        }}
      >
        {device}
      </div>
    </div>
  );
}

export default function FeatureCard({
  fields,
  brand,
  width = 1080,
  height = 1080,
  backdrop,
  screenshot,
  screenshotAspect,
}) {
  const props = {
    title: fields.title ?? "",
    summary: fields.summary ?? "",
    app: fields.app ?? "",
    version: fields.version ?? "",
    brand,
    width,
    height,
    bold: fields.emphasis === "bold",
    backdrop,
  };
  // A feature with a screenshot is shown in a device, in the layout's colors.
  if (screenshot && screenshotAspect > 0) {
    return (
      <Showcase
        {...props}
        variant={fields.variant ?? "panel"}
        shot={{ src: screenshot, aspect: screenshotAspect }}
      />
    );
  }
  if (fields.variant === "poster") return <Poster {...props} />;
  if (fields.variant === "minimal") return <Minimal {...props} />;
  return <Panel {...props} />;
}
