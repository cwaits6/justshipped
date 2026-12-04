// SPDX-License-Identifier: Apache-2.0
// The release's top item on a branded card. It lays itself out for the size it is drawn at:
// side by side on a wide image (1.91:1, 16:9), stacked on a tall one (4:5), and text-led on a
// square. Everything comes from the fields and the brand, so the same job always draws the
// same image.
export const meta = {
  id: "feature-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app"],
  // Reads `width` and `height` and lays itself out for them: drawn at each platform's size.
  responsive: true,
};

/** A hex color with an alpha, for tints of the brand's colors. */
function tint(hex, alpha) {
  let digits = String(hex).replace("#", "");
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(digits)) return hex;
  const value = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return `#${digits}${value.toString(16).padStart(2, "0")}`;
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

function Mark({ brand, app, size }) {
  if (brand.logo) {
    return (
      <img src={brand.logo} alt="" width={size} height={size} style={{ objectFit: "contain" }} />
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
        backgroundColor: brand.colors.accent,
        color: brand.colors.ink,
        fontFamily: brand.fonts.heading,
        fontWeight: 700,
        fontSize: size * 0.56,
      }}
    >
      {initial}
    </div>
  );
}

/** The large version panel: the release number, set big in the accent color. */
function VersionPanel({ brand, version, width, height, s }) {
  const ring = (size, opacity) => (
    <div
      style={{
        position: "absolute",
        right: -size * 0.3,
        bottom: -size * 0.3,
        width: size,
        height: size,
        borderRadius: size,
        border: `${Math.max(2, Math.round(2 * s))}px solid ${tint(brand.colors.accent, opacity)}`,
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
        backgroundImage: `linear-gradient(145deg, ${tint(brand.colors.accent, 0.24)}, ${tint(brand.colors.accent, 0.06)})`,
        border: `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.accent, 0.4)}`,
      }}
    >
      {ring(Math.max(width, height) * 1.1, 0.16)}
      {ring(Math.max(width, height) * 0.75, 0.22)}
      {ring(Math.max(width, height) * 0.42, 0.3)}
      <div
        style={{
          display: "flex",
          fontFamily: brand.fonts.heading,
          fontSize: 22 * s,
          letterSpacing: 4 * s,
          color: brand.colors.accent,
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
          color: brand.colors.accent,
        }}
      >
        {version}
      </div>
    </div>
  );
}

export default function FeatureCard({ fields, brand, width = 1080, height = 1080 }) {
  const title = fields.title ?? "";
  const summary = fields.summary ?? "";
  const app = fields.app ?? "";
  const version = fields.version ?? "";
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
      <div style={{ display: "flex", alignItems: "center" }}>
        <Mark brand={brand} app={app} size={Math.round(52 * s)} />
        <div
          style={{
            display: "flex",
            marginLeft: 18 * s,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: 32 * s,
            letterSpacing: -0.5 * s,
          }}
        >
          {app}
        </div>
      </div>
      {wide || tall || !version ? null : (
        <div
          style={{
            display: "flex",
            padding: `${10 * s}px ${20 * s}px`,
            borderRadius: 999,
            border: `${Math.max(1, Math.round(1.5 * s))}px solid ${tint(brand.colors.paper, 0.28)}`,
            fontFamily: brand.fonts.heading,
            fontSize: 24 * s,
            color: tint(brand.colors.paper, 0.85),
          }}
        >
          {version}
        </div>
      )}
    </div>
  );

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
        style={{
          display: "block",
          width: "100%",
          lineClamp: lines,
          wordBreak: "break-word",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: titleSize(title, titleBase),
          lineHeight: 1.08,
          letterSpacing: -titleSize(title, titleBase) * 0.025,
        }}
      >
        {title}
      </div>
      {summary ? (
        <div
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
    backgroundImage: `radial-gradient(circle at ${wide ? "100% 0%" : "100% 0%"}, ${tint(brand.colors.accent, 0.16)}, ${tint(brand.colors.ink, 0)} 55%)`,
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
        height: Math.max(4, Math.round(8 * s)),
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
        border: `${Math.max(2, Math.round(2 * s))}px solid ${tint(brand.colors.accent, opacity)}`,
      }}
    />
  );
  return (
    <div style={{ ...frame, flexDirection: "column", justifyContent: "space-between" }}>
      {ring(width * 1.15, 0.12)}
      {ring(width * 0.85, 0.18)}
      {ring(width * 0.55, 0.26)}
      {header}
      {words}
      {rule}
    </div>
  );
}
