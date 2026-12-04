// SPDX-License-Identifier: Apache-2.0
// A release at a glance: the version and up to three items. Side by side on a wide image
// (1.91:1, 16:9), stacked on a square or a tall one (4:5). With no items it shows the title and
// summary instead, so it works with the fields any job carries.
export const meta = {
  id: "release-summary",
  width: 1200,
  height: 675,
  fields: ["version", "item1", "item2", "item3"],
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

export default function ReleaseSummary({ fields, brand, width = 1200, height = 675 }) {
  const app = fields.app ?? "";
  const version = fields.version ?? "";
  const items = [fields.item1, fields.item2, fields.item3].filter(Boolean);
  const list = items.length > 0 ? items : [fields.title, fields.summary].filter(Boolean);
  const numbered = items.length > 0;
  const ratio = width / height;
  const wide = ratio >= 1.4;
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round((wide ? 64 : 80) * s);
  const versionSize =
    (wide ? 120 : ratio <= 0.9 ? 176 : 132) * s * Math.min(1, 6 / Math.max([...version].length, 1));

  const heading = (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <Mark brand={brand} app={app} size={Math.round(52 * s)} />
        <div
          style={{
            display: "flex",
            marginLeft: 18 * s,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: 32 * s,
          }}
        >
          {app}
        </div>
      </div>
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
        }}
      >
        {version}
      </div>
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
      {list.map((item, index) => (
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
            {item}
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
        backgroundImage: `radial-gradient(circle at 0% 100%, ${tint(brand.colors.accent, 0.16)}, ${tint(brand.colors.ink, 0)} 55%)`,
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
    </div>
  );
}
