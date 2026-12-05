// SPDX-License-Identifier: Apache-2.0
// The release's top item on a branded card, in one of three layouts (`fields.variant`):
//   panel   - the words beside (or above) a large version panel; the default.
//   poster  - the headline set huge, like a poster, with the version as a watermark.
//   minimal - a quiet, light card: small type, wide margins, one accent shape.
// Each lays itself out for the size it is drawn at: wide (1.91:1, 16:9), square and tall (4:5).
// `fields.emphasis` is `bold` (accent-heavy) or `quiet` (the default). Everything comes from
// the fields and the brand, so the same job always draws the same image. Text a person can
// edit carries `data-field`, so a preview can tell where it was drawn. With a `backdrop`
// picture, it fills the image behind everything under a veil of the background color, strong
// enough that every word keeps WCAG AA contrast; without one nothing changes.
export const meta = {
  id: "feature-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app", "variant", "emphasis"],
  // Reads `width` and `height` and lays itself out for them: drawn at each platform's size.
  responsive: true,
  variants: ["panel", "poster", "minimal"],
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

/** The large version panel: the release number, set big in the accent color, or on it. */
function VersionPanel({ brand, version, width, height, s, bold }) {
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
  const fit = Math.min(height * 0.36, (width * 1.3) / Math.max(digits, 3));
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
          : `linear-gradient(145deg, ${tint(brand.colors.accent, 0.24)}, ${tint(brand.colors.accent, 0.06)})`,
        border: bold
          ? "none"
          : `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.accent, 0.4)}`,
      }}
    >
      {ring(Math.max(width, height) * 1.1, bold ? 0.12 : 0.16)}
      {ring(Math.max(width, height) * 0.75, bold ? 0.16 : 0.22)}
      {ring(Math.max(width, height) * 0.42, bold ? 0.22 : 0.3)}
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
          lineClamp: lines,
          wordBreak: "break-word",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: size,
          lineHeight: 1.08,
          letterSpacing: -size * 0.025,
          color: bold && !wide && !tall ? brand.colors.accent : undefined,
        }}
      >
        {title}
      </div>
      {summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            width: "100%",
            lineClamp: wide ? 3 : 4,
            wordBreak: "break-word",
            marginTop: 28 * s,
            fontSize: (wide ? 28 : 32) * s,
            lineHeight: 1.45,
            color: tint(brand.colors.paper, 0.72),
          }}
        >
          {summary}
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
    const panelHeight = Math.round((height - pad * 2) * 0.3);
    return (
      <div style={{ ...frame, flexDirection: "column", justifyContent: "space-between" }}>
        {header}
        {version ? (
          <VersionPanel
            brand={brand}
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
      {words}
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
            lineClamp: wide ? 3 : 5,
            wordBreak: "break-word",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: size,
            lineHeight: 1.02,
            letterSpacing: -size * 0.045,
            color: headline,
          }}
        >
          {title}
        </div>
        {summary ? (
          <div
            data-field="summary"
            style={{
              display: "block",
              width: wide ? "88%" : "92%",
              lineClamp: wide ? 2 : 3,
              wordBreak: "break-word",
              marginTop: 32 * s,
              fontSize: (wide ? 28 : 32) * s,
              lineHeight: 1.4,
              color: tint(text, bold ? 0.82 : 0.72),
            }}
          >
            {summary}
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
            lineClamp: tall ? 5 : 4,
            wordBreak: "break-word",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: size,
            lineHeight: 1.1,
            letterSpacing: -size * 0.03,
          }}
        >
          {title}
        </div>
        {summary ? (
          <div
            data-field="summary"
            style={{
              display: "block",
              width: "100%",
              lineClamp: wide ? 3 : 4,
              wordBreak: "break-word",
              marginTop: 28 * s,
              fontSize: (wide ? 26 : 30) * s,
              lineHeight: 1.5,
              color: tint(ink, 0.74),
            }}
          >
            {summary}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function FeatureCard({ fields, brand, width = 1080, height = 1080, backdrop }) {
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
  if (fields.variant === "poster") return <Poster {...props} />;
  if (fields.variant === "minimal") return <Minimal {...props} />;
  return <Panel {...props} />;
}
